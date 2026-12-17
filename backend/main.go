package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

type service struct {
	db         *database
	cfg        Config
	agent      *agentClient
	page       []byte
	jobMu      sync.Mutex
	jobCancels map[string]context.CancelFunc
}

func jsonReply(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func failure(e error) (int, string) {
	var readable *apiError
	if errors.As(e, &readable) {
		return readable.status, readable.msg
	}
	return 500, "数据库或服务异常，操作未保存。"
}
func writeError(w http.ResponseWriter, e error) {
	status, msg := failure(e)
	jsonReply(w, status, map[string]string{"error": msg})
}
func (s *service) router() *gin.Engine {
	router := gin.New()
	router.HandleMethodNotAllowed = true
	router.RedirectTrailingSlash = false
	router.SetTrustedProxies(nil)
	router.Use(localOnly, gin.Recovery())

	router.GET("/", s.index)
	router.GET("/index.html", s.index)
	router.GET("/healthz", s.health)
	api := router.Group("/api")
	api.GET("/workspace", s.workspace)
	api.GET("/projects/:id/files", s.projectFiles)
	api.GET("/projects/:id/file", s.projectFiles)
	api.GET("/projects/:id/archive", s.projectArchive)
	api.GET("/agent/jobs/:id", s.jobStatus)
	writes := api.Group("", sameOriginJSON)
	writes.POST("/agent", s.agentRequest)
	writes.POST("/agent/jobs", s.submitJob)
	writes.POST("/agent/jobs/:id/cancel", s.cancelJob)
	writes.POST("/settings", s.mutate)
	writes.POST("/draft", s.mutate)
	writes.POST("/projects", s.mutate)
	writes.POST("/projects/:id/file", s.saveProjectFile)
	writes.POST("/preview", s.mutate)
	return router
}

func localOnly(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Referrer-Policy", "no-referrer")
	c.Header("X-Frame-Options", "DENY")
	h := (&url.URL{Host: c.Request.Host}).Hostname()
	if h != "127.0.0.1" && h != "localhost" && h != "::1" {
		c.AbortWithStatus(http.StatusForbidden)
	}
}

func sameOriginJSON(c *gin.Context) {
	r := c.Request
	origin := r.Header.Get("Origin")
	if (origin != "http://"+r.Host && origin != "https://"+r.Host) || strings.Split(r.Header.Get("Content-Type"), ";")[0] != "application/json" {
		c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "请从本机 Aster 网页发起请求。"})
	}
}

func (s *service) index(c *gin.Context) {
	c.Data(http.StatusOK, "text/html; charset=utf-8", s.page)
}

func (s *service) health(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.PingContext(ctx); err != nil {
		writeError(c.Writer, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (s *service) workspace(c *gin.Context) {
	data, err := s.db.snapshot(c.Request.Context())
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	status := s.agent.status(c.Request.Context())
	settings := data["settings"].(map[string]any)
	configured := settings[settings["provider"].(string)+"Configured"] == true
	base := settings["baseUrl"]
	if settings["savedProvider"] == false && !configured && status.Configured {
		configured, base = true, status.Base
	}
	data["service"] = gin.H{"available": status.OK, "configured": configured, "base": base, "defaultModel": s.cfg.Model}
	c.JSON(http.StatusOK, data)
}

func decodeRequest(c *gin.Context) (Request, bool) {
	w, r := c.Writer, c.Request
	var q Request
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 7<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&q) != nil || decoder.Decode(&struct{}{}) != io.EOF {
		writeError(w, invalid("请求格式不正确或数据过大。"))
		return q, false
	}
	return q, true
}

func (s *service) agentRequest(c *gin.Context) {
	q, ok := decodeRequest(c)
	if !ok {
		return
	}
	if q.Action == "generate" {
		writeError(c.Writer, invalid("请通过异步任务接口提交生成请求。"))
		return
	}
	c.Header("Content-Type", "application/x-ndjson; charset=utf-8")
	c.Header("X-Accel-Buffering", "no")
	writer := json.NewEncoder(c.Writer)
	send := func(v any) {
		if writer.Encode(v) == nil {
			c.Writer.Flush()
		}
	}
	value, err := s.execute(c.Request.Context(), q, func(event activity) {
		send(event)
	})
	if err != nil {
		status, msg := failure(err)
		send(gin.H{"type": "error", "status": status, "message": msg})
		return
	}
	send(gin.H{"type": "result", "value": value})
}

func (s *service) mutate(c *gin.Context) {
	q, ok := decodeRequest(c)
	if !ok {
		return
	}
	w, r := c.Writer, c.Request
	path := c.FullPath()
	result, err := s.db.mutate(r.Context(), path, q)
	if err != nil {
		writeError(w, err)
		return
	}
	jsonReply(w, 200, result)
}
func main() {
	if len(os.Args) == 2 && os.Args[1] == "import-sources" {
		sources := siteSources(env("ASTER_SOURCE_DIR", "data/sources"))
		if err := sources.importArchive(os.Stdin); err != nil {
			log.Fatal(err)
		}
		return
	}
	gin.SetMode(gin.ReleaseMode)
	cfg, err := configuration()
	if err != nil {
		log.Fatal(err)
	}
	opts, err := dbOptions()
	if err != nil {
		log.Fatal(err)
	}
	password, err := databasePassword()
	if err != nil {
		log.Fatal(err)
	}
	agent := newAgentClient(cfg.AgentURL, password)
	startup, finish := context.WithTimeout(context.Background(), 30*time.Second)
	d, err := openDB(startup, opts)
	finish()
	if err != nil {
		log.Fatal(err)
	}
	defer d.Close()
	page, err := os.ReadFile("frontend/dist/index.html")
	if err != nil {
		log.Fatal(err)
	}
	app := &service{db: d, cfg: cfg, agent: agent, page: page}
	addr := env("ASTER_LISTEN", "127.0.0.1:4321")
	listen, err := net.Listen("tcp", addr)
	if err != nil {
		log.Fatal(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	recovery, recoverDone := context.WithTimeout(ctx, 10*time.Second)
	err = app.recoverJobs(recovery)
	recoverDone()
	if err != nil {
		log.Fatal("无法恢复生成任务：", err)
	}
	workers := app.startJobWorkers(ctx)
	defer func() { stop(); workers.Wait() }()
	server := &http.Server{Handler: app.router(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 45 * time.Second, IdleTimeout: 60 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	done := make(chan error, 1)
	go func() { done <- server.Serve(listen) }()
	log.Printf("Aster listening on %s", addr)
	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	case <-ctx.Done():
		grace, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		_ = server.Shutdown(grace)
	}
}

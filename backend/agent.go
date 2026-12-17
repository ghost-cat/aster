package main

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

type Config struct {
	AgentURL, Model string
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
func configuration() (Config, error) {
	c := Config{AgentURL: strings.TrimRight(env("ASTER_AGENT_URL", "http://127.0.0.1:4322"), "/"), Model: os.Getenv("ASTER_CHAT_MODEL")}
	u, err := url.Parse(c.AgentURL)
	if err != nil || u.Scheme != "http" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return Config{}, fmt.Errorf("ASTER_AGENT_URL 必须是 Agent 的内部 HTTP 地址")
	}
	return c, normalizeOptions(c.Model, "auto")
}

type task struct {
	Action        string    `json:"action"`
	Text          string    `json:"text"`
	Previous      string    `json:"previous,omitempty"`
	Model         string    `json:"model"`
	Protocol      string    `json:"protocol"`
	Thread        string    `json:"thread_id,omitempty"`
	History       []message `json:"history,omitempty"`
	ArtifactID    string    `json:"artifact_id,omitempty"`
	SourceVersion string    `json:"source_version,omitempty"`
	Conversation  bool      `json:"conversation,omitempty"`
	BaseURL       string    `json:"base_url,omitempty"`
	APIKey        string    `json:"api_key,omitempty"`
}

type message struct {
	Role string `json:"role"`
	Text string `json:"text"`
}
type answer struct {
	Type       string   `json:"type"`
	Status     int      `json:"status,omitempty"`
	Message    string   `json:"message,omitempty"`
	Title      string   `json:"title,omitempty"`
	Summary    string   `json:"summary,omitempty"`
	HTML       string   `json:"html,omitempty"`
	Image      string   `json:"image,omitempty"`
	Text       string   `json:"text,omitempty"`
	Engine     string   `json:"engine,omitempty"`
	Model      string   `json:"model,omitempty"`
	Models     []string `json:"models,omitempty"`
	Protocol   string   `json:"protocol,omitempty"`
	ArtifactID string   `json:"artifact_id,omitempty"`
	ChatReply  string   `json:"chat_reply,omitempty"`
}
type activity struct {
	Type    string `json:"type"`
	Message string `json:"message,omitempty"`
	Kind    string `json:"kind,omitempty"`
	Target  string `json:"target,omitempty"`
	Status  string `json:"status,omitempty"`
}

func phase(message string) activity {
	return activity{Type: "phase", Message: message}
}

func recordActivity(steps []activity, event activity) []activity {
	if event.Kind != "" {
		for i := range steps {
			if steps[i].Kind == event.Kind && steps[i].Target == event.Target && steps[i].Status == "running" {
				steps[i] = event
				return steps
			}
		}
	}
	return append(steps, event)
}

type agentClient struct {
	base, token string
	http        *http.Client
}

func newAgentClient(base, password string) *agentClient {
	mac := hmac.New(sha256.New, []byte(password))
	mac.Write([]byte("aster-agent-rpc-v1"))
	return &agentClient{base: base, token: hex.EncodeToString(mac.Sum(nil)), http: &http.Client{
		Transport: &http.Transport{
			DialContext:           (&net.Dialer{Timeout: 3 * time.Second}).DialContext,
			ResponseHeaderTimeout: 15 * time.Second,
		},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

type agentStatus struct {
	OK         bool   `json:"ok"`
	Configured bool   `json:"configured"`
	Base       string `json:"base"`
}

func (c *agentClient) status(ctx context.Context) agentStatus {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/healthz", nil)
	if err != nil {
		return agentStatus{}
	}
	res, err := c.http.Do(req)
	if err != nil {
		return agentStatus{}
	}
	defer res.Body.Close()
	var status agentStatus
	if res.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(res.Body, 4096)).Decode(&status) != nil {
		return agentStatus{}
	}
	return status
}

func agentError(frame answer) error {
	status := 502
	switch frame.Status {
	case 409, 429, 503, 504:
		status = frame.Status
	}
	return &apiError{status, frame.Message}
}

func (c *agentClient) run(ctx context.Context, t task, progress func(activity)) (answer, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/v1/tasks", strings.NewReader(encode(t)))
	if err != nil {
		return answer{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	res, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return answer{}, &apiError{504, "生成已取消或超时。"}
		}
		return answer{}, &apiError{503, "无法连接 Python Agent，请检查 Agent 服务。"}
	}
	defer res.Body.Close()
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	badResponse := &apiError{502, "Python Agent 返回格式异常，已停止处理。"}
	if media != "application/x-ndjson" {
		return answer{}, badResponse
	}
	scan := bufio.NewScanner(res.Body)
	scan.Buffer(make([]byte, 65536), 28<<20)
	for scan.Scan() {
		var header struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(scan.Bytes(), &header) != nil {
			return answer{}, badResponse
		}
		switch header.Type {
		case "phase", "activity":
			var event activity
			if res.StatusCode != http.StatusOK || json.Unmarshal(scan.Bytes(), &event) != nil {
				return answer{}, badResponse
			}
			progress(event)
		case "result", "error":
			var frame answer
			if json.Unmarshal(scan.Bytes(), &frame) != nil {
				return answer{}, badResponse
			}
			if frame.Type == "error" {
				return answer{}, agentError(frame)
			}
			if res.StatusCode != http.StatusOK {
				return answer{}, badResponse
			}
			return frame, nil
		default:
			return answer{}, badResponse
		}
	}
	if ctx.Err() != nil {
		return answer{}, &apiError{504, "生成已取消或超时。"}
	}
	return answer{}, &apiError{502, "Python Agent 的响应中断，未收到完整结果。"}
}

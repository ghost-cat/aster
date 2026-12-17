package main

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func call(s *service, path string, q any) *httptest.ResponseRecorder {
	method, body := "GET", ""
	if q != nil {
		method = "POST"
		body = encode(q)
	}
	req := httptest.NewRequest(method, "http://127.0.0.1:4321"+path, strings.NewReader(body))
	req.Header.Set("Origin", "http://127.0.0.1:4321")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.router().ServeHTTP(w, req)
	return w
}

func TestLocalHTTP(t *testing.T) {
	svc := &service{page: []byte("ok")}
	if r := call(svc, "/", nil); r.Code != 200 || r.Body.String() != "ok" {
		t.Fatal(r)
	}
	if r := call(svc, "/api/agent", Request{Action: "unsupported"}); !strings.Contains(r.Body.String(), "智能体操作无效") || strings.Contains(r.Body.String(), "result") {
		t.Fatal(r.Body)
	}
	if r := call(svc, "/api/agent/jobs", Request{JobID: "invalid"}); r.Code != 400 {
		t.Fatal("invalid job submitted")
	}
	if r := call(svc, "/api/settings", map[string]string{"apiKey": "unexpected"}); r.Code != 400 {
		t.Fatal(r.Code)
	}
	if r := call(svc, "/api/import", map[string]any{"items": []Project{}}); r.Code != http.StatusNotFound {
		t.Fatalf("legacy browser import route still available: %d", r.Code)
	}
	for _, origin := range []string{"null", "https://example.invalid", ""} {
		r := httptest.NewRequest("POST", "http://localhost/api/agent", strings.NewReader("{}"))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		svc.router().ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatal(w.Code)
		}
	}
	if r := call(svc, "/../.env", nil); r.Code != 404 {
		t.Fatal(r.Code)
	}
}

func TestNonLoopbackHost(t *testing.T) {
	svc := &service{page: []byte("ok")}
	r := httptest.NewRequest(http.MethodGet, "http://192.0.2.1/", nil)
	w := httptest.NewRecorder()
	svc.router().ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Body.String() != "ok" {
		t.Fatalf("GET / with Host %q returned %d: %s", r.Host, w.Code, w.Body.String())
	}
}

func TestConnectionSettings(t *testing.T) {
	file := filepath.Join(t.TempDir(), "pass")
	if err := os.WriteFile(file, []byte("abc/x#@?+a:\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("ASTER_DB_PASSWORD_FILE", file)
	t.Setenv("PGHOST", "db")
	t.Setenv("PGDATABASE", "aster")
	s, err := dbOptions()
	if err != nil {
		t.Fatal(err)
	}
	u, err := url.Parse(s)
	if err != nil {
		t.Fatal(err)
	}
	pass, _ := u.User.Password()
	if pass != "abc/x#@?+a:" || u.Host != "db:5432" || u.Path != "/aster" {
		t.Fatal("DSN escaping failed")
	}
	// The Python driver's libpq percent-decodes URI values without replacing '+'.
	if strings.Contains(u.RawQuery, "+") ||
		u.Query().Get("options") != "-c search_path=aster -c statement_timeout=20000 -c lock_timeout=8000" {
		t.Fatal("libpq startup options must use percent-encoded spaces")
	}
	t.Setenv("ASTER_AGENT_URL", "http://user:secret@agent:4322/v1")
	if _, err = configuration(); err == nil {
		t.Fatal("Unexpected Agent URL accepted")
	}
	t.Setenv("ASTER_AGENT_URL", "http://agent:4322")
	if _, err = configuration(); err != nil {
		t.Fatal(err)
	}
}
func TestValidation(t *testing.T) {
	if !validName("旅行 🌊") || validName("    ") || validName(strings.Repeat("汉", 121)) {
		t.Fatal("names")
	}
	if normalizeOptions("text-model", "auto") != nil || normalizeOptions("https://bad server", "auto") == nil || normalizeOptions("x", "unknown") == nil {
		t.Fatal("options")
	}
	if validCover("https://example.invalid/") || !validCover("data:image/png;base64,Zm9v") {
		t.Fatal("cover")
	}
	if n, _ := failure(conflict); n != 409 {
		t.Fatal("status")
	}
	if n, msg := failure(errors.New("sensitive backend detail")); n != 500 || strings.Contains(msg, "detail") {
		t.Fatal("failure must omit secrets")
	}
}

const templateHTML = `<!doctype html><html><head><title>模板</title></head><body><script>const templateMarker=1;const oldMarker=localStorage.getItem("data");localStorage.setItem("data","1")</script></body></html>`

func TestSiteSourcesRoundTrip(t *testing.T) {
	thread, version := newID(), newID()
	sources := siteSources(t.TempDir())
	name := thread + "/" + version + "/index.html"
	var input bytes.Buffer
	archive := tar.NewWriter(&input)
	if err := archive.WriteHeader(&tar.Header{Name: "./" + name, Mode: 0600, Size: int64(len(templateHTML))}); err != nil {
		t.Fatal(err)
	}
	if _, err := archive.Write([]byte(templateHTML)); err != nil {
		t.Fatal(err)
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := sources.importArchive(&input); err != nil {
		t.Fatal(err)
	}
	if err := sources.write(thread, version, "different code"); err == nil {
		t.Fatal("version source was overwritten")
	}
	if err := sources.write("../invalid", version, templateHTML); err == nil {
		t.Fatal("invalid source path accepted")
	}
	if html, err := sources.read(thread, version); err != nil || html != templateHTML {
		t.Fatalf("read archived source: %v", err)
	}
}

func TestMultiFileSourceRoundTrip(t *testing.T) {
	project, version := newID(), newID()
	sources := siteSources(t.TempDir())
	files := map[string]string{
		"index.html":             `<html><head><title>demo</title><link rel="stylesheet" href="styles/app.css"></head><body><script src="scripts/actions/app.js"></script></body></html>`,
		"styles/app.css":         "body{color:red}",
		"scripts/actions/app.js": "let x=1; if (x < 2) x++",
	}
	var buffer bytes.Buffer
	archive := tar.NewWriter(&buffer)
	for name, content := range files {
		if err := archive.WriteHeader(&tar.Header{Name: "./" + project + "/" + version + "/" + name, Mode: 0600, Size: int64(len(content))}); err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(archive, content); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if err := sources.importArchive(&buffer); err != nil {
		t.Fatal(err)
	}
	if source, err := sources.read(project, version); err != nil || source != files["index.html"] {
		t.Fatalf("source changed: %v %q", err, source)
	}
	if preview, err := sources.preview(project, version); err != nil || !strings.Contains(preview, "<style>body{color:red}</style>") ||
		!strings.Contains(preview, "<script>let x=1; if (x < 2) x++</script>") {
		t.Fatalf("preview did not assemble the project: %v %q", err, preview)
	}
}

func TestTemplateInitialVersion(t *testing.T) {
	p, err := templateProject("  计划模板  ", templateHTML)
	if err != nil {
		t.Fatal(err)
	}
	v := p.Versions[0]
	var spec map[string]any
	if err = json.Unmarshal(v.Spec, &spec); err != nil {
		t.Fatal(err)
	}
	if p.Name != "计划模板" || v.HTML != "" || spec["raw"] != nil || spec["source"] != "template" || !v.multiFile() ||
		v.Text != "" || v.Summary != "" || spec["model"] != nil {
		t.Fatal("template should save a source tree without a conversation or model")
	}
	if !strings.Contains(v.sourceFiles["index.html"], `src="scripts/main.js"`) || strings.Contains(v.sourceFiles["index.html"], "templateMarker") || !strings.Contains(v.sourceFiles["scripts/main.js"], "templateMarker") {
		t.Fatal("template script was not separated")
	}
	sources, thread, version := siteSources(t.TempDir()), newID(), newID()
	if err := sources.writeFiles(thread, version, v.sourceFiles); err != nil {
		t.Fatal(err)
	}
	if preview, err := sources.preview(thread, version); err != nil || !strings.Contains(preview, "templateMarker") {
		t.Fatalf("cannot make a working preview from the source tree: %v", err)
	}
	if _, err = templateProject("模板", "<p>无脚本</p>"); err == nil {
		t.Fatal("invalid template accepted")
	}
}

func TestManualVersionPreservesOtherFilesAndRejectsMissingReferences(t *testing.T) {
	sources := siteSources(t.TempDir())
	p := Project{ID: newID(), Name: "计划模板"}
	latest := Version{ID: newID(), Spec: json.RawMessage(`{"files":true}`)}
	files := map[string]string{
		"index.html":      `<html><head><link rel="stylesheet" href="styles/main.css"></head><body><script src="scripts/main.js"></script></body></html>`,
		"styles/main.css": "body{color:blue}",
		"scripts/main.js": "window.ready=true",
	}
	if err := sources.writeFiles(p.ID, latest.ID, files); err != nil {
		t.Fatal(err)
	}
	modified := "body{color:teal}"
	v, changed, err := sources.manualVersion(p, latest, fileEdit{Path: "styles/main.css", Content: &modified})
	if err != nil || !changed || v.sourceFiles["styles/main.css"] != modified || v.sourceFiles["scripts/main.js"] != files["scripts/main.js"] || v.sourceFiles["index.html"] != files["index.html"] {
		t.Fatalf("incorrect edited version: %#v %v", v, err)
	}
	broken := strings.Replace(files["index.html"], "scripts/main.js", "scripts/missing.js", 1)
	if _, _, err := sources.manualVersion(p, latest, fileEdit{Path: "index.html", Content: &broken}); err == nil {
		t.Fatal("accepted an HTML document referring to a missing file")
	}
	if old, err := sources.read(p.ID, latest.ID); err != nil || old != files["index.html"] {
		t.Fatal("saved source was overwritten")
	}
	oldIndex := files["index.html"]
	if _, changed, err := sources.manualVersion(p, latest, fileEdit{Path: "index.html", Content: &oldIndex}); err != nil || changed {
		t.Fatalf("unchanged HTML created a version: %v", err)
	}
}

func TestStandaloneProjectionKeepsMarkupSeparateAndPreservesStoredHTML(t *testing.T) {
	source := `<!doctype html><html><head><style>p{color:teal}</style></head><body><p>Hello</p>` +
		`<script type="application/json" id="data">{"count":1}</script><script>let ready=true</script></body></html>`
	sources, project, version := siteSources(t.TempDir()), newID(), newID()
	if err := sources.write(project, version, source); err != nil {
		t.Fatal(err)
	}
	files, err := sources.projectStandalone(project, version)
	if err != nil {
		t.Fatal(err)
	}
	if files["styles/main.css"] != "p{color:teal}" || files["scripts/main.js"] != "let ready=true" ||
		strings.Contains(files["index.html"], "let ready=true") || !strings.Contains(files["index.html"], `{"count":1}`) {
		t.Fatalf("invalid split files: %#v", files)
	}
	if tree := standaloneFileTree(files); len(tree) != 3 || tree[1].Children[0].Path != "scripts/main.js" || tree[2].Children[0].Path != "styles/main.css" {
		t.Fatalf("invalid projected tree: %#v", tree)
	}
	if original, err := sources.read(project, version); err != nil || original != source {
		t.Fatal("stored standalone version changed")
	}
}

const fixtureModelKey = "unit-test-token-123"

func fixtureClient(t *testing.T) *agentClient {
	t.Helper()
	if os.Getenv("ASTER_AGENT_URL") == "" {
		t.Fatal("ASTER_AGENT_URL must point to the independently running test Agent")
	}
	cfg, err := configuration()
	if err != nil {
		t.Fatal(err)
	}
	password, err := databasePassword()
	if err != nil {
		t.Fatal(err)
	}
	client := newAgentClient(cfg.AgentURL, password)
	if status := client.status(context.Background()); !status.OK || !status.Configured {
		t.Fatal("independent test Agent is not ready")
	}
	return client
}

func TestPythonTransport(t *testing.T) {
	if testing.Short() || os.Getenv("ASTER_TEST_DATABASE") != "1" {
		t.Skip("Run ./asterctl test with the independent Agent container")
	}
	client := fixtureClient(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	phases := 0
	out, err := client.run(ctx, task{Action: "generate", Text: "测试", Protocol: "auto"}, func(event activity) {
		if event.Kind == "command" {
			t.Error("Agent must execute its workflow in process")
		}
		if event.Type == "phase" {
			phases++
		}
	})
	if err != nil || out.Model != "test-coder" || out.Title != "待办" || phases < 3 || !validHTML.MatchString(out.HTML) {
		t.Fatalf("Python contract failed: %v (%d stages)", err, phases)
	}
	if !strings.Contains(out.Engine, "LangGraph") {
		t.Fatal("Missing LangGraph")
	}
	out, err = client.run(ctx, task{Action: "generate", Text: "修改", Previous: out.HTML}, func(activity) {})
	if err != nil || out.Title != "继续编辑" {
		t.Fatalf("previous HTML not supplied: %v", err)
	}
}

type agentTransport func(*http.Request) (*http.Response, error)

func (f agentTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestAgentHTTPEvents(t *testing.T) {
	client := newAgentClient("http://agent:4322", "secret")
	for _, input := range []string{"success", "fail"} {
		client.http.Transport = agentTransport(func(req *http.Request) (*http.Response, error) {
			if req.Method != "POST" || req.URL.Path != "/v1/tasks" || req.Header.Get("Authorization") != "Bearer "+client.token {
				t.Fatal("incorrect Agent request")
			}
			var sent task
			if err := json.NewDecoder(req.Body).Decode(&sent); err != nil || sent.Text != input {
				t.Fatal("incorrect Agent task")
			}
			command := activity{Type: "activity", Kind: "command", Target: "python -B -u agent/worker.py", Status: "running"}
			frames := []string{encode(command), encode(phase("Checking page"))}
			command.Status = "done"
			result := answer{Type: "result", Title: "Test"}
			if input == "fail" {
				command.Status = "failed"
				result = answer{Type: "error", Status: 429, Message: "Rate limited"}
			}
			frames = append(frames, encode(command), encode(result))
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/x-ndjson"}},
				Body: io.NopCloser(strings.NewReader(strings.Join(frames, "\n")))}, nil
		})
		var steps []activity
		answer, err := client.run(context.Background(), task{Text: input}, func(event activity) {
			steps = recordActivity(steps, event)
		})
		if len(steps) != 2 || steps[0].Kind != "command" || steps[1].Type != "phase" {
			t.Fatalf("incorrect streamed steps: %#v", steps)
		}
		if input == "success" && (err != nil || answer.Title != "Test" || steps[0].Status != "done") {
			t.Fatalf("incorrect result: %v", err)
		}
		if input == "fail" && (err == nil || steps[0].Status != "failed") {
			t.Fatalf("incorrect failed result: %v", err)
		}
		if input == "fail" {
			if status, _ := failure(err); status != 429 {
				t.Fatalf("incorrect rate limit status: %d", status)
			}
		}
	}
	client.http.Transport = agentTransport(func(req *http.Request) (*http.Response, error) {
		<-req.Context().Done()
		return nil, req.Context().Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := client.run(ctx, task{Action: "generate"}, func(activity) {})
	if status, _ := failure(err); status != 504 {
		t.Fatalf("incorrect cancellation status: %d", status)
	}
}

func TestPostgresWorkspace(t *testing.T) {
	if testing.Short() || os.Getenv("ASTER_TEST_DATABASE") != "1" {
		t.Skip("Run ./asterctl test with an isolated PostgreSQL container")
	}
	if os.Getenv("PGDATABASE") != "aster_test" {
		t.Fatal("Expected an isolated test database")
	}
	if os.Getenv("ASTER_SOURCE_DIR") == "" {
		t.Fatal("The Studio test and Agent require the same test source volume")
	}
	ctx := context.Background()
	opts, err := dbOptions()
	if err != nil {
		t.Fatal(err)
	}
	db, err := openDB(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close() }()
	client := fixtureClient(t)
	svc := &service{db: db, agent: client}
	submit := func(route string, q Request) *httptest.ResponseRecorder {
		t.Helper()
		w := call(svc, "/api/"+route, q)
		if w.Code != 200 || strings.Contains(w.Body.String(), fixtureModelKey) {
			t.Fatalf("unexpected %s response, HTTP %d", route, w.Code)
		}
		return w
	}
	enqueue := func(q Request) agentJob {
		t.Helper()
		if q.JobID == "" {
			q.JobID = newID()
		}
		if q.ID == "" && q.Session == "" {
			q.Session = newID()
		}
		out := call(svc, "/api/agent/jobs", q)
		var j agentJob
		if err := json.Unmarshal(out.Body.Bytes(), &j); err != nil || out.Code != 202 || j.ID != q.JobID {
			t.Fatalf("invalid submission response: %d %v", out.Code, err)
		}
		return j
	}
	type jobResult struct {
		Job     agentJob
		Project Project
	}
	waitJob := func(id string) jobResult {
		t.Helper()
		for deadline := time.Now().Add(30 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			out := call(svc, "/api/agent/jobs/"+id, nil)
			var result jobResult
			if err := json.Unmarshal(out.Body.Bytes(), &result); err != nil || out.Code != 200 || strings.Contains(out.Body.String(), fixtureModelKey) {
				t.Fatalf("invalid status response: %d %v", out.Code, err)
			}
			if result.Job.Status == "succeeded" || result.Job.Status == "failed" || result.Job.Status == "cancelled" {
				return result
			}
		}
		t.Fatal("timed out waiting for background task")
		return jobResult{}
	}
	generate := func(q Request) Project {
		t.Helper()
		result := waitJob(enqueue(q).ID)
		if result.Job.Status != "succeeded" || result.Project.ID == "" {
			t.Fatalf("generation failed: %s", result.Job.Message)
		}
		return result.Project
	}
	if r := call(svc, "/healthz", nil); r.Code != 200 {
		t.Fatal("not healthy")
	}
	queued := Request{JobID: newID(), Session: newID(), Text: "排队后取消"}
	first := enqueue(queued)
	if enqueue(queued).ID != first.ID || first.Status != "queued" {
		t.Fatal("submitting the same request twice should recover the original job")
	}
	duplicate := queued
	duplicate.JobID = newID()
	if out := call(svc, "/api/agent/jobs", duplicate); out.Code != 409 {
		t.Fatal("a project should have only one active job")
	}
	if out := call(svc, "/api/workspace", nil); !strings.Contains(out.Body.String(), first.ID) {
		t.Fatal("queued job missing from workspace snapshot")
	}
	submit("agent/jobs/"+first.ID+"/cancel", Request{})
	if result := waitJob(first.ID); result.Job.Status != "cancelled" || result.Project.ID != "" {
		t.Fatal("cancelled queued job produced a project")
	}
	runCtx, stop := context.WithCancel(ctx)
	workers := svc.startJobWorkers(runCtx)
	defer func() { stop(); workers.Wait() }()
	submit("draft", Request{Text: "客户待办🌼"})
	submit("settings", Request{Provider: "deepseek", APIKey: fixtureModelKey, Model: "unit-coder"})
	deepseekStatus := call(svc, "/api/workspace", nil)
	if strings.Contains(deepseekStatus.Body.String(), fixtureModelKey) || !strings.Contains(deepseekStatus.Body.String(), `"configured":true`) {
		t.Fatal("workspace should confirm the key is saved without sending it back")
	}
	submit("settings", Request{Provider: "openai", BaseURL: openAIBase, APIKey: fixtureModelKey, Model: "unit-coder", Protocol: "responses"})
	p := generate(Request{Text: "客户待办🌼"})
	if p.Rev != 1 || len(p.Versions) != 1 || p.ID == "" {
		t.Fatal("create failed")
	}
	long := enqueue(Request{ID: p.ID, Rev: p.Rev, Text: "停止运行中的任务"})
	reachedWorker := false
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		out := call(svc, "/api/agent/jobs/"+long.ID, nil)
		if strings.Contains(out.Body.String(), "正在生成应用代码") {
			reachedWorker = true
			break
		}
	}
	if !reachedWorker {
		t.Fatal("running job did not publish progress")
	}
	submit("agent/jobs/"+long.ID+"/cancel", Request{})
	if result := waitJob(long.ID); result.Job.Status != "cancelled" || result.Project.ID != "" {
		t.Fatal("running cancellation saved an unexpected project")
	}
	if current, err := db.load(ctx, p.ID, p.Rev); err != nil || len(current.Versions) != 1 {
		t.Fatal("running cancellation altered the saved version")
	}
	state := map[string]string{"aster-" + p.ID: `[{"name":"纽扣","done":false}]`}
	submit("preview", Request{ID: p.ID, Data: state})
	if w := call(svc, "/api/preview", Request{ID: p.ID, Data: state}); w.Code != 409 {
		t.Fatal("stale data accepted")
	}
	v1 := p.Versions[0].ID
	var checkpointsBefore int
	if err = db.QueryRow("SELECT count(*) FROM checkpoints WHERE thread_id=$1", p.ID).Scan(&checkpointsBefore); err != nil || checkpointsBefore == 0 {
		t.Fatalf("first turn checkpoint missing: %v", err)
	}
	rateLimited := waitJob(enqueue(Request{ID: p.ID, Rev: p.Rev, Text: "模拟限流"}).ID)
	if rateLimited.Job.Status != "failed" || !strings.Contains(rateLimited.Job.Message, "HTTP 429") {
		t.Fatalf("expected persisted provider rate limit, got %s", rateLimited.Job.Message)
	}
	var checkpointsAfter int
	if err = db.QueryRow("SELECT count(*) FROM checkpoints WHERE thread_id=$1", p.ID).Scan(&checkpointsAfter); err != nil || checkpointsAfter <= checkpointsBefore {
		t.Fatalf("failed turn checkpoint missing: %v", err)
	}
	chat := waitJob(enqueue(Request{ID: p.ID, Rev: p.Rev, Text: "你好", Conversation: true}).ID)
	if chat.Job.Status != "succeeded" || chat.Job.Reply != "你好！有什么可以帮你？" || chat.Project.ID != "" {
		t.Fatalf("unexpected chat result: %#v", chat)
	}
	for _, step := range chat.Job.Steps {
		if step.Type == "activity" {
			t.Fatalf("chat reported a file operation: %#v", step)
		}
	}
	p = generate(Request{ID: p.ID, Rev: p.Rev, Text: "加标签", Conversation: true})
	if p.Rev != 2 || len(p.Versions) != 2 || !strings.Contains(p.Versions[1].HTML, "继续编辑") || strings.Contains(string(p.Versions[1].Spec), `"raw"`) {
		t.Fatal("new code not added")
	}
	fileAPI := "/api/projects/" + p.ID
	if tree := call(svc, fileAPI+"/files", nil); tree.Code != 200 || !strings.Contains(tree.Body.String(), "scripts/main.js") {
		t.Fatalf("file tree unavailable: %d %s", tree.Code, tree.Body.String())
	}
	if script := call(svc, fileAPI+"/file?path=scripts%2Fmain.js", nil); script.Code != 200 || !strings.Contains(script.Body.String(), "oldMarker") {
		t.Fatalf("script unavailable: %d %s", script.Code, script.Body.String())
	}
	if escaped := call(svc, fileAPI+"/file?path=..%2Fmain.js", nil); escaped.Code != 400 {
		t.Fatalf("invalid path accepted: %d", escaped.Code)
	}
	archive := call(svc, fileAPI+"/archive", nil)
	zipped, zipErr := zip.NewReader(bytes.NewReader(archive.Body.Bytes()), int64(archive.Body.Len()))
	if archive.Code != 200 || zipErr != nil || len(zipped.File) != 3 {
		t.Fatalf("invalid project archive: %d %v", archive.Code, zipErr)
	}
	if w := call(svc, "/api/projects", Request{Action: "restore", ID: p.ID, Version: v1, Rev: p.Rev}); w.Code != 400 {
		t.Fatal("version restoration must be unavailable")
	}
	original, err := db.sources.preview(p.ID, v1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE versions SET spec = (spec - 'files') || jsonb_build_object('raw', $2::text) WHERE id=$1`, v1, original); err != nil {
		t.Fatal(err)
	}
	if err := db.sources.remove(p.ID, v1); err != nil {
		t.Fatal(err)
	}
	stop()
	workers.Wait()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	fresh, err := openDB(ctx, opts)
	if err != nil {
		t.Fatal(err)
	}
	db = fresh
	svc.db = db
	nextCtx, stopNext := context.WithCancel(ctx)
	nextWorkers := svc.startJobWorkers(nextCtx)
	defer func() { stopNext(); nextWorkers.Wait() }()
	p, err = db.load(ctx, p.ID, 2)
	if err != nil || p.StateRev != 1 || encode(p.Data) != encode(state) || len(p.Versions) != 2 {
		t.Fatalf("reopen project: %v", err)
	}
	var completed []string
	for _, step := range p.Versions[1].Activity {
		if step.Type == "activity" && step.Status == "done" {
			completed = append(completed, step.Kind+":"+step.Target)
		}
	}
	expected := []string{"read:index.html", "read:scripts/main.js", "read:styles/main.css", "write:index.html", "write:styles/main.css"}
	if encode(completed) != encode(expected) {
		t.Fatalf("unexpected persisted activity: %#v", completed)
	}
	var workspace struct{ Chats []agentJob }
	if err := json.Unmarshal(call(svc, "/api/workspace", nil).Body.Bytes(), &workspace); err != nil || len(workspace.Chats) != 1 || workspace.Chats[0].Reply != chat.Job.Reply {
		t.Fatalf("chat reply missing after reopening: %v %#v", err, workspace.Chats)
	}
	w := submit("projects", Request{Action: "duplicate", ID: p.ID, Rev: p.Rev})
	var clone Project
	if err = json.Unmarshal(w.Body.Bytes(), &clone); err != nil || clone.ID == p.ID || encode(clone.Data) != encode(state) {
		t.Fatal("duplicate did not isolate data")
	}
	var wg sync.WaitGroup
	results := make(chan int, 2)
	for _, name := range []string{"A", "B"} {
		wg.Add(1)
		go func(n string) {
			defer wg.Done()
			r := call(svc, "/api/projects", Request{Action: "rename", ID: p.ID, Rev: 2, Name: n})
			if r.Code == 200 {
				var renamed Project
				if err := json.Unmarshal(r.Body.Bytes(), &renamed); err != nil || len(renamed.Versions) != 2 || renamed.Versions[1].HTML == "" {
					t.Error("rename lost the HTML needed for preview")
				}
			}
			results <- r.Code
		}(name)
	}
	wg.Wait()
	a, b := <-results, <-results
	if !((a == 200 && b == 409) || (a == 409 && b == 200)) {
		t.Fatalf("concurrent revision checks: %d %d", a, b)
	}
	submit("projects", Request{ID: clone.ID, Rev: clone.Rev, Action: "remove"})
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM versions WHERE project_id=$1", clone.ID).Scan(&count); err != nil || count != 0 {
		t.Fatal("orphan versions")
	}
	var saved struct {
		Items    []Project
		Settings struct{ Model, Draft string }
	}
	data := call(svc, "/api/workspace", nil)
	if err := json.Unmarshal(data.Body.Bytes(), &saved); err != nil || len(saved.Items) != 1 || saved.Settings.Model != "unit-coder" || saved.Settings.Draft != "" {
		t.Fatalf("workspace after removal/settings %v", err)
	}
	migrated, err := db.sources.read(p.ID, v1)
	if err != nil || migrated != original || strings.Contains(string(p.Versions[0].Spec), `"raw"`) {
		t.Fatalf("legacy source migration: %v", err)
	}
	// Creating a template is pure database work, even with no AI credentials.
	svc.agent = nil
	w = submit("projects", Request{Action: "template", Name: "计划模板", HTML: templateHTML})
	svc.agent = client
	var template Project
	if err = json.Unmarshal(w.Body.Bytes(), &template); err != nil || template.Rev != 1 ||
		len(template.Versions) != 1 || !strings.Contains(template.Versions[0].HTML, "templateMarker") {
		t.Fatalf("template creation failed: %v", err)
	}
	edit := generate(Request{ID: template.ID, Rev: template.Rev, Text: "修改这个模板"})
	if edit.ID != template.ID || edit.Rev != 2 || len(edit.Versions) != 2 ||
		!strings.Contains(edit.Versions[1].HTML, "继续编辑") {
		t.Fatal("first template edit did not use the saved source")
	}
	newCSS := "button{color:teal}"
	manual := fileEdit{Rev: edit.Rev, Version: edit.Versions[1].ID, Path: "styles/main.css", Content: &newCSS}
	endpoint := "/api/projects/" + template.ID + "/file"
	var latest Project
	response := call(svc, endpoint, manual)
	if err := json.Unmarshal(response.Body.Bytes(), &latest); err != nil || response.Code != 200 || latest.Rev != 3 || len(latest.Versions) != 3 || !strings.Contains(latest.Versions[2].HTML, newCSS) {
		t.Fatalf("manual save did not publish a project with an updated preview: %v", err)
	}
	if r := call(svc, endpoint, manual); r.Code != 409 {
		t.Fatalf("stale save accepted: %d", r.Code)
	}
	if r := call(svc, endpoint+"?path=styles/main.css&version="+latest.Versions[2].ID, nil); r.Code != 200 || !strings.Contains(r.Body.String(), newCSS) {
		t.Fatalf("new version file could not be read: %s", r.Body.String())
	}
}

package main

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

var validHTML = regexp.MustCompile(`(?is)<html\b.*<body\b.*<script\b.*</html>`)
var validSession = regexp.MustCompile(`^[a-f0-9]{32}$`)

func queuedPhase(conversation bool) activity {
	if conversation {
		return phase("已发送，等待 AI 回复")
	}
	return phase("已提交，等待生成")
}

func (s *service) execute(ctx context.Context, request Request, send func(activity)) (any, error) {
	generating := request.Action == "generate"
	var steps []activity
	if generating {
		steps = []activity{queuedPhase(request.Conversation)}
	}
	progress := func(event activity) {
		if generating {
			steps = recordActivity(steps, event)
		}
		send(event)
	}

	progress(phase("正在准备 AI 请求"))
	agentTask, err := s.prepareAgentTask(ctx, &request)
	if err != nil {
		return nil, err
	}

	timeout := 5 * time.Minute
	if request.Action == "probe" || request.Action == "models" {
		timeout = 35 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	result, err := s.agent.run(ctx, agentTask, progress)
	if err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, &apiError{504, "本次请求已停止。"}
	}
	if !generating {
		return result, nil
	}
	if request.Conversation && result.ChatReply != "" && result.ArtifactID == "" {
		return nil, s.db.finishChat(ctx, request, result.ChatReply, steps)
	}

	if result.ArtifactID == "" || result.ArtifactID != agentTask.ArtifactID || !validName(result.Title) || result.Model == "" {
		return nil, &apiError{502, "API 未返回有效应用，未保存网页。"}
	}
	send(phase("正在发布网页项目"))
	version := generatedVersion(agentTask, result, append(steps, phase("网页项目已发布")))
	return nil, s.db.generated(ctx, request, version, result.Title)
}

func (s *service) prepareAgentTask(ctx context.Context, request *Request) (task, error) {
	agentTask := task{Action: request.Action, Text: strings.TrimSpace(request.Text), Conversation: request.Conversation}
	switch request.Action {
	case "generate", "optimize", "image":
		limit := 6000
		if request.Action == "image" {
			limit = 1200
		}
		if agentTask.Text == "" || utf8.RuneCountInString(agentTask.Text) > limit {
			return task{}, invalid("请输入有效的需求。")
		}
	case "probe", "models":
	default:
		return task{}, invalid("智能体操作无效。")
	}

	settings, err := readSettings(ctx, s.db)
	if err != nil {
		return task{}, err
	}
	agentTask.Model, agentTask.Protocol = settings["model"], settings["protocol"]
	if agentTask.Model == "" {
		agentTask.Model = s.cfg.Model
	}
	providerRequest := Request{}
	if request.Action == "probe" || request.Action == "models" {
		providerRequest = *request
		if request.Model != "" || request.Provider != "" {
			agentTask.Model = request.Model
		}
		if request.Protocol != "" {
			agentTask.Protocol = request.Protocol
		}
	}
	if request.Action == "image" {
		providerRequest.Provider = "openai"
	}
	provider, base, key, err := s.db.providerOptions(settings, providerRequest)
	if err != nil {
		return task{}, err
	}
	if key != "" {
		agentTask.BaseURL, agentTask.APIKey = base, key
	} else if settings["provider"] != "" || providerRequest.Provider != "" && request.Action != "image" {
		if request.Action == "image" {
			return task{}, invalid("生成配图需要保存支持图片生成的 OpenAI 兼容接口密钥。")
		}
		return task{}, invalid("请先在页面设置中填写该接口的 API 密钥。")
	}
	if provider == "deepseek" {
		agentTask.Protocol = "chat"
	}
	if err := normalizeOptions(agentTask.Model, agentTask.Protocol); err != nil {
		return task{}, err
	}

	switch {
	case request.ID != "" && (request.Action == "generate" || request.Action == "image"):
		project, err := s.db.load(ctx, request.ID, request.Rev)
		if err != nil {
			return task{}, err
		}
		agentTask.Thread = project.ID
		if request.Action == "generate" {
			agentTask.SourceVersion = project.Versions[len(project.Versions)-1].ID
		}
		for _, version := range project.Versions {
			if version.Text != "" || version.Summary != "" {
				agentTask.History = append(agentTask.History,
					message{Role: "user", Text: version.Text},
					message{Role: "assistant", Text: version.Summary},
				)
			}
		}
	case request.Action == "generate":
		if request.Session == "" {
			request.Session = newID()
		}
		if !validSession.MatchString(request.Session) {
			return task{}, invalid("会话编号格式无效。")
		}
		var exists bool
		err := s.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM projects WHERE id=$1)", request.Session).Scan(&exists)
		if err != nil {
			return task{}, err
		}
		if exists {
			return task{}, conflict
		}
		agentTask.Thread = request.Session
	case request.Action == "optimize" || request.Action == "image":
		agentTask.Thread = "workspace:" + request.Action
	}
	if request.Action == "generate" {
		agentTask.ArtifactID = request.JobID
	}
	return agentTask, nil
}

func generatedVersion(agentTask task, result answer, steps []activity) Version {
	spec := map[string]any{
		"kind":     "custom",
		"title":    result.Title,
		"model":    result.Model,
		"protocol": result.Protocol,
		"engine":   result.Engine,
		"files":    true,
	}
	return Version{
		Text:          agentTask.Text,
		Summary:       result.Summary,
		Spec:          json.RawMessage(encode(spec)),
		Activity:      steps,
		sourceProject: agentTask.Thread,
		sourceID:      result.ArtifactID,
	}
}

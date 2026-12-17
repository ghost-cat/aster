package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
)

const jobColumns = "id,project_id,draft,base_rev,prompt,status,started,revision,activity,message,conversation,reply"

type agentJob struct {
	ID           string     `json:"id"`
	ProjectID    string     `json:"projectId"`
	Draft        bool       `json:"draft"`
	BaseRev      int        `json:"-"`
	Text         string     `json:"text"`
	Status       string     `json:"status"`
	Started      int64      `json:"started"`
	Revision     int64      `json:"revision"`
	Steps        []activity `json:"steps"`
	Message      string     `json:"message,omitempty"`
	Conversation bool       `json:"conversation,omitempty"`
	Reply        string     `json:"reply,omitempty"`
}

func scanJob(row interface{ Scan(...any) error }) (agentJob, error) {
	var j agentJob
	var raw []byte
	err := row.Scan(&j.ID, &j.ProjectID, &j.Draft, &j.BaseRev, &j.Text, &j.Status, &j.Started, &j.Revision, &raw, &j.Message, &j.Conversation, &j.Reply)
	if err == nil {
		err = json.Unmarshal(raw, &j.Steps)
	}
	return j, err
}

func projectJobLock(tx *sql.Tx, projectID string) error {
	return execSQL(tx, "SELECT pg_advisory_xact_lock(hashtextextended($1,72064))", projectID)
}

func (s *service) submitJob(c *gin.Context) {
	q, ok := decodeRequest(c)
	if !ok {
		return
	}
	q.Text = strings.TrimSpace(q.Text)
	draft := q.ID == ""
	projectID := q.ID
	if draft {
		projectID = q.Session
	}
	if !validSession.MatchString(q.JobID) || !validSession.MatchString(projectID) || q.Text == "" || utf8.RuneCountInString(q.Text) > 6000 {
		writeError(c.Writer, invalid("请提交有效的任务编号、会话和需求。"))
		return
	}
	var j agentJob
	err := s.db.transaction(c.Request.Context(), false, func(tx *sql.Tx) error {
		if err := projectJobLock(tx, projectID); err != nil {
			return err
		}
		existing, err := scanJob(tx.QueryRow("SELECT "+jobColumns+" FROM agent_jobs WHERE id=$1", q.JobID))
		if err == nil {
			if existing.ProjectID != projectID || existing.Draft != draft || existing.BaseRev != q.Rev || existing.Text != q.Text || existing.Conversation != q.Conversation {
				return conflict
			}
			j = existing
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var rev int
		err = tx.QueryRow("SELECT rev FROM projects WHERE id=$1", projectID).Scan(&rev)
		if draft && !errors.Is(err, sql.ErrNoRows) {
			if err == nil {
				return conflict
			}
			return err
		}
		if !draft {
			if errors.Is(err, sql.ErrNoRows) {
				return missing
			}
			if err != nil {
				return err
			}
			if rev != q.Rev {
				return conflict
			}
		}
		j, err = scanJob(tx.QueryRow(`INSERT INTO agent_jobs(id,project_id,draft,base_rev,prompt,status,started,activity,conversation)
			VALUES($1,$2,$3,$4,$5,'queued',GREATEST($6::bigint,(SELECT max(started)+1 FROM agent_jobs WHERE project_id=$2)),$7,$8)
			ON CONFLICT DO NOTHING RETURNING `+jobColumns,
			q.JobID, projectID, draft, q.Rev, q.Text, time.Now().UnixMilli(), encode([]activity{queuedPhase(q.Conversation)}), q.Conversation))
		if errors.Is(err, sql.ErrNoRows) {
			return &apiError{409, "这个项目已有生成任务，请刷新后查看进度。"}
		}
		if err == nil && draft {
			err = setting(tx, "draft", q.Text)
		}
		return err
	})
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	jsonReply(c.Writer, http.StatusAccepted, j)
}

func snapshotJobs(tx *sql.Tx) ([]agentJob, error) {
	return readJobs(tx, `SELECT `+jobColumns+` FROM (
		SELECT DISTINCT ON(project_id) `+jobColumns+` FROM agent_jobs
		ORDER BY project_id,started DESC,id DESC
	) latest WHERE status <> 'succeeded' ORDER BY started DESC,id DESC`)
}

func readJobs(tx *sql.Tx, query string) ([]agentJob, error) {
	rows, err := tx.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	jobs := []agentJob{}
	for rows.Next() {
		j, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		jobs = append(jobs, j)
	}
	return jobs, rows.Err()
}

func (s *service) jobStatus(c *gin.Context) {
	id := c.Param("id")
	var job agentJob
	var result *Project
	err := s.db.transaction(c.Request.Context(), true, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		var err error
		job, err = scanJob(tx.QueryRow("SELECT "+jobColumns+" FROM agent_jobs WHERE id=$1", id))
		if errors.Is(err, sql.ErrNoRows) {
			return &apiError{404, "未找到生成任务。"}
		}
		if err == nil && job.Status == "succeeded" && job.Reply == "" {
			var p Project
			p, err = s.db.projectWithPreview(tx, job.ProjectID)
			result = &p
		}
		return err
	})
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	jsonReply(c.Writer, http.StatusOK, gin.H{"job": job, "project": result})
}

func (s *service) cancelJob(c *gin.Context) {
	var j agentJob
	err := s.db.transaction(c.Request.Context(), false, func(tx *sql.Tx) error {
		row := tx.QueryRow(`UPDATE agent_jobs SET status=CASE status WHEN 'queued' THEN 'cancelled' ELSE 'cancelling' END,
			revision=revision+1 WHERE id=$1 AND status IN ('queued','running') RETURNING `+jobColumns, c.Param("id"))
		var err error
		j, err = scanJob(row)
		if errors.Is(err, sql.ErrNoRows) {
			j, err = scanJob(tx.QueryRow(`SELECT `+jobColumns+` FROM agent_jobs WHERE id=$1`, c.Param("id")))
		}
		if errors.Is(err, sql.ErrNoRows) {
			return &apiError{404, "未找到生成任务。"}
		}
		return err
	})
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	if j.Status == "cancelling" {
		s.jobMu.Lock()
		cancel := s.jobCancels[j.ID]
		s.jobMu.Unlock()
		if cancel != nil {
			cancel()
		}
	}
	jsonReply(c.Writer, http.StatusOK, j)
}

func (s *service) recoverJobs(ctx context.Context) error {
	_, err := s.db.ExecContext(ctx, `UPDATE agent_jobs SET
		status=CASE status WHEN 'cancelling' THEN 'cancelled' ELSE 'failed' END,
		message=CASE status WHEN 'cancelling' THEN '' ELSE '后端已重启，本次生成已中断，可重新提交。' END,
		revision=revision+1 WHERE status IN ('running','cancelling')`)
	return err
}

func (s *service) startJobWorkers(ctx context.Context) *sync.WaitGroup {
	workers := &sync.WaitGroup{}
	for range 2 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for ctx.Err() == nil {
				j, err := scanJob(s.db.QueryRowContext(ctx, `UPDATE agent_jobs SET status='running',revision=revision+1
					WHERE id=(SELECT id FROM agent_jobs WHERE status='queued' ORDER BY started,id LIMIT 1 FOR UPDATE SKIP LOCKED)
					RETURNING `+jobColumns))
				if err == nil {
					s.runJob(ctx, j)
					continue
				}
				if !errors.Is(err, sql.ErrNoRows) && ctx.Err() == nil {
					log.Print("Agent 任务队列暂不可用")
				}
				select {
				case <-ctx.Done():
				case <-time.After(350 * time.Millisecond):
				}
			}
		}()
	}
	return workers
}

func (s *service) runJob(parent context.Context, j agentJob) {
	ctx, cancel := context.WithCancel(parent)
	s.jobMu.Lock()
	if s.jobCancels == nil {
		s.jobCancels = make(map[string]context.CancelFunc)
	}
	s.jobCancels[j.ID] = cancel
	s.jobMu.Unlock()
	defer func() {
		cancel()
		s.jobMu.Lock()
		delete(s.jobCancels, j.ID)
		s.jobMu.Unlock()
	}()

	q := Request{Action: "generate", JobID: j.ID, ID: j.ProjectID, Rev: j.BaseRev, Text: j.Text, Conversation: j.Conversation}
	if j.Draft {
		q.ID, q.Session = "", j.ProjectID
	}
	var status string
	err := s.db.QueryRowContext(ctx, "SELECT status FROM agent_jobs WHERE id=$1", j.ID).Scan(&status)
	if err == nil && status == "running" {
		_, err = s.execute(ctx, q, func(event activity) {
			j.Steps = recordActivity(j.Steps, event)
			_, saveErr := s.db.ExecContext(ctx, `UPDATE agent_jobs SET activity=$2,revision=revision+1
				WHERE id=$1 AND status='running'`, j.ID, encode(j.Steps))
			if saveErr != nil && ctx.Err() == nil {
				log.Print("Agent 任务进度暂未保存")
			}
		})
		if err == nil {
			return
		}
	}
	_, message := failure(err)
	if parent.Err() != nil {
		message = "后端已停止，本次生成已中断，可重新提交。"
	}
	for i := range j.Steps {
		if j.Steps[i].Status == "running" {
			j.Steps[i].Status = "stopped"
		}
	}
	final, done := context.WithTimeout(context.Background(), 4*time.Second)
	defer done()
	if _, err := s.db.ExecContext(final, `UPDATE agent_jobs SET
		status=CASE status WHEN 'cancelling' THEN 'cancelled' ELSE 'failed' END,
		message=CASE status WHEN 'cancelling' THEN '' ELSE $2 END,
		activity=$3,revision=revision+1 WHERE id=$1 AND status IN ('running','cancelling')`, j.ID, message, encode(j.Steps)); err != nil {
		log.Print("Agent 任务结果暂未保存")
	}
}

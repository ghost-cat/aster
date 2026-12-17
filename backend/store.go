package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

type apiError struct {
	status int
	msg    string
}

func (e *apiError) Error() string { return e.msg }
func invalid(msg string) error    { return &apiError{400, msg} }

var conflict = &apiError{409, "另一窗口已保存更新。请刷新后再试，以免覆盖已有数据。"}
var missing = &apiError{404, "项目已不存在，请刷新项目列表。"}
var imagePrefix = regexp.MustCompile(`^data:image/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$`)
var modelName = regexp.MustCompile(`^[a-zA-Z0-9._:/@+-]{1,128}$`)

type Version struct {
	ID                      string          `json:"id"`
	Text                    string          `json:"text"`
	Summary                 string          `json:"summary"`
	Spec                    json.RawMessage `json:"spec"`
	HTML                    string          `json:"html,omitempty"`
	Restored                bool            `json:"restored,omitempty"`
	Created                 int64           `json:"created,omitempty"`
	Activity                []activity      `json:"activity,omitempty"`
	sourceProject, sourceID string
	sourceFiles             map[string]string
}

func (v Version) multiFile() bool {
	var spec struct{ Files bool }
	return json.Unmarshal(v.Spec, &spec) == nil && spec.Files
}

type Project struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Updated  int64             `json:"updated"`
	Rev      int               `json:"rev"`
	Cover    string            `json:"cover,omitempty"`
	Versions []Version         `json:"versions"`
	Data     map[string]string `json:"data"`
	StateRev int               `json:"stateRev"`
}
type Request struct {
	Action       string            `json:"action"`
	JobID        string            `json:"jobId"`
	ID           string            `json:"id"`
	Rev          int               `json:"rev"`
	Session      string            `json:"session"`
	Text         string            `json:"text"`
	Name         string            `json:"name"`
	HTML         string            `json:"html"`
	Cover        string            `json:"cover"`
	Version      string            `json:"version"`
	Model        string            `json:"model"`
	Protocol     string            `json:"protocol"`
	Provider     string            `json:"provider"`
	BaseURL      string            `json:"baseUrl"`
	APIKey       string            `json:"apiKey"`
	ClearKey     bool              `json:"clearKey"`
	Conversation bool              `json:"conversation"`
	Data         map[string]string `json:"data"`
}

func newID() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf[:])
}
func encode(x any) string {
	b, err := json.Marshal(x)
	if err != nil {
		panic(err)
	}
	return string(b)
}
func validCover(s string) bool { return s == "" || (len(s) <= 5<<20 && imagePrefix.MatchString(s)) }
func validName(n string) bool  { return strings.TrimSpace(n) != "" && utf8.RuneCountInString(n) <= 120 }
func normalizeOptions(model, protocol string) error {
	if model != "" && !modelName.MatchString(model) {
		return invalid("请检查模型名称。")
	}
	if protocol != "" && protocol != "auto" && protocol != "responses" && protocol != "chat" {
		return invalid("未知的接口协议。")
	}
	return nil
}

type queryer interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func readSettings(ctx context.Context, d queryer) (map[string]string, error) {
	rows, err := d.QueryContext(ctx, "SELECT name,setting_value FROM settings")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	opts := map[string]string{"model": "", "protocol": "auto", "draft": ""}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		opts[k] = v
	}
	return opts, rows.Err()
}
func setting(tx *sql.Tx, name, value string) error {
	_, err := tx.Exec("INSERT INTO settings(name,setting_value) VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET setting_value=EXCLUDED.setting_value", name, value)
	return err
}

func project(tx *sql.Tx, id string, lock bool) (Project, error) {
	var p Project
	query := `SELECT p.id,p.name,p.updated,p.rev,p.cover,v.data,v.rev FROM projects p JOIN preview_data v ON v.project_id=p.id WHERE p.id=$1`
	if lock {
		query += " FOR UPDATE"
	}
	var data []byte
	err := tx.QueryRow(query, id).Scan(&p.ID, &p.Name, &p.Updated, &p.Rev, &p.Cover, &data, &p.StateRev)
	if errors.Is(err, sql.ErrNoRows) {
		return p, missing
	}
	if err != nil {
		return p, err
	}
	if err = json.Unmarshal(data, &p.Data); err != nil {
		return p, err
	}
	rows, err := tx.Query("SELECT id,prompt,reply,spec,restored,created,activity FROM versions WHERE project_id=$1 ORDER BY seq", id)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	for rows.Next() {
		var v Version
		var spec, log []byte
		if err := rows.Scan(&v.ID, &v.Text, &v.Summary, &spec, &v.Restored, &v.Created, &log); err != nil {
			return p, err
		}
		if err := json.Unmarshal(log, &v.Activity); err != nil {
			return p, err
		}
		v.Spec = spec
		p.Versions = append(p.Versions, v)
	}
	if err := rows.Err(); err != nil {
		return p, err
	}
	if len(p.Versions) == 0 {
		return p, errors.New("missing project version")
	}
	return p, nil
}

func (db *database) snapshot(ctx context.Context) (map[string]any, error) {
	var result map[string]any
	err := db.transaction(ctx, true, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		rows, err := tx.Query("SELECT id FROM projects ORDER BY updated DESC,id")
		if err != nil {
			return err
		}
		defer rows.Close()
		var ids []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				return err
			}
			ids = append(ids, id)
		}
		if err = rows.Err(); err != nil {
			return err
		}
		items := make([]Project, 0, len(ids))
		for _, id := range ids {
			p, err := db.projectWithPreview(tx, id)
			if err != nil {
				return err
			}
			items = append(items, p)
		}
		opts, err := readSettings(ctx, tx)
		if err != nil {
			return err
		}
		jobs, err := snapshotJobs(tx)
		if err != nil {
			return err
		}
		chats, err := readJobs(tx, "SELECT "+jobColumns+" FROM agent_jobs WHERE status='succeeded' AND reply<>'' ORDER BY started,id")
		result = map[string]any{"items": items, "settings": db.publicSettings(opts), "jobs": jobs, "chats": chats}
		return err
	})
	return result, err
}

func execSQL(tx *sql.Tx, stmt string, args ...any) error {
	_, err := tx.Exec(stmt, args...)
	return err
}

func (d *database) projectWithPreview(tx *sql.Tx, id string) (Project, error) {
	current, err := project(tx, id, false)
	if err != nil {
		return current, err
	}
	err = d.loadPreviewSource(&current)
	return current, err
}

func (d *database) loadPreviewSource(p *Project) error {
	latest := &p.Versions[len(p.Versions)-1]
	var err error
	if latest.multiFile() {
		latest.HTML, err = d.sources.preview(p.ID, latest.ID)
	} else {
		latest.HTML, err = d.sources.read(p.ID, latest.ID)
	}
	return err
}

func (d *database) appendVersion(tx *sql.Tx, id string, v Version) error {
	if v.Created == 0 {
		v.Created = time.Now().UnixMilli()
	}
	if v.Activity == nil {
		v.Activity = []activity{}
	}
	spec, legacyHTML, err := splitLegacySpec(v.Spec)
	if err != nil {
		return err
	}
	if v.HTML == "" {
		v.HTML = legacyHTML
	}
	versionID := newID()
	switch {
	case v.sourceFiles != nil:
		if err := d.sources.writeFiles(id, versionID, v.sourceFiles); err != nil {
			return err
		}
	case v.sourceID != "" && v.sourceProject == id:
		versionID = v.sourceID
		if _, err := d.sources.preview(id, versionID); err != nil {
			return err
		}
	case v.sourceID != "":
		destination, err := d.sources.directory(id, versionID)
		if err != nil {
			return err
		}
		if err := d.sources.visit(v.sourceProject, v.sourceID, func(path string, content []byte) error {
			return writeSourceFile(filepath.Join(destination, filepath.FromSlash(path)), string(content))
		}); err != nil {
			return err
		}
	default:
		if v.multiFile() {
			// A standalone document has no associated source directory.
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(spec, &fields); err != nil {
				return err
			}
			for field := range fields {
				if strings.EqualFold(field, "files") {
					delete(fields, field)
				}
			}
			spec = json.RawMessage(encode(fields))
		}
		if err := d.sources.write(id, versionID, v.HTML); err != nil {
			return err
		}
	}
	return execSQL(tx, `INSERT INTO versions(project_id,id,prompt,reply,spec,restored,created,activity) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, id, versionID, v.Text, v.Summary, string(spec), v.Restored, v.Created, encode(v.Activity))
}
func (d *database) insert(tx *sql.Tx, p Project, id string) (string, error) {
	if id == "" {
		id = newID()
	}
	if !validName(p.Name) || len(p.Versions) == 0 || !validCover(p.Cover) {
		return "", invalid("项目名称、内容或配图无效。")
	}
	if p.Data == nil {
		p.Data = map[string]string{}
	}
	// The old HTML may refer to its original storage key. The project row isolates the copy.
	if p.Updated <= 0 {
		p.Updated = time.Now().UnixMilli()
	}
	if err := execSQL(tx, "INSERT INTO projects(id,name,updated,cover) VALUES($1,$2,$3,$4)", id, p.Name, p.Updated, p.Cover); err != nil {
		return "", err
	}
	if err := execSQL(tx, "INSERT INTO preview_data(project_id,data) VALUES($1,$2)", id, encode(p.Data)); err != nil {
		return "", err
	}
	for _, v := range p.Versions {
		if !json.Valid(v.Spec) || !strings.HasPrefix(string(v.Spec), "{") {
			return "", invalid("版本内容无效。")
		}
		if err := d.appendVersion(tx, id, v); err != nil {
			return "", err
		}
	}
	return id, nil
}
func (db *database) load(ctx context.Context, id string, rev int) (Project, error) {
	var p Project
	err := db.transaction(ctx, true, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		var err error
		p, err = project(tx, id, false)
		if err != nil {
			return err
		}
		if rev != p.Rev {
			return conflict
		}
		return nil
	})
	return p, err
}

// Generation happens outside the transaction. Only a complete result can add a version.
func (d *database) generated(ctx context.Context, req Request, v Version, title string) error {
	return d.transaction(ctx, false, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		var status string
		if err := tx.QueryRow("SELECT status FROM agent_jobs WHERE id=$1 FOR UPDATE", req.JobID).Scan(&status); err != nil {
			return err
		}
		if status != "running" {
			return &apiError{409, "本次生成已取消。"}
		}
		id := req.ID
		var err error
		if id == "" {
			id, err = d.insert(tx, Project{Name: title, Versions: []Version{v}}, req.Session)
			if err != nil {
				return err
			}
			if err = execSQL(tx, "DELETE FROM settings WHERE name='draft' AND setting_value=$1", req.Text); err != nil {
				return err
			}
		} else {
			p, err := project(tx, id, true)
			if err != nil {
				return err
			}
			if req.Rev != p.Rev {
				return conflict
			}
			if err = d.appendVersion(tx, id, v); err != nil {
				return err
			}
			if err = execSQL(tx, "UPDATE projects SET rev=rev+1,updated=$1 WHERE id=$2", time.Now().UnixMilli(), id); err != nil {
				return err
			}
		}
		return execSQL(tx, "UPDATE agent_jobs SET status='succeeded',activity=$2,revision=revision+1 WHERE id=$1", req.JobID, encode(v.Activity))
	})
}

func (d *database) finishChat(ctx context.Context, req Request, reply string, steps []activity) error {
	return d.transaction(ctx, false, func(tx *sql.Tx) error {
		var draft bool
		err := tx.QueryRow(`UPDATE agent_jobs SET status='succeeded',reply=$2,activity=$3,revision=revision+1
			WHERE id=$1 AND status='running' RETURNING draft`, req.JobID, reply, encode(steps)).Scan(&draft)
		if errors.Is(err, sql.ErrNoRows) {
			return &apiError{409, "本次对话已停止。"}
		}
		if err != nil || !draft {
			return err
		}
		return execSQL(tx, "DELETE FROM settings WHERE name='draft' AND setting_value=$1", req.Text)
	})
}
func templateProject(name, html string) (Project, error) {
	name = strings.TrimSpace(name)
	if !validName(name) || len(html) > 1200000 || !validHTML.MatchString(html) {
		return Project{}, invalid("模板名称或页面无效。")
	}
	files, err := splitSourceDocument(html)
	if err != nil {
		return Project{}, invalid("模板源码无法拆分。")
	}
	spec := json.RawMessage(encode(map[string]any{
		"kind": "custom", "title": name, "source": "template", "files": true,
	}))
	return Project{Name: name, Versions: []Version{{Spec: spec, sourceFiles: files}}}, nil
}

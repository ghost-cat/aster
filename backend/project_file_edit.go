package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type fileEdit struct {
	Rev     int     `json:"rev"`
	Version string  `json:"version"`
	Path    string  `json:"path"`
	Content *string `json:"content"`
}

const maxEditedSourceBytes = 1_200_000

func (s *service) saveProjectFile(c *gin.Context) {
	var edit fileEdit
	projectID := c.Param("id")
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 8<<20))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&edit) != nil || decoder.Decode(&struct{}{}) != io.EOF || !validSession.MatchString(projectID) ||
		!validSession.MatchString(edit.Version) || edit.Rev < 1 || !validSourcePath(edit.Path) || edit.Content == nil {
		writeError(c.Writer, invalid("文件保存请求无效。"))
		return
	}
	if len(*edit.Content) > maxEditedSourceBytes {
		writeError(c.Writer, invalid("文件内容超过 1.2 MB。"))
		return
	}
	updated, err := s.db.editProjectFile(c.Request.Context(), projectID, edit)
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	c.JSON(http.StatusOK, updated)
}

func (d *database) editProjectFile(ctx context.Context, projectID string, edit fileEdit) (Project, error) {
	var updated Project
	err := d.transaction(ctx, false, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		if err := projectJobLock(tx, projectID); err != nil {
			return err
		}
		current, err := project(tx, projectID, true)
		if err != nil {
			return err
		}
		latest := current.Versions[len(current.Versions)-1]
		if current.Rev != edit.Rev || latest.ID != edit.Version {
			return conflict
		}
		var busy bool
		if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM agent_jobs
			WHERE project_id=$1 AND status IN ('queued','running','cancelling'))`, projectID).Scan(&busy); err != nil {
			return err
		}
		if busy {
			return &apiError{409, "请等待 AI 任务结束后再保存代码。"}
		}
		version, changed, err := d.sources.manualVersion(current, latest, edit)
		if err != nil {
			return err
		}
		if changed {
			if err := d.appendVersion(tx, projectID, version); err != nil {
				return err
			}
			if err := execSQL(tx, `UPDATE projects SET rev=rev+1,updated=$2 WHERE id=$1`, projectID, time.Now().UnixMilli()); err != nil {
				return err
			}
		}
		updated, err = d.projectWithPreview(tx, projectID)
		return err
	})
	return updated, err
}

func (s siteSources) manualVersion(project Project, latest Version, edit fileEdit) (Version, bool, error) {
	files := map[string]string{}
	var err error
	if latest.multiFile() {
		err = s.visit(project.ID, latest.ID, func(path string, content []byte) error {
			files[path] = string(content)
			return nil
		})
	} else {
		files, err = s.projectStandalone(project.ID, latest.ID)
	}
	if err != nil {
		return Version{}, false, err
	}
	old, exists := files[edit.Path]
	if !exists {
		return Version{}, false, &apiError{404, "当前版本中没有这个文件。"}
	}
	if old == *edit.Content {
		return Version{}, false, nil
	}
	files[edit.Path] = *edit.Content
	size := 0
	for _, text := range files {
		size += len(text)
	}
	if size > maxEditedSourceBytes {
		return Version{}, false, invalid("项目源码总大小超过 1.2 MB。")
	}
	if strings.TrimSpace(files["index.html"]) == "" {
		return Version{}, false, invalid("index.html 不能为空。")
	}
	if _, err := renderSourcePreview(files["index.html"], func(path string) ([]byte, error) {
		if content, ok := files[path]; ok {
			return []byte(content), nil
		}
		return nil, errors.New("项目引用了不存在的文件：" + path)
	}); err != nil {
		return Version{}, false, invalid(err.Error())
	}
	spec := json.RawMessage(encode(map[string]any{
		"kind": "custom", "title": project.Name, "source": "manual", "files": true,
	}))
	return Version{Summary: edit.Path, Spec: spec, sourceFiles: files}, true, nil
}

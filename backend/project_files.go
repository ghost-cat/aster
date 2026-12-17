package main

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"errors"
	"io"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type sourceVersion struct {
	project, id string
	separated   bool
}

func (s *service) currentFiles(c *gin.Context) (sourceVersion, bool) {
	project, requested := c.Param("id"), c.Query("version")
	if !validSession.MatchString(project) || (requested != "" && !validSession.MatchString(requested)) {
		writeError(c.Writer, invalid("项目或文件编号无效。"))
		return sourceVersion{}, false
	}
	version := sourceVersion{project: project}
	err := s.db.QueryRowContext(c.Request.Context(), `SELECT id, COALESCE(spec->'files' = 'true'::jsonb, false)
		FROM versions WHERE project_id=$1 ORDER BY seq DESC LIMIT 1`, project).Scan(&version.id, &version.separated)
	if errors.Is(err, sql.ErrNoRows) {
		err = missing
	}
	if err == nil && requested != "" && requested != version.id {
		err = conflict
	}
	if err != nil {
		writeError(c.Writer, err)
		return sourceVersion{}, false
	}
	return version, true
}

func (s *service) projectFiles(c *gin.Context) {
	version, ok := s.currentFiles(c)
	if !ok {
		return
	}
	suffix := "/files"
	var path string
	if c.FullPath() == "/api/projects/:id/file" {
		path = c.Query("path")
		if !validSourcePath(path) {
			writeError(c.Writer, invalid("无效的文件路径。"))
			return
		}
		suffix = "/file?" + url.Values{"path": {path}}.Encode()
	}
	if !version.separated {
		files, err := s.db.sources.projectStandalone(version.project, version.id)
		if err != nil {
			writeError(c.Writer, err)
			return
		}
		if path == "" {
			c.JSON(http.StatusOK, gin.H{"entry": "index.html", "tree": standaloneFileTree(files)})
			return
		}
		if content, found := files[path]; found {
			c.JSON(http.StatusOK, gin.H{"path": path, "content": content})
		} else {
			writeError(c.Writer, &apiError{404, "项目文件不存在。"})
		}
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()
	agentPath := "/v1/projects/" + version.project + "/versions/" + version.id + suffix
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.agent.base+agentPath, nil)
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	req.Header.Set("Authorization", "Bearer "+s.agent.token)
	response, err := s.agent.http.Do(req)
	if err != nil {
		writeError(c.Writer, &apiError{503, "无法连接 Agent 文件服务。"})
		return
	}
	defer response.Body.Close()
	media, _, _ := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if media != "application/json" || (response.StatusCode != 200 && response.StatusCode != 400 && response.StatusCode != 404) {
		writeError(c.Writer, &apiError{502, "Agent 文件服务返回异常。"})
		return
	}
	const maxResponse = 8 << 20
	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponse+1))
	if err != nil || len(body) > maxResponse {
		writeError(c.Writer, &apiError{502, "Agent 文件响应无效或过大。"})
		return
	}
	c.Data(response.StatusCode, "application/json; charset=utf-8", body)
}

type sourceFileNode struct {
	Name     string            `json:"name"`
	Path     string            `json:"path"`
	Type     string            `json:"type"`
	Children []*sourceFileNode `json:"children,omitempty"`
}

func standaloneFileTree(files map[string]string) []*sourceFileNode {
	var tree []*sourceFileNode
	dirs := map[string]*sourceFileNode{}
	for _, path := range slices.Sorted(maps.Keys(files)) {
		dir, name, nested := strings.Cut(path, "/")
		if !nested {
			tree = append(tree, &sourceFileNode{Name: path, Path: path, Type: "file"})
			continue
		}
		if dirs[dir] == nil {
			dirs[dir] = &sourceFileNode{Name: dir, Path: dir, Type: "directory"}
			tree = append(tree, dirs[dir])
		}
		dirs[dir].Children = append(dirs[dir].Children, &sourceFileNode{Name: name, Path: path, Type: "file"})
	}
	return tree
}

func (s *service) projectArchive(c *gin.Context) {
	version, ok := s.currentFiles(c)
	if !ok {
		return
	}
	var data bytes.Buffer
	archive := zip.NewWriter(&data)
	add := func(path string, content []byte) error {
		file, err := archive.Create(path)
		if err != nil {
			return err
		}
		_, err = file.Write(content)
		return err
	}
	var err error
	if version.separated {
		err = s.db.sources.visit(version.project, version.id, add)
	} else {
		var files map[string]string
		files, err = s.db.sources.projectStandalone(version.project, version.id)
		if err == nil {
			for _, path := range slices.Sorted(maps.Keys(files)) {
				if err = add(path, []byte(files[path])); err != nil {
					break
				}
			}
		}
	}
	if closeErr := archive.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		writeError(c.Writer, err)
		return
	}
	c.Header("Content-Disposition", "attachment; filename=aster-site.zip")
	c.Data(http.StatusOK, "application/zip", data.Bytes())
}

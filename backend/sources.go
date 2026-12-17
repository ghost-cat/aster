package main

import (
	"archive/tar"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

// Conversation IDs and project IDs are the same for generated sites.
type siteSources string

var sourceSegment = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$`)

func validSourcePath(name string) bool {
	parts := strings.Split(name, "/")
	if len(parts) > 8 || (name != "index.html" && filepath.Ext(name) != ".css" && filepath.Ext(name) != ".js") {
		return false
	}
	for _, part := range parts {
		if !sourceSegment.MatchString(part) {
			return false
		}
	}
	return true
}

func (s siteSources) directory(thread, version string) (string, error) {
	if !validSession.MatchString(thread) || !validSession.MatchString(version) {
		return "", errors.New("无效的网页文件编号")
	}
	return filepath.Join(string(s), thread, version), nil
}

func (s siteSources) path(thread, version string) (string, error) {
	dir, err := s.directory(thread, version)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "index.html"), nil
}

func (s siteSources) importArchive(input io.Reader) error {
	archive := tar.NewReader(input)
	for {
		file, err := archive.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		name := strings.TrimPrefix(file.Name, "./")
		if file.Typeflag == tar.TypeDir || name == ".keep" && file.Typeflag == tar.TypeReg {
			continue
		}
		parts := strings.SplitN(name, "/", 3)
		if file.Typeflag != tar.TypeReg || len(parts) != 3 || !validSourcePath(parts[2]) || file.Size < 0 || file.Size > 48<<20 || (parts[2] == "index.html" && file.Size == 0) {
			return invalid("网页备份中包含无效文件。")
		}
		dir, err := s.directory(parts[0], parts[1])
		if err != nil {
			return err
		}
		html, err := io.ReadAll(archive)
		if err != nil {
			return err
		}
		if err := writeSourceFile(filepath.Join(dir, filepath.FromSlash(parts[2])), string(html)); err != nil {
			return err
		}
	}
}

func (s siteSources) read(thread, version string) (string, error) {
	path, err := s.path(thread, version)
	if err != nil {
		return "", err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return "", fmt.Errorf("读取会话 %s 版本 %s 的网页文件: %w", thread, version, err)
	}
	return string(data), nil
}

func (s siteSources) write(thread, version, html string) error {
	path, err := s.path(thread, version)
	if err != nil {
		return err
	}
	if html == "" {
		return errors.New("缺少网页源码")
	}
	return writeSourceFile(path, html)
}

func writeSourceFile(path, content string) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, "site-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	if _, err = file.WriteString(content); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	// A source referenced by a committed DB row must never change in place.
	err = os.Link(file.Name(), path)
	if errors.Is(err, os.ErrExist) {
		if current, readErr := os.ReadFile(path); readErr == nil && string(current) == content {
			return nil
		}
	}
	return err
}

func (s siteSources) remove(thread, version string) error {
	dir, err := s.directory(thread, version)
	if err != nil {
		return err
	}
	if err := os.RemoveAll(dir); err != nil {
		return err
	}
	_ = os.Remove(filepath.Dir(dir))
	return nil
}

func (s siteSources) visit(thread, version string, visit func(string, []byte) error) error {
	dir, err := s.directory(thread, version)
	if err != nil {
		return err
	}
	return filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		name, err := filepath.Rel(dir, path)
		if err != nil || !validSourcePath(filepath.ToSlash(name)) || !entry.Type().IsRegular() {
			return errors.New("项目文件路径无效")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return visit(filepath.ToSlash(name), data)
	})
}

func (s siteSources) preview(thread, version string) (string, error) {
	dir, err := s.directory(thread, version)
	if err != nil {
		return "", err
	}
	index, err := s.read(thread, version)
	if err != nil {
		return "", err
	}
	return renderSourcePreview(index, func(path string) ([]byte, error) {
		return os.ReadFile(filepath.Join(dir, filepath.FromSlash(path)))
	})
}

func renderSourcePreview(index string, readFile func(string) ([]byte, error)) (string, error) {
	doc, err := html.Parse(strings.NewReader(index))
	if err != nil {
		return "", err
	}
	var inline func(*html.Node) error
	inline = func(node *html.Node) error {
		if node.Type == html.ElementNode {
			values := map[string]string{}
			for _, attr := range node.Attr {
				values[attr.Key] = attr.Val
			}
			name, tag, extension := "", "", ""
			switch {
			case node.Data == "link" && values["rel"] == "stylesheet":
				name, tag, extension = values["href"], "style", ".css"
			case node.Data == "script" && values["src"] != "":
				name, tag, extension = values["src"], "script", ".js"
			}
			if name != "" {
				if !validSourcePath(name) || filepath.Ext(name) != extension {
					return errors.New("项目引用了无效的资源")
				}
				body, err := readFile(name)
				if err != nil {
					return err
				}
				if strings.Contains(strings.ToLower(string(body)), "</"+tag) {
					return errors.New("资源中包含不支持的 HTML 结束标签")
				}
				for node.FirstChild != nil {
					node.RemoveChild(node.FirstChild)
				}
				attrs := node.Attr[:0]
				for _, attr := range node.Attr {
					if (tag == "style" && (attr.Key == "rel" || attr.Key == "href")) || (tag == "script" && attr.Key == "src") {
						continue
					}
					attrs = append(attrs, attr)
				}
				node.Data, node.DataAtom, node.Attr = tag, 0, attrs
				node.AppendChild(&html.Node{Type: html.TextNode, Data: string(body)})
				return nil
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			if err := inline(child); err != nil {
				return err
			}
		}
		return nil
	}
	if err := inline(doc); err != nil {
		return "", err
	}
	var output strings.Builder
	err = html.Render(&output, doc)
	return output.String(), err
}

func splitLegacySpec(spec json.RawMessage) (json.RawMessage, string, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(spec, &fields); err != nil || fields == nil {
		return nil, "", invalid("版本内容无效。")
	}
	var html string
	if raw, ok := fields["raw"]; ok {
		if err := json.Unmarshal(raw, &html); err != nil {
			return nil, "", invalid("备份中的网页无效。")
		}
		delete(fields, "raw")
	}
	return json.RawMessage(encode(fields)), html, nil
}

// Hold a shared lock while changing the file set. The backup command takes the exclusive lock.
func sourceWriteLock(tx *sql.Tx) error {
	return execSQL(tx, "SELECT pg_advisory_xact_lock_shared(1723356260)")
}

func (s siteSources) migrate(tx *sql.Tx) error {
	rows, err := tx.Query("SELECT project_id,id,spec->>'raw' FROM versions WHERE spec ? 'raw'")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var thread, version, html string
		if err := rows.Scan(&thread, &version, &html); err != nil {
			return err
		}
		if err := s.write(thread, version, html); err != nil {
			return err
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	return execSQL(tx, "UPDATE versions SET spec = spec - 'raw' WHERE spec ? 'raw'")
}

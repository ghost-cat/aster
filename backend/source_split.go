package main

import (
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/net/html"
)

// A standalone document is kept intact for preview and can be projected as a source tree.
func splitSourceDocument(source string) (map[string]string, error) {
	doc, err := html.Parse(strings.NewReader(source))
	if err != nil {
		return nil, err
	}
	files := map[string]string{}
	styles, scripts := 0, 0
	var head *html.Node
	var split func(*html.Node)
	split = func(node *html.Node) {
		if node.Type == html.ElementNode && node.Namespace == "" {
			switch node.Data {
			case "head":
				head = node
			case "style":
				styles++
				path := "styles/main.css"
				if styles > 1 {
					path = fmt.Sprintf("styles/style-%d.css", styles)
				}
				files[path] = takeSourceText(node)
				node.Data, node.DataAtom = "link", 0
				node.Attr = append([]html.Attribute{{Key: "rel", Val: "stylesheet"}, {Key: "href", Val: path}}, node.Attr...)
			case "script":
				_, hasSource := sourceAttribute(node, "src")
				scriptType, _ := sourceAttribute(node, "type")
				if !hasSource && isWebScript(scriptType) {
					scripts++
					path := "scripts/main.js"
					if scripts > 1 {
						path = fmt.Sprintf("scripts/script-%d.js", scripts)
					}
					files[path] = takeSourceText(node)
					node.Attr = append([]html.Attribute{{Key: "src", Val: path}}, node.Attr...)
				}
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			split(child)
		}
	}
	split(doc)
	if styles == 0 && head != nil {
		files["styles/main.css"] = ""
		head.AppendChild(&html.Node{Type: html.ElementNode, Data: "link", Attr: []html.Attribute{
			{Key: "rel", Val: "stylesheet"}, {Key: "href", Val: "styles/main.css"},
		}})
	}
	var index strings.Builder
	if err := html.Render(&index, doc); err != nil {
		return nil, err
	}
	files["index.html"] = index.String()
	return files, nil
}

func sourceAttribute(node *html.Node, name string) (string, bool) {
	for _, attr := range node.Attr {
		if attr.Key == name {
			return attr.Val, true
		}
	}
	return "", false
}

func isWebScript(scriptType string) bool {
	switch strings.ToLower(strings.TrimSpace(scriptType)) {
	case "", "text/javascript", "application/javascript", "text/ecmascript", "application/ecmascript", "module":
		return true
	default:
		return false
	}
}

func takeSourceText(node *html.Node) string {
	var content strings.Builder
	for node.FirstChild != nil {
		child := node.FirstChild
		content.WriteString(child.Data)
		node.RemoveChild(child)
	}
	return content.String()
}

func (s siteSources) projectStandalone(thread, version string) (map[string]string, error) {
	source, err := s.read(thread, version)
	if err != nil {
		return nil, err
	}
	return splitSourceDocument(source)
}

func (s siteSources) writeFiles(thread, version string, files map[string]string) error {
	dir, err := s.directory(thread, version)
	if err != nil {
		return err
	}
	parent := filepath.Dir(dir)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	staging, err := os.MkdirTemp(parent, ".source-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(staging)
	for _, path := range slices.Sorted(maps.Keys(files)) {
		if !validSourcePath(path) {
			return invalid("无效的文件路径。")
		}
		if err := writeSourceFile(filepath.Join(staging, filepath.FromSlash(path)), files[path]); err != nil {
			return err
		}
	}
	return os.Rename(staging, dir)
}

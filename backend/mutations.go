package main

import (
	"context"
	"database/sql"
	"log"
	"time"
	"unicode/utf8"
)

func (d *database) mutate(ctx context.Context, route string, request Request) (any, error) {
	if route == "/api/projects" {
		return d.mutateProject(ctx, request)
	}
	if route == "/api/settings" && request.Provider == "" && (request.APIKey != "" || request.BaseURL != "" || request.ClearKey) {
		return nil, invalid("请先选择 AI 接口提供方。")
	}

	var result any = map[string]bool{"ok": true}
	err := d.transaction(ctx, false, func(tx *sql.Tx) error {
		switch route {
		case "/api/settings":
			var err error
			result, err = d.saveProviderSettings(ctx, tx, request)
			return err
		case "/api/draft":
			if utf8.RuneCountInString(request.Text) > 6000 {
				return invalid("草稿太长。")
			}
			return setting(tx, "draft", request.Text)
		case "/api/preview":
			if err := savePreviewData(tx, request); err != nil {
				return err
			}
			result = map[string]int{"rev": request.Rev + 1}
			return nil
		default:
			return missing
		}
	})
	return result, err
}

func savePreviewData(tx *sql.Tx, request Request) error {
	if request.Data == nil {
		return invalid("预览数据为空或超过 5 MB。")
	}
	data := encode(request.Data)
	if len(data) > 5<<20 {
		return invalid("预览数据为空或超过 5 MB。")
	}
	saved, err := tx.Exec("UPDATE preview_data SET data=$1,rev=rev+1 WHERE project_id=$2 AND rev=$3", data, request.ID, request.Rev)
	if err != nil {
		return err
	}
	affected, err := saved.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		return conflict
	}
	return nil
}

func (d *database) mutateProject(ctx context.Context, request Request) (any, error) {
	var result any = map[string]bool{"ok": true}
	var removed Project
	err := d.transaction(ctx, false, func(tx *sql.Tx) error {
		switch request.Action {
		case "template", "duplicate", "remove":
			if err := sourceWriteLock(tx); err != nil {
				return err
			}
		}
		if request.Action == "template" {
			seed, err := templateProject(request.Name, request.HTML)
			if err != nil {
				return err
			}
			id, err := d.insert(tx, seed, "")
			if err != nil {
				return err
			}
			result, err = d.projectWithPreview(tx, id)
			return err
		}
		if request.Action == "remove" {
			if err := projectJobLock(tx, request.ID); err != nil {
				return err
			}
			if err := execSQL(tx, "DELETE FROM agent_jobs WHERE project_id=$1", request.ID); err != nil {
				return err
			}
		}

		current, err := project(tx, request.ID, true)
		if err != nil {
			return err
		}
		if current.Rev != request.Rev {
			return conflict
		}
		switch request.Action {
		case "remove":
			removed = current
			return execSQL(tx, "DELETE FROM projects WHERE id=$1", current.ID)
		case "duplicate":
			id, err := d.copyProject(tx, current)
			if err != nil {
				return err
			}
			result, err = d.projectWithPreview(tx, id)
			return err
		case "rename":
			if !validName(request.Name) {
				return invalid("名称无效。")
			}
			current.Name = request.Name
		case "cover":
			if !validCover(request.Cover) {
				return invalid("请使用小于 5 MB 的图片。")
			}
			current.Cover = request.Cover
		default:
			return invalid("未知项目操作。")
		}

		err = execSQL(tx, "UPDATE projects SET name=$1,cover=$2,rev=rev+1,updated=$3 WHERE id=$4",
			current.Name, current.Cover, time.Now().UnixMilli(), current.ID)
		if err != nil {
			return err
		}
		result, err = d.projectWithPreview(tx, current.ID)
		return err
	})
	if err == nil && removed.ID != "" {
		d.removeProjectSources(removed)
	}
	return result, err
}

func (d *database) copyProject(tx *sql.Tx, source Project) (string, error) {
	for i := range source.Versions {
		version := &source.Versions[i]
		version.sourceProject, version.sourceID = source.ID, version.ID
	}
	name := []rune(source.Name)
	source.Name = string(name[:min(115, len(name))]) + " 副本"
	source.Updated = time.Now().UnixMilli()
	return d.insert(tx, source, "")
}

// Remove filesystem artifacts only after the database deletion has committed.
func (d *database) removeProjectSources(removed Project) {
	err := d.transaction(context.Background(), false, func(tx *sql.Tx) error {
		if err := execSQL(tx, "SELECT pg_advisory_xact_lock(1723356260)"); err != nil {
			return err
		}
		for _, version := range removed.Versions {
			if err := d.sources.remove(removed.ID, version.ID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		log.Printf("清理已删除项目的网页文件失败: %v", err)
	}
}

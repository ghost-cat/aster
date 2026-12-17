package main

import (
	"context"
	"crypto/cipher"
	"database/sql"
	_ "embed"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"strings"
	"time"
)

//go:embed schema.sql
var schema string

type database struct {
	*sql.DB
	sources     siteSources
	credentials cipher.AEAD
}

func databasePassword() (string, error) {
	password := os.Getenv("PGPASSWORD")
	if file := os.Getenv("ASTER_DB_PASSWORD_FILE"); file != "" {
		raw, err := os.ReadFile(file)
		if err != nil {
			return "", errors.New("无法读取 PostgreSQL 密码文件")
		}
		password = strings.TrimRight(string(raw), "\r\n")
	}
	if password == "" {
		return "", errors.New("请设置 ASTER_DB_PASSWORD_FILE 或 PGPASSWORD")
	}
	return password, nil
}

func dbOptions() (string, error) {
	password, err := databasePassword()
	if err != nil {
		return "", err
	}
	opts := url.Values{"sslmode": {env("PGSSLMODE", "disable")}, "connect_timeout": {"4"},
		"application_name": {"aster"}, "options": {"-c search_path=aster -c statement_timeout=20000 -c lock_timeout=8000"}}
	// libpq treats '+' literally in a PostgreSQL URI. Percent-encode spaces
	// in startup options so both Go's driver and Python's psycopg parse them.
	query := strings.ReplaceAll(opts.Encode(), "+", "%20")
	dsn := url.URL{Scheme: "postgres", Host: net.JoinHostPort(env("PGHOST", "db"), env("PGPORT", "5432")),
		User: url.UserPassword(env("PGUSER", "aster_app"), password),
		Path: "/" + env("PGDATABASE", "aster"), RawQuery: query}
	return dsn.String(), nil
}

func openDB(ctx context.Context, dsn string) (*database, error) {
	pool, err := sql.Open("postgres", dsn)
	if err != nil {
		return nil, errors.New("PostgreSQL 驱动配置无效")
	}
	pool.SetConnMaxLifetime(5 * time.Minute)
	pool.SetMaxOpenConns(10)
	pool.SetMaxIdleConns(4)
	if err = pool.PingContext(ctx); err != nil {
		pool.Close()
		return nil, errors.New("PostgreSQL 连接失败，请检查 db 健康状态、数据库名与密码")
	}
	parsed, err := url.Parse(dsn)
	if err != nil || parsed.User == nil {
		pool.Close()
		return nil, errors.New("PostgreSQL 地址缺少工作区凭据")
	}
	password, _ := parsed.User.Password()
	db := &database{DB: pool, sources: siteSources(env("ASTER_SOURCE_DIR", "data/sources")), credentials: providerCipher(password)}
	if err := os.MkdirAll(string(db.sources), 0700); err != nil {
		pool.Close()
		return nil, fmt.Errorf("创建网页文件目录: %w", err)
	}
	err = db.transaction(ctx, false, func(tx *sql.Tx) error {
		if err := sourceWriteLock(tx); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(1723356256)"); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, schema); err != nil {
			return err
		}
		return db.sources.migrate(tx)
	})
	if err != nil {
		pool.Close()
		return nil, fmt.Errorf("PostgreSQL 建表失败: %w", err)
	}
	return db, nil
}

func (db *database) transaction(ctx context.Context, readOnly bool, f func(*sql.Tx) error) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Readers see one consistent version of projects and data. Writers lock the project
	// row before checking its revision, or compare the preview revision in one UPDATE.
	isolation := sql.LevelReadCommitted
	if readOnly {
		isolation = sql.LevelRepeatableRead
	}
	tx, err := db.BeginTx(ctx, &sql.TxOptions{Isolation: isolation, ReadOnly: readOnly})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := f(tx); err != nil {
		return err
	}
	return tx.Commit()
}

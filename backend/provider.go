package main

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"net/url"
	"strings"
)

const openAIBase = "https://api.openai.com/v1"
const deepSeekBase = "https://api.deepseek.com"

var badProviderURL = invalid("请输入 HTTPS API 基址，例如 https://api.openai.com/v1。本机网关可使用 62214 端口。")

func openAIURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return openAIBase, nil
	}
	u, err := url.Parse(strings.TrimRight(raw, "/"))
	if err != nil || len(raw) > 512 || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", badProviderURL
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "host.docker.internal") && u.Port() == "62214" && u.Path == "/v1" {
		return "http://host.docker.internal:62214/v1", nil
	}
	if u.Scheme != "https" {
		return "", badProviderURL
	}
	return u.String(), nil
}

func providerCipher(password string) cipher.AEAD {
	mac := hmac.New(sha256.New, []byte(password))
	mac.Write([]byte("aster-provider-settings-v1"))
	block, _ := aes.NewCipher(mac.Sum(nil))
	aead, _ := cipher.NewGCM(block)
	return aead
}

func (d *database) providerKey(settings map[string]string, provider string) string {
	if d.credentials == nil {
		return ""
	}
	sealed, err := base64.StdEncoding.DecodeString(settings[provider+"_key"])
	n := d.credentials.NonceSize()
	if err != nil || len(sealed) < n {
		return ""
	}
	plaintext, err := d.credentials.Open(nil, sealed[:n], sealed[n:], providerKeyContext(provider, providerBase(settings, provider)))
	if err != nil {
		return ""
	}
	return string(plaintext)
}

func providerKeyContext(provider, base string) []byte {
	return []byte(provider + "\n" + base)
}

func (d *database) sealProviderKey(provider, base, key string) (string, error) {
	nonce := make([]byte, d.credentials.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(d.credentials.Seal(nonce, nonce, []byte(key), providerKeyContext(provider, base))), nil
}

func selectedProvider(settings map[string]string) string {
	if settings["provider"] == "deepseek" {
		return "deepseek"
	}
	return "openai"
}

func providerBase(settings map[string]string, provider string) string {
	if provider == "deepseek" {
		return deepSeekBase
	}
	if settings["openai_url"] != "" {
		return settings["openai_url"]
	}
	return openAIBase
}

func (d *database) publicSettings(settings map[string]string) map[string]any {
	provider := selectedProvider(settings)
	return map[string]any{
		"provider": provider, "baseUrl": providerBase(settings, provider), "openaiUrl": providerBase(settings, "openai"),
		"model": settings["model"], "protocol": settings["protocol"], "draft": settings["draft"],
		"openaiConfigured": d.providerKey(settings, "openai") != "", "deepseekConfigured": d.providerKey(settings, "deepseek") != "",
		"savedProvider": settings["provider"] != "",
	}
}

func (d *database) providerOptions(settings map[string]string, request Request) (provider, base, key string, err error) {
	provider = request.Provider
	if provider == "" {
		provider = selectedProvider(settings)
	}
	if provider != "openai" && provider != "deepseek" {
		return "", "", "", invalid("请选择 OpenAI / ChatGPT 或 DeepSeek。")
	}
	base = providerBase(settings, provider)
	if provider == "openai" && request.BaseURL != "" {
		base, err = openAIURL(request.BaseURL)
		if err != nil {
			return "", "", "", err
		}
	}
	key = strings.TrimSpace(request.APIKey)
	if request.ClearKey {
		return provider, base, "", nil
	}
	if len(key) > 512 || strings.IndexFunc(key, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return "", "", "", invalid("请检查 API 密钥的格式。")
	}
	if key == "" {
		key = d.providerKey(settings, provider)
		if key != "" && base != providerBase(settings, provider) {
			return "", "", "", invalid("API 地址已更改，请重新输入该地址的密钥。")
		}
	}
	return provider, base, key, nil
}

func (d *database) saveProviderSettings(ctx context.Context, tx *sql.Tx, request Request) (any, error) {
	if err := execSQL(tx, "SELECT pg_advisory_xact_lock(1723356261)"); err != nil {
		return nil, err
	}
	settings, err := readSettings(ctx, tx)
	if err != nil {
		return nil, err
	}
	provider, base, key, err := d.providerOptions(settings, request)
	if err != nil {
		return nil, err
	}
	if request.Provider != "" {
		settings["provider"] = provider
		if err := setting(tx, "provider", provider); err != nil {
			return nil, err
		}
	}
	if provider == "openai" && request.BaseURL != "" {
		settings["openai_url"] = base
		if err := setting(tx, "openai_url", base); err != nil {
			return nil, err
		}
	}
	if request.APIKey != "" || request.ClearKey {
		stored := ""
		if key != "" {
			stored, err = d.sealProviderKey(provider, base, key)
			if err != nil {
				return nil, err
			}
		}
		if err := setting(tx, provider+"_key", stored); err != nil {
			return nil, err
		}
		settings[provider+"_key"] = stored
	}
	if provider == "deepseek" {
		request.Protocol = "chat"
	}
	settings["model"], settings["protocol"] = request.Model, request.Protocol
	if err := normalizeOptions(request.Model, request.Protocol); err != nil {
		return nil, err
	}
	if err := setting(tx, "model", request.Model); err != nil {
		return nil, err
	}
	if err := setting(tx, "protocol", request.Protocol); err != nil {
		return nil, err
	}
	return d.publicSettings(settings), nil
}

package main

import (
	"strings"
	"testing"
)

func TestProviderCredentialsAreSeparateAndBoundToTheirURL(t *testing.T) {
	db := &database{credentials: providerCipher("test-database-password")}
	settings := map[string]string{"provider": "deepseek", "openai_url": "https://gateway.example/v1"}
	for provider, key := range map[string]string{"openai": "test-openai-key", "deepseek": "test-deepseek-key"} {
		sealed, err := db.sealProviderKey(provider, providerBase(settings, provider), key)
		if err != nil || strings.Contains(sealed, key) {
			t.Fatal("could not seal a provider credential")
		}
		settings[provider+"_key"] = sealed
		if db.providerKey(settings, provider) != key {
			t.Fatal("could not read the saved credential")
		}
	}
	provider, base, key, err := db.providerOptions(settings, Request{})
	if err != nil || provider != "deepseek" || base != deepSeekBase || key != "test-deepseek-key" {
		t.Fatal("DeepSeek settings were not selected")
	}
	if _, _, _, err := db.providerOptions(settings, Request{Provider: "openai", BaseURL: openAIBase}); err == nil {
		t.Fatal("OpenAI credential would be reused at a different address")
	}
	public := db.publicSettings(settings)
	if public["openaiConfigured"] != true || public["deepseekConfigured"] != true || strings.Contains(encode(public), "-key") {
		t.Fatal("public settings should report configuration status without the saved credentials")
	}
	settings["openai_url"] = openAIBase
	if db.providerKey(settings, "openai") != "" {
		t.Fatal("credential must not decrypt for a different endpoint")
	}
}

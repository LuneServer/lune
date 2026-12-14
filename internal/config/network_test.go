package config

import (
	"testing"
)

func TestApplyStoredNetworkConfig(t *testing.T) {
	t.Setenv("LUNE_LISTEN_ADDR", "")

	base := Config{
		DataDir:    "/data",
		EdgeMode:   EdgeModeLocal,
		ListenAddr: ":5863",
	}

	// Switching to ACME updates ListenAddr to :443 when LUNE_LISTEN_ADDR is unset.
	acmeCfg, err := ApplyStoredNetworkConfig(base, NetworkConfig{
		EdgeMode:        EdgeModeACME,
		Domain:          "lune.example.com",
		ACMEEmail:       "admin@example.com",
		ACMEDNSProvider: "cloudflare",
		CFAPIToken:      "cf-token",
	})
	if err != nil {
		t.Fatalf("ApplyStoredNetworkConfig(acme): %v", err)
	}
	if acmeCfg.EdgeMode != EdgeModeACME || acmeCfg.ListenAddr != ":443" || acmeCfg.Domain != "lune.example.com" {
		t.Fatalf("unexpected acme config: %+v", acmeCfg)
	}

	// Switching to proxy populates default trusted proxies when blank and resets :443 -> :5863.
	proxyCfg, err := ApplyStoredNetworkConfig(acmeCfg, NetworkConfig{
		EdgeMode:  EdgeModeProxy,
		PublicURL: "https://media.example.com/",
	})
	if err != nil {
		t.Fatalf("ApplyStoredNetworkConfig(proxy): %v", err)
	}
	if proxyCfg.EdgeMode != EdgeModeProxy || proxyCfg.ListenAddr != ":5863" || proxyCfg.PublicURL != "https://media.example.com" {
		t.Fatalf("unexpected proxy config: %+v", proxyCfg)
	}
	if len(proxyCfg.TrustedProxies) == 0 {
		t.Fatal("expected default trusted proxies for proxy mode")
	}

	// Respects explicit LUNE_LISTEN_ADDR override.
	t.Setenv("LUNE_LISTEN_ADDR", ":9443")
	overrideBase := Config{
		DataDir:    "/data",
		EdgeMode:   EdgeModeLocal,
		ListenAddr: ":9443",
	}
	overrideACME, err := ApplyStoredNetworkConfig(overrideBase, NetworkConfig{
		EdgeMode: EdgeModeACME,
		Domain:   "lune.example.com",
	})
	if err != nil {
		t.Fatalf("ApplyStoredNetworkConfig(override): %v", err)
	}
	if overrideACME.ListenAddr != ":9443" {
		t.Fatalf("expected explicit LUNE_LISTEN_ADDR :9443 to be preserved, got %q", overrideACME.ListenAddr)
	}
}

func TestDefaultTrustedProxiesForTailscale(t *testing.T) {
	got := FormatCIDRs(DefaultTrustedProxiesForMode(EdgeModeTailscale))
	if got != "127.0.0.0/8,::1/128" {
		t.Fatalf("Tailscale default trusted proxies = %q, want %q", got, "127.0.0.0/8,::1/128")
	}
}

func TestWildcardDomainForAndValidation(t *testing.T) {
	valid := map[string]string{
		"lune.example.com":       "*.example.com",
		"K9X2M.Example.COM.":     "*.example.com",
		"watch.home.example.com": "*.home.example.com",
	}
	for in, want := range valid {
		got, err := WildcardDomainFor(in)
		if err != nil {
			t.Fatalf("WildcardDomainFor(%q) unexpected error: %v", in, err)
		}
		if got != want {
			t.Fatalf("WildcardDomainFor(%q) = %q, want %q", in, got, want)
		}
	}

	invalid := []string{"", "localhost", "example.com", "*.example.com", "192.168.1.10", "a..example.com", "https://lune.example.com"}
	for _, in := range invalid {
		if got, err := WildcardDomainFor(in); err == nil {
			t.Fatalf("WildcardDomainFor(%q) = %q, want error", in, got)
		}
	}

	// Wildcard without DNS-01 must fail validation.
	noDNS := Config{
		DataDir:      "/data",
		EdgeMode:     EdgeModeACME,
		Domain:       "k9x2m.example.com",
		ACMEWildcard: true,
	}
	if err := noDNS.Validate(); err == nil {
		t.Fatal("expected error when ACMEWildcard is enabled without DNS-01")
	}

	// Literal wildcard in Domain must fail validation.
	starDomain := Config{
		DataDir:            "/data",
		EdgeMode:           EdgeModeACME,
		Domain:             "*.example.com",
		ACMEDNSProvider:    "cloudflare",
		CloudflareAPIToken: "tok",
	}
	if err := starDomain.Validate(); err == nil {
		t.Fatal("expected error when Domain contains '*'")
	}

	// Valid wildcard config with Cloudflare DNS-01.
	okCfg := Config{
		DataDir:            "/data",
		EdgeMode:           EdgeModeACME,
		Domain:             "k9x2m.example.com",
		ACMEWildcard:       true,
		ACMEDNSProvider:    "cloudflare",
		CloudflareAPIToken: "tok",
	}
	if err := okCfg.Validate(); err != nil {
		t.Fatalf("valid wildcard config failed Validate: %v", err)
	}
	if got := okCfg.ACMECertDomain(); got != "*.example.com" {
		t.Fatalf("ACMECertDomain() = %q, want *.example.com", got)
	}

	// Round-trip via NetworkConfig.
	nc := NetworkConfigFromConfig(okCfg)
	if !nc.ACMEWildcard {
		t.Fatal("NetworkConfigFromConfig did not preserve ACMEWildcard")
	}
	merged, err := ApplyStoredNetworkConfig(Config{DataDir: "/data", EdgeMode: EdgeModeLocal}, nc)
	if err != nil {
		t.Fatalf("ApplyStoredNetworkConfig(wildcard): %v", err)
	}
	if !merged.ACMEWildcard || merged.ACMECertDomain() != "*.example.com" {
		t.Fatalf("unexpected merged wildcard config: %+v", merged)
	}
}

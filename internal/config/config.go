package config

import (
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// DefaultTMDBAPIKey may be injected at build time via -ldflags
// (-X github.com/LuneServer/lune/internal/config.DefaultTMDBAPIKey=...) so release
// containers work out of the box without committing a key to source control.
// Setting LUNE_TMDB_API_KEY at runtime always takes precedence.
var DefaultTMDBAPIKey string

// EdgeMode controls how Lune binds and terminates HTTP/TLS traffic.
type EdgeMode string

const (
	EdgeModeAuto      EdgeMode = "auto"
	EdgeModeLocal     EdgeMode = "local"
	EdgeModeDev       EdgeMode = "dev" // alias for local
	EdgeModeACME      EdgeMode = "acme"
	EdgeModeProxy     EdgeMode = "proxy"
	EdgeModeTailscale EdgeMode = "tailscale"
)

// Config holds the runtime configuration for Lune Server.
type Config struct {
	DataDir            string
	MediaDir           string
	WebDir             string
	EdgeMode           EdgeMode
	PublicURL          string
	ListenAddr         string
	HTTPAddr           string
	Domain             string
	ACMEEmail          string
	ACMEStaging        bool
	ACMEWildcard       bool
	ACMECA             string
	ACMECARoot         string
	ACMEDNSProvider    string // "" (HTTP-01/ALPN-01) | "cloudflare" (DNS-01)
	CloudflareAPIToken string
	TMDBAPIKey         string
	TMDBBaseURL        string
	MDBListAPIKey      string
	RequestsEnabled    *bool
	RadarrURL          string
	RadarrAPIKey       string
	SonarrURL          string
	SonarrAPIKey       string
	ScanInterval       time.Duration
	TrustedProxies     []netip.Prefix
	AdminLANOnly       bool
	IPAllowlist        []netip.Prefix
	IPBlocklist        []netip.Prefix
	CrowdSecEnabled    bool
	CrowdSecURL        string
	CrowdSecAPIKey     string
	// Airlock (separate-process lune-airlock front door).
	AirlockEnabled         bool
	AirlockBlockAdmin      bool
	AirlockRequireApproval bool
	AirlockMaxDevices      int
	AirlockControlSock     string
	AirlockSecretFile      string
	UnixListenPath         string
	LANListenAddr          string
	ACMECertExportDir      string

	// Embedded private Tailscale (tsnet) node.
	TSNetEnabled    bool
	TSNetHostname   string
	TSNetAuthKey    string
	TSNetControlURL string

	LogLevel  string
	LogFormat string

	// SetupToken presets the one-time first-run setup code (LUNE_SETUP_TOKEN). When empty, a
	// random code is generated and logged while the server has no administrator.
	SetupToken string
}

// Load reads configuration from environment variables with safe defaults.
func Load() (Config, error) {
	rawMode := strings.ToLower(strings.TrimSpace(os.Getenv("LUNE_EDGE_MODE")))
	var mode EdgeMode
	switch EdgeMode(rawMode) {
	case "", EdgeModeAuto:
		if DetectContainerTailscale() {
			mode = EdgeModeTailscale
		} else {
			mode = EdgeModeLocal
		}
	case EdgeModeLocal, EdgeModeDev, EdgeModeACME, EdgeModeProxy, EdgeModeTailscale:
		mode = EdgeMode(rawMode)
	default:
		return Config{}, fmt.Errorf("invalid LUNE_EDGE_MODE %q: must be one of %q, %q, %q, %q, %q (or %q)",
			rawMode, EdgeModeAuto, EdgeModeLocal, EdgeModeACME, EdgeModeProxy, EdgeModeTailscale, EdgeModeDev)
	}

	defaultListen := ":5863"
	if mode == EdgeModeACME {
		defaultListen = ":443"
	}

	staging, err := envBool("LUNE_ACME_STAGING", false)
	if err != nil {
		return Config{}, err
	}
	acmeWildcard, err := envBool("LUNE_ACME_WILDCARD", false)
	if err != nil {
		return Config{}, err
	}

	trusted, err := ParseCIDRs(os.Getenv("LUNE_TRUSTED_PROXIES"))
	if err != nil {
		return Config{}, fmt.Errorf("invalid LUNE_TRUSTED_PROXIES: %w", err)
	}
	if len(trusted) == 0 {
		trusted = DefaultTrustedProxiesForMode(mode)
	}

	adminLANOnly, err := envBool("LUNE_ADMIN_LAN_ONLY", false)
	if err != nil {
		return Config{}, err
	}
	ipAllowlist, err := ParseCIDRs(os.Getenv("LUNE_IP_ALLOWLIST"))
	if err != nil {
		return Config{}, fmt.Errorf("invalid LUNE_IP_ALLOWLIST: %w", err)
	}
	ipBlocklist, err := ParseCIDRs(os.Getenv("LUNE_IP_BLOCKLIST"))
	if err != nil {
		return Config{}, fmt.Errorf("invalid LUNE_IP_BLOCKLIST: %w", err)
	}
	crowdsecURL := strings.TrimRight(strings.TrimSpace(os.Getenv("LUNE_CROWDSEC_URL")), "/")
	crowdsecAPIKey := strings.TrimSpace(os.Getenv("LUNE_CROWDSEC_API_KEY"))
	crowdsecEnabled := crowdsecURL != "" && crowdsecAPIKey != ""
	if raw := strings.TrimSpace(os.Getenv("LUNE_CROWDSEC_ENABLED")); raw != "" {
		b, err := strconv.ParseBool(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid boolean LUNE_CROWDSEC_ENABLED=%q: %w", raw, err)
		}
		crowdsecEnabled = b
	}

	// Embedded Tailscale (tsnet) only reads LUNE_TS_* variables so Unraid's built-in
	// "Use Tailscale" feature (which sets TS_AUTHKEY / TS_SERVE_CONFIG) never conflicts.
	tsnetAuthKey := strings.TrimSpace(os.Getenv("LUNE_TS_AUTHKEY"))
	tsnetEnabled := mode == EdgeModeTailscale && tsnetAuthKey != ""
	if raw := strings.TrimSpace(os.Getenv("LUNE_TS_ENABLED")); raw != "" {
		b, err := strconv.ParseBool(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid boolean LUNE_TS_ENABLED=%q: %w", raw, err)
		}
		tsnetEnabled = b
	}
	if mode == EdgeModeLocal || mode == EdgeModeDev {
		tsnetEnabled = false
	}

	scanInterval := 30 * time.Minute
	if raw := strings.TrimSpace(os.Getenv("LUNE_SCAN_INTERVAL")); raw != "" {
		d, err := time.ParseDuration(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid LUNE_SCAN_INTERVAL %q: %w", raw, err)
		}
		scanInterval = d
	}

	var requestsEnabled *bool
	if raw := strings.TrimSpace(os.Getenv("LUNE_REQUESTS_ENABLED")); raw != "" {
		b, err := strconv.ParseBool(raw)
		if err != nil {
			return Config{}, fmt.Errorf("invalid boolean LUNE_REQUESTS_ENABLED=%q: %w", raw, err)
		}
		requestsEnabled = &b
	}

	tmdbKey := strings.TrimSpace(os.Getenv("LUNE_TMDB_API_KEY"))
	tmdbBaseURL := strings.TrimSpace(os.Getenv("LUNE_TMDB_BASE_URL"))
	if tmdbKey == "" && tmdbBaseURL == "" {
		tmdbKey = strings.TrimSpace(DefaultTMDBAPIKey)
	}

	airlockEnabled, err := envBool("LUNE_AIRLOCK_ENABLED", false)
	if err != nil {
		return Config{}, err
	}
	if mode == EdgeModeLocal || mode == EdgeModeDev || mode == EdgeModeTailscale {
		airlockEnabled = false
	}
	airlockBlockAdmin, err := envBool("LUNE_AIRLOCK_BLOCK_ADMIN", true)
	if err != nil {
		return Config{}, err
	}
	airlockRequireApproval, err := envBool("LUNE_AIRLOCK_REQUIRE_APPROVAL", false)
	if err != nil {
		return Config{}, err
	}
	airlockMaxDevices := 8
	if raw := strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_MAX_DEVICES_PER_USER")); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 100 {
			return Config{}, fmt.Errorf("invalid LUNE_AIRLOCK_MAX_DEVICES_PER_USER=%q: must be 1..100", raw)
		}
		airlockMaxDevices = n
	}

	dataDir := envOr("LUNE_DATA_DIR", "./data")
	airlockSecretFile := strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_SECRET_FILE"))
	if airlockSecretFile == "" {
		airlockSecretFile = filepath.Join(dataDir, "airlock", "secret")
	}

	cfg := Config{
		DataDir:                dataDir,
		MediaDir:               envOr("LUNE_MEDIA_DIR", "/media"),
		WebDir:                 strings.TrimSpace(os.Getenv("LUNE_WEB_DIR")),
		EdgeMode:               mode,
		PublicURL:              strings.TrimRight(strings.TrimSpace(os.Getenv("LUNE_PUBLIC_URL")), "/"),
		ListenAddr:             envOr("LUNE_LISTEN_ADDR", defaultListen),
		HTTPAddr:               envOr("LUNE_HTTP_ADDR", ":80"),
		Domain:                 strings.TrimSpace(os.Getenv("LUNE_DOMAIN")),
		ACMEEmail:              strings.TrimSpace(os.Getenv("LUNE_ACME_EMAIL")),
		ACMEStaging:            staging,
		ACMEWildcard:           acmeWildcard,
		ACMECA:                 strings.TrimSpace(os.Getenv("LUNE_ACME_CA")),
		ACMECARoot:             strings.TrimSpace(os.Getenv("LUNE_ACME_CA_ROOT")),
		ACMEDNSProvider:        strings.ToLower(strings.TrimSpace(os.Getenv("LUNE_ACME_DNS_PROVIDER"))),
		CloudflareAPIToken:     strings.TrimSpace(os.Getenv("LUNE_CF_API_TOKEN")),
		TMDBAPIKey:             tmdbKey,
		TMDBBaseURL:            tmdbBaseURL,
		MDBListAPIKey:          strings.TrimSpace(os.Getenv("LUNE_MDBLIST_API_KEY")),
		SetupToken:             strings.TrimSpace(os.Getenv("LUNE_SETUP_TOKEN")),
		RequestsEnabled:        requestsEnabled,
		RadarrURL:              strings.TrimSpace(os.Getenv("LUNE_RADARR_URL")),
		RadarrAPIKey:           strings.TrimSpace(os.Getenv("LUNE_RADARR_API_KEY")),
		SonarrURL:              strings.TrimSpace(os.Getenv("LUNE_SONARR_URL")),
		SonarrAPIKey:           strings.TrimSpace(os.Getenv("LUNE_SONARR_API_KEY")),
		ScanInterval:           scanInterval,
		TrustedProxies:         trusted,
		AdminLANOnly:           adminLANOnly,
		IPAllowlist:            ipAllowlist,
		IPBlocklist:            ipBlocklist,
		CrowdSecEnabled:        crowdsecEnabled,
		CrowdSecURL:            crowdsecURL,
		CrowdSecAPIKey:         crowdsecAPIKey,
		AirlockEnabled:         airlockEnabled,
		AirlockBlockAdmin:      airlockBlockAdmin,
		AirlockRequireApproval: airlockRequireApproval,
		AirlockMaxDevices:      airlockMaxDevices,
		AirlockControlSock:     strings.TrimSpace(os.Getenv("LUNE_AIRLOCK_CONTROL_SOCK")),
		AirlockSecretFile:      airlockSecretFile,
		UnixListenPath:         strings.TrimSpace(os.Getenv("LUNE_UNIX_LISTEN_PATH")),
		LANListenAddr:          strings.TrimSpace(os.Getenv("LUNE_LAN_LISTEN_ADDR")),
		ACMECertExportDir:      strings.TrimSpace(os.Getenv("LUNE_ACME_CERT_EXPORT_DIR")),
		TSNetEnabled:           tsnetEnabled,
		TSNetHostname:          envOr("LUNE_TS_HOSTNAME", "lune"),
		TSNetAuthKey:           tsnetAuthKey,
		TSNetControlURL:        strings.TrimRight(strings.TrimSpace(os.Getenv("LUNE_TS_CONTROL_URL")), "/"),
		LogLevel:               strings.ToLower(envOr("LUNE_LOG_LEVEL", "info")),
		LogFormat:              strings.ToLower(envOr("LUNE_LOG_FORMAT", "text")),
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// Validate enforces invariants before the server starts.
func (c Config) Validate() error {
	if c.DataDir == "" {
		return errors.New("LUNE_DATA_DIR must not be empty")
	}
	if c.EdgeMode == EdgeModeACME {
		if c.Domain == "" {
			return errors.New("LUNE_DOMAIN is required when LUNE_EDGE_MODE=acme")
		}
		if strings.Contains(c.Domain, "*") {
			return errors.New("LUNE_DOMAIN must be a concrete hostname (e.g. lune.example.com); set LUNE_ACME_WILDCARD=true to request a wildcard certificate")
		}
	}
	if c.ACMEDNSProvider != "" && c.ACMEDNSProvider != "cloudflare" {
		return fmt.Errorf("unsupported LUNE_ACME_DNS_PROVIDER %q: supported values are empty or \"cloudflare\"", c.ACMEDNSProvider)
	}
	if c.ACMEDNSProvider == "cloudflare" && c.CloudflareAPIToken == "" {
		return errors.New("LUNE_CF_API_TOKEN is required when LUNE_ACME_DNS_PROVIDER=cloudflare")
	}
	if c.EdgeMode == EdgeModeACME && c.ACMEWildcard {
		if c.ACMEDNSProvider == "" {
			return errors.New("LUNE_ACME_WILDCARD requires DNS-01 validation (set LUNE_ACME_DNS_PROVIDER=cloudflare)")
		}
		if _, err := WildcardDomainFor(c.Domain); err != nil {
			return fmt.Errorf("LUNE_ACME_WILDCARD: %w", err)
		}
	}
	if c.CrowdSecEnabled {
		lower := strings.ToLower(strings.TrimSpace(c.CrowdSecURL))
		if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
			return errors.New("LUNE_CROWDSEC_URL must start with http:// or https:// when CrowdSec is enabled")
		}
		if strings.TrimSpace(c.CrowdSecAPIKey) == "" {
			return errors.New("LUNE_CROWDSEC_API_KEY is required when CrowdSec is enabled")
		}
	}
	return nil
}

// DBPath returns the SQLite database file path.
func (c Config) DBPath() string {
	return filepath.Join(c.DataDir, "lune.db")
}

// CertDir returns the CertMagic storage path.
func (c Config) CertDir() string {
	return filepath.Join(c.DataDir, "certs")
}

// TailscaleDir returns the persistent embedded tsnet state directory.
func (c Config) TailscaleDir() string {
	return filepath.Join(c.DataDir, "tailscale")
}

// DetectContainerTailscale reports whether a container orchestrator (such as Unraid's
// "Use Tailscale" integration) injected Tailscale configuration into this container.
// Unlike DetectExternalTailscale, it checks only container-scoped env vars so bare-metal
// hosts with an unrelated system tailscaled do not auto-switch edge mode.
func DetectContainerTailscale() bool {
	for _, k := range []string{"TS_SERVE_CONFIG", "TAILSCALE_STATE_DIR", "TS_STATE_DIR", "TAILSCALE_HOSTNAME"} {
		if strings.TrimSpace(os.Getenv(k)) != "" {
			return true
		}
	}
	return false
}

// DetectExternalTailscale reports whether an external Tailscale daemon (such as
// Unraid's built-in "Use Tailscale" integration or a container sidecar) appears present.
func DetectExternalTailscale() bool {
	if DetectContainerTailscale() {
		return true
	}
	for _, sock := range []string{"/var/run/tailscale/tailscaled.sock", "/tmp/tailscaled.sock"} {
		if _, err := os.Stat(sock); err == nil {
			return true
		}
	}
	return false
}

// WildcardDomainFor derives the parent wildcard SAN (e.g. "*.example.com") for a
// concrete subdomain (e.g. "lune.example.com") so the real hostname is omitted
// from Certificate Transparency logs.
func WildcardDomainFor(domain string) (string, error) {
	d := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(domain), "."))
	if d == "" {
		return "", errors.New("domain must not be empty")
	}
	if strings.ContainsAny(d, "* \t\r\n/:") {
		return "", errors.New("domain must be a concrete hostname without wildcards, scheme, or port")
	}
	if _, err := netip.ParseAddr(d); err == nil {
		return "", errors.New("wildcard certificates cannot be issued for an IP address")
	}
	labels := strings.Split(d, ".")
	if len(labels) < 3 {
		return "", errors.New("wildcard certificate requires a subdomain (e.g. lune.example.com -> *.example.com)")
	}
	for _, l := range labels {
		if l == "" {
			return "", fmt.Errorf("invalid domain %q", domain)
		}
	}
	return "*." + strings.Join(labels[1:], "."), nil
}

// ACMECertDomain returns the subject name to request from the ACME CA.
// When ACMEWildcard is enabled, it returns the parent wildcard SAN (e.g. "*.example.com")
// while Domain continues to be enforced strictly for SNI, Host, redirects, and invite links.
func (c Config) ACMECertDomain() string {
	if c.ACMEWildcard {
		if wc, err := WildcardDomainFor(c.Domain); err == nil {
			return wc
		}
	}
	return strings.TrimSpace(c.Domain)
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envBool(key string, fallback bool) (bool, error) {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback, nil
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return false, fmt.Errorf("invalid boolean %s=%q: %w", key, v, err)
	}
	return b, nil
}

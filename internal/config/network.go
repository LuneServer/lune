package config

import (
	"errors"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
)

// NetworkConfigSettingKey is the server_settings key storing runtime NetworkConfig JSON.
const NetworkConfigSettingKey = "network_config"

// NetworkConfig holds runtime-configurable Network / Access Mode settings
// persisted in server_settings["network_config"].
type NetworkConfig struct {
	EdgeMode                 EdgeMode `json:"edge_mode"`
	ActiveEdgeMode           EdgeMode `json:"active_edge_mode,omitempty"`
	RestartRequired          bool     `json:"restart_required"`
	PublicURL                string   `json:"public_url"`
	TrustedProxies           string   `json:"trusted_proxies"`
	Domain                   string   `json:"domain"`
	ACMEEmail                string   `json:"acme_email"`
	ACMEStaging              bool     `json:"acme_staging"`
	ACMEWildcard             bool     `json:"acme_wildcard"`
	ACMEDNSProvider          string   `json:"acme_dns_provider"`
	CFAPIToken               string   `json:"cf_api_token,omitempty"`
	HasCFAPIToken            bool     `json:"has_cf_api_token"`
	AdminLANOnly             bool     `json:"admin_lan_only"`
	IPAllowlist              string   `json:"ip_allowlist"`
	IPBlocklist              string   `json:"ip_blocklist"`
	CrowdSecEnabled          bool     `json:"crowdsec_enabled"`
	CrowdSecURL              string   `json:"crowdsec_url"`
	CrowdSecAPIKey           string   `json:"crowdsec_api_key,omitempty"`
	HasCrowdSecAPIKey        bool     `json:"has_crowdsec_api_key"`
	AirlockEnabled           bool     `json:"airlock_enabled"`
	AirlockBlockAdmin        bool     `json:"airlock_block_admin"`
	AirlockRequireApproval   bool     `json:"airlock_require_approval"`
	AirlockMaxDevicesPerUser int      `json:"airlock_max_devices_per_user"`
	TSNetEnabled             bool     `json:"tsnet_enabled"`
	TSNetHostname            string   `json:"tsnet_hostname"`
	TSNetAuthKey             string   `json:"tsnet_auth_key,omitempty"`
	HasTSNetAuthKey          bool     `json:"has_tsnet_auth_key"`
	TSNetControlURL          string   `json:"tsnet_control_url"`
}

// NormalizeEdgeMode trims, lowercases, and normalizes legacy/empty values ("", "dev") to "local".
func NormalizeEdgeMode(mode EdgeMode) EdgeMode {
	m := EdgeMode(strings.ToLower(strings.TrimSpace(string(mode))))
	if m == "" || m == EdgeModeDev {
		return EdgeModeLocal
	}
	return m
}

// DefaultTrustedProxiesForMode returns the default trusted proxy CIDRs for a given access mode.
func DefaultTrustedProxiesForMode(mode EdgeMode) []netip.Prefix {
	switch NormalizeEdgeMode(mode) {
	case EdgeModeProxy:
		p, _ := ParseCIDRs("127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16")
		return p
	case EdgeModeTailscale:
		p, _ := ParseCIDRs("127.0.0.0/8,::1/128")
		return p
	default:
		return nil
	}
}

// UsesDefaultTrustedProxies reports whether cfg trusts exactly the default proxy ranges for its
// mode, i.e. the operator has not narrowed them to their proxy's address.
func UsesDefaultTrustedProxies(cfg Config) bool {
	def := DefaultTrustedProxiesForMode(cfg.EdgeMode)
	return len(def) > 0 && prefixesEqual(cfg.TrustedProxies, def)
}

// ParseCIDRs parses a comma-separated list of IP addresses or CIDR prefixes.
func ParseCIDRs(raw string) ([]netip.Prefix, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	parts := strings.Split(raw, ",")
	out := make([]netip.Prefix, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		if strings.Contains(p, "/") {
			pfx, err := netip.ParsePrefix(p)
			if err != nil {
				return nil, fmt.Errorf("parse CIDR %q: %w", p, err)
			}
			out = append(out, pfx)
			continue
		}
		addr, err := netip.ParseAddr(p)
		if err != nil {
			return nil, fmt.Errorf("parse IP %q: %w", p, err)
		}
		out = append(out, netip.PrefixFrom(addr, addr.BitLen()))
	}
	return out, nil
}

// FormatCIDRs formats a slice of prefixes as a comma-separated string.
func FormatCIDRs(prefixes []netip.Prefix) string {
	if len(prefixes) == 0 {
		return ""
	}
	parts := make([]string, len(prefixes))
	for i, p := range prefixes {
		parts[i] = p.String()
	}
	return strings.Join(parts, ",")
}

// NetworkConfigFromConfig builds a NetworkConfig view from a startup Config.
func NetworkConfigFromConfig(cfg Config) NetworkConfig {
	mode := NormalizeEdgeMode(cfg.EdgeMode)
	trustedStr := ""
	if len(cfg.TrustedProxies) > 0 && !prefixesEqual(cfg.TrustedProxies, DefaultTrustedProxiesForMode(mode)) {
		trustedStr = FormatCIDRs(cfg.TrustedProxies)
	}
	return NetworkConfig{
		EdgeMode:                 mode,
		PublicURL:                strings.TrimRight(strings.TrimSpace(cfg.PublicURL), "/"),
		TrustedProxies:           trustedStr,
		Domain:                   strings.TrimSpace(cfg.Domain),
		ACMEEmail:                strings.TrimSpace(cfg.ACMEEmail),
		ACMEStaging:              cfg.ACMEStaging,
		ACMEWildcard:             cfg.ACMEWildcard,
		ACMEDNSProvider:          strings.ToLower(strings.TrimSpace(cfg.ACMEDNSProvider)),
		CFAPIToken:               strings.TrimSpace(cfg.CloudflareAPIToken),
		HasCFAPIToken:            strings.TrimSpace(cfg.CloudflareAPIToken) != "",
		AdminLANOnly:             cfg.AdminLANOnly,
		IPAllowlist:              FormatCIDRs(cfg.IPAllowlist),
		IPBlocklist:              FormatCIDRs(cfg.IPBlocklist),
		CrowdSecEnabled:          cfg.CrowdSecEnabled,
		CrowdSecURL:              strings.TrimRight(strings.TrimSpace(cfg.CrowdSecURL), "/"),
		CrowdSecAPIKey:           strings.TrimSpace(cfg.CrowdSecAPIKey),
		HasCrowdSecAPIKey:        strings.TrimSpace(cfg.CrowdSecAPIKey) != "",
		AirlockEnabled:           cfg.AirlockEnabled,
		AirlockBlockAdmin:        cfg.AirlockBlockAdmin,
		AirlockRequireApproval:   cfg.AirlockRequireApproval,
		AirlockMaxDevicesPerUser: max(cfg.AirlockMaxDevices, 8),
		TSNetEnabled:             cfg.TSNetEnabled,
		TSNetHostname:            strings.TrimSpace(cfg.TSNetHostname),
		TSNetAuthKey:             strings.TrimSpace(cfg.TSNetAuthKey),
		HasTSNetAuthKey:          strings.TrimSpace(cfg.TSNetAuthKey) != "",
		TSNetControlURL:          strings.TrimRight(strings.TrimSpace(cfg.TSNetControlURL), "/"),
	}
}

// ApplyStoredNetworkConfig merges a persisted NetworkConfig onto a startup Config.
func ApplyStoredNetworkConfig(cfg Config, stored NetworkConfig) (Config, error) {
	mode := NormalizeEdgeMode(stored.EdgeMode)
	switch mode {
	case EdgeModeLocal, EdgeModeACME, EdgeModeProxy, EdgeModeTailscale:
	default:
		return Config{}, fmt.Errorf("invalid edge_mode %q: must be one of %q, %q, %q, %q",
			stored.EdgeMode, EdgeModeLocal, EdgeModeACME, EdgeModeProxy, EdgeModeTailscale)
	}

	publicURL := strings.TrimRight(strings.TrimSpace(stored.PublicURL), "/")
	if publicURL != "" {
		lower := strings.ToLower(publicURL)
		if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
			return Config{}, errors.New("public_url must start with http:// or https://")
		}
	}

	trusted, err := ParseCIDRs(stored.TrustedProxies)
	if err != nil {
		return Config{}, fmt.Errorf("invalid trusted_proxies: %w", err)
	}
	if len(trusted) == 0 {
		trusted = DefaultTrustedProxiesForMode(mode)
	}
	allowlist, err := ParseCIDRs(stored.IPAllowlist)
	if err != nil {
		return Config{}, fmt.Errorf("invalid ip_allowlist: %w", err)
	}
	blocklist, err := ParseCIDRs(stored.IPBlocklist)
	if err != nil {
		return Config{}, fmt.Errorf("invalid ip_blocklist: %w", err)
	}

	out := cfg
	out.EdgeMode = mode
	out.PublicURL = publicURL
	out.TrustedProxies = trusted
	out.AdminLANOnly = stored.AdminLANOnly
	out.IPAllowlist = allowlist
	out.IPBlocklist = blocklist
	out.CrowdSecEnabled = stored.CrowdSecEnabled
	out.CrowdSecURL = strings.TrimRight(strings.TrimSpace(stored.CrowdSecURL), "/")
	out.CrowdSecAPIKey = strings.TrimSpace(stored.CrowdSecAPIKey)
	out.TSNetEnabled = mode != EdgeModeLocal && stored.TSNetEnabled
	if h := strings.TrimSpace(stored.TSNetHostname); h != "" {
		out.TSNetHostname = h
	}
	out.TSNetAuthKey = strings.TrimSpace(stored.TSNetAuthKey)
	out.TSNetControlURL = strings.TrimRight(strings.TrimSpace(stored.TSNetControlURL), "/")
	out.Domain = strings.TrimSpace(stored.Domain)
	out.ACMEEmail = strings.TrimSpace(stored.ACMEEmail)
	out.ACMEStaging = stored.ACMEStaging
	out.ACMEWildcard = stored.ACMEWildcard
	out.ACMEDNSProvider = strings.ToLower(strings.TrimSpace(stored.ACMEDNSProvider))
	out.CloudflareAPIToken = strings.TrimSpace(stored.CFAPIToken)

	if mode == EdgeModeLocal || mode == EdgeModeTailscale {
		out.AirlockEnabled = false
	} else {
		out.AirlockEnabled = stored.AirlockEnabled
	}
	out.AirlockBlockAdmin = stored.AirlockBlockAdmin
	out.AirlockRequireApproval = stored.AirlockRequireApproval
	if stored.AirlockMaxDevicesPerUser >= 1 && stored.AirlockMaxDevicesPerUser <= 100 {
		out.AirlockMaxDevices = stored.AirlockMaxDevicesPerUser
	} else if out.AirlockMaxDevices <= 0 {
		out.AirlockMaxDevices = 8
	}

	// Adjust ListenAddr automatically for ACME unless explicitly overridden via LUNE_LISTEN_ADDR.
	if strings.TrimSpace(os.Getenv("LUNE_LISTEN_ADDR")) == "" {
		if mode == EdgeModeACME {
			out.ListenAddr = ":443"
		} else if out.ListenAddr == ":443" || out.ListenAddr == "" {
			out.ListenAddr = ":5863"
		}
	}

	if err := out.Validate(); err != nil {
		return Config{}, err
	}
	return out, nil
}

func prefixesEqual(a, b []netip.Prefix) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// WriteAirlockRuntimeEnv atomically writes sanitized Airlock supervisor settings to
// <dataDir>/airlock-runtime.env so docker-entrypoint.sh boots with the saved mode.
func WriteAirlockRuntimeEnv(dataDir string, cfg NetworkConfig, explicitTrusted []netip.Prefix) error {
	if strings.TrimSpace(dataDir) == "" {
		return nil
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	proxyIP := ""
	if len(explicitTrusted) == 1 {
		proxyIP = explicitTrusted[0].String()
	}
	maxDev := cfg.AirlockMaxDevicesPerUser
	if maxDev < 1 || maxDev > 100 {
		maxDev = 8
	}
	lines := []string{
		"EDGE_MODE=" + sanitizeEnvVal(string(NormalizeEdgeMode(cfg.EdgeMode))),
		fmt.Sprintf("AIRLOCK_ENABLED=%t", cfg.AirlockEnabled),
		"DOMAIN=" + sanitizeEnvVal(cfg.Domain),
		fmt.Sprintf("BLOCK_ADMIN=%t", cfg.AirlockBlockAdmin),
		fmt.Sprintf("REQUIRE_APPROVAL=%t", cfg.AirlockRequireApproval),
		fmt.Sprintf("MAX_DEVICES=%d", maxDev),
		"PROXY_IP=" + sanitizeEnvVal(proxyIP),
	}
	dst := filepath.Join(dataDir, "airlock-runtime.env")
	tmp := dst + ".tmp"
	if err := os.WriteFile(tmp, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

func sanitizeEnvVal(v string) string {
	var b strings.Builder
	for _, r := range strings.TrimSpace(v) {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == ':' || r == '/' {
			b.WriteRune(r)
		}
	}
	return b.String()
}

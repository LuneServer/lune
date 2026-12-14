package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/tsnode"
	"github.com/LuneServer/lune/internal/version"
)

const maskedCFTokenValue = "••••••••"

type acmeSnapshot struct {
	domain          string
	acmeEmail       string
	acmeStaging     bool
	acmeWildcard    bool
	acmeDNSProvider string
	cfAPIToken      string
}

// runtimeNetwork holds thread-safe live network state and coordinates hot-reloading
// of trusted proxies, effective access mode, and public URL.
type runtimeNetwork struct {
	mu                sync.RWMutex
	activeMode        config.EdgeMode
	effectiveMode     config.EdgeMode
	publicURL         string
	adminLANOnly      bool
	bootAirlock       bool
	airlockEnabled    bool
	airlockBlockAdmin bool
	acmeSettings      acmeSnapshot
	ipResolver        *security.ClientIPResolver
	edgeGuard         *security.EdgeGuard
	crowdsec          *security.CrowdSecBouncer
	tsNode            *tsnode.Service
}

func effectivePublicURLForMode(mode config.EdgeMode, publicURL, domain string) string {
	switch config.NormalizeEdgeMode(mode) {
	case config.EdgeModeLocal:
		return ""
	case config.EdgeModeACME:
		d := strings.TrimSpace(domain)
		if d == "" {
			return ""
		}
		return "https://" + d
	case config.EdgeModeProxy, config.EdgeModeTailscale:
		return strings.TrimRight(strings.TrimSpace(publicURL), "/")
	default:
		return ""
	}
}

func newRuntimeNetwork(cfg config.Config, resolver *security.ClientIPResolver, guard *security.EdgeGuard, crowdsec *security.CrowdSecBouncer, tsNode *tsnode.Service) *runtimeNetwork {
	mode := config.NormalizeEdgeMode(cfg.EdgeMode)
	airlockOn := cfg.AirlockEnabled && mode != config.EdgeModeLocal && mode != config.EdgeModeTailscale
	return &runtimeNetwork{
		activeMode:        mode,
		effectiveMode:     mode,
		publicURL:         effectivePublicURLForMode(mode, cfg.PublicURL, cfg.Domain),
		adminLANOnly:      cfg.AdminLANOnly,
		bootAirlock:       airlockOn,
		airlockEnabled:    airlockOn,
		airlockBlockAdmin: cfg.AirlockBlockAdmin,
		acmeSettings: acmeSnapshot{
			domain:          strings.TrimSpace(cfg.Domain),
			acmeEmail:       strings.TrimSpace(cfg.ACMEEmail),
			acmeStaging:     cfg.ACMEStaging,
			acmeWildcard:    cfg.ACMEWildcard,
			acmeDNSProvider: strings.ToLower(strings.TrimSpace(cfg.ACMEDNSProvider)),
			cfAPIToken:      strings.TrimSpace(cfg.CloudflareAPIToken),
		},
		ipResolver: resolver,
		edgeGuard:  guard,
		crowdsec:   crowdsec,
		tsNode:     tsNode,
	}
}

func (r *runtimeNetwork) AdminLANOnly() bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.adminLANOnly
}

func (r *runtimeNetwork) AirlockEnabled() bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.airlockEnabled
}

func (r *runtimeNetwork) AirlockBlockAdmin() bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.airlockBlockAdmin
}

func (r *runtimeNetwork) ActiveMode() config.EdgeMode {
	if r == nil {
		return config.EdgeModeLocal
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.activeMode
}

func (r *runtimeNetwork) EffectiveMode() config.EdgeMode {
	if r == nil {
		return config.EdgeModeLocal
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.effectiveMode
}

func (r *runtimeNetwork) PublicURL() string {
	if r == nil {
		return ""
	}
	r.mu.RLock()
	pub := r.publicURL
	mode := r.effectiveMode
	ts := r.tsNode
	r.mu.RUnlock()
	if pub != "" {
		return pub
	}
	if mode == config.EdgeModeTailscale && ts != nil {
		if st := ts.Status(); st.HTTPSURL != "" {
			return st.HTTPSURL
		}
	}
	return ""
}

func (r *runtimeNetwork) RestartRequiredFor(saved config.NetworkConfig) bool {
	if r == nil {
		return false
	}
	r.mu.RLock()
	activeMode := r.activeMode
	bootACME := r.acmeSettings
	bootAirlock := r.bootAirlock
	r.mu.RUnlock()

	savedMode := config.NormalizeEdgeMode(saved.EdgeMode)
	savedAirlock := saved.AirlockEnabled && savedMode != config.EdgeModeLocal && savedMode != config.EdgeModeTailscale
	if savedAirlock != bootAirlock {
		return true
	}

	activeIsACME := activeMode == config.EdgeModeACME
	savedIsACME := savedMode == config.EdgeModeACME
	if activeIsACME != savedIsACME {
		return true
	}
	if activeIsACME {
		return strings.TrimSpace(saved.Domain) != bootACME.domain ||
			strings.TrimSpace(saved.ACMEEmail) != bootACME.acmeEmail ||
			saved.ACMEStaging != bootACME.acmeStaging ||
			saved.ACMEWildcard != bootACME.acmeWildcard ||
			strings.ToLower(strings.TrimSpace(saved.ACMEDNSProvider)) != bootACME.acmeDNSProvider ||
			strings.TrimSpace(saved.CFAPIToken) != bootACME.cfAPIToken
	}
	return false
}

func (r *runtimeNetwork) ApplyLive(saved config.NetworkConfig, trusted, allowlist, blocklist []netip.Prefix, restartRequired bool) {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.adminLANOnly = saved.AdminLANOnly
	r.airlockBlockAdmin = saved.AirlockBlockAdmin
	if !restartRequired {
		r.effectiveMode = config.NormalizeEdgeMode(saved.EdgeMode)
		r.airlockEnabled = saved.AirlockEnabled && r.effectiveMode != config.EdgeModeLocal && r.effectiveMode != config.EdgeModeTailscale
	}
	airlockActive := r.airlockEnabled
	r.publicURL = effectivePublicURLForMode(r.effectiveMode, saved.PublicURL, saved.Domain)
	resolver := r.ipResolver
	guard := r.edgeGuard
	cs := r.crowdsec
	ts := r.tsNode
	r.mu.Unlock()

	if guard != nil {
		guard.UpdateLists(allowlist, blocklist)
	}
	if cs != nil {
		cs.Configure(security.CrowdSecConfig{
			Enabled: saved.CrowdSecEnabled && !airlockActive,
			URL:     saved.CrowdSecURL,
			APIKey:  saved.CrowdSecAPIKey,
		})
	}
	if ts != nil {
		_ = ts.Configure(tsnode.Config{
			Enabled:    config.NormalizeEdgeMode(saved.EdgeMode) != config.EdgeModeLocal && saved.TSNetEnabled,
			Hostname:   saved.TSNetHostname,
			AuthKey:    saved.TSNetAuthKey,
			ControlURL: saved.TSNetControlURL,
		})
	}
	if !restartRequired && resolver != nil {
		resolver.UpdateTrusted(trusted)
	}
}

type NetworkConfigResponse struct {
	Body config.NetworkConfig
}

type UpdateNetworkConfigInput struct {
	Body struct {
		EdgeMode                 string `json:"edge_mode"`
		PublicURL                string `json:"public_url,omitempty"`
		TrustedProxies           string `json:"trusted_proxies,omitempty"`
		Domain                   string `json:"domain,omitempty"`
		ACMEEmail                string `json:"acme_email,omitempty"`
		ACMEStaging              bool   `json:"acme_staging,omitempty"`
		ACMEWildcard             bool   `json:"acme_wildcard,omitempty"`
		ACMEDNSProvider          string `json:"acme_dns_provider,omitempty"`
		CFAPIToken               string `json:"cf_api_token,omitempty"`
		AdminLANOnly             bool   `json:"admin_lan_only,omitempty"`
		IPAllowlist              string `json:"ip_allowlist,omitempty"`
		IPBlocklist              string `json:"ip_blocklist,omitempty"`
		CrowdSecEnabled          bool   `json:"crowdsec_enabled,omitempty"`
		CrowdSecURL              string `json:"crowdsec_url,omitempty"`
		CrowdSecAPIKey           string `json:"crowdsec_api_key,omitempty"`
		AirlockEnabled           *bool  `json:"airlock_enabled,omitempty" required:"false"`
		AirlockBlockAdmin        *bool  `json:"airlock_block_admin,omitempty" required:"false"`
		AirlockRequireApproval   *bool  `json:"airlock_require_approval,omitempty" required:"false"`
		AirlockMaxDevicesPerUser *int   `json:"airlock_max_devices_per_user,omitempty" minimum:"1" maximum:"100" required:"false"`
		TSNetEnabled             bool   `json:"tsnet_enabled,omitempty"`
		TSNetHostname            string `json:"tsnet_hostname,omitempty"`
		TSNetAuthKey             string `json:"tsnet_auth_key,omitempty"`
		TSNetControlURL          string `json:"tsnet_control_url,omitempty"`
	}
}

type TailscaleStatusResponse struct {
	Body tsnode.NodeStatus
}

type CrowdSecStatusResponse struct {
	Body security.CrowdSecStatus
}

type CrowdSecTestInput struct {
	Body struct {
		URL    string `json:"url"`
		APIKey string `json:"api_key,omitempty"`
	}
}

type CrowdSecTestResponse struct {
	Body struct {
		OK      bool   `json:"ok"`
		Message string `json:"message"`
	}
}

type IPBansListResponse struct {
	Body struct {
		Bans []security.IPBan `json:"bans"`
	}
}

type BanIPInput struct {
	Body struct {
		IP              string `json:"ip" minLength:"3" maxLength:"64"`
		Reason          string `json:"reason,omitempty" maxLength:"200"`
		DurationMinutes int    `json:"duration_minutes,omitempty" minimum:"0" maximum:"525600"`
	}
}

type UnbanIPInput struct {
	IP string `path:"ip"`
}

type BanActionResponse struct {
	Body struct {
		OK bool `json:"ok"`
	}
}

func loadCurrentNetworkConfig(ctx context.Context, st *store.Store, baseCfg config.Config) (config.NetworkConfig, error) {
	if st != nil {
		raw, err := st.GetSetting(ctx, config.NetworkConfigSettingKey)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			return config.NetworkConfig{}, err
		}
		if err == nil && strings.TrimSpace(raw) != "" {
			var stored config.NetworkConfig
			if err := json.Unmarshal([]byte(raw), &stored); err != nil {
				return config.NetworkConfig{}, err
			}
			stored.EdgeMode = config.NormalizeEdgeMode(stored.EdgeMode)
			stored.HasCFAPIToken = strings.TrimSpace(stored.CFAPIToken) != ""
			stored.HasCrowdSecAPIKey = strings.TrimSpace(stored.CrowdSecAPIKey) != ""
			stored.HasTSNetAuthKey = strings.TrimSpace(stored.TSNetAuthKey) != ""
			if strings.TrimSpace(stored.TSNetHostname) == "" {
				stored.TSNetHostname = tsnode.DefaultHostname
			}
			return stored, nil
		}
	}
	return config.NetworkConfigFromConfig(baseCfg), nil
}

func maskNetworkConfig(cfg config.NetworkConfig, runtimeNet *runtimeNetwork, restartRequired bool) config.NetworkConfig {
	out := cfg
	out.EdgeMode = config.NormalizeEdgeMode(out.EdgeMode)
	out.HasCFAPIToken = strings.TrimSpace(cfg.CFAPIToken) != ""
	out.CFAPIToken = ""
	out.HasCrowdSecAPIKey = strings.TrimSpace(cfg.CrowdSecAPIKey) != ""
	out.CrowdSecAPIKey = ""
	out.HasTSNetAuthKey = strings.TrimSpace(cfg.TSNetAuthKey) != ""
	out.TSNetAuthKey = ""
	if strings.TrimSpace(out.TSNetHostname) == "" {
		out.TSNetHostname = tsnode.DefaultHostname
	}
	out.ActiveEdgeMode = runtimeNet.ActiveMode()
	out.RestartRequired = restartRequired
	return out
}

func registerNetworkAdminRoutes(api huma.API, baseCfg config.Config, st *store.Store, runtimeNet *runtimeNetwork, airlockCtrl AirlockController) {
	huma.Register(api, huma.Operation{
		OperationID: "admin-get-network-config",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/network/config",
		Summary:     "Get server network and access mode configuration (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*NetworkConfigResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}

		cfg, err := loadCurrentNetworkConfig(ctx, st, baseCfg)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load network configuration", err)
		}
		restartRequired := runtimeNet.RestartRequiredFor(cfg)
		return &NetworkConfigResponse{
			Body: maskNetworkConfig(cfg, runtimeNet, restartRequired),
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-network-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/network/config",
		Summary:     "Update server network and access mode configuration (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateNetworkConfigInput) (*NetworkConfigResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}

		existing, err := loadCurrentNetworkConfig(ctx, st, baseCfg)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load existing network configuration", err)
		}

		mode := config.NormalizeEdgeMode(config.EdgeMode(in.Body.EdgeMode))
		switch mode {
		case config.EdgeModeLocal, config.EdgeModeACME, config.EdgeModeProxy, config.EdgeModeTailscale:
		default:
			return nil, huma.Error422UnprocessableEntity(
				fmt.Sprintf("invalid edge_mode %q: must be one of local, acme, proxy, tailscale", in.Body.EdgeMode),
			)
		}

		publicURL := strings.TrimRight(strings.TrimSpace(in.Body.PublicURL), "/")
		if publicURL != "" {
			lower := strings.ToLower(publicURL)
			if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
				return nil, huma.Error422UnprocessableEntity("public_url must start with http:// or https://")
			}
		}

		trustedRaw := strings.TrimSpace(in.Body.TrustedProxies)
		parsedTrusted, err := config.ParseCIDRs(trustedRaw)
		if err != nil {
			return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("invalid trusted_proxies: %v", err))
		}
		effectiveTrusted := parsedTrusted
		if len(effectiveTrusted) == 0 {
			effectiveTrusted = config.DefaultTrustedProxiesForMode(mode)
		}

		allowlistRaw := strings.TrimSpace(in.Body.IPAllowlist)
		parsedAllowlist, err := config.ParseCIDRs(allowlistRaw)
		if err != nil {
			return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("invalid ip_allowlist: %v", err))
		}
		blocklistRaw := strings.TrimSpace(in.Body.IPBlocklist)
		parsedBlocklist, err := config.ParseCIDRs(blocklistRaw)
		if err != nil {
			return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("invalid ip_blocklist: %v", err))
		}

		domain := strings.TrimSpace(in.Body.Domain)
		if mode == config.EdgeModeACME {
			if domain == "" {
				return nil, huma.Error422UnprocessableEntity("domain is required when edge_mode is acme")
			}
			if strings.Contains(domain, "*") {
				return nil, huma.Error422UnprocessableEntity("domain must be a concrete hostname (e.g. lune.example.com); enable acme_wildcard to issue a wildcard certificate")
			}
		}

		acmeEmail := strings.TrimSpace(in.Body.ACMEEmail)
		dnsProvider := strings.ToLower(strings.TrimSpace(in.Body.ACMEDNSProvider))
		if dnsProvider != "" && dnsProvider != "cloudflare" {
			return nil, huma.Error422UnprocessableEntity(
				fmt.Sprintf("unsupported acme_dns_provider %q: supported values are empty or \"cloudflare\"", dnsProvider),
			)
		}

		cfToken := strings.TrimSpace(in.Body.CFAPIToken)
		if cfToken == "" || cfToken == maskedCFTokenValue {
			cfToken = strings.TrimSpace(existing.CFAPIToken)
		}
		if dnsProvider == "cloudflare" && cfToken == "" {
			return nil, huma.Error422UnprocessableEntity("cf_api_token is required when acme_dns_provider is cloudflare")
		}

		acmeWildcard := in.Body.ACMEWildcard
		if mode == config.EdgeModeACME && acmeWildcard {
			if dnsProvider == "" {
				return nil, huma.Error422UnprocessableEntity("acme_wildcard requires DNS-01 validation (select Cloudflare DNS-01)")
			}
			if _, err := config.WildcardDomainFor(domain); err != nil {
				return nil, huma.Error422UnprocessableEntity(err.Error())
			}
		}

		crowdsecURL := strings.TrimRight(strings.TrimSpace(in.Body.CrowdSecURL), "/")
		crowdsecAPIKey := strings.TrimSpace(in.Body.CrowdSecAPIKey)
		if crowdsecAPIKey == "" || crowdsecAPIKey == maskedCFTokenValue {
			crowdsecAPIKey = strings.TrimSpace(existing.CrowdSecAPIKey)
		}
		if in.Body.CrowdSecEnabled {
			validURL, err := security.ValidateCrowdSecURL(crowdsecURL)
			if err != nil {
				return nil, huma.Error422UnprocessableEntity(err.Error())
			}
			crowdsecURL = validURL
			if crowdsecAPIKey == "" {
				return nil, huma.Error422UnprocessableEntity("crowdsec_api_key is required when CrowdSec is enabled")
			}
		} else if crowdsecURL != "" {
			validURL, err := security.ValidateCrowdSecURL(crowdsecURL)
			if err != nil {
				return nil, huma.Error422UnprocessableEntity(err.Error())
			}
			crowdsecURL = validURL
		}

		airlockEnabled := existing.AirlockEnabled
		if in.Body.AirlockEnabled != nil {
			airlockEnabled = *in.Body.AirlockEnabled
		}
		if mode == config.EdgeModeLocal || mode == config.EdgeModeTailscale {
			airlockEnabled = false
		}
		airlockBlockAdmin := existing.AirlockBlockAdmin
		if !existing.AirlockEnabled && in.Body.AirlockBlockAdmin == nil {
			airlockBlockAdmin = true
		}
		if in.Body.AirlockBlockAdmin != nil {
			airlockBlockAdmin = *in.Body.AirlockBlockAdmin
		}
		airlockRequireApproval := existing.AirlockRequireApproval
		if in.Body.AirlockRequireApproval != nil {
			airlockRequireApproval = *in.Body.AirlockRequireApproval
		}
		airlockMaxDevices := existing.AirlockMaxDevicesPerUser
		if airlockMaxDevices <= 0 {
			airlockMaxDevices = airlock.DefaultMaxDevicesPerUser
		}
		if in.Body.AirlockMaxDevicesPerUser != nil {
			airlockMaxDevices = *in.Body.AirlockMaxDevicesPerUser
		}

		// Prevent admin lockout when enabling Airlock with admin blocking or LAN-only admin mode.
		if airlockEnabled && airlockBlockAdmin {
			if airlockDeviceFromContext(ctx) != "" {
				return nil, huma.Error422UnprocessableEntity(
					"cannot block admin routes through Airlock from an Airlock session — connect via LAN (:5863) or Tailscale first",
				)
			}
			if callerIP, err := netip.ParseAddr(strings.TrimSpace(clientIPFromContext(ctx))); err == nil {
				callerIP = callerIP.Unmap()
				if !security.IsPrivateOrLocalIP(callerIP) {
					return nil, huma.Error422UnprocessableEntity(
						fmt.Sprintf("cannot enable Airlock with admin routes blocked from public IP %s — connect via LAN or disable 'Block admin routes through Airlock'", callerIP.String()),
					)
				}
			}
		} else if !airlockEnabled && in.Body.AdminLANOnly {
			if callerIP, err := netip.ParseAddr(strings.TrimSpace(clientIPFromContext(ctx))); err == nil {
				callerIP = callerIP.Unmap()
				inAllow := false
				for _, p := range parsedAllowlist {
					if p.Contains(callerIP) {
						inAllow = true
						break
					}
				}
				if !security.IsPrivateOrLocalIP(callerIP) && !inAllow {
					return nil, huma.Error422UnprocessableEntity(
						fmt.Sprintf("cannot enable LAN-only Admin Console from public IP %s unless it is added to IP Allowlist first", callerIP.String()),
					)
				}
			}
		}

		tsnetHostname, err := tsnode.ValidateHostname(in.Body.TSNetHostname)
		if err != nil {
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		tsnetControlURL, err := tsnode.ValidateControlURL(in.Body.TSNetControlURL)
		if err != nil {
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		tsnetAuthKey := strings.TrimSpace(in.Body.TSNetAuthKey)
		if tsnetAuthKey == "" || tsnetAuthKey == maskedCFTokenValue {
			tsnetAuthKey = strings.TrimSpace(existing.TSNetAuthKey)
		}
		tsnetEnabled := mode != config.EdgeModeLocal && in.Body.TSNetEnabled

		toStore := config.NetworkConfig{
			EdgeMode:                 mode,
			PublicURL:                publicURL,
			TrustedProxies:           trustedRaw,
			Domain:                   domain,
			ACMEEmail:                acmeEmail,
			ACMEStaging:              in.Body.ACMEStaging,
			ACMEWildcard:             acmeWildcard,
			ACMEDNSProvider:          dnsProvider,
			CFAPIToken:               cfToken,
			HasCFAPIToken:            cfToken != "",
			AdminLANOnly:             in.Body.AdminLANOnly,
			IPAllowlist:              allowlistRaw,
			IPBlocklist:              blocklistRaw,
			CrowdSecEnabled:          in.Body.CrowdSecEnabled,
			CrowdSecURL:              crowdsecURL,
			CrowdSecAPIKey:           crowdsecAPIKey,
			HasCrowdSecAPIKey:        crowdsecAPIKey != "",
			AirlockEnabled:           airlockEnabled,
			AirlockBlockAdmin:        airlockBlockAdmin,
			AirlockRequireApproval:   airlockRequireApproval,
			AirlockMaxDevicesPerUser: airlockMaxDevices,
			TSNetEnabled:             tsnetEnabled,
			TSNetHostname:            tsnetHostname,
			TSNetAuthKey:             tsnetAuthKey,
			HasTSNetAuthKey:          tsnetAuthKey != "",
			TSNetControlURL:          tsnetControlURL,
		}

		raw, err := json.Marshal(toStore)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to encode network configuration", err)
		}
		// Write airlock-runtime.env BEFORE updating SQLite so a disk error can never leave
		// the database claiming Airlock is on while the supervisor file says off.
		if baseCfg.DataDir != "" {
			if err := config.WriteAirlockRuntimeEnv(baseCfg.DataDir, toStore, parsedTrusted); err != nil {
				return nil, huma.Error500InternalServerError("failed to persist Airlock runtime configuration", err)
			}
		}
		if err := st.SetSetting(ctx, config.NetworkConfigSettingKey, string(raw)); err != nil {
			return nil, huma.Error500InternalServerError("failed to save network configuration", err)
		}
		if airlockCtrl != nil {
			_ = airlockCtrl.UpdateConfig(ctx, airlock.RuntimeConfig{
				BlockAdminRoutes:     toStore.AirlockBlockAdmin,
				RequireAdminApproval: toStore.AirlockRequireApproval,
				MaxDevicesPerUser:    toStore.AirlockMaxDevicesPerUser,
			})
		}

		restartRequired := runtimeNet.RestartRequiredFor(toStore)
		runtimeNet.ApplyLive(toStore, effectiveTrusted, parsedAllowlist, parsedBlocklist, restartRequired)

		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.network_config_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    fmt.Sprintf("edge_mode=%s airlock=%t admin_lan_only=%t crowdsec=%t tsnet=%t restart_required=%t", toStore.EdgeMode, toStore.AirlockEnabled, toStore.AdminLANOnly, toStore.CrowdSecEnabled, toStore.TSNetEnabled, restartRequired),
		})

		return &NetworkConfigResponse{
			Body: maskNetworkConfig(toStore, runtimeNet, restartRequired),
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-tailscale-status",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/network/tailscale/status",
		Summary:     "Get live embedded Tailscale (tsnet) node status (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*TailscaleStatusResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		out := &TailscaleStatusResponse{}
		if runtimeNet != nil && runtimeNet.tsNode != nil {
			out.Body = runtimeNet.tsNode.Status()
		} else {
			out.Body = tsnode.NodeStatus{
				BackendState:     tsnode.StateStopped,
				Hostname:         tsnode.DefaultHostname,
				TailscaleIPs:     []string{},
				ExternalDetected: tsnode.DetectExternalTailscale(),
			}
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-logout-tailscale",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/network/tailscale/logout",
		Summary:     "Sign out and reset the embedded Tailscale (tsnet) node state (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*BanActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if runtimeNet != nil && runtimeNet.tsNode != nil {
			if err := runtimeNet.tsNode.Logout(ctx); err != nil {
				return nil, huma.Error500InternalServerError("failed to log out Tailscale node", err)
			}
		}
		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.tailscale_logout",
			ActorID:   actor.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    "logged out and reset embedded Tailscale node state",
		})
		out := &BanActionResponse{}
		out.Body.OK = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-crowdsec-status",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/network/crowdsec/status",
		Summary:     "Get live CrowdSec LAPI bouncer status (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*CrowdSecStatusResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		out := &CrowdSecStatusResponse{}
		if runtimeNet != nil && runtimeNet.crowdsec != nil {
			out.Body = runtimeNet.crowdsec.Status()
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-test-crowdsec",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/network/crowdsec/test",
		Summary:     "Test connectivity and API key against a CrowdSec LAPI instance (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *CrowdSecTestInput) (*CrowdSecTestResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		existing, err := loadCurrentNetworkConfig(ctx, st, baseCfg)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load network configuration", err)
		}
		testURL := strings.TrimSpace(in.Body.URL)
		if testURL == "" {
			testURL = strings.TrimSpace(existing.CrowdSecURL)
		}
		testKey := strings.TrimSpace(in.Body.APIKey)
		if testKey == "" || testKey == maskedCFTokenValue {
			testKey = strings.TrimSpace(existing.CrowdSecAPIKey)
		}
		okConn, msg := security.TestCrowdSecConnection(ctx, testURL, testKey, version.Version)
		out := &CrowdSecTestResponse{}
		out.Body.OK = okConn
		out.Body.Message = msg
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-ip-bans",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/security/bans",
		Summary:     "List currently active automatic and manual IP bans (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*IPBansListResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		out := &IPBansListResponse{}
		if runtimeNet != nil && runtimeNet.edgeGuard != nil {
			out.Body.Bans = runtimeNet.edgeGuard.ListBans()
		} else {
			out.Body.Bans = []security.IPBan{}
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-ban-ip",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/security/bans",
		Summary:     "Manually ban an IP address (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *BanIPInput) (*BanActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if runtimeNet == nil || runtimeNet.edgeGuard == nil {
			return nil, huma.Error500InternalServerError("edge security guard unavailable")
		}
		dur := time.Duration(in.Body.DurationMinutes) * time.Minute
		if err := runtimeNet.edgeGuard.BanIP(in.Body.IP, in.Body.Reason, dur); err != nil {
			return nil, huma.Error422UnprocessableEntity(err.Error())
		}
		out := &BanActionResponse{}
		out.Body.OK = true
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-unban-ip",
		Method:      http.MethodDelete,
		Path:        "/api/v1/admin/security/bans/{ip}",
		Summary:     "Remove an active IP ban (admin only)",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UnbanIPInput) (*BanActionResponse, error) {
		actor, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if actor.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		if runtimeNet != nil && runtimeNet.edgeGuard != nil {
			runtimeNet.edgeGuard.UnbanIP(in.IP)
		}
		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "admin.ip_unbanned",
			ActorID:   actor.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    fmt.Sprintf("unbanned IP %s", in.IP),
		})
		out := &BanActionResponse{}
		out.Body.OK = true
		return out, nil
	})
}

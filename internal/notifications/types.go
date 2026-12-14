package notifications

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/mail"
	"net/url"
	"sort"
	"strings"
	"time"
)

const (
	ProviderDiscord  = "discord"
	ProviderNtfy     = "ntfy"
	ProviderPushover = "pushover"
	ProviderSMTP     = "smtp"
	ProviderWebhook  = "webhook"

	EventRequestSubmitted      = "request.submitted"
	EventRequestApproved       = "request.approved"
	EventRequestDeclined       = "request.declined"
	EventRequestAvailable      = "request.available"
	EventMediaAdded            = "media.added"
	EventScanError             = "scan.error"
	EventSecurityIPBanned      = "security.ip_banned"
	EventSecurityAirlockDevice = "security.airlock_device"
	EventTest                  = "test"

	SeverityInfo    = "info"
	SeveritySuccess = "success"
	SeverityWarning = "warning"
	SeverityError   = "error"

	maskedSecretSentinel = "••••••••"
)

var (
	ErrNotFound          = errors.New("notification channel not found")
	ErrValidation        = errors.New("invalid notification channel configuration")
	ErrAddressNotAllowed = errors.New("destination address is not allowed")
)

// EventDefinition describes a subscribable notification event for API/UI discovery.
type EventDefinition struct {
	Type        string `json:"type"`
	Category    string `json:"category"`
	Label       string `json:"label"`
	Description string `json:"description"`
}

// AvailableEvents returns all subscribable notification events in display order.
func AvailableEvents() []EventDefinition {
	return []EventDefinition{
		{
			Type:        EventRequestSubmitted,
			Category:    "requests",
			Label:       "Request Submitted",
			Description: "A member submitted a new movie or series request awaiting review.",
		},
		{
			Type:        EventRequestApproved,
			Category:    "requests",
			Label:       "Request Approved",
			Description: "A media request was approved or auto-approved for download.",
		},
		{
			Type:        EventRequestDeclined,
			Category:    "requests",
			Label:       "Request Declined",
			Description: "An administrator declined a media request.",
		},
		{
			Type:        EventRequestAvailable,
			Category:    "requests",
			Label:       "Request Available",
			Description: "A requested title was scanned into a library and is ready to watch.",
		},
		{
			Type:        EventMediaAdded,
			Category:    "library",
			Label:       "Media Added",
			Description: "New movies or episodes were added after a library scan.",
		},
		{
			Type:        EventScanError,
			Category:    "library",
			Label:       "Scan Errors",
			Description: "A library scan completed with probe, walk, or indexing errors.",
		},
		{
			Type:        EventSecurityIPBanned,
			Category:    "security",
			Label:       "IP Banned",
			Description: "An IP address was banned by EdgeGuard or an administrator.",
		},
		{
			Type:        EventSecurityAirlockDevice,
			Category:    "security",
			Label:       "Airlock Device Admission",
			Description: "A device was admitted, queued for approval, or locked out at the Airlock gate.",
		},
	}
}

var validEvents = func() map[string]struct{} {
	m := make(map[string]struct{})
	for _, def := range AvailableEvents() {
		m[def.Type] = struct{}{}
	}
	return m
}()

// EventField is a structured key/value detail attached to a notification event.
type EventField struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Event is an outbound notification payload dispatched to matching channels.
type Event struct {
	ID        string         `json:"id"`
	Type      string         `json:"type"`
	Title     string         `json:"title"`
	Message   string         `json:"message"`
	Severity  string         `json:"severity"`
	Timestamp time.Time      `json:"timestamp"`
	URL       string         `json:"url,omitempty"`
	ImageURL  string         `json:"image_url,omitempty"`
	Fields    []EventField   `json:"fields,omitempty"`
	Data      map[string]any `json:"data,omitempty"`
}

// ScanErrorSample carries a path/message pair from library scan errors without importing library.
type ScanErrorSample struct {
	Path    string
	Message string
}

// ChannelConfig holds provider-specific configuration. Secret fields are cleared on read
// with corresponding Has* booleans populated.
type ChannelConfig struct {
	// Discord
	WebhookURL     string `json:"webhook_url,omitempty"`
	HasWebhookURL  bool   `json:"has_webhook_url,omitempty"`
	WebhookURLHint string `json:"webhook_url_hint,omitempty"`
	Username       string `json:"username,omitempty"`
	AvatarURL      string `json:"avatar_url,omitempty"`

	// ntfy
	ServerURL   string `json:"server_url,omitempty"`
	Topic       string `json:"topic,omitempty"`
	Token       string `json:"token,omitempty"`
	HasToken    bool   `json:"has_token,omitempty"`
	Password    string `json:"password,omitempty"`
	HasPassword bool   `json:"has_password,omitempty"`
	Priority    *int   `json:"priority,omitempty"`
	Tags        string `json:"tags,omitempty"`

	// Pushover
	APIToken    string `json:"api_token,omitempty"`
	HasAPIToken bool   `json:"has_api_token,omitempty"`
	UserKey     string `json:"user_key,omitempty"`
	HasUserKey  bool   `json:"has_user_key,omitempty"`
	Device      string `json:"device,omitempty"`
	Sound       string `json:"sound,omitempty"`

	// SMTP / Email
	Host          string `json:"host,omitempty"`
	Port          int    `json:"port,omitempty"`
	From          string `json:"from,omitempty"`
	To            string `json:"to,omitempty"`
	TLSMode       string `json:"tls_mode,omitempty"` // "starttls" | "tls" | "none"
	SkipTLSVerify bool   `json:"skip_tls_verify,omitempty"`

	// Generic Signed Webhook
	URL       string            `json:"url,omitempty"`
	Secret    string            `json:"secret,omitempty"`
	HasSecret bool              `json:"has_secret,omitempty"`
	Headers   map[string]string `json:"headers,omitempty"`
}

// Channel is the API/domain representation of a configured notification channel.
type Channel struct {
	ID         string        `json:"id"`
	Name       string        `json:"name"`
	Provider   string        `json:"provider"`
	Enabled    bool          `json:"enabled"`
	Events     []string      `json:"events"`
	Config     ChannelConfig `json:"config"`
	LastEvent  string        `json:"last_event,omitempty"`
	LastSentAt *time.Time    `json:"last_sent_at,omitempty"`
	LastError  string        `json:"last_error,omitempty"`
	CreatedAt  time.Time     `json:"created_at"`
	UpdatedAt  time.Time     `json:"updated_at"`
}

// TestResult reports the synchronous outcome of testing a notification channel.
type TestResult struct {
	OK         bool   `json:"ok"`
	StatusCode int    `json:"status_code,omitempty"`
	LatencyMS  int64  `json:"latency_ms"`
	Error      string `json:"error,omitempty"`
}

// Masked returns a copy of ChannelConfig with all secret values removed and Has* flags set.
func (c ChannelConfig) Masked(provider string) ChannelConfig {
	out := c
	switch provider {
	case ProviderDiscord:
		out.HasWebhookURL = strings.TrimSpace(c.WebhookURL) != ""
		if out.HasWebhookURL {
			out.WebhookURLHint = maskWebhookURLHint(c.WebhookURL)
		}
		out.WebhookURL = ""
	case ProviderNtfy:
		out.HasToken = strings.TrimSpace(c.Token) != ""
		out.Token = ""
		out.HasPassword = strings.TrimSpace(c.Password) != ""
		out.Password = ""
	case ProviderPushover:
		out.HasAPIToken = strings.TrimSpace(c.APIToken) != ""
		out.APIToken = ""
		out.HasUserKey = strings.TrimSpace(c.UserKey) != ""
		out.UserKey = ""
	case ProviderSMTP:
		out.HasPassword = strings.TrimSpace(c.Password) != ""
		out.Password = ""
	case ProviderWebhook:
		out.HasSecret = strings.TrimSpace(c.Secret) != ""
		out.Secret = ""
		if len(c.Headers) > 0 {
			maskedHeaders := make(map[string]string, len(c.Headers))
			for k, v := range c.Headers {
				if isSensitiveHeaderName(k) && strings.TrimSpace(v) != "" {
					maskedHeaders[k] = maskedSecretSentinel
				} else {
					maskedHeaders[k] = v
				}
			}
			out.Headers = maskedHeaders
		}
	}
	return out
}

func isSensitiveHeaderName(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "authorization", "proxy-authorization", "x-api-key", "api-key", "x-auth-token", "cookie", "x-webhook-secret":
		return true
	default:
		return false
	}
}

func maskWebhookURLHint(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	p := strings.TrimRight(u.Path, "/")
	tail := ""
	if len(p) > 4 {
		tail = p[len(p)-4:]
	}
	if tail != "" {
		return fmt.Sprintf("%s://%s/...%s", u.Scheme, u.Host, tail)
	}
	return fmt.Sprintf("%s://%s", u.Scheme, u.Host)
}

func sameOrigin(a, b string) bool {
	ua, err := url.Parse(strings.TrimSpace(a))
	if err != nil || ua.Scheme == "" || ua.Host == "" {
		return false
	}
	ub, err := url.Parse(strings.TrimSpace(b))
	if err != nil || ub.Scheme == "" || ub.Host == "" {
		return false
	}
	return strings.EqualFold(ua.Scheme, ub.Scheme) && strings.EqualFold(ua.Host, ub.Host)
}

func isSecretUnchanged(incoming string) bool {
	t := strings.TrimSpace(incoming)
	return t == "" || t == maskedSecretSentinel
}

func normalizeEvents(events []string) ([]string, error) {
	seen := make(map[string]struct{}, len(events))
	out := make([]string, 0, len(events))
	for _, ev := range events {
		e := strings.TrimSpace(ev)
		if e == "" {
			continue
		}
		if _, ok := validEvents[e]; !ok {
			return nil, fmt.Errorf("%w: unknown event type %q", ErrValidation, e)
		}
		if _, dup := seen[e]; dup {
			continue
		}
		seen[e] = struct{}{}
		out = append(out, e)
	}
	sort.Strings(out)
	return out, nil
}

func validateHTTPURL(raw, fieldName string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", fmt.Errorf("%w: %s is required", ErrValidation, fieldName)
	}
	u, err := url.Parse(trimmed)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", fmt.Errorf("%w: %s must be a valid http:// or https:// URL", ErrValidation, fieldName)
	}
	return trimmed, nil
}

func hasCRLF(s string) bool {
	return strings.ContainsAny(s, "\r\n")
}

// normalizeAndValidateConfig merges preserved secrets from existing (when updating the same provider)
// and validates provider-specific settings.
func normalizeAndValidateConfig(provider string, incoming ChannelConfig, existing *ChannelConfig) (ChannelConfig, error) {
	var out ChannelConfig
	switch provider {
	case ProviderDiscord:
		out.Username = strings.TrimSpace(incoming.Username)
		out.AvatarURL = strings.TrimSpace(incoming.AvatarURL)
		if out.AvatarURL != "" {
			if _, err := validateHTTPURL(out.AvatarURL, "avatar_url"); err != nil {
				return ChannelConfig{}, err
			}
		}
		if isSecretUnchanged(incoming.WebhookURL) {
			if existing != nil {
				out.WebhookURL = existing.WebhookURL
			}
		} else {
			out.WebhookURL = strings.TrimSpace(incoming.WebhookURL)
		}
		validated, err := validateHTTPURL(out.WebhookURL, "webhook_url")
		if err != nil {
			return ChannelConfig{}, err
		}
		out.WebhookURL = validated

	case ProviderNtfy:
		srv := strings.TrimRight(strings.TrimSpace(incoming.ServerURL), "/")
		if srv == "" {
			srv = "https://ntfy.sh"
		}
		validated, err := validateHTTPURL(srv, "server_url")
		if err != nil {
			return ChannelConfig{}, err
		}
		out.ServerURL = strings.TrimRight(validated, "/")
		out.Topic = strings.Trim(strings.TrimSpace(incoming.Topic), "/")
		if out.Topic == "" || strings.ContainsAny(out.Topic, " \t\r\n?#") {
			return ChannelConfig{}, fmt.Errorf("%w: ntfy topic is required and must not contain spaces or query characters", ErrValidation)
		}
		out.Username = strings.TrimSpace(incoming.Username)
		out.Tags = strings.TrimSpace(incoming.Tags)
		if incoming.Priority != nil {
			p := *incoming.Priority
			if p < 1 || p > 5 {
				return ChannelConfig{}, fmt.Errorf("%w: ntfy priority must be between 1 and 5", ErrValidation)
			}
			out.Priority = &p
		}
		sameSrv := existing != nil && sameOrigin(out.ServerURL, existing.ServerURL)
		if isSecretUnchanged(incoming.Token) {
			if sameSrv {
				out.Token = existing.Token
			}
		} else {
			out.Token = strings.TrimSpace(incoming.Token)
		}
		if isSecretUnchanged(incoming.Password) {
			if sameSrv && out.Username != "" {
				out.Password = existing.Password
			}
		} else {
			out.Password = strings.TrimSpace(incoming.Password)
		}

	case ProviderPushover:
		out.Device = strings.TrimSpace(incoming.Device)
		out.Sound = strings.TrimSpace(incoming.Sound)
		if incoming.Priority != nil {
			p := *incoming.Priority
			if p < -2 || p > 1 {
				return ChannelConfig{}, fmt.Errorf("%w: pushover priority must be between -2 and 1", ErrValidation)
			}
			out.Priority = &p
		}
		if isSecretUnchanged(incoming.APIToken) {
			if existing != nil {
				out.APIToken = existing.APIToken
			}
		} else {
			out.APIToken = strings.TrimSpace(incoming.APIToken)
		}
		if isSecretUnchanged(incoming.UserKey) {
			if existing != nil {
				out.UserKey = existing.UserKey
			}
		} else {
			out.UserKey = strings.TrimSpace(incoming.UserKey)
		}
		if out.APIToken == "" {
			return ChannelConfig{}, fmt.Errorf("%w: pushover api_token is required", ErrValidation)
		}
		if out.UserKey == "" {
			return ChannelConfig{}, fmt.Errorf("%w: pushover user_key is required", ErrValidation)
		}

	case ProviderSMTP:
		out.Host = strings.TrimSpace(incoming.Host)
		if out.Host == "" || hasCRLF(out.Host) {
			return ChannelConfig{}, fmt.Errorf("%w: smtp host is required", ErrValidation)
		}
		out.Port = incoming.Port
		if out.Port == 0 {
			out.Port = 587
		}
		if out.Port < 1 || out.Port > 65535 {
			return ChannelConfig{}, fmt.Errorf("%w: smtp port must be between 1 and 65535", ErrValidation)
		}
		mode := strings.ToLower(strings.TrimSpace(incoming.TLSMode))
		if mode == "" {
			if out.Port == 465 {
				mode = "tls"
			} else {
				mode = "starttls"
			}
		}
		if mode != "starttls" && mode != "tls" && mode != "none" {
			return ChannelConfig{}, fmt.Errorf("%w: smtp tls_mode must be 'starttls', 'tls', or 'none'", ErrValidation)
		}
		out.TLSMode = mode
		out.SkipTLSVerify = incoming.SkipTLSVerify
		out.Username = strings.TrimSpace(incoming.Username)
		sameHost := existing != nil && strings.EqualFold(out.Host, existing.Host)
		if isSecretUnchanged(incoming.Password) {
			if sameHost && out.Username != "" {
				out.Password = existing.Password
			}
		} else {
			out.Password = incoming.Password
		}
		out.From = strings.TrimSpace(incoming.From)
		if out.From == "" || hasCRLF(out.From) {
			return ChannelConfig{}, fmt.Errorf("%w: smtp from address is required", ErrValidation)
		}
		if _, err := mail.ParseAddress(out.From); err != nil {
			return ChannelConfig{}, fmt.Errorf("%w: invalid smtp from address: %v", ErrValidation, err)
		}
		recipients, err := parseEmailRecipients(incoming.To)
		if err != nil {
			return ChannelConfig{}, err
		}
		out.To = strings.Join(recipients, ", ")

	case ProviderWebhook:
		validated, err := validateHTTPURL(incoming.URL, "url")
		if err != nil {
			return ChannelConfig{}, err
		}
		out.URL = validated
		sameTarget := existing != nil && sameOrigin(out.URL, existing.URL)
		if isSecretUnchanged(incoming.Secret) {
			if sameTarget {
				out.Secret = existing.Secret
			}
		} else {
			out.Secret = strings.TrimSpace(incoming.Secret)
		}
		if len(incoming.Headers) > 0 {
			if len(incoming.Headers) > 20 {
				return ChannelConfig{}, fmt.Errorf("%w: at most 20 custom headers are allowed", ErrValidation)
			}
			out.Headers = make(map[string]string, len(incoming.Headers))
			for k, v := range incoming.Headers {
				kk := strings.TrimSpace(k)
				vv := strings.TrimSpace(v)
				if kk == "" {
					continue
				}
				if hasCRLF(kk) || hasCRLF(vv) {
					return ChannelConfig{}, fmt.Errorf("%w: custom header contains invalid characters", ErrValidation)
				}
				lower := strings.ToLower(kk)
				if lower == "host" || lower == "content-length" || strings.HasPrefix(lower, "x-lune-") {
					return ChannelConfig{}, fmt.Errorf("%w: header %q is reserved", ErrValidation, kk)
				}
				if isSensitiveHeaderName(kk) && isSecretUnchanged(vv) {
					if sameTarget && existing != nil {
						if prevVal, ok := existing.Headers[kk]; ok && strings.TrimSpace(prevVal) != "" {
							out.Headers[kk] = prevVal
						}
					}
					continue
				}
				out.Headers[kk] = vv
			}
		}

	default:
		return ChannelConfig{}, fmt.Errorf("%w: unsupported provider %q", ErrValidation, provider)
	}

	return out, nil
}

func parseEmailRecipients(raw string) ([]string, error) {
	parts := strings.Split(raw, ",")
	var out []string
	for _, p := range parts {
		addrStr := strings.TrimSpace(p)
		if addrStr == "" {
			continue
		}
		if hasCRLF(addrStr) {
			return nil, fmt.Errorf("%w: invalid recipient address", ErrValidation)
		}
		parsed, err := mail.ParseAddress(addrStr)
		if err != nil || parsed.Address == "" {
			return nil, fmt.Errorf("%w: invalid recipient email %q", ErrValidation, addrStr)
		}
		out = append(out, parsed.Address)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: at least one smtp recipient (to) is required", ErrValidation)
	}
	return out, nil
}

func decodeChannelConfig(raw string) ChannelConfig {
	var cfg ChannelConfig
	if strings.TrimSpace(raw) != "" {
		_ = json.Unmarshal([]byte(raw), &cfg)
	}
	return cfg
}

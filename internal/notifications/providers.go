package notifications

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/LuneServer/lune/internal/urlredact"
	"github.com/LuneServer/lune/internal/version"
)

const defaultPushoverEndpoint = "https://api.pushover.net/1/messages.json"

type deliveryError struct {
	statusCode int
	retryable  bool
	msg        string
}

func (e *deliveryError) Error() string { return e.msg }

// SignWebhookPayload computes the X-Lune-Signature-256 header value:
// "sha256=<hex(HMAC-SHA256(secret, "<timestamp>.<rawBody>"))>".
func SignWebhookPayload(secret string, timestamp int64, body []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(strconv.FormatInt(timestamp, 10)))
	mac.Write([]byte("."))
	mac.Write(body)
	return "sha256=" + hex.EncodeToString(mac.Sum(nil))
}

func userAgentString() string {
	v := strings.TrimSpace(version.Version)
	if v == "" {
		v = "dev"
	}
	return "Lune/" + v
}

func discordColor(severity string) int {
	switch severity {
	case SeveritySuccess:
		return 0x34D399
	case SeverityWarning:
		return 0xF59E0B
	case SeverityError:
		return 0xEF4444
	default:
		return 0x64D2FF // Lunar Blue
	}
}

func deliverDiscord(ctx context.Context, client *http.Client, cfg ChannelConfig, ev Event) (int, error) {
	type discordField struct {
		Name   string `json:"name"`
		Value  string `json:"value"`
		Inline bool   `json:"inline"`
	}
	type discordThumb struct {
		URL string `json:"url"`
	}
	type discordFooter struct {
		Text string `json:"text"`
	}
	type discordEmbed struct {
		Title       string         `json:"title"`
		Description string         `json:"description,omitempty"`
		URL         string         `json:"url,omitempty"`
		Color       int            `json:"color"`
		Timestamp   string         `json:"timestamp"`
		Fields      []discordField `json:"fields,omitempty"`
		Thumbnail   *discordThumb  `json:"thumbnail,omitempty"`
		Footer      discordFooter  `json:"footer"`
	}
	type discordPayload struct {
		Username  string         `json:"username,omitempty"`
		AvatarURL string         `json:"avatar_url,omitempty"`
		Embeds    []discordEmbed `json:"embeds"`
	}

	fields := make([]discordField, 0, len(ev.Fields))
	for _, f := range ev.Fields {
		if strings.TrimSpace(f.Name) == "" || strings.TrimSpace(f.Value) == "" {
			continue
		}
		fields = append(fields, discordField{
			Name:   truncate(f.Name, 256),
			Value:  truncate(f.Value, 1024),
			Inline: len(f.Value) <= 48,
		})
	}
	embed := discordEmbed{
		Title:       truncate(ev.Title, 256),
		Description: truncate(ev.Message, 4096),
		URL:         ev.URL,
		Color:       discordColor(ev.Severity),
		Timestamp:   ev.Timestamp.UTC().Format(time.RFC3339),
		Fields:      fields,
		Footer:      discordFooter{Text: "Lune Media Server"},
	}
	if ev.ImageURL != "" {
		embed.Thumbnail = &discordThumb{URL: ev.ImageURL}
	}
	username := cfg.Username
	if username == "" {
		username = "Lune"
	}
	payload := discordPayload{
		Username:  username,
		AvatarURL: cfg.AvatarURL,
		Embeds:    []discordEmbed{embed},
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.WebhookURL, bytes.NewReader(body))
	if err != nil {
		return 0, urlredact.Path(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgentString())
	return doHTTPDelivery(client, req, "discord")
}

func deliverNtfy(ctx context.Context, client *http.Client, cfg ChannelConfig, ev Event) (int, error) {
	base := strings.TrimRight(cfg.ServerURL, "/")
	if base == "" {
		base = "https://ntfy.sh"
	}
	endpoint := base + "/" + url.PathEscape(cfg.Topic)

	var bodyBuf strings.Builder
	bodyBuf.WriteString(ev.Message)
	if len(ev.Fields) > 0 {
		bodyBuf.WriteString("\n")
		for _, f := range ev.Fields {
			if strings.TrimSpace(f.Name) == "" || strings.TrimSpace(f.Value) == "" {
				continue
			}
			bodyBuf.WriteString("\n")
			bodyBuf.WriteString(f.Name)
			bodyBuf.WriteString(": ")
			bodyBuf.WriteString(f.Value)
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(bodyBuf.String()))
	if err != nil {
		return 0, urlredact.Path(err)
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	req.Header.Set("User-Agent", userAgentString())
	req.Header.Set("Title", sanitizeHeaderValue(ev.Title))

	prio := 3
	if cfg.Priority != nil {
		prio = *cfg.Priority
	} else if ev.Severity == SeverityWarning || ev.Severity == SeverityError {
		prio = 4
	}
	req.Header.Set("Priority", strconv.Itoa(prio))

	tags := strings.TrimSpace(cfg.Tags)
	if tags == "" {
		tags = defaultNtfyTags(ev.Type)
	}
	if tags != "" {
		req.Header.Set("Tags", sanitizeHeaderValue(tags))
	}
	if ev.URL != "" {
		req.Header.Set("Click", sanitizeHeaderValue(ev.URL))
	}
	if cfg.Token != "" {
		req.Header.Set("Authorization", "Bearer "+cfg.Token)
	} else if cfg.Username != "" {
		creds := base64.StdEncoding.EncodeToString([]byte(cfg.Username + ":" + cfg.Password))
		req.Header.Set("Authorization", "Basic "+creds)
	}

	return doHTTPDelivery(client, req, "ntfy")
}

func defaultNtfyTags(eventType string) string {
	switch eventType {
	case EventRequestSubmitted, EventRequestApproved:
		return "inbox_tray"
	case EventRequestDeclined:
		return "no_entry_sign"
	case EventRequestAvailable, EventMediaAdded:
		return "clapper"
	case EventScanError:
		return "warning"
	case EventSecurityIPBanned, EventSecurityAirlockDevice:
		return "shield"
	default:
		return "bell"
	}
}

func deliverPushover(ctx context.Context, client *http.Client, endpoint string, cfg ChannelConfig, ev Event) (int, error) {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		endpoint = defaultPushoverEndpoint
	}

	var msgBuf strings.Builder
	msgBuf.WriteString(ev.Message)
	for _, f := range ev.Fields {
		if strings.TrimSpace(f.Name) == "" || strings.TrimSpace(f.Value) == "" {
			continue
		}
		msgBuf.WriteString("\n")
		msgBuf.WriteString(f.Name)
		msgBuf.WriteString(": ")
		msgBuf.WriteString(f.Value)
	}

	form := url.Values{}
	form.Set("token", cfg.APIToken)
	form.Set("user", cfg.UserKey)
	form.Set("title", truncate(ev.Title, 250))
	form.Set("message", truncate(msgBuf.String(), 1024))
	form.Set("timestamp", strconv.FormatInt(ev.Timestamp.UTC().Unix(), 10))
	if cfg.Device != "" {
		form.Set("device", cfg.Device)
	}
	if cfg.Sound != "" {
		form.Set("sound", cfg.Sound)
	}
	if cfg.Priority != nil {
		form.Set("priority", strconv.Itoa(*cfg.Priority))
	}
	if ev.URL != "" {
		form.Set("url", ev.URL)
		form.Set("url_title", "Open in Lune")
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return 0, urlredact.Path(err)
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", userAgentString())
	return doHTTPDelivery(client, req, "pushover")
}

func deliverWebhook(ctx context.Context, client *http.Client, cfg ChannelConfig, ev Event) (int, error) {
	envelope := struct {
		ID        string         `json:"id"`
		Event     string         `json:"event"`
		Title     string         `json:"title"`
		Message   string         `json:"message"`
		Severity  string         `json:"severity"`
		Timestamp string         `json:"timestamp"`
		URL       string         `json:"url,omitempty"`
		ImageURL  string         `json:"image_url,omitempty"`
		Fields    []EventField   `json:"fields,omitempty"`
		Data      map[string]any `json:"data,omitempty"`
		Server    struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"server"`
	}{
		ID:        ev.ID,
		Event:     ev.Type,
		Title:     ev.Title,
		Message:   ev.Message,
		Severity:  ev.Severity,
		Timestamp: ev.Timestamp.UTC().Format(time.RFC3339),
		URL:       ev.URL,
		ImageURL:  ev.ImageURL,
		Fields:    ev.Fields,
		Data:      ev.Data,
	}
	envelope.Server.Name = "Lune"
	envelope.Server.Version = version.Version

	body, err := json.Marshal(envelope)
	if err != nil {
		return 0, err
	}
	ts := ev.Timestamp.UTC().Unix()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.URL, bytes.NewReader(body))
	if err != nil {
		return 0, urlredact.Path(err)
	}
	for k, v := range cfg.Headers {
		req.Header.Set(k, v)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgentString())
	req.Header.Set("X-Lune-Event", ev.Type)
	req.Header.Set("X-Lune-Delivery", ev.ID)
	req.Header.Set("X-Lune-Timestamp", strconv.FormatInt(ts, 10))
	if cfg.Secret != "" {
		req.Header.Set("X-Lune-Signature-256", SignWebhookPayload(cfg.Secret, ts, body))
	}

	return doHTTPDelivery(client, req, "webhook")
}

func doHTTPDelivery(client *http.Client, req *http.Request, provider string) (int, error) {
	resp, err := client.Do(req)
	if err != nil {
		return 0, &deliveryError{retryable: true, msg: fmt.Sprintf("%s request failed: %v", provider, urlredact.Path(err))}
	}
	defer resp.Body.Close()

	snippet, _ := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return resp.StatusCode, nil
	}
	detail := strings.TrimSpace(string(snippet))
	if len(detail) > 200 {
		detail = detail[:200] + "…"
	}
	msg := fmt.Sprintf("%s returned HTTP %d", provider, resp.StatusCode)
	if detail != "" {
		msg += ": " + detail
	}
	retryable := resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500
	return resp.StatusCode, &deliveryError{statusCode: resp.StatusCode, retryable: retryable, msg: msg}
}

type smtpDialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

func deliverSMTP(ctx context.Context, dialFn smtpDialFunc, cfg ChannelConfig, ev Event) error {
	if dialFn == nil {
		dialFn = GuardedDialContext(&net.Dialer{Timeout: defaultHTTPTimeout})
	}
	addr := net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	fromAddr, err := mail.ParseAddress(cfg.From)
	if err != nil {
		return &deliveryError{retryable: false, msg: fmt.Sprintf("invalid from address: %v", err)}
	}
	recipients, err := parseEmailRecipients(cfg.To)
	if err != nil {
		return &deliveryError{retryable: false, msg: err.Error()}
	}

	tlsCfg := &tls.Config{
		ServerName:         cfg.Host,
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: cfg.SkipTLSVerify, //nolint:gosec // admin-opt-in for self-signed LAN mail relays
	}

	rawConn, err := dialFn(ctx, "tcp", addr)
	if err != nil {
		return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp dial %s: %v", addr, err)}
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = rawConn.SetDeadline(deadline)
	} else {
		_ = rawConn.SetDeadline(time.Now().Add(defaultHTTPTimeout))
	}

	conn := rawConn
	if cfg.TLSMode == "tls" {
		tlsConn := tls.Client(rawConn, tlsCfg)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = rawConn.Close()
			return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp tls handshake: %v", err)}
		}
		conn = tlsConn
	}

	client, err := smtp.NewClient(conn, cfg.Host)
	if err != nil {
		_ = conn.Close()
		return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp client init: %v", err)}
	}
	defer func() {
		_ = client.Quit()
		_ = client.Close()
	}()

	if cfg.TLSMode == "starttls" {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return &deliveryError{retryable: false, msg: "smtp server does not support STARTTLS"}
		}
		if err := client.StartTLS(tlsCfg); err != nil {
			return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp starttls: %v", err)}
		}
	}

	if cfg.Username != "" {
		auth := smtp.PlainAuth("", cfg.Username, cfg.Password, cfg.Host)
		if err := client.Auth(auth); err != nil {
			return &deliveryError{retryable: false, msg: fmt.Sprintf("smtp auth failed: %v", err)}
		}
	}

	if err := client.Mail(fromAddr.Address); err != nil {
		return &deliveryError{retryable: false, msg: fmt.Sprintf("smtp MAIL FROM: %v", err)}
	}
	for _, rcpt := range recipients {
		if err := client.Rcpt(rcpt); err != nil {
			return &deliveryError{retryable: false, msg: fmt.Sprintf("smtp RCPT TO %s: %v", rcpt, err)}
		}
	}

	w, err := client.Data()
	if err != nil {
		return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp DATA: %v", err)}
	}

	msg := buildEmailMessage(fromAddr.String(), recipients, ev)
	if _, err := w.Write([]byte(msg)); err != nil {
		_ = w.Close()
		return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp write body: %v", err)}
	}
	if err := w.Close(); err != nil {
		return &deliveryError{retryable: true, msg: fmt.Sprintf("smtp close body: %v", err)}
	}
	return nil
}

// buildEmailMessage renders a plain-text RFC 5322 message. Event text can carry
// user-controlled values (request titles, device labels, usernames), so every header
// value is collapsed to one line and the Subject is RFC 2047 encoded, single-line body
// values cannot start new lines, and the free-text message has its line endings
// normalised to CRLF with other control characters removed. net/smtp dot-stuffs the
// DATA stream, so no body line can end the transaction early.
func buildEmailMessage(from string, recipients []string, ev Event) string {
	title := truncateRunes(singleLine(ev.Title), maxEmailSubjectRunes)
	var b strings.Builder
	b.WriteString("From: " + sanitizeHeaderValue(from) + "\r\n")
	b.WriteString("To: " + sanitizeHeaderValue(strings.Join(recipients, ", ")) + "\r\n")
	b.WriteString(foldHeader("Subject", mime.QEncoding.Encode("utf-8", "[Lune] "+title)) + "\r\n")
	b.WriteString("Date: " + ev.Timestamp.UTC().Format(time.RFC1123Z) + "\r\n")
	b.WriteString("MIME-Version: 1.0\r\n")
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("\r\n")
	b.WriteString(title + "\r\n")
	b.WriteString(strings.Repeat("-", min(len(title), 60)) + "\r\n\r\n")
	b.WriteString(emailBodyText(ev.Message) + "\r\n")
	if len(ev.Fields) > 0 {
		b.WriteString("\r\n")
		for _, f := range ev.Fields {
			name, value := singleLine(f.Name), singleLine(f.Value)
			if name == "" || value == "" {
				continue
			}
			b.WriteString(name + ": " + value + "\r\n")
		}
	}
	if u := singleLine(ev.URL); u != "" {
		b.WriteString("\r\nOpen in Lune: " + u + "\r\n")
	}
	b.WriteString("\r\n-- Lune Media Server\r\n")
	return b.String()
}

// maxEmailSubjectRunes caps the event title used in the Subject (and body heading).
const maxEmailSubjectRunes = 200

// maxHeaderLineLen is RFC 5322's recommended line length, excluding CRLF.
const maxHeaderLineLen = 78

// foldHeader renders "Name: value", folding with CRLF+space at spaces so lines stay within
// maxHeaderLineLen where possible. value must already be a single line. RFC 2047 output
// separates its encoded words (each at most 75 characters) with spaces, so long encoded
// subjects fold cleanly; unfolding only removes the CRLF, so the value is unchanged.
func foldHeader(name, value string) string {
	var b strings.Builder
	line := name + ":"
	for _, word := range strings.Fields(value) {
		if len(line) > len(name)+1 && len(line)+1+len(word) > maxHeaderLineLen {
			b.WriteString(line + "\r\n")
			line = ""
		}
		line += " " + word
	}
	b.WriteString(line)
	return b.String()
}

func sanitizeHeaderValue(s string) string {
	return singleLine(s)
}

// singleLine replaces every control character (including CR, LF and the Unicode line
// and paragraph separators) with a space and trims the result.
func singleLine(s string) string {
	return strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return ' '
		}
		return r
	}, s))
}

// emailBodyText keeps line breaks in multi-line text but emits them as CRLF, and drops
// every other control character except tab.
func emailBodyText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.Map(func(r rune) rune {
		if r == '\n' || r == '\t' {
			return r
		}
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' {
			return -1
		}
		return r
	}, s)
	return strings.ReplaceAll(strings.TrimSpace(s), "\n", "\r\n")
}

// truncateRunes shortens s to at most maxRunes runes, ending in "…" when cut, without
// splitting a multi-byte character.
func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	r := []rune(s)
	return strings.TrimSpace(string(r[:maxRunes-1])) + "…"
}

func truncate(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	if maxLen <= 1 {
		return s[:maxLen]
	}
	return s[:maxLen-1] + "…"
}

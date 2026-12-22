package notifications

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/LuneServer/lune/internal/store"
)

func openTestStore(t *testing.T) *store.Store {
	t.Helper()
	st, err := store.Open(context.Background(), filepath.Join(t.TempDir(), "lune.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func testAdmin() store.User {
	return store.User{ID: "admin-1", Username: "admin", DisplayName: "Admin", Role: "admin"}
}

func TestDiscordDelivery(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})

	var gotBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()

	ch, err := svc.CreateChannel(ctx, testAdmin(), "Discord Ops", ProviderDiscord, true, []string{EventRequestSubmitted}, ChannelConfig{
		WebhookURL: srv.URL + "/webhooks/123/secretToken99",
		Username:   "Lune Bot",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if ch.Config.WebhookURL != "" || !ch.Config.HasWebhookURL {
		t.Fatalf("expected webhook_url masked, got %+v", ch.Config)
	}
	if !strings.HasSuffix(ch.Config.WebhookURLHint, "en99") {
		t.Fatalf("unexpected webhook_url_hint: %q", ch.Config.WebhookURLHint)
	}

	res, err := svc.TestChannel(ctx, testAdmin(), ch.ID, "https://lune.example.com", "127.0.0.1")
	if err != nil || !res.OK || res.StatusCode != http.StatusNoContent {
		t.Fatalf("TestChannel = %+v, err=%v", res, err)
	}

	var payload struct {
		Username string `json:"username"`
		Embeds   []struct {
			Title string `json:"title"`
			Color int    `json:"color"`
		} `json:"embeds"`
	}
	if err := json.Unmarshal(gotBody, &payload); err != nil {
		t.Fatalf("unmarshal discord payload: %v", err)
	}
	if payload.Username != "Lune Bot" || len(payload.Embeds) != 1 || payload.Embeds[0].Title != "Lune Test Notification" {
		t.Fatalf("unexpected discord payload: %+v", payload)
	}
}

func TestNtfyDeliveryAndAuth(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})

	var gotAuth, gotTitle, gotPath, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotTitle = r.Header.Get("Title")
		gotPath = r.URL.Path
		b, _ := io.ReadAll(r.Body)
		gotBody = string(b)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	prio := 4
	ch, err := svc.CreateChannel(ctx, testAdmin(), "My ntfy", ProviderNtfy, true, []string{EventSecurityIPBanned}, ChannelConfig{
		ServerURL: srv.URL,
		Topic:     "lune-alerts",
		Token:     "tk_secret123",
		Priority:  &prio,
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if ch.Config.Token != "" || !ch.Config.HasToken {
		t.Fatalf("expected ntfy token masked, got %+v", ch.Config)
	}

	ev := BuildSecurityIPBannedEvent("203.0.113.42", "too many auth failures", 30*time.Minute, false, "https://lune.example.com")
	svc.DeliverNow(ctx, ev)

	if gotPath != "/lune-alerts" || gotAuth != "Bearer tk_secret123" {
		t.Fatalf("unexpected ntfy request: path=%q auth=%q", gotPath, gotAuth)
	}
	if !strings.Contains(gotTitle, "203.0.113.42") || !strings.Contains(gotBody, "too many auth failures") {
		t.Fatalf("unexpected ntfy content: title=%q body=%q", gotTitle, gotBody)
	}
}

func TestPushoverDelivery(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})

	var gotForm url.Values
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		gotForm, _ = url.ParseQuery(string(b))
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	svc.SetPushoverEndpoint(srv.URL)

	ch, err := svc.CreateChannel(ctx, testAdmin(), "Phone Pushover", ProviderPushover, true, []string{EventMediaAdded}, ChannelConfig{
		APIToken: "app_tok_123",
		UserKey:  "usr_key_456",
		Device:   "iphone",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if ch.Config.APIToken != "" || ch.Config.UserKey != "" || !ch.Config.HasAPIToken || !ch.Config.HasUserKey {
		t.Fatalf("expected pushover secrets masked, got %+v", ch.Config)
	}

	yr := 2021
	ev := BuildMediaAddedEvent(store.Library{ID: "lib-1", Name: "Movies"}, []store.MediaItem{
		{ID: "item-1", Kind: "movie", Title: "Dune", Year: &yr, VideoHeight: 2160},
	}, 1, "https://lune.example.com")
	svc.DeliverNow(ctx, ev)

	if gotForm.Get("token") != "app_tok_123" || gotForm.Get("user") != "usr_key_456" || gotForm.Get("device") != "iphone" {
		t.Fatalf("unexpected pushover form: %v", gotForm)
	}
	if !strings.Contains(gotForm.Get("title"), "Dune (2021)") {
		t.Fatalf("unexpected pushover title: %q", gotForm.Get("title"))
	}
}

func TestSignedWebhookDeliveryAndRetry(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})
	svc.SetRetryBackoff(10 * time.Millisecond)

	var attempts atomic.Int32
	var gotSig, gotTS, gotEvent, gotCustom string
	var gotBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		if n == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		gotSig = r.Header.Get("X-Lune-Signature-256")
		gotTS = r.Header.Get("X-Lune-Timestamp")
		gotEvent = r.Header.Get("X-Lune-Event")
		gotCustom = r.Header.Get("X-Custom-Header")
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	secret := "whsec_super_secret_key"
	ch, err := svc.CreateChannel(ctx, testAdmin(), "Automation Hook", ProviderWebhook, true, []string{EventRequestAvailable}, ChannelConfig{
		URL:     srv.URL + "/hook",
		Secret:  secret,
		Headers: map[string]string{"X-Custom-Header": "ok"},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if ch.Config.Secret != "" || !ch.Config.HasSecret {
		t.Fatalf("expected webhook secret masked, got %+v", ch.Config)
	}

	ev := BuildRequestAvailableEvent(store.MediaRequestWithUser{
		MediaRequest: store.MediaRequest{ID: "req-1", MediaType: "movie", TMDBID: 438631, Title: "Dune"},
		Username:     "alex",
		DisplayName:  "Alex",
	}, "https://lune.example.com")
	svc.DeliverNow(ctx, ev)

	if attempts.Load() != 2 {
		t.Fatalf("expected 2 attempts (1 retry after 500), got %d", attempts.Load())
	}
	if gotEvent != EventRequestAvailable || gotCustom != "ok" {
		t.Fatalf("unexpected headers: event=%q custom=%q", gotEvent, gotCustom)
	}
	ts, err := strconv.ParseInt(gotTS, 10, 64)
	if err != nil {
		t.Fatalf("invalid timestamp header %q: %v", gotTS, err)
	}
	wantSig := SignWebhookPayload(secret, ts, gotBody)
	if gotSig != wantSig {
		t.Fatalf("signature mismatch: got %q want %q", gotSig, wantSig)
	}
}

func TestSMTPDeliveryPlainMockServer(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	var mu sync.Mutex
	var receivedData strings.Builder
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		rw := bufio.NewReadWriter(bufio.NewReader(conn), bufio.NewWriter(conn))
		writeLine := func(s string) {
			_, _ = rw.WriteString(s + "\r\n")
			_ = rw.Flush()
		}
		writeLine("220 mock.smtp ESMTP")
		inData := false
		for {
			line, err := rw.ReadString('\n')
			if err != nil {
				return
			}
			trimmed := strings.TrimRight(line, "\r\n")
			if inData {
				if trimmed == "." {
					inData = false
					writeLine("250 OK")
					continue
				}
				mu.Lock()
				receivedData.WriteString(line)
				mu.Unlock()
				continue
			}
			upper := strings.ToUpper(trimmed)
			switch {
			case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
				writeLine("250-mock.smtp")
				writeLine("250 OK")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				writeLine("250 OK")
			case strings.HasPrefix(upper, "RCPT TO:"):
				writeLine("250 OK")
			case upper == "DATA":
				inData = true
				writeLine("354 Go ahead")
			case upper == "QUIT":
				writeLine("221 Bye")
				return
			default:
				writeLine("250 OK")
			}
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})

	ch, err := svc.CreateChannel(ctx, testAdmin(), "Local Mailpit", ProviderSMTP, true, []string{EventScanError}, ChannelConfig{
		Host:    host,
		Port:    port,
		TLSMode: "none",
		From:    "lune@example.com",
		To:      "ops@example.com",
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel smtp: %v", err)
	}

	res, err := svc.TestChannel(ctx, testAdmin(), ch.ID, "https://lune.example.com", "127.0.0.1")
	if err != nil || !res.OK {
		t.Fatalf("TestChannel smtp = %+v, err=%v", res, err)
	}
	<-done

	mu.Lock()
	body := receivedData.String()
	mu.Unlock()
	if !strings.Contains(body, "Subject: [Lune] Lune Test Notification") || !strings.Contains(body, "From: <lune@example.com>") {
		t.Fatalf("unexpected smtp message:\n%s", body)
	}
}

func TestSecretPreservationAndOriginReset(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})

	ch, err := svc.CreateChannel(ctx, testAdmin(), "Hook", ProviderWebhook, true, []string{EventMediaAdded}, ChannelConfig{
		URL:    "https://hooks.example.com/v1",
		Secret: "initial-secret",
		Headers: map[string]string{
			"Authorization": "Bearer super-secret-token",
			"X-Env":         "prod",
		},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("CreateChannel: %v", err)
	}
	if ch.Config.Headers["Authorization"] != maskedSecretSentinel || ch.Config.Headers["X-Env"] != "prod" {
		t.Fatalf("expected sensitive header masked and non-sensitive preserved: %+v", ch.Config.Headers)
	}

	// Updating same origin without sending secret or sensitive header preserves both.
	updated, err := svc.UpdateChannel(ctx, testAdmin(), ch.ID, nil, nil, nil, &ChannelConfig{
		URL:    "https://hooks.example.com/v2",
		Secret: maskedSecretSentinel,
		Headers: map[string]string{
			"Authorization": maskedSecretSentinel,
			"X-Env":         "prod",
		},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("UpdateChannel same origin: %v", err)
	}
	if !updated.Config.HasSecret || updated.Config.Headers["Authorization"] != maskedSecretSentinel {
		t.Fatalf("expected secret and sensitive header preserved on same origin: %+v", updated.Config)
	}

	// Changing origin without sending a new secret clears both secret and sensitive header.
	updated2, err := svc.UpdateChannel(ctx, testAdmin(), ch.ID, nil, nil, nil, &ChannelConfig{
		URL:    "https://other.example.org/hook",
		Secret: "",
		Headers: map[string]string{
			"Authorization": maskedSecretSentinel,
			"X-Env":         "prod",
		},
	}, "127.0.0.1")
	if err != nil {
		t.Fatalf("UpdateChannel new origin: %v", err)
	}
	if updated2.Config.HasSecret {
		t.Fatalf("expected secret cleared when webhook origin changed")
	}
	if _, stillSet := updated2.Config.Headers["Authorization"]; stillSet {
		t.Fatalf("expected sensitive Authorization header cleared when webhook origin changed")
	}
}

func TestSSRFNetguardBlocksMetadata(t *testing.T) {
	blocked := []string{
		"169.254.169.254",
		"::ffff:169.254.169.254",
		"fd00:ec2::254",
		"0.0.0.0",
		"0.1.2.3",
		"224.0.0.1",
		"fe80::1",
	}
	for _, s := range blocked {
		ip := net.ParseIP(s)
		if err := CheckAddress(ip); err == nil {
			t.Fatalf("expected %s to be blocked by CheckAddress", s)
		}
	}
	allowed := []string{"127.0.0.1", "192.168.1.50", "10.0.0.10", "1.1.1.1"}
	for _, s := range allowed {
		ip := net.ParseIP(s)
		if err := CheckAddress(ip); err != nil {
			t.Fatalf("expected %s to be allowed, got %v", s, err)
		}
	}
}

func TestBatchedMediaAddedSummary(t *testing.T) {
	s1, e1, e2 := 1, 1, 2
	yr := 2023
	ev := BuildMediaAddedEvent(store.Library{ID: "lib-1", Name: "Anime"}, []store.MediaItem{
		{ID: "1", Kind: "episode", SeriesTitle: "Frieren", SeasonNumber: &s1, EpisodeNumber: &e1},
		{ID: "2", Kind: "episode", SeriesTitle: "Frieren", SeasonNumber: &s1, EpisodeNumber: &e2},
		{ID: "3", Kind: "movie", Title: "Suzume", Year: &yr},
	}, 3, "https://lune.example.com")

	if ev.Title != "3 New Items Added to Anime" {
		t.Fatalf("unexpected title: %q", ev.Title)
	}
	if !strings.Contains(ev.Message, "Frieren (2 episodes)") || !strings.Contains(ev.Message, "Suzume (2023)") {
		t.Fatalf("unexpected batched message: %q", ev.Message)
	}
}

func TestBuildEmailMessageResistsHeaderInjection(t *testing.T) {
	ev := Event{
		Title:     "Heat\r\nBcc: victim@example.com",
		Message:   "line one\nline two\r\n\r\nX-Injected: yes\x00\x1b",
		Timestamp: time.Unix(0, 0),
		URL:       "https://lune.example.com/\r\nBcc: x@example.com",
		Fields: []EventField{
			{Name: "Device\r\nBcc", Value: "Living room\nTo: other@example.com"},
		},
	}
	msg := buildEmailMessage("Lune <lune@example.com>", []string{"admin@example.com"}, ev)

	headers, body, ok := strings.Cut(msg, "\r\n\r\n")
	if !ok {
		t.Fatalf("message has no header/body separator:\n%s", msg)
	}
	for _, line := range strings.Split(headers, "\r\n") {
		name, _, _ := strings.Cut(line, ":")
		switch name {
		case "From", "To", "Subject", "Date", "MIME-Version", "Content-Type":
		default:
			t.Fatalf("unexpected header line %q in:\n%s", line, headers)
		}
	}
	if !strings.Contains(headers, "Subject: [Lune] Heat Bcc: victim@example.com\r\n") {
		t.Fatalf("subject not collapsed to one line:\n%s", headers)
	}
	for i := 0; i < len(body); i++ {
		switch c := body[i]; {
		case c == '\n' && (i == 0 || body[i-1] != '\r'):
			t.Fatalf("bare LF at byte %d in body:\n%q", i, body)
		case c == '\r' && (i+1 >= len(body) || body[i+1] != '\n'):
			t.Fatalf("bare CR at byte %d in body:\n%q", i, body)
		case c < 0x20 && c != '\r' && c != '\n' && c != '\t':
			t.Fatalf("control byte %#x in body:\n%q", c, body)
		}
	}
	for _, want := range []string{
		"line one\r\nline two\r\n\r\nX-Injected: yes\r\n",
		"Device  Bcc: Living room To: other@example.com\r\n",
		"Open in Lune: https://lune.example.com/  Bcc: x@example.com\r\n",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("body missing %q:\n%q", want, body)
		}
	}
}

func TestBuildEmailMessageEncodesNonASCIISubject(t *testing.T) {
	msg := buildEmailMessage("lune@example.com", []string{"a@example.com"}, Event{Title: "Amélie", Timestamp: time.Unix(0, 0)})
	if !strings.Contains(msg, "Subject: =?utf-8?q?[Lune]_Am=C3=A9lie?=\r\n") {
		t.Fatalf("subject not RFC 2047 encoded:\n%s", msg)
	}
}

func TestBuildEmailMessageTruncatesAndFoldsSubject(t *testing.T) {
	long := strings.Repeat("Amélie ", 60) // 420 runes, multi-byte
	for _, title := range []string{long, strings.Repeat("word ", 80), strings.Repeat("x", 250)} {
		msg := buildEmailMessage("lune@example.com", []string{"a@example.com"}, Event{Title: title, Timestamp: time.Unix(0, 0)})
		headers, _, _ := strings.Cut(msg, "\r\n\r\n")
		lines := strings.Split(headers, "\r\n")
		var subject []string
		for i, line := range lines {
			if strings.HasPrefix(line, "Subject:") {
				subject = append(subject, line)
				for _, cont := range lines[i+1:] {
					if !strings.HasPrefix(cont, " ") {
						break
					}
					subject = append(subject, cont)
				}
			}
			if len(line) > 998 {
				t.Fatalf("header line exceeds 998 bytes: %d", len(line))
			}
		}
		if len(subject) == 0 {
			t.Fatalf("no Subject header:\n%s", headers)
		}
		for _, line := range subject {
			// Only a single unbreakable token may run past 78 characters.
			if len(line) > 78 && strings.Count(strings.TrimSpace(strings.TrimPrefix(line, "Subject:")), " ") > 0 {
				t.Fatalf("subject line not folded (%d chars): %q", len(line), line)
			}
		}
		// Unfolding restores a subject that decodes to the truncated title.
		unfolded := strings.TrimPrefix(strings.Join(subject, "\r\n"), "Subject: ")
		unfolded = strings.ReplaceAll(unfolded, "\r\n", "")
		decoded, err := new(mime.WordDecoder).DecodeHeader(unfolded)
		if err != nil {
			t.Fatalf("decode subject: %v", err)
		}
		want := "[Lune] " + truncateRunes(singleLine(title), maxEmailSubjectRunes)
		if strings.Join(strings.Fields(decoded), " ") != strings.Join(strings.Fields(want), " ") {
			t.Fatalf("subject round-trip:\n got %q\nwant %q", decoded, want)
		}
		if n := utf8.RuneCountInString(strings.TrimPrefix(decoded, "[Lune] ")); n > maxEmailSubjectRunes {
			t.Fatalf("subject title has %d runes, want <= %d", n, maxEmailSubjectRunes)
		}
		if !utf8.ValidString(decoded) {
			t.Fatalf("subject split a multi-byte character: %q", decoded)
		}
	}
}

func TestMediaAddedEpisodeLabel(t *testing.T) {
	n := func(v int) *int { return &v }
	cases := []struct {
		season, episode *int
		title, want     string
	}{
		{n(1), n(2), "Pilot", "Frieren — S1 E2 (Pilot)"},
		{n(0), n(1), "Bonus OVA", "Frieren — S0 E1 (Bonus OVA)"},
		{n(1), n(2), "S01E02", "Frieren — S1 E2"},
		{n(1), n(2), "s1:e02", "Frieren — S1 E2"},
		{n(1), n(2), "S1 · E2", "Frieren — S1 E2"},
		{n(10), n(20), "S10E20", "Frieren — S10 E20"},
		{n(1), n(2), "S01E20", "Frieren — S1 E2 (S01E20)"},
		{nil, n(2), "E02", "Frieren — E2"},
		{n(1), n(2), "", "Frieren — S1 E2"},
	}
	for _, tc := range cases {
		ev := BuildMediaAddedEvent(store.Library{ID: "lib-1", Name: "Anime"}, []store.MediaItem{
			{ID: "1", Kind: "episode", SeriesTitle: "Frieren", Title: tc.title, SeasonNumber: tc.season, EpisodeNumber: tc.episode},
		}, 1, "")
		if want := tc.want + " was added to Anime."; ev.Message != want {
			t.Errorf("title %q: message = %q, want %q", tc.title, ev.Message, want)
		}
	}
}

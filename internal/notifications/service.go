package notifications

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/google/uuid"

	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/urlredact"
)

const (
	queueBufferSize = 128
	workerCount     = 2
	maxRetries      = 2
)

// Options configures a notifications.Service.
type Options struct {
	Logger *slog.Logger
}

// Service manages outbound notification channels and asynchronous event delivery.
type Service struct {
	store  *store.Store
	logger *slog.Logger

	mu               sync.RWMutex
	httpClient       *http.Client
	smtpDial         smtpDialFunc
	pushoverEndpoint string
	retryBackoff     time.Duration

	queue chan Event
	ctx   context.Context
	wg    sync.WaitGroup
}

// NewService constructs a notifications Service and starts its background dispatch workers.
func NewService(ctx context.Context, st *store.Store, opts Options) *Service {
	if ctx == nil {
		ctx = context.Background()
	}
	logger := opts.Logger
	if logger == nil {
		logger = slog.Default()
	}
	s := &Service{
		store:        st,
		logger:       logger,
		httpClient:   newGuardedHTTPClient(),
		retryBackoff: time.Second,
		queue:        make(chan Event, queueBufferSize),
		ctx:          ctx,
	}
	for i := 0; i < workerCount; i++ {
		s.wg.Add(1)
		go s.worker()
	}
	return s
}

// SetHTTPClient replaces the outbound HTTP client (primarily for tests).
func (s *Service) SetHTTPClient(client *http.Client) {
	if s == nil || client == nil {
		return
	}
	s.mu.Lock()
	s.httpClient = client
	s.mu.Unlock()
}

// SetSMTPDialFunc replaces the SMTP dial function (primarily for tests).
func (s *Service) SetSMTPDialFunc(fn smtpDialFunc) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.smtpDial = fn
	s.mu.Unlock()
}

// SetPushoverEndpoint overrides the Pushover API URL (strictly for tests).
func (s *Service) SetPushoverEndpoint(endpoint string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.pushoverEndpoint = strings.TrimSpace(endpoint)
	s.mu.Unlock()
}

// SetRetryBackoff adjusts retry delay (primarily for fast unit tests).
func (s *Service) SetRetryBackoff(d time.Duration) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.retryBackoff = d
	s.mu.Unlock()
}

func (s *Service) worker() {
	defer s.wg.Done()
	for {
		select {
		case <-s.ctx.Done():
			return
		case ev := <-s.queue:
			s.deliverEvent(s.ctx, ev)
		}
	}
}

// Notify enqueues an event for non-blocking background delivery to all matching enabled channels.
func (s *Service) Notify(ev Event) {
	if s == nil || s.store == nil {
		return
	}
	ev = finalizeEvent(ev)
	select {
	case s.queue <- ev:
	default:
		s.logger.Warn("notification queue full; dropping event", "event_type", ev.Type, "title", ev.Title)
	}
}

// DeliverNow delivers an event synchronously to all matching enabled channels (useful in tests).
func (s *Service) DeliverNow(ctx context.Context, ev Event) {
	if s == nil || s.store == nil {
		return
	}
	s.deliverEvent(ctx, finalizeEvent(ev))
}

func finalizeEvent(ev Event) Event {
	if ev.ID == "" {
		ev.ID = uuid.NewString()
	}
	if ev.Timestamp.IsZero() {
		ev.Timestamp = time.Now().UTC()
	}
	if ev.Severity == "" {
		ev.Severity = SeverityInfo
	}
	return ev
}

// ListChannels returns all configured notification channels with secrets masked.
func (s *Service) ListChannels(ctx context.Context) ([]Channel, error) {
	rows, err := s.store.ListNotificationChannels(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Channel, 0, len(rows))
	for _, r := range rows {
		out = append(out, toChannelDTO(r, true))
	}
	return out, nil
}

// CreateChannel validates and persists a new notification channel.
func (s *Service) CreateChannel(ctx context.Context, actor store.User, name, provider string, enabled bool, events []string, cfg ChannelConfig, clientIP string) (Channel, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 80 {
		return Channel{}, fmt.Errorf("%w: name must be between 1 and 80 characters", ErrValidation)
	}
	provider = strings.ToLower(strings.TrimSpace(provider))
	normEvents, err := normalizeEvents(events)
	if err != nil {
		return Channel{}, err
	}
	normCfg, err := normalizeAndValidateConfig(provider, cfg, nil)
	if err != nil {
		return Channel{}, err
	}
	cfgBytes, err := json.Marshal(normCfg)
	if err != nil {
		return Channel{}, err
	}

	row := store.NotificationChannel{
		ID:         uuid.NewString(),
		Name:       name,
		Provider:   provider,
		Enabled:    enabled,
		Events:     normEvents,
		ConfigJSON: string(cfgBytes),
	}
	if err := s.store.CreateNotificationChannel(ctx, row); err != nil {
		return Channel{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.notification_channel_created",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("created %s notification channel %q", provider, name),
	})

	saved, err := s.store.GetNotificationChannel(ctx, row.ID)
	if err != nil {
		return Channel{}, err
	}
	return toChannelDTO(saved, true), nil
}

// UpdateChannel updates an existing notification channel, preserving omitted/masked secrets.
func (s *Service) UpdateChannel(ctx context.Context, actor store.User, id string, name *string, enabled *bool, events *[]string, cfg *ChannelConfig, clientIP string) (Channel, error) {
	existingRow, err := s.store.GetNotificationChannel(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Channel{}, ErrNotFound
		}
		return Channel{}, err
	}

	next := existingRow
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" || len(trimmed) > 80 {
			return Channel{}, fmt.Errorf("%w: name must be between 1 and 80 characters", ErrValidation)
		}
		next.Name = trimmed
	}
	if enabled != nil {
		next.Enabled = *enabled
	}
	if events != nil {
		normEvents, err := normalizeEvents(*events)
		if err != nil {
			return Channel{}, err
		}
		next.Events = normEvents
	}
	if cfg != nil {
		existingCfg := decodeChannelConfig(existingRow.ConfigJSON)
		normCfg, err := normalizeAndValidateConfig(existingRow.Provider, *cfg, &existingCfg)
		if err != nil {
			return Channel{}, err
		}
		cfgBytes, err := json.Marshal(normCfg)
		if err != nil {
			return Channel{}, err
		}
		next.ConfigJSON = string(cfgBytes)
	}

	if err := s.store.UpdateNotificationChannel(ctx, next); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Channel{}, ErrNotFound
		}
		return Channel{}, err
	}

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.notification_channel_updated",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("updated %s notification channel %q (enabled=%t)", next.Provider, next.Name, next.Enabled),
	})

	saved, err := s.store.GetNotificationChannel(ctx, id)
	if err != nil {
		return Channel{}, err
	}
	return toChannelDTO(saved, true), nil
}

// DeleteChannel deletes a notification channel by ID.
func (s *Service) DeleteChannel(ctx context.Context, actor store.User, id, clientIP string) error {
	existing, err := s.store.GetNotificationChannel(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	if err := s.store.DeleteNotificationChannel(ctx, id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return ErrNotFound
		}
		return err
	}
	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.notification_channel_deleted",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("deleted %s notification channel %q", existing.Provider, existing.Name),
	})
	return nil
}

// TestChannel sends a synchronous test notification to a saved channel and records the result.
func (s *Service) TestChannel(ctx context.Context, actor store.User, id, publicURL, clientIP string) (TestResult, error) {
	row, err := s.store.GetNotificationChannel(ctx, id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return TestResult{}, ErrNotFound
		}
		return TestResult{}, err
	}
	cfg := decodeChannelConfig(row.ConfigJSON)
	ev := finalizeEvent(Event{
		Type:     EventTest,
		Title:    "Lune Test Notification",
		Message:  fmt.Sprintf("Test notification from Lune Media Server to %q (%s).", row.Name, row.Provider),
		Severity: SeverityInfo,
		URL:      strings.TrimRight(strings.TrimSpace(publicURL), "/"),
		Fields: []EventField{
			{Name: "Channel", Value: row.Name},
			{Name: "Provider", Value: row.Provider},
			{Name: "Triggered By", Value: actor.Username},
		},
		Data: map[string]any{
			"channel_id": row.ID,
			"provider":   row.Provider,
			"test":       true,
		},
	})

	start := time.Now()
	testCtx, cancel := context.WithTimeout(ctx, defaultHTTPTimeout)
	defer cancel()

	statusCode, delErr := s.deliverOnce(testCtx, row.Provider, cfg, ev)
	latency := time.Since(start).Milliseconds()

	errMsg := ""
	if delErr != nil {
		errMsg = delErr.Error()
	}
	_ = s.store.RecordNotificationDelivery(ctx, row.ID, EventTest, time.Now().UTC(), errMsg)

	_ = s.store.InsertAuditEvent(ctx, store.AuditEvent{
		EventType: "admin.notification_channel_tested",
		ActorID:   actor.ID,
		ClientIP:  clientIP,
		Detail:    fmt.Sprintf("tested %s channel %q (ok=%t)", row.Provider, row.Name, delErr == nil),
	})

	return TestResult{
		OK:         delErr == nil,
		StatusCode: statusCode,
		LatencyMS:  latency,
		Error:      errMsg,
	}, nil
}

func (s *Service) deliverEvent(ctx context.Context, ev Event) {
	channels, err := s.store.ListEnabledNotificationChannels(ctx)
	if err != nil {
		s.logger.Warn("failed to load enabled notification channels", "event_type", ev.Type, "error", err)
		return
	}
	for _, ch := range channels {
		if !slices.Contains(ch.Events, ev.Type) {
			continue
		}
		s.deliverToChannel(ctx, ch, ev)
	}
}

func (s *Service) deliverToChannel(ctx context.Context, ch store.NotificationChannel, ev Event) {
	cfg := decodeChannelConfig(ch.ConfigJSON)
	s.mu.RLock()
	backoff := s.retryBackoff
	s.mu.RUnlock()

	var lastErr error
	for attempt := 0; attempt <= maxRetries; attempt++ {
		if attempt > 0 {
			delay := backoff * time.Duration(1<<(attempt-1))
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		attemptCtx, cancel := context.WithTimeout(ctx, defaultHTTPTimeout)
		_, err := s.deliverOnce(attemptCtx, ch.Provider, cfg, ev)
		cancel()
		if err == nil {
			_ = s.store.RecordNotificationDelivery(context.WithoutCancel(ctx), ch.ID, ev.Type, time.Now().UTC(), "")
			return
		}
		lastErr = err
		var dErr *deliveryError
		if errors.As(err, &dErr) && !dErr.retryable {
			break
		}
	}

	if lastErr != nil {
		s.logger.Warn("outbound notification delivery failed",
			"channel_id", ch.ID,
			"channel", ch.Name,
			"provider", ch.Provider,
			"event_type", ev.Type,
			"error", lastErr,
		)
		_ = s.store.RecordNotificationDelivery(context.WithoutCancel(ctx), ch.ID, ev.Type, time.Now().UTC(), lastErr.Error())
	}
}

func (s *Service) deliverOnce(ctx context.Context, provider string, cfg ChannelConfig, ev Event) (int, error) {
	s.mu.RLock()
	client := s.httpClient
	smtpDial := s.smtpDial
	pushoverEP := s.pushoverEndpoint
	s.mu.RUnlock()

	switch provider {
	case ProviderDiscord:
		return deliverDiscord(ctx, client, cfg, ev)
	case ProviderNtfy:
		return deliverNtfy(ctx, client, cfg, ev)
	case ProviderPushover:
		return deliverPushover(ctx, client, pushoverEP, cfg, ev)
	case ProviderSMTP:
		return 0, deliverSMTP(ctx, smtpDial, cfg, ev)
	case ProviderWebhook:
		return deliverWebhook(ctx, client, cfg, ev)
	default:
		return 0, &deliveryError{retryable: false, msg: fmt.Sprintf("unsupported provider %q", provider)}
	}
}

func toChannelDTO(r store.NotificationChannel, mask bool) Channel {
	cfg := decodeChannelConfig(r.ConfigJSON)
	// Errors saved by older versions can hold the webhook's address, which is itself the secret.
	lastError := r.LastError
	for _, address := range []string{cfg.WebhookURL, cfg.URL} {
		if address != "" {
			lastError = strings.ReplaceAll(lastError, address, "[hidden]")
		}
	}
	lastError = urlredact.Text(lastError)
	if mask {
		cfg = cfg.Masked(r.Provider)
	}
	return Channel{
		ID:         r.ID,
		Name:       r.Name,
		Provider:   r.Provider,
		Enabled:    r.Enabled,
		Events:     r.Events,
		Config:     cfg,
		LastEvent:  r.LastEvent,
		LastSentAt: r.LastSentAt,
		LastError:  lastError,
		CreatedAt:  r.CreatedAt,
		UpdatedAt:  r.UpdatedAt,
	}
}

// --- Event Builders ---

const tmdbPosterBase = "https://image.tmdb.org/t/p/w342"

func requestDisplayTitle(req store.MediaRequest) string {
	if req.Year != nil && *req.Year > 0 {
		return fmt.Sprintf("%s (%d)", req.Title, *req.Year)
	}
	return req.Title
}

func requestMediaLabel(req store.MediaRequest) string {
	if req.IsAnime {
		if req.MediaType == "movie" {
			return "Anime Movie"
		}
		return "Anime Series"
	}
	if req.MediaType == "tv" {
		return "Series"
	}
	return "Movie"
}

func tmdbPoster(path string) string {
	p := strings.TrimSpace(path)
	if p == "" {
		return ""
	}
	if strings.HasPrefix(p, "http://") || strings.HasPrefix(p, "https://") {
		return p
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return tmdbPosterBase + p
}

func joinPublicURL(publicURL, path string) string {
	base := strings.TrimRight(strings.TrimSpace(publicURL), "/")
	if base == "" {
		return ""
	}
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	return base + path
}

func requesterName(req store.MediaRequestWithUser) string {
	if strings.TrimSpace(req.DisplayName) != "" {
		return req.DisplayName
	}
	return req.Username
}

// BuildRequestSubmittedEvent builds a notification event for a newly submitted request.
func BuildRequestSubmittedEvent(req store.MediaRequestWithUser, publicURL string) Event {
	title := requestDisplayTitle(req.MediaRequest)
	kind := requestMediaLabel(req.MediaRequest)
	user := requesterName(req)
	return Event{
		Type:     EventRequestSubmitted,
		Title:    fmt.Sprintf("New request: %s", title),
		Message:  fmt.Sprintf("%s asked for %s.", user, title),
		Severity: SeverityInfo,
		URL:      joinPublicURL(publicURL, "/console/requests"),
		ImageURL: tmdbPoster(req.PosterPath),
		Fields: []EventField{
			{Name: "Title", Value: title},
			{Name: "Type", Value: kind},
			{Name: "Requested By", Value: user},
			{Name: "Status", Value: req.Status},
		},
		Data: map[string]any{
			"request_id":   req.ID,
			"media_type":   req.MediaType,
			"is_anime":     req.IsAnime,
			"tmdb_id":      req.TMDBID,
			"title":        req.Title,
			"year":         req.Year,
			"status":       req.Status,
			"requested_by": req.Username,
		},
	}
}

// BuildRequestApprovedEvent builds a notification event for an approved or auto-approved request.
func BuildRequestApprovedEvent(req store.MediaRequestWithUser, reviewer string, autoApproved bool, publicURL string) Event {
	title := requestDisplayTitle(req.MediaRequest)
	kind := requestMediaLabel(req.MediaRequest)
	user := requesterName(req)
	verb := "approved"
	if autoApproved {
		verb = "auto-approved"
	}
	msg := fmt.Sprintf("Request for %s %q (by %s) was %s.", strings.ToLower(kind), title, user, verb)
	sev := SeveritySuccess
	if req.Status == store.RequestStatusFailed {
		sev = SeverityWarning
		// These channels can be read by anyone the admin shared them with, so Radarr's or Sonarr's own
		// error stays in the Console.
		msg = fmt.Sprintf("Request for %s %q (by %s) was %s, but it couldn't be sent to %s. Open Requests in the Console to try again.",
			strings.ToLower(kind), title, user, verb, downloadApp(req.MediaRequest))
	}
	fields := []EventField{
		{Name: "Title", Value: title},
		{Name: "Type", Value: kind},
		{Name: "Requested By", Value: user},
		{Name: "Status", Value: req.Status},
	}
	if reviewer != "" && !autoApproved {
		fields = append(fields, EventField{Name: "Reviewed By", Value: reviewer})
	}
	if req.ExternalService != "" {
		fields = append(fields, EventField{Name: "Service", Value: req.ExternalService})
	}
	return Event{
		Type:     EventRequestApproved,
		Title:    fmt.Sprintf("Request Approved: %s", title),
		Message:  msg,
		Severity: sev,
		URL:      joinPublicURL(publicURL, "/requests"),
		ImageURL: tmdbPoster(req.PosterPath),
		Fields:   fields,
		Data: map[string]any{
			"request_id":       req.ID,
			"media_type":       req.MediaType,
			"is_anime":         req.IsAnime,
			"tmdb_id":          req.TMDBID,
			"title":            req.Title,
			"year":             req.Year,
			"status":           req.Status,
			"auto_approved":    autoApproved,
			"external_service": req.ExternalService,
			"requested_by":     req.Username,
		},
	}
}

// BuildRequestDeclinedEvent builds a notification event for a declined request.
func BuildRequestDeclinedEvent(req store.MediaRequestWithUser, reviewer, publicURL string) Event {
	title := requestDisplayTitle(req.MediaRequest)
	kind := requestMediaLabel(req.MediaRequest)
	user := requesterName(req)
	msg := fmt.Sprintf("Request for %s %q (by %s) was declined.", strings.ToLower(kind), title, user)
	if req.StatusNote != "" {
		msg += " Note: " + req.StatusNote
	}
	fields := []EventField{
		{Name: "Title", Value: title},
		{Name: "Type", Value: kind},
		{Name: "Requested By", Value: user},
	}
	if reviewer != "" {
		fields = append(fields, EventField{Name: "Reviewed By", Value: reviewer})
	}
	if req.StatusNote != "" {
		fields = append(fields, EventField{Name: "Reason", Value: req.StatusNote})
	}
	return Event{
		Type:     EventRequestDeclined,
		Title:    fmt.Sprintf("Request Declined: %s", title),
		Message:  msg,
		Severity: SeverityWarning,
		URL:      joinPublicURL(publicURL, "/requests"),
		ImageURL: tmdbPoster(req.PosterPath),
		Fields:   fields,
		Data: map[string]any{
			"request_id":   req.ID,
			"media_type":   req.MediaType,
			"tmdb_id":      req.TMDBID,
			"title":        req.Title,
			"year":         req.Year,
			"status":       req.Status,
			"status_note":  req.StatusNote,
			"requested_by": req.Username,
		},
	}
}

// BuildRequestAvailableEvent builds a notification event when a requested title lands in a library.
func BuildRequestAvailableEvent(req store.MediaRequestWithUser, publicURL string) Event {
	title := requestDisplayTitle(req.MediaRequest)
	kind := requestMediaLabel(req.MediaRequest)
	user := requesterName(req)
	return Event{
		Type:     EventRequestAvailable,
		Title:    fmt.Sprintf("Now Available: %s", title),
		Message:  fmt.Sprintf("%s %q requested by %s is now available to watch.", kind, title, user),
		Severity: SeveritySuccess,
		URL:      joinPublicURL(publicURL, "/requests"),
		ImageURL: tmdbPoster(req.PosterPath),
		Fields: []EventField{
			{Name: "Title", Value: title},
			{Name: "Type", Value: kind},
			{Name: "Requested By", Value: user},
		},
		Data: map[string]any{
			"request_id":   req.ID,
			"media_type":   req.MediaType,
			"is_anime":     req.IsAnime,
			"tmdb_id":      req.TMDBID,
			"title":        req.Title,
			"year":         req.Year,
			"status":       store.RequestStatusAvailable,
			"requested_by": req.Username,
		},
	}
}

// downloadApp names where a request is sent: movies go to Radarr, series to Sonarr.
func downloadApp(req store.MediaRequest) string {
	if strings.HasPrefix(req.ExternalService, "radarr") || (req.ExternalService == "" && req.MediaType == "movie") {
		return "Radarr"
	}
	return "Sonarr"
}

// RequesterMessage is what the person who asked for a title reads in their own inbox about it.
// The events above are written for admins and outbound channels, and name the requester.
func RequesterMessage(eventType string, req store.MediaRequestWithUser) (title, body string) {
	name := requestDisplayTitle(req.MediaRequest)
	switch eventType {
	case EventRequestApproved:
		title = "Request approved: " + name
		if req.Status == store.RequestStatusFailed {
			return title, "It couldn't be sent for download yet, and the admin has been told."
		}
		return title, "We'll tell you when it's ready to watch."
	case EventRequestDeclined:
		title = "Request declined: " + name
		if note := strings.TrimSpace(req.StatusNote); note != "" {
			return title, "Reason: " + note
		}
		return title, "It won't be added for now."
	case EventRequestAvailable:
		return "Ready to watch: " + name, "You asked for this, and it's been added."
	}
	return name, ""
}

// RequestFailedMessage tells admins that an approved request couldn't be sent, and why.
func RequestFailedMessage(req store.MediaRequestWithUser) (title, body string) {
	title = fmt.Sprintf("Couldn't send to %s: %s", downloadApp(req.MediaRequest), requestDisplayTitle(req.MediaRequest))
	body = fmt.Sprintf("%s asked for this. Open Requests to try again.", requesterName(req))
	if note := strings.TrimSpace(req.StatusNote); note != "" {
		body += " Details: " + note
	}
	return title, body
}

// BuildMediaAddedEvent builds a batched notification summarizing newly scanned media items.
func BuildMediaAddedEvent(lib store.Library, items []store.MediaItem, totalAdded int, publicURL string) Event {
	if totalAdded <= 0 {
		totalAdded = len(items)
	}
	if totalAdded == 1 && len(items) == 1 {
		it := items[0]
		title := formatSingleMediaLabel(it)
		itemPath := "/item/" + it.ID
		fields := []EventField{
			{Name: "Library", Value: lib.Name},
			{Name: "Title", Value: title},
		}
		if it.VideoHeight > 0 {
			fields = append(fields, EventField{Name: "Quality", Value: fmt.Sprintf("%dp", it.VideoHeight)})
		}
		return Event{
			Type:     EventMediaAdded,
			Title:    fmt.Sprintf("Added to %s: %s", lib.Name, title),
			Message:  fmt.Sprintf("%s was added to %s.", title, lib.Name),
			Severity: SeveritySuccess,
			URL:      joinPublicURL(publicURL, itemPath),
			Fields:   fields,
			Data: map[string]any{
				"library_id":   lib.ID,
				"library_name": lib.Name,
				"added_count":  1,
				"item_ids":     []string{it.ID},
				"titles":       []string{title},
			},
		}
	}

	// Group episodes by series title so bulk imports read cleanly.
	seriesCounts := make(map[string]int)
	var seriesOrder []string
	var standalone []string
	var itemIDs []string
	for _, it := range items {
		itemIDs = append(itemIDs, it.ID)
		if it.Kind == "episode" && strings.TrimSpace(it.SeriesTitle) != "" {
			st := strings.TrimSpace(it.SeriesTitle)
			if seriesCounts[st] == 0 {
				seriesOrder = append(seriesOrder, st)
			}
			seriesCounts[st]++
		} else {
			standalone = append(standalone, formatSingleMediaLabel(it))
		}
	}
	sort.Strings(seriesOrder)

	var summaryParts []string
	for _, st := range seriesOrder {
		c := seriesCounts[st]
		if c == 1 {
			summaryParts = append(summaryParts, st+" (1 episode)")
		} else {
			summaryParts = append(summaryParts, fmt.Sprintf("%s (%d episodes)", st, c))
		}
	}
	summaryParts = append(summaryParts, standalone...)

	const maxListed = 8
	listed := summaryParts
	more := 0
	if len(listed) > maxListed {
		more = len(listed) - maxListed
		listed = listed[:maxListed]
	}
	msg := fmt.Sprintf("%d new items added to %s.", totalAdded, lib.Name)
	if len(listed) > 0 {
		msg = fmt.Sprintf("%d new items added to %s: %s", totalAdded, lib.Name, strings.Join(listed, ", "))
		if more > 0 {
			msg += fmt.Sprintf(", and %d more", more)
		}
		msg += "."
	}

	return Event{
		Type:     EventMediaAdded,
		Title:    fmt.Sprintf("%d New Items Added to %s", totalAdded, lib.Name),
		Message:  msg,
		Severity: SeveritySuccess,
		URL:      joinPublicURL(publicURL, "/library/"+lib.ID),
		Fields: []EventField{
			{Name: "Library", Value: lib.Name},
			{Name: "Added", Value: strconv.Itoa(totalAdded)},
		},
		Data: map[string]any{
			"library_id":   lib.ID,
			"library_name": lib.Name,
			"added_count":  totalAdded,
			"item_ids":     itemIDs,
			"summary":      summaryParts,
		},
	}
}

func formatSingleMediaLabel(it store.MediaItem) string {
	if it.Kind == "episode" && strings.TrimSpace(it.SeriesTitle) != "" {
		code := ""
		if it.SeasonNumber != nil && it.EpisodeNumber != nil {
			code = fmt.Sprintf("S%d E%d", *it.SeasonNumber, *it.EpisodeNumber)
		} else if it.EpisodeNumber != nil {
			code = fmt.Sprintf("E%d", *it.EpisodeNumber)
		}
		if code != "" {
			if strings.TrimSpace(it.Title) != "" && !repeatsEpisodeCode(it.Title, code) {
				return fmt.Sprintf("%s — %s (%s)", it.SeriesTitle, code, it.Title)
			}
			return fmt.Sprintf("%s — %s", it.SeriesTitle, code)
		}
		return fmt.Sprintf("%s — %s", it.SeriesTitle, it.Title)
	}
	if it.Year != nil && *it.Year > 0 {
		return fmt.Sprintf("%s (%d)", it.Title, *it.Year)
	}
	return it.Title
}

var episodeCodeZeros = regexp.MustCompile(`([SE])0+(\d)`)

// repeatsEpisodeCode reports whether an episode's title only repeats its code, as
// the placeholder "S01E02" does for "S1 E2". Case, spaces, punctuation and leading
// zeros are ignored.
func repeatsEpisodeCode(title, code string) bool {
	normalize := func(s string) string {
		s = strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) || unicode.IsDigit(r) {
				return unicode.ToUpper(r)
			}
			return -1
		}, s)
		return episodeCodeZeros.ReplaceAllString(s, "$1$2")
	}
	return normalize(title) == normalize(code)
}

// BuildScanErrorEvent builds a notification event when a library scan finishes with errors.
func BuildScanErrorEvent(lib store.Library, errCount int, lastErr string, samples []ScanErrorSample, publicURL string) Event {
	if errCount <= 0 {
		errCount = 1
	}
	msg := fmt.Sprintf("Library scan for %q finished with %d error(s).", lib.Name, errCount)
	if lastErr != "" {
		msg += " Last error: " + lastErr
	}
	fields := []EventField{
		{Name: "Library", Value: lib.Name},
		{Name: "Errors", Value: strconv.Itoa(errCount)},
	}
	sampleData := make([]map[string]string, 0, min(len(samples), 3))
	for i, s := range samples {
		if i >= 3 {
			break
		}
		val := s.Message
		if s.Path != "" {
			val = s.Path + ": " + s.Message
		}
		fields = append(fields, EventField{Name: fmt.Sprintf("Error %d", i+1), Value: truncate(val, 240)})
		sampleData = append(sampleData, map[string]string{"path": s.Path, "message": s.Message})
	}
	return Event{
		Type:     EventScanError,
		Title:    fmt.Sprintf("Scan Errors in %s", lib.Name),
		Message:  msg,
		Severity: SeverityError,
		URL:      joinPublicURL(publicURL, "/console/libraries"),
		Fields:   fields,
		Data: map[string]any{
			"library_id":   lib.ID,
			"library_name": lib.Name,
			"errors":       errCount,
			"last_error":   lastErr,
			"samples":      sampleData,
		},
	}
}

// BuildSecurityIPBannedEvent builds a security alert when an IP is banned.
func BuildSecurityIPBannedEvent(ip, reason string, dur time.Duration, permanent bool, publicURL string) Event {
	durStr := "permanent"
	if !permanent && dur > 0 {
		durStr = dur.Round(time.Second).String()
	}
	return Event{
		Type:     EventSecurityIPBanned,
		Title:    fmt.Sprintf("Security Alert: IP Banned (%s)", ip),
		Message:  fmt.Sprintf("IP %s was banned (%s). Reason: %s", ip, durStr, reason),
		Severity: SeverityWarning,
		URL:      joinPublicURL(publicURL, "/console/network"),
		Fields: []EventField{
			{Name: "IP Address", Value: ip},
			{Name: "Duration", Value: durStr},
			{Name: "Reason", Value: reason},
		},
		Data: map[string]any{
			"ip":        ip,
			"reason":    reason,
			"duration":  durStr,
			"permanent": permanent,
		},
	}
}

// BuildAirlockDeviceEvent builds a security alert when Airlock admits, queues, or locks a device.
func BuildAirlockDeviceEvent(kind, label, username, clientIP, detail, publicURL string) Event {
	title := fmt.Sprintf("Airlock: New Device Admitted (%s)", label)
	sev := SeverityInfo
	switch kind {
	case "airlock.device_pending":
		title = fmt.Sprintf("Airlock: Approval Required (%s)", label)
		sev = SeverityWarning
	case "airlock.pair_locked":
		title = "Airlock: Pairing Code Locked Out"
		sev = SeverityWarning
	case "airlock.device_revoked":
		title = fmt.Sprintf("Airlock: Device Revoked (%s)", label)
	}
	who := username
	if who == "" {
		who = "unassigned"
	}
	return Event{
		Type:     EventSecurityAirlockDevice,
		Title:    title,
		Message:  fmt.Sprintf("%s (user: %s, IP: %s)", detail, who, clientIP),
		Severity: sev,
		URL:      joinPublicURL(publicURL, "/console/network"),
		Fields: []EventField{
			{Name: "Device", Value: label},
			{Name: "User", Value: who},
			{Name: "IP Address", Value: clientIP},
		},
		Data: map[string]any{
			"event_kind": kind,
			"label":      label,
			"username":   username,
			"client_ip":  clientIP,
		},
	}
}

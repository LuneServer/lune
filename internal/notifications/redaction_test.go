package notifications

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestFailedDeliveryNeverShowsAddressSecret(t *testing.T) {
	const fake = "not-a-real-token"
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	st := openTestStore(t)
	svc := NewService(ctx, st, Options{})
	svc.SetHTTPClient(&http.Client{Timeout: 2 * time.Second})

	for provider, cfg := range map[string]ChannelConfig{
		ProviderDiscord: {WebhookURL: "http://127.0.0.1:1/hook/" + fake},
		ProviderNtfy:    {ServerURL: "http://127.0.0.1:1", Topic: fake},
		ProviderWebhook: {URL: "http://127.0.0.1:1/in/" + fake + "?token=" + fake},
	} {
		ch, err := svc.CreateChannel(ctx, testAdmin(), provider, provider, true, []string{EventMediaAdded}, cfg, "127.0.0.1")
		if err != nil {
			t.Fatalf("%s: %v", provider, err)
		}
		res, err := svc.TestChannel(ctx, testAdmin(), ch.ID, "", "127.0.0.1")
		if err != nil || res.OK || !strings.Contains(res.Error, "127.0.0.1:1") {
			t.Fatalf("%s: result %+v, %v; want a connection error naming the server", provider, res, err)
		}
		row, err := st.GetNotificationChannel(ctx, ch.ID)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(res.Error+row.LastError, fake) {
			t.Errorf("%s: secret in %q / %q", provider, res.Error, row.LastError)
		}

		// Text saved by an older version.
		address := cfg.WebhookURL + cfg.URL
		if address == "" {
			continue
		}
		if err := st.RecordNotificationDelivery(ctx, ch.ID, EventTest, time.Now(), provider+` request failed: Post "`+address+`": EOF`); err != nil {
			t.Fatal(err)
		}
		row, _ = st.GetNotificationChannel(ctx, ch.ID)
		if got := toChannelDTO(row, true).LastError; got != provider+` request failed: Post "[hidden]": EOF` {
			t.Errorf("%s: saved error shown as %q", provider, got)
		}
	}
}

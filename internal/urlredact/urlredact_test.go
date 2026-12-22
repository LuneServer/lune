package urlredact

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

const fake = "not-a-real-key"

func TestTransportErrorKeepsCauseWithoutSecret(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://user:"+fake+"@127.0.0.1:1/hooks/"+fake+"?apikey="+fake+"#"+fake, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, err = http.DefaultClient.Do(req)
	if err == nil || !strings.Contains(err.Error(), fake) {
		t.Fatalf("expected net/http to include the address, got %v", err)
	}

	got := Path(err)
	if strings.Contains(got.Error(), fake) {
		t.Fatalf("secret left in %q", got)
	}
	if !strings.Contains(got.Error(), "http://127.0.0.1:1") || !errors.Is(got, context.Canceled) {
		t.Fatalf("lost the server or the cause: %v", got)
	}

	if s := Query(err).Error(); strings.Count(s, fake) != 1 || !strings.Contains(s, "/hooks/"+fake) {
		t.Fatalf("Query should keep only the path: %q", s)
	}
}

func TestUnparsableAddressIsHidden(t *testing.T) {
	_, err := url.Parse("http://[::1?apikey=" + fake)
	if got := Query(err).Error(); strings.Contains(got, fake) {
		t.Fatalf("secret left in %q", got)
	}
}

func TestOtherErrorsAreUntouched(t *testing.T) {
	plain := errors.New("HTTP 500")
	if Query(plain) != plain || Query(nil) != nil {
		t.Fatal("an error without an address must be returned as is")
	}
}

func TestText(t *testing.T) {
	for in, want := range map[string]string{
		`Post "https://api.mdblist.com/imdb/movie?apikey=` + fake + `": dial tcp: timeout`:         `Post "https://api.mdblist.com/imdb/movie?apikey=[hidden]": dial tcp: timeout`,
		`Get "https://x/3/movie/1?api_key=` + fake + `&language=en": EOF`:                          `Get "https://x/3/movie/1?api_key=[hidden]&language=en": EOF`,
		`discord request failed: Post "https://discord.com/api/webhooks/12/` + fake + `": EOF`:     `discord request failed: Post "https://discord.com/api/webhooks/12/[hidden]": EOF`,
		`discord request failed: Post "https://discord.com/api/v10/webhooks/12/` + fake + `": EOF`: `discord request failed: Post "https://discord.com/api/v10/webhooks/12/[hidden]": EOF`,
		`mdblist returned HTTP 500`: `mdblist returned HTTP 500`,
	} {
		if got := Text(in); got != want {
			t.Errorf("Text(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAddress(t *testing.T) {
	for in, want := range map[string]string{
		`Get "https://datasets.imdbws.com/title.ratings.tsv.gz": dial tcp 18.66.2.1:443: connect: connection refused`: `Get "[hidden]": dial tcp: connect: connection refused`,
		`Get "https://x/3/movie/1?api_key=` + fake + `&language=en": EOF`:                                             `Get "[hidden]": EOF`,
		`Get "https://api.x.org/a": dial tcp: lookup api.x.org on 192.168.1.1:53: no such host`:                       `Get "[hidden]": dial tcp: lookup: no such host`,
		`Get "https://api.x.org/a": dial tcp: lookup api.x.org: no such host`:                                         `Get "[hidden]": dial tcp: lookup: no such host`,
		`Get "http://[::1]:9/a": dial tcp [::1]:9: connect: connection refused`:                                       `Get "[hidden]": dial tcp: connect: connection refused`,
		`read tcp 10.0.0.2:5000->1.2.3.4:443: i/o timeout`:                                                            `read tcp: i/o timeout`,
		`tmdb /search/movie returned status 404`:                                                                      `tmdb /search/movie returned status 404`,
	} {
		if got := Address(in); got != want {
			t.Errorf("Address(%q) = %q, want %q", in, got, want)
		}
	}
}

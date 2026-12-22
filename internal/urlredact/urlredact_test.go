package urlredact

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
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

// The reason in a net/url or net/http error can quote part of the address again.
func TestReasonIsCleanedToo(t *testing.T) {
	redirect := func(location string) error {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Location", location)
			w.WriteHeader(http.StatusFound)
		}))
		defer srv.Close()
		_, err := http.Get(srv.URL)
		return err
	}
	parse := func(raw string) error {
		_, err := url.Parse(raw)
		return err
	}
	for name, err := range map[string]error{
		"redirect":            redirect("http://[bad/hooks/" + fake + "?apikey=" + fake),
		"redirect with quote": redirect(`http://[bad/"` + fake + `"`),
		"slash in password":   parse("http://user:" + fake + "/x@host"),
	} {
		if err == nil || !strings.Contains(err.Error(), fake) {
			t.Fatalf("%s: expected the secret in the original error, got %v", name, err)
		}
		for _, got := range []error{Query(err), Path(err)} {
			if strings.Contains(got.Error(), fake) || !strings.Contains(got.Error(), hidden) {
				t.Errorf("%s: %v", name, got)
			}
		}
	}

	if got := Query(parse("http://h/%zz")); !errors.As(got, new(url.EscapeError)) {
		t.Errorf("lost the cause: %v", got)
	}
	slow := &url.Error{Op: "Get", URL: "http://h/", Err: fmt.Errorf(`waiting for "http://h/%s": %w`, fake, context.DeadlineExceeded)}
	if got := Query(slow); strings.Contains(got.Error(), fake) || !got.(*url.Error).Timeout() || !errors.Is(got, context.DeadlineExceeded) {
		t.Errorf("lost the timeout or kept the secret: %v", got)
	}
	plain := &url.Error{Op: "Get", URL: "ftp://h/", Err: errors.New(`unsupported protocol scheme "ftp"`)}
	if got := Query(plain); got.Error() != plain.Error() {
		t.Errorf("useful text lost: %v", got)
	}
}

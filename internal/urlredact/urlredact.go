// Package urlredact keeps secrets that travel in an address out of errors, logs and API responses.
//
// net/http puts the full request URL in every transport error. Some services take their key as a
// query parameter (TMDB, MDBList) or as part of the path (Discord webhooks), so such an error must
// be cleaned where the request is made, before anyone can store, log or return it.
package urlredact

import (
	"errors"
	"net/url"
	"regexp"
)

const hidden = "[hidden]"

// Query removes the credentials, query and fragment from the address in a net/http or net/url
// error. The error keeps its cause, so errors.Is, errors.As and Timeout still work.
func Query(err error) error {
	return clean(err, false)
}

// Path does the same as Query and removes the path too, for addresses that are secret as a whole.
func Path(err error) error {
	return clean(err, true)
}

func clean(err error, dropPath bool) error {
	var ue *url.Error
	if !errors.As(err, &ue) {
		return err
	}
	return &url.Error{Op: ue.Op, URL: address(ue.URL, dropPath), Err: clean(ue.Err, dropPath)}
}

func address(raw string, dropPath bool) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return hidden
	}
	out := url.URL{Scheme: u.Scheme, Host: u.Host}
	if !dropPath {
		out.Path, out.RawPath = u.Path, u.RawPath
	}
	return out.String()
}

var (
	secretParam   = regexp.MustCompile(`(?i)([?&](?:api_?key|(?:access_?|auth_?)?token|key|secret|password)=)[^&#\s"']+`)
	discordSecret = regexp.MustCompile(`(/api/(?:v\d+/)?webhooks/\d+/)[^/?#\s"']+`)
)

// Text hides secrets in addresses inside text that was saved before errors were cleaned at the
// source. Everything else in the text stays as it was.
func Text(s string) string {
	s = secretParam.ReplaceAllString(s, "${1}"+hidden)
	return discordSecret.ReplaceAllString(s, "${1}"+hidden)
}

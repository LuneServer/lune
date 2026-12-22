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
	"strings"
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
	return &url.Error{Op: ue.Op, URL: address(ue.URL, dropPath), Err: cleanCause(ue.Err, dropPath)}
}

// cleanCause also hides what the reason itself quotes: the part of an address that couldn't be read,
// or the address a server redirected to.
func cleanCause(err error, dropPath bool) error {
	var ue *url.Error
	if err == nil || errors.As(err, &ue) {
		return clean(err, dropPath)
	}
	text := quoted.ReplaceAllStringFunc(err.Error(), func(q string) string {
		if strings.ContainsAny(q[1:len(q)-1], `/?#@:%\`) {
			return hidden
		}
		return q
	})
	if text == err.Error() {
		return err
	}
	return &cause{text: text, err: err}
}

// cause is an error with something hidden from its text.
type cause struct {
	text string
	err  error
}

func (c *cause) Error() string { return c.text }
func (c *cause) Unwrap() error { return c.err }

// Timeout is for url.Error, which asks its cause directly.
func (c *cause) Timeout() bool {
	var t interface{ Timeout() bool }
	return errors.As(c.err, &t) && t.Timeout()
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
	quoted        = regexp.MustCompile(`"(?:\\.|[^"\\])*"`)
	secretParam   = regexp.MustCompile(`(?i)([?&](?:api_?key|(?:access_?|auth_?)?token|key|secret|password)=)[^&#\s"']+`)
	discordSecret = regexp.MustCompile(`(/api/(?:v\d+/)?webhooks/\d+/)[^/?#\s"']+`)
)

// Text hides secrets in addresses inside text that was saved before errors were cleaned at the
// source. Everything else in the text stays as it was.
func Text(s string) string {
	s = secretParam.ReplaceAllString(s, "${1}"+hidden)
	return discordSecret.ReplaceAllString(s, "${1}"+hidden)
}

var (
	webAddress = regexp.MustCompile(`(?i)\b(?:https?|wss?)://[^\s"'<>]+`)
	dialled    = regexp.MustCompile(`\b(dial (?:tcp|udp)[46]?) \S+:\d+`)
	lookedUp   = regexp.MustCompile(`\b(lookup) \S+?(?: on \S+)?: `)
	connection = regexp.MustCompile(`\b((?:read|write) (?:tcp|udp)[46]?) \S+->\S+:\d+`)
)

// Address takes every address out of an error's text, secrets included: the web address asked for,
// and the machine it led to. What went wrong stays, for an admin to read.
func Address(s string) string {
	s = webAddress.ReplaceAllString(s, hidden)
	s = connection.ReplaceAllString(s, "$1")
	s = dialled.ReplaceAllString(s, "$1")
	return lookedUp.ReplaceAllString(s, "$1: ")
}

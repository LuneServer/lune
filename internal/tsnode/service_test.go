package tsnode

import (
	"context"
	"path/filepath"
	"testing"
)

func TestValidateHostname(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"", "lune", false},
		{"  Lune-Home ", "lune-home", false},
		{"lune1", "lune1", false},
		{"-bad", "", true},
		{"bad-", "", true},
		{"bad_name", "", true},
		{"bad.name", "", true},
	}
	for _, tc := range cases {
		got, err := ValidateHostname(tc.in)
		if (err != nil) != tc.wantErr {
			t.Fatalf("ValidateHostname(%q): err=%v wantErr=%v", tc.in, err, tc.wantErr)
		}
		if !tc.wantErr && got != tc.want {
			t.Fatalf("ValidateHostname(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestValidateControlURL(t *testing.T) {
	if got, err := ValidateControlURL(""); err != nil || got != "" {
		t.Fatalf("empty control URL: got=%q err=%v", got, err)
	}
	if got, err := ValidateControlURL("https://headscale.example.com/"); err != nil || got != "https://headscale.example.com" {
		t.Fatalf("valid headscale URL: got=%q err=%v", got, err)
	}
	if _, err := ValidateControlURL("ftp://bad.example.com"); err == nil {
		t.Fatal("expected error for non-http scheme")
	}
}

func TestServiceDisabledDoesNotStart(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "tailscale")
	svc := NewService(context.Background(), dir, nil, nil)
	defer svc.Close()

	if err := svc.Configure(Config{Enabled: false, Hostname: "lune-media"}); err != nil {
		t.Fatalf("Configure(disabled): %v", err)
	}
	st := svc.Status()
	if st.Enabled || st.Running || st.BackendState != StateStopped {
		t.Fatalf("unexpected status when disabled: %+v", st)
	}
	if st.Hostname != "lune-media" {
		t.Fatalf("hostname = %q, want lune-media", st.Hostname)
	}
}

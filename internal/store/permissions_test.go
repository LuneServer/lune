package store

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestOpenRestrictsDatabaseFilePermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix permissions")
	}
	ctx := context.Background()
	for name, pre := range map[string]bool{"new": false, "existing world-readable": true} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "lune.db")
			if pre {
				if err := os.WriteFile(path, nil, 0o644); err != nil {
					t.Fatal(err)
				}
				_ = os.Chmod(path, 0o644)
			}
			db, err := Open(ctx, path)
			if err != nil {
				t.Fatalf("Open: %v", err)
			}
			defer db.Close()
			if err := db.SetSetting(ctx, "k", "v"); err != nil { // force a WAL write
				t.Fatalf("SetSetting: %v", err)
			}
			for _, p := range []string{path, path + "-wal"} {
				info, err := os.Stat(p)
				if err != nil {
					t.Fatalf("stat %s: %v", filepath.Base(p), err)
				}
				if perm := info.Mode().Perm(); perm&0o077 != 0 {
					t.Fatalf("%s mode = %o, want no group/other access", filepath.Base(p), perm)
				}
			}
		})
	}
}

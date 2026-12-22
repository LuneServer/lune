package api

import (
	"bytes"
	"context"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/maintenance"
	"github.com/LuneServer/lune/internal/store"
)

func TestAdminMaintenanceEndpoints(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		StartedAt: time.Now(),
	})

	// Setup admin
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "super-secret-password",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// GET default status
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/maintenance", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET maintenance status = %d body=%s", rec.Code, rec.Body.String())
	}
	var st maintenance.Status
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil {
		t.Fatalf("unmarshal status: %v", err)
	}
	if !st.Config.Enabled || st.Config.IntervalHours != 24 || st.Config.AuditRetentionDays != 90 {
		t.Fatalf("unexpected default maintenance config: %+v", st.Config)
	}

	// PUT invalid config -> 400
	bad := st.Config
	bad.AuditRetentionDays = 2
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/maintenance/config", bad, adminCookie, "")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid retention days, got %d", rec.Code)
	}

	// PUT valid config -> 200
	updated := st.Config
	updated.IntervalHours = 48
	updated.AuditRetentionDays = 60
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/maintenance/config", updated, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT maintenance config status = %d body=%s", rec.Code, rec.Body.String())
	}
	var stAfterPut maintenance.Status
	_ = json.Unmarshal(rec.Body.Bytes(), &stAfterPut)
	if stAfterPut.Config.IntervalHours != 48 || stAfterPut.Config.AuditRetentionDays != 60 {
		t.Fatalf("unexpected saved config: %+v", stAfterPut.Config)
	}

	// POST run -> 200 with populated last_run
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/maintenance/run", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST maintenance run status = %d body=%s", rec.Code, rec.Body.String())
	}
	var stAfterRun maintenance.Status
	_ = json.Unmarshal(rec.Body.Bytes(), &stAfterRun)
	if stAfterRun.LastRun == nil || stAfterRun.LastRun.Trigger != "manual" || !stAfterRun.LastRun.DatabaseOptimized {
		t.Fatalf("unexpected run report: %+v", stAfterRun.LastRun)
	}

	// The activity log names the task and counts its errors.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/maintenance/run?task=optimize_db", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST single task status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/audit", nil, adminCookie, "")
	if body := rec.Body.String(); rec.Code != http.StatusOK || !strings.Contains(body, "task=optimize_db outcome=completed") || !strings.Contains(body, "errors=0") {
		t.Fatalf("audit status = %d body=%s", rec.Code, body)
	}

	// Unauthenticated -> 401
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/maintenance", nil, nil, "")
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", rec.Code)
	}
}

func TestAdminMaintenanceBackupsAndRestore(t *testing.T) {
	ctx := context.Background()
	dataDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(dataDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeDev, DataDir: dataDir},
		Store:     db,
		Auth:      authSvc,
		StartedAt: time.Now(),
	})

	// Setup admin
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "super-secret-password",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d", rec.Code)
	}
	adminCookie := rec.Result().Cookies()[0]

	// Create a non-admin member and log in to verify 403 enforcement.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username": "member1",
		"password": "member-secret-password",
		"role":     "member",
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member status = %d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username":    "member1",
		"password":    "member-secret-password",
		"client_kind": "web",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d body=%s", rec.Code, rec.Body.String())
	}
	memberCookie := rec.Result().Cookies()[0]

	// 1. Auth & Role enforcement on backup routes.
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/admin/maintenance/backups"},
		{http.MethodPost, "/api/v1/admin/maintenance/backups"},
		{http.MethodDelete, "/api/v1/admin/maintenance/backups/lune-backup-20260101-000000Z.db"},
		{http.MethodPost, "/api/v1/admin/maintenance/backups/lune-backup-20260101-000000Z.db/restore"},
		{http.MethodDelete, "/api/v1/admin/maintenance/restore"},
		{http.MethodGet, "/api/v1/admin/maintenance/backups/lune-backup-20260101-000000Z.db/download"},
		{http.MethodPost, "/api/v1/admin/maintenance/restore/upload"},
	} {
		if r := doJSON(t, h, tc.method, tc.path, nil, nil, ""); r.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s unauthenticated = %d, want 401", tc.method, tc.path, r.Code)
		}
		if r := doJSON(t, h, tc.method, tc.path, nil, memberCookie, ""); r.Code != http.StatusForbidden {
			t.Fatalf("%s %s member = %d, want 403", tc.method, tc.path, r.Code)
		}
	}

	// 2. CSRF protection on cookie-authenticated mutations.
	csrfReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/maintenance/backups", nil)
	csrfReq.AddCookie(adminCookie)
	csrfReq.Header.Set("Sec-Fetch-Site", "cross-site")
	csrfRec := httptest.NewRecorder()
	h.ServeHTTP(csrfRec, csrfReq)
	if csrfRec.Code != http.StatusForbidden {
		t.Fatalf("cross-site POST backups = %d, want 403", csrfRec.Code)
	}

	// 3. Create backup immediately.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/maintenance/backups", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST backups = %d body=%s", rec.Code, rec.Body.String())
	}
	var createdResp struct {
		Backup maintenance.BackupEntry `json:"backup"`
		maintenance.BackupList
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createdResp); err != nil {
		t.Fatalf("unmarshal create backup: %v", err)
	}
	if createdResp.Backup.Name == "" || createdResp.Backup.SizeBytes <= 0 || len(createdResp.Backups) != 1 {
		t.Fatalf("unexpected create response: %+v", createdResp)
	}
	backupName := createdResp.Backup.Name

	// 4. Download backup and check headers + SQLite magic bytes.
	dlReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/maintenance/backups/"+backupName+"/download", nil)
	dlReq.AddCookie(adminCookie)
	dlRec := httptest.NewRecorder()
	h.ServeHTTP(dlRec, dlReq)
	if dlRec.Code != http.StatusOK {
		t.Fatalf("GET download = %d body=%s", dlRec.Code, dlRec.Body.String())
	}
	if ct := dlRec.Header().Get("Content-Type"); ct != "application/vnd.sqlite3" {
		t.Fatalf("Content-Type = %q, want application/vnd.sqlite3", ct)
	}
	if cc := dlRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	if cd := dlRec.Header().Get("Content-Disposition"); !strings.Contains(cd, backupName) {
		t.Fatalf("Content-Disposition = %q, want filename %q", cd, backupName)
	}
	downloadedBytes := dlRec.Body.Bytes()
	if !bytes.HasPrefix(downloadedBytes, []byte("SQLite format 3\x00")) {
		t.Fatalf("downloaded body does not start with SQLite header")
	}

	// 5. Reject invalid backup name on download & delete.
	badDlReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/maintenance/backups/not-a-valid-backup.db/download", nil)
	badDlReq.AddCookie(adminCookie)
	badDlRec := httptest.NewRecorder()
	h.ServeHTTP(badDlRec, badDlReq)
	if badDlRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid download name status = %d, want 400", badDlRec.Code)
	}

	// 6. Stage restore from existing backup.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/maintenance/backups/"+backupName+"/restore", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("POST stage restore = %d body=%s", rec.Code, rec.Body.String())
	}
	var staged maintenance.StagedRestoreInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &staged); err != nil {
		t.Fatalf("unmarshal staged restore: %v", err)
	}
	if staged.SourceName != backupName || staged.Metadata.UserCount != 2 {
		t.Fatalf("unexpected staged restore info: %+v", staged)
	}

	// 7. GET backups & GET maintenance both reflect staged restore.
	rec = doJSON(t, h, http.MethodGet, "/api/v1/admin/maintenance/backups", nil, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET backups = %d", rec.Code)
	}
	var list maintenance.BackupList
	_ = json.Unmarshal(rec.Body.Bytes(), &list)
	if !list.RestartRequired || list.StagedRestore == nil {
		t.Fatalf("expected RestartRequired=true in backup list: %+v", list)
	}

	// 8. Cancel staged restore.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/admin/maintenance/restore", nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE restore = %d, want 204", rec.Code)
	}

	// 9. Upload invalid file via raw body -> 422.
	badUpReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/maintenance/restore/upload?filename=bad.db", strings.NewReader("not sqlite"))
	badUpReq.AddCookie(adminCookie)
	badUpReq.Header.Set("Content-Type", "application/octet-stream")
	badUpRec := httptest.NewRecorder()
	h.ServeHTTP(badUpRec, badUpReq)
	if badUpRec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("invalid upload status = %d body=%s, want 422", badUpRec.Code, badUpRec.Body.String())
	}

	// 10. Upload valid backup via multipart/form-data -> 200.
	var mpBuf bytes.Buffer
	mw := multipart.NewWriter(&mpBuf)
	fw, err := mw.CreateFormFile("file", "uploaded-snapshot.db")
	if err != nil {
		t.Fatalf("CreateFormFile: %v", err)
	}
	if _, err := fw.Write(downloadedBytes); err != nil {
		t.Fatalf("write multipart file: %v", err)
	}
	_ = mw.Close()

	upReq := httptest.NewRequest(http.MethodPost, "/api/v1/admin/maintenance/restore/upload", &mpBuf)
	upReq.AddCookie(adminCookie)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	upRec := httptest.NewRecorder()
	h.ServeHTTP(upRec, upReq)
	if upRec.Code != http.StatusOK {
		t.Fatalf("multipart upload status = %d body=%s", upRec.Code, upRec.Body.String())
	}
	var uploadedStaged maintenance.StagedRestoreInfo
	if err := json.Unmarshal(upRec.Body.Bytes(), &uploadedStaged); err != nil {
		t.Fatalf("unmarshal uploaded staged info: %v", err)
	}
	if uploadedStaged.SourceName != "uploaded-snapshot.db" || uploadedStaged.Metadata.UserCount != 2 {
		t.Fatalf("unexpected uploaded staged info: %+v", uploadedStaged)
	}

	// 11. Delete original backup -> 204.
	rec = doJSON(t, h, http.MethodDelete, "/api/v1/admin/maintenance/backups/"+backupName, nil, adminCookie, "")
	if rec.Code != http.StatusNoContent {
		t.Fatalf("DELETE backup = %d, want 204", rec.Code)
	}

	// 12. Verify audit events were recorded.
	events, err := db.ListAuditEvents(ctx, 50)
	if err != nil {
		t.Fatalf("ListAuditEvents: %v", err)
	}
	seen := make(map[string]bool)
	for _, ev := range events {
		seen[ev.EventType] = true
	}
	for _, want := range []string{
		"admin.backup_created",
		"admin.backup_downloaded",
		"admin.backup_restore_staged",
		"admin.backup_restore_canceled",
		"admin.backup_restore_upload_staged",
		"admin.backup_deleted",
	} {
		if !seen[want] {
			t.Fatalf("expected audit event %q to be recorded; saw %v", want, seen)
		}
	}
}

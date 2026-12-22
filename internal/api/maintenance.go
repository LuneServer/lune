package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/maintenance"
	"github.com/LuneServer/lune/internal/store"
)

type MaintenanceStatusResponse struct {
	Body maintenance.Status
}

type UpdateMaintenanceConfigInput struct {
	Body maintenance.Config
}

type BackupListResponse struct {
	Body maintenance.BackupList
}

type CreateBackupResponse struct {
	Body struct {
		Backup maintenance.BackupEntry `json:"backup"`
		maintenance.BackupList
	}
}

type BackupNameInput struct {
	Name string `path:"name" minLength:"1" maxLength:"128"`
}

type StagedRestoreResponse struct {
	Body maintenance.StagedRestoreInfo
}

func mapBackupError(err error) error {
	switch {
	case errors.Is(err, maintenance.ErrInvalidBackupName):
		return huma.Error400BadRequest(err.Error())
	case errors.Is(err, maintenance.ErrBackupNotFound):
		return huma.Error404NotFound("backup not found")
	case errors.Is(err, maintenance.ErrBackupTooLarge):
		return huma.Error413RequestEntityTooLarge(err.Error())
	case errors.Is(err, maintenance.ErrInvalidBackupFile), errors.Is(err, store.ErrInvalidBackup):
		return huma.Error422UnprocessableEntity(err.Error())
	case errors.Is(err, maintenance.ErrBackupUnavailable):
		return huma.Error503ServiceUnavailable(err.Error())
	default:
		return huma.Error500InternalServerError("backup operation failed", err)
	}
}

func registerMaintenanceAdminRoutes(r chi.Router, api huma.API, maintSvc *maintenance.Service, db *store.Store) {
	if maintSvc == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-maintenance",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/maintenance",
		Summary:     "Get periodic housekeeping configuration, schedule, and last run report",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*MaintenanceStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		return &MaintenanceStatusResponse{Body: maintSvc.Status()}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-maintenance-config",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/maintenance/config",
		Summary:     "Update periodic housekeeping settings and reschedule live",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *UpdateMaintenanceConfigInput) (*MaintenanceStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		st, err := maintSvc.UpdateConfig(ctx, in.Body)
		if err != nil {
			if errors.Is(err, maintenance.ErrInvalidConfig) {
				return nil, huma.Error400BadRequest(err.Error())
			}
			return nil, huma.Error500InternalServerError("failed to save maintenance settings", err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.maintenance_config_updated",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail: fmt.Sprintf("enabled=%t interval=%dh time=%s artwork=%t(%dh) transcode=%t(%dd) audit=%t(%dd) db_opt=%t chapters=%t trickplay=%t(%ds,%dpx) ratings=%t backup=%t(%d)",
					in.Body.Enabled, in.Body.IntervalHours, in.Body.ScheduleTime,
					in.Body.CleanupOrphanedArtwork, in.Body.ArtworkGraceHours,
					in.Body.CleanupTranscodeCache, in.Body.SubtitleCacheDays,
					in.Body.PruneAuditLogs, in.Body.AuditRetentionDays,
					in.Body.OptimizeDatabase, in.Body.GenerateChapterThumbnails,
					st.Config.GenerateTrickplay, st.Config.TrickplayIntervalSeconds, st.Config.TrickplayWidth,
					*st.Config.SyncExternalRatings, *st.Config.BackupDatabase, st.Config.BackupRetentionCount),
			})
		}
		return &MaintenanceStatusResponse{Body: st}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-run-maintenance",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/maintenance/run",
		Summary:     "Run a full housekeeping maintenance pass or a single task immediately",
		Description: "Runs synchronously and returns the updated status. A task that could not run (for example while a library scan or playback is active, or when FFmpeg is missing) is listed in `last_run.skipped` with its reason, and `last_run.outcome` is `skipped` (nothing ran), `partial`, `completed` or `canceled`.",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *struct {
		Task string `query:"task" doc:"Optional single task to run: artwork, transcode_cache, audit, chapter_thumbnails, trickplay, optimize_db, ratings, or backup"`
	}) (*MaintenanceStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		st, err := maintSvc.RunTask(ctx, in.Task)
		if err != nil {
			if errors.Is(err, maintenance.ErrAlreadyRunning) {
				return nil, huma.Error409Conflict("maintenance run already in progress")
			}
			if errors.Is(err, maintenance.ErrInvalidTask) {
				return nil, huma.Error400BadRequest(err.Error())
			}
			return nil, huma.Error500InternalServerError("maintenance run failed", err)
		}
		if db != nil {
			detail := "manual housekeeping completed"
			if st.LastRun != nil {
				detail = fmt.Sprintf("task=%s outcome=%s canceled=%t artwork=%d transcode=%d audit_pruned=%d chapters=%d trickplay=%d db_opt=%t ratings=%t db_backup=%t errors=%d",
					in.Task,
					st.LastRun.Outcome,
					st.LastRun.Canceled,
					st.LastRun.ArtworkFilesRemoved,
					st.LastRun.TranscodeItemsRemoved,
					st.LastRun.AuditEventsPruned,
					st.LastRun.ChapterThumbnailsGenerated,
					st.LastRun.TrickplayGenerated,
					st.LastRun.DatabaseOptimized,
					st.LastRun.RatingsSynced,
					st.LastRun.DatabaseBackedUp,
					len(st.LastRun.Errors))
			}
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.maintenance_run",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    detail,
			})
		}
		return &MaintenanceStatusResponse{Body: st}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-cancel-maintenance",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/maintenance/cancel",
		Summary:     "Cancel an in-progress housekeeping maintenance pass",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*MaintenanceStatusResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("admin privileges required")
		}
		canceled := maintSvc.CancelRun()
		if canceled && db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.maintenance_canceled",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    "maintenance run canceled by admin",
			})
		}
		return &MaintenanceStatusResponse{Body: maintSvc.Status()}, nil
	})

	// Database Backups & Staged Restore (JSON endpoints via Huma).

	huma.Register(api, huma.Operation{
		OperationID: "admin-list-maintenance-backups",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/maintenance/backups",
		Summary:     "List stored SQLite database backups and any staged restore",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*BackupListResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		list, err := maintSvc.ListBackups()
		if err != nil {
			return nil, mapBackupError(err)
		}
		return &BackupListResponse{Body: list}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-create-maintenance-backup",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/maintenance/backups",
		Summary:     "Create an online SQLite database backup immediately",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*CreateBackupResponse, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		entry, err := maintSvc.CreateBackup(ctx)
		if err != nil {
			return nil, mapBackupError(err)
		}
		list, err := maintSvc.ListBackups()
		if err != nil {
			return nil, mapBackupError(err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backup_created",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("file=%s bytes=%d", entry.Name, entry.SizeBytes),
			})
		}
		out := &CreateBackupResponse{}
		out.Body.Backup = entry
		out.Body.BackupList = list
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-delete-maintenance-backup",
		Method:        http.MethodDelete,
		Path:          "/api/v1/admin/maintenance/backups/{name}",
		Summary:       "Delete a stored SQLite database backup file",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Admin"},
	}, func(ctx context.Context, in *BackupNameInput) (*struct{}, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		if err := maintSvc.DeleteBackup(in.Name); err != nil {
			return nil, mapBackupError(err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backup_deleted",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("file=%s", in.Name),
			})
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-stage-maintenance-restore",
		Method:      http.MethodPost,
		Path:        "/api/v1/admin/maintenance/backups/{name}/restore",
		Summary:     "Stage an existing SQLite backup to be restored on next server restart",
		Tags:        []string{"Admin"},
	}, func(ctx context.Context, in *BackupNameInput) (*StagedRestoreResponse, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		info, err := maintSvc.StageRestoreFromBackup(ctx, in.Name)
		if err != nil {
			return nil, mapBackupError(err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backup_restore_staged",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    fmt.Sprintf("source=%s bytes=%d users=%d libraries=%d items=%d", info.SourceName, info.SizeBytes, info.Metadata.UserCount, info.Metadata.LibraryCount, info.Metadata.MediaItemCount),
			})
		}
		return &StagedRestoreResponse{Body: info}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "admin-cancel-maintenance-restore",
		Method:        http.MethodDelete,
		Path:          "/api/v1/admin/maintenance/restore",
		Summary:       "Cancel a pending staged SQLite database restore",
		DefaultStatus: http.StatusNoContent,
		Tags:          []string{"Admin"},
	}, func(ctx context.Context, _ *struct{}) (*struct{}, error) {
		user, err := requireAdmin(ctx)
		if err != nil {
			return nil, err
		}
		if err := maintSvc.CancelStagedRestore(); err != nil {
			return nil, mapBackupError(err)
		}
		if db != nil {
			_ = db.InsertAuditEvent(ctx, store.AuditEvent{
				EventType: "admin.backup_restore_canceled",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(ctx),
				Detail:    "staged database restore canceled by admin",
			})
		}
		return nil, nil
	})

	// Raw binary download & upload routes (covered by adminLANOnlyMiddleware & csrfMiddleware).

	r.Get("/api/v1/admin/maintenance/backups/{name}/download", func(w http.ResponseWriter, req *http.Request) {
		user, ok := adminFromRequest(w, req)
		if !ok {
			return
		}
		name := chi.URLParam(req, "name")
		path, err := maintSvc.BackupFilePath(name)
		if err != nil {
			switch {
			case errors.Is(err, maintenance.ErrInvalidBackupName):
				writeJSONError(w, http.StatusBadRequest, err.Error())
			case errors.Is(err, maintenance.ErrBackupNotFound):
				writeJSONError(w, http.StatusNotFound, "backup not found")
			case errors.Is(err, maintenance.ErrBackupUnavailable):
				writeJSONError(w, http.StatusServiceUnavailable, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, "failed to open backup")
			}
			return
		}
		if db != nil {
			_ = db.InsertAuditEvent(req.Context(), store.AuditEvent{
				EventType: "admin.backup_downloaded",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(req.Context()),
				Detail:    fmt.Sprintf("file=%s", name),
			})
		}
		w.Header().Set("Content-Type", "application/vnd.sqlite3")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", name))
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		http.ServeFile(w, req, path)
	})

	r.Post("/api/v1/admin/maintenance/restore/upload", func(w http.ResponseWriter, req *http.Request) {
		user, ok := adminFromRequest(w, req)
		if !ok {
			return
		}

		var reader io.Reader
		var originalName string

		ct := strings.ToLower(req.Header.Get("Content-Type"))
		if strings.HasPrefix(ct, "multipart/form-data") {
			mr, err := req.MultipartReader()
			if err != nil {
				writeJSONError(w, http.StatusBadRequest, "invalid multipart form upload")
				return
			}
			for {
				part, err := mr.NextPart()
				if errors.Is(err, io.EOF) {
					break
				}
				if err != nil {
					var maxBytesErr *http.MaxBytesError
					if errors.As(err, &maxBytesErr) {
						writeJSONError(w, http.StatusRequestEntityTooLarge, "backup upload exceeds 512 MiB limit")
						return
					}
					writeJSONError(w, http.StatusBadRequest, "failed to read multipart upload")
					return
				}
				field := part.FormName()
				if field == "file" || field == "backup" {
					reader = part
					originalName = part.FileName()
					defer part.Close()
					break
				}
				_ = part.Close()
			}
			if reader == nil {
				writeJSONError(w, http.StatusUnprocessableEntity, "multipart form must include a 'file' or 'backup' field")
				return
			}
		} else {
			reader = req.Body
			originalName = req.URL.Query().Get("filename")
			if originalName == "" {
				originalName = req.Header.Get("X-Backup-Filename")
			}
		}

		info, err := maintSvc.StageRestoreFromUpload(req.Context(), reader, originalName, maintenance.MaxBackupUploadBytes)
		if err != nil {
			var maxBytesErr *http.MaxBytesError
			switch {
			case errors.As(err, &maxBytesErr), errors.Is(err, maintenance.ErrBackupTooLarge):
				writeJSONError(w, http.StatusRequestEntityTooLarge, "backup upload exceeds 512 MiB limit")
			case errors.Is(err, maintenance.ErrInvalidBackupFile), errors.Is(err, store.ErrInvalidBackup):
				writeJSONError(w, http.StatusUnprocessableEntity, err.Error())
			case errors.Is(err, maintenance.ErrBackupUnavailable):
				writeJSONError(w, http.StatusServiceUnavailable, err.Error())
			default:
				writeJSONError(w, http.StatusInternalServerError, "failed to stage uploaded backup")
			}
			return
		}

		if db != nil {
			_ = db.InsertAuditEvent(req.Context(), store.AuditEvent{
				EventType: "admin.backup_restore_upload_staged",
				ActorID:   user.ID,
				ClientIP:  clientIPFromContext(req.Context()),
				Detail:    fmt.Sprintf("source=%s bytes=%d users=%d libraries=%d items=%d", info.SourceName, info.SizeBytes, info.Metadata.UserCount, info.Metadata.LibraryCount, info.Metadata.MediaItemCount),
			})
		}

		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_ = json.NewEncoder(w).Encode(info)
	})
}

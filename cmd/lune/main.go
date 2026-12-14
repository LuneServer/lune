package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/LuneServer/lune/internal/airlock"
	"github.com/LuneServer/lune/internal/api"
	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/edge"
	"github.com/LuneServer/lune/internal/events"
	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/library"
	"github.com/LuneServer/lune/internal/maintenance"
	"github.com/LuneServer/lune/internal/metadata"
	"github.com/LuneServer/lune/internal/notifications"
	"github.com/LuneServer/lune/internal/ratings"
	"github.com/LuneServer/lune/internal/requests"
	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/stream"
	"github.com/LuneServer/lune/internal/tsnode"
	"github.com/LuneServer/lune/internal/version"
)

func main() {
	showVersion := flag.Bool("version", false, "Print Lune Server version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("lune %s (commit %s, built %s)\n", version.Version, version.Commit, version.BuildDate)
		return
	}

	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintf(os.Stderr, "lune: configuration error: %v\n", err)
		os.Exit(1)
	}

	logger := newLogger(cfg.LogLevel, cfg.LogFormat)
	logger.Info("starting lune server",
		"version", version.Version,
		"edge_mode", cfg.EdgeMode,
		"data_dir", cfg.DataDir,
	)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if applied, err := store.ApplyStagedRestore(ctx, cfg.DataDir, cfg.DBPath(), logger); err != nil {
		logger.Error("staged database restore could not be applied; continuing with existing database", "error", err)
	} else if applied != nil {
		logger.Info("applied staged SQLite database restore",
			"source", applied.SourceName,
			"safety_backup", applied.SafetyBackup,
			"users", applied.Metadata.UserCount,
			"libraries", applied.Metadata.LibraryCount,
			"media_items", applied.Metadata.MediaItemCount,
			"schema_migrations", applied.Metadata.SchemaMigrations,
		)
	}

	db, err := store.Open(ctx, cfg.DBPath())
	if err != nil {
		logger.Error("failed to initialize database", "error", err)
		os.Exit(1)
	}
	defer func() {
		if err := db.Close(); err != nil {
			logger.Warn("error closing database", "error", err)
		}
	}()

	if rawNet, err := db.GetSetting(ctx, config.NetworkConfigSettingKey); err == nil && strings.TrimSpace(rawNet) != "" {
		var stored config.NetworkConfig
		if err := json.Unmarshal([]byte(rawNet), &stored); err != nil {
			logger.Warn("ignoring malformed stored network configuration; falling back to environment", "error", err)
		} else if merged, err := config.ApplyStoredNetworkConfig(cfg, stored); err != nil {
			logger.Warn("ignoring invalid stored network configuration; falling back to environment", "error", err)
		} else {
			cfg = merged
			logger.Info("applied stored network configuration",
				"edge_mode", cfg.EdgeMode,
				"listen_addr", cfg.ListenAddr,
			)
		}
	} else if err != nil && !errors.Is(err, store.ErrNotFound) {
		logger.Warn("failed to load stored network configuration; falling back to environment", "error", err)
	}

	// Keep airlock-runtime.env synchronized with saved configuration on startup so if the file
	// was deleted or drifted out of sync with SQLite, the next restart self-heals automatically.
	if cfg.DataDir != "" {
		netView := config.NetworkConfigFromConfig(cfg)
		var explicitTrusted []netip.Prefix
		if !config.UsesDefaultTrustedProxies(cfg) {
			explicitTrusted = cfg.TrustedProxies
		}
		if err := config.WriteAirlockRuntimeEnv(cfg.DataDir, netView, explicitTrusted); err != nil {
			logger.Warn("failed to sync airlock-runtime.env on startup", "error", err)
		}
	}

	// Fail closed: if Airlock is enabled in ACME or Proxy mode, Lune must NEVER expose itself
	// directly without lune-airlock in front (LUNE_UNIX_LISTEN_PATH must be set by the supervisor).
	if cfg.AirlockEnabled && (cfg.EdgeMode == config.EdgeModeACME || cfg.EdgeMode == config.EdgeModeProxy) && strings.TrimSpace(cfg.UnixListenPath) == "" {
		logger.Error("Airlock is enabled but no lune-airlock upstream Unix socket (LUNE_UNIX_LISTEN_PATH) is configured; regenerated airlock-runtime.env so restarting the container will start lune-airlock",
			"edge_mode", cfg.EdgeMode)
		os.Exit(1)
	}

	if cfg.EdgeMode == config.EdgeModeProxy && config.UsesDefaultTrustedProxies(cfg) {
		// Every private range is trusted by default so a proxy in another container works out of
		// the box, but then any device on the LAN can also set X-Forwarded-For and appear to
		// come from any address.
		logger.Warn("proxy mode trusts X-Forwarded-For from every private network address; set trusted proxies (LUNE_TRUSTED_PROXIES or Console → Network) to your reverse proxy's address",
			"trusted_proxies", config.FormatCIDRs(cfg.TrustedProxies))
	}

	authSvc := auth.NewService(db, security.NewAuthRateLimiter())
	authSvc.SetDataDir(cfg.DataDir)
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := db.PruneExpiredAuthState(ctx); err != nil && !errors.Is(err, context.Canceled) {
					logger.Warn("failed to prune expired auth state", "error", err)
				}
			}
		}
	}()
	libSvc := library.NewService(db, metadata.NewFFProbe(), logger)
	libSvc.SetArtworkDir(filepath.Join(cfg.DataDir, "artwork"))
	libSvc.SetSubtitlesDir(filepath.Join(cfg.DataDir, "subtitles"))
	var tmdbDiscoverer requests.TMDBDiscoverer
	if tmdb := metadata.NewTMDBClient(cfg.TMDBAPIKey, cfg.TMDBBaseURL, cfg.DataDir); tmdb != nil {
		libSvc.SetEnricher(tmdb)
		tmdbDiscoverer = tmdb
		logger.Info("enabled TMDB metadata enricher")
	}
	reqSvc := requests.NewService(db, cfg, tmdbDiscoverer, logger)
	if err := libSvc.BackfillVersionGroups(ctx); err != nil {
		logger.Warn("edition/version group backfill failed", "error", err)
	}

	watcher := library.NewWatcher(libSvc, cfg.ScanInterval)
	libSvc.SetWatcher(watcher)
	go watcher.Run(ctx)
	logger.Info("started library watcher", "periodic_interval", cfg.ScanInterval.String())
	streamSvc, err := stream.NewService(ctx, db, cfg.DataDir, logger)
	if err != nil {
		logger.Error("failed to initialize streaming service", "error", err)
		os.Exit(1)
	}
	defer streamSvc.Shutdown()

	ratingsSvc := ratings.NewService(db, ratings.Options{
		DataDir:       cfg.DataDir,
		EnvMDBListKey: cfg.MDBListAPIKey,
		Logger:        logger,
	})
	reqSvc.SetRatingsWarmer(ratingsSvc)

	transcoderStatus := streamSvc.TranscoderStatus()
	maintSvc := maintenance.NewService(ctx, db, maintenance.Options{
		DataDir:             cfg.DataDir,
		IsScanRunning:       libSvc.HasRunningScan,
		ActiveTranscodeDirs: streamSvc.ActiveTranscodeDirs,
		IsPlaybackActive:    streamSvc.HasActivePlayback,
		HWAccel:             string(transcoderStatus.HWAccel),
		VAAPIDevice:         transcoderStatus.VAAPIDevice,
		SyncExternalRatings: func(syncCtx context.Context) (maintenance.RatingsResult, error) {
			// Pick up IDs TMDB has added since a recent episode was scanned, so this sync rates them.
			// A failed lookup must not report the ratings sync itself as failed.
			if _, err := libSvc.RetryEpisodeIDs(syncCtx); err != nil && !errors.Is(err, context.Canceled) {
				logger.Warn("episode id retry failed", "error", err)
			}
			rep, err := ratingsSvc.SyncWhenFree(syncCtx)
			res := maintenance.RatingsResult{IMDbMatched: rep.IMDbMatched, MDBListFetched: rep.MDBListFetched}
			return res, errors.Join(err, rep.Err())
		},
		Logger: logger,
	})
	// Generate chapter stills / trickplay and apply IMDb ratings to new media as soon as the scan ends.
	libSvc.SetMediaChangedHook(func(itemIDs []string) {
		maintSvc.NotifyMediaAdded(itemIDs)
		go func() {
			if _, err := ratingsSvc.SyncNewMedia(ctx); err != nil && !errors.Is(err, context.Canceled) {
				logger.Debug("post-scan IMDb ratings sync failed", "error", err)
			}
		}()
	})
	go maintSvc.Run(ctx)
	// Episodes indexed earlier need their own IMDb IDs before they can be rated.
	go func() {
		added, err := libSvc.BackfillEpisodeIDs(ctx)
		if err == nil && added > 0 {
			_, err = ratingsSvc.SyncNewMedia(ctx)
		}
		if err != nil && !errors.Is(err, context.Canceled) {
			logger.Warn("episode id backfill failed", "error", err)
		}
		// TMDB vote counts for scores stored before they were kept (rating fallback threshold).
		if _, err := libSvc.BackfillRatingVotes(ctx); err != nil && !errors.Is(err, context.Canceled) {
			logger.Warn("rating votes backfill failed", "error", err)
		}
	}()

	// Perform an initial non-blocking ratings sync on first boot if IMDb is enabled and no sync has run yet.
	if st := ratingsSvc.Status(ctx); st.LastSync == nil && st.Config.IMDbEnabled {
		go func() {
			if _, err := ratingsSvc.Sync(ctx, false); err != nil && !errors.Is(err, context.Canceled) && !errors.Is(err, ratings.ErrAlreadyRunning) {
				logger.Warn("initial external ratings sync failed", "error", err)
			}
		}()
	}

	if colCfg, err := db.GetCollectionsConfig(ctx); err == nil && colCfg.Enabled {
		logger.Info("collections enabled", "auto_tmdb_collections", colCfg.AutoTMDBCollections)
	}

	importerSvc := importer.NewService(db, logger)
	notifSvc := notifications.NewService(ctx, db, notifications.Options{Logger: logger})
	eventHub := events.NewHub(ctx)
	togetherMgr := api.NewTogetherManager(ctx, db, eventHub)
	ipResolver := security.NewClientIPResolver(cfg.TrustedProxies)
	edgeGuard := security.NewEdgeGuard()
	crowdsecBouncer := security.NewCrowdSecBouncer(ctx, version.Version, logger)
	defer crowdsecBouncer.Close()
	tsNode := tsnode.NewService(ctx, cfg.TailscaleDir(), nil, logger)
	defer tsNode.Close()

	var airlockSecret []byte
	var airlockCtrl api.AirlockController
	if cfg.AirlockEnabled || cfg.AirlockControlSock != "" || cfg.UnixListenPath != "" {
		var err error
		airlockSecret, err = airlock.LoadOrGenerateSecret(cfg.AirlockSecretFile)
		if err != nil {
			logger.Error("failed to load Airlock shared secret", "path", cfg.AirlockSecretFile, "error", err)
			os.Exit(1)
		}
		if cfg.AirlockControlSock != "" {
			airlockCtrl = api.NewUnixAirlockClient(cfg.AirlockControlSock, airlockSecret)
			logger.Info("Airlock control client configured", "socket", cfg.AirlockControlSock)
		}
	}

	handler := api.NewHandler(api.Dependencies{
		Config:        cfg,
		Store:         db,
		Auth:          authSvc,
		Library:       libSvc,
		Stream:        streamSvc,
		Requests:      reqSvc,
		Maintenance:   maintSvc,
		Importer:      importerSvc,
		Ratings:       ratingsSvc,
		Notifications: notifSvc,
		Events:        eventHub,
		Together:      togetherMgr,
		IPResolver:    ipResolver,
		EdgeGuard:     edgeGuard,
		CrowdSec:      crowdsecBouncer,
		AirlockCtrl:   airlockCtrl,
		AirlockSecret: airlockSecret,
		TSNode:        tsNode,
		Logger:        logger,
		StartedAt:     time.Now(),
	})

	tsNode.SetHandler(handler)
	if cfg.EdgeMode != config.EdgeModeLocal && cfg.EdgeMode != config.EdgeModeDev && cfg.TSNetEnabled {
		if err := tsNode.Configure(tsnode.Config{
			Enabled:    true,
			Hostname:   cfg.TSNetHostname,
			AuthKey:    cfg.TSNetAuthKey,
			ControlURL: cfg.TSNetControlURL,
		}); err != nil {
			logger.Warn("failed to start embedded Tailscale node", "error", err)
		}
	}

	srv := edge.NewWithPeers(cfg, handler, logger, edge.PeerHooks{
		IsTrustedPeer:   ipResolver.IsTrustedPeer,
		IsPreTLSBlocked: edgeGuard.IsPreTLSBlocked,
	})
	if err := srv.Run(ctx); err != nil {
		logger.Error("edge server exited with error", "error", err)
		os.Exit(1)
	}
	logger.Info("lune server stopped cleanly")
}

func newLogger(level, format string) *slog.Logger {
	var lvl slog.Level
	switch level {
	case "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}

	opts := &slog.HandlerOptions{Level: lvl}
	if format == "json" {
		return slog.New(slog.NewJSONHandler(os.Stdout, opts))
	}
	return slog.New(slog.NewTextHandler(os.Stdout, opts))
}

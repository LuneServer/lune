package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/importer"
	"github.com/LuneServer/lune/internal/store"
)

// importServersSettingKey stores the Plex/Jellyfin/Emby servers an administrator has approved
// for members' watch-state imports.
const importServersSettingKey = "import_servers"

const maxImportServers = 20

// ImportServerDTO is a media server members may import watch history from. Members still sign in
// to it with their own token or account; Lune stores no credentials for it.
type ImportServerDTO struct {
	Source string `json:"source" enum:"plex,jellyfin,emby"`
	URL    string `json:"url" maxLength:"512" doc:"Base URL, e.g. http://192.168.1.10:32400"`
	Label  string `json:"label,omitempty" maxLength:"80"`
}

type importServersConfig struct {
	Servers []ImportServerDTO `json:"servers"`
}

type ImportServersResponse struct {
	Body struct {
		Servers []ImportServerDTO `json:"servers"`
	}
}

type MyImportServersResponse struct {
	Body struct {
		// AnyServer is true for administrators, who may import from any address.
		AnyServer bool              `json:"any_server"`
		Servers   []ImportServerDTO `json:"servers"`
	}
}

type UpdateImportServersInput struct {
	Body struct {
		Servers []ImportServerDTO `json:"servers" maxItems:"20"`
	}
}

func registerImportServerRoutes(api huma.API, st *store.Store) {
	if st == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "admin-get-import-servers",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/import/servers",
		Summary:     "List the media servers members may import watch history from",
		Tags:        []string{"Admin", "Importer"},
	}, func(ctx context.Context, _ *struct{}) (*ImportServersResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		servers, err := loadImportServers(ctx, st)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to load import servers", err)
		}
		out := &ImportServersResponse{}
		out.Body.Servers = servers
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "admin-update-import-servers",
		Method:      http.MethodPut,
		Path:        "/api/v1/admin/import/servers",
		Summary:     "Replace the media servers members may import watch history from",
		Tags:        []string{"Admin", "Importer"},
	}, func(ctx context.Context, input *UpdateImportServersInput) (*ImportServersResponse, error) {
		if _, err := requireAdmin(ctx); err != nil {
			return nil, err
		}
		if len(input.Body.Servers) > maxImportServers {
			return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("at most %d servers", maxImportServers))
		}
		servers := make([]ImportServerDTO, 0, len(input.Body.Servers))
		seen := map[string]bool{}
		for i, s := range input.Body.Servers {
			canonical, err := canonicalImportServerURL(s.URL)
			if err != nil {
				return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("servers[%d].url: %v", i, err))
			}
			switch s.Source {
			case importer.SourcePlex, importer.SourceJellyfin, importer.SourceEmby:
			default:
				return nil, huma.Error422UnprocessableEntity(fmt.Sprintf("servers[%d].source must be plex, jellyfin or emby", i))
			}
			key := s.Source + " " + canonical
			if seen[key] {
				continue
			}
			seen[key] = true
			servers = append(servers, ImportServerDTO{
				Source: s.Source,
				URL:    canonical,
				Label:  strings.TrimSpace(s.Label),
			})
		}
		raw, err := json.Marshal(importServersConfig{Servers: servers})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to encode import servers", err)
		}
		if err := st.SetSetting(ctx, importServersSettingKey, string(raw)); err != nil {
			return nil, huma.Error500InternalServerError("failed to save import servers", err)
		}
		actor, _, _ := currentPrincipal(ctx)
		_ = st.InsertAuditEvent(ctx, store.AuditEvent{
			EventType: "importer.servers_updated",
			ActorID:   actor.ID,
			ClientIP:  clientIPFromContext(ctx),
			Detail:    fmt.Sprintf("%d approved import servers", len(servers)),
		})
		out := &ImportServersResponse{}
		out.Body.Servers = servers
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "get-my-import-servers",
		Method:      http.MethodGet,
		Path:        "/api/v1/users/me/import/servers",
		Summary:     "List the media servers the current user may import watch history from",
		Tags:        []string{"Importer"},
	}, func(ctx context.Context, _ *struct{}) (*MyImportServersResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		out := &MyImportServersResponse{}
		out.Body.Servers = []ImportServerDTO{}
		switch {
		case canImportFromAnyServer(user):
			out.Body.AnyServer = true
		case canImportFromApprovedServer(user):
			servers, err := loadImportServers(ctx, st)
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to load import servers", err)
			}
			out.Body.Servers = servers
		}
		return out, nil
	})
}

func loadImportServers(ctx context.Context, st *store.Store) ([]ImportServerDTO, error) {
	raw, err := st.GetSetting(ctx, importServersSettingKey)
	if errors.Is(err, store.ErrNotFound) {
		return []ImportServerDTO{}, nil
	}
	if err != nil {
		return nil, err
	}
	var cfg importServersConfig
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		return nil, err
	}
	if cfg.Servers == nil {
		cfg.Servers = []ImportServerDTO{}
	}
	return cfg.Servers, nil
}

// canonicalImportServerURL reduces a server URL to scheme://host:port[/path] so an approved
// entry and a member's request compare exactly: lowercase scheme and host, explicit port, no
// trailing slash. Credentials in the URL, a query or a fragment are refused, so nothing can be
// smuggled past the comparison.
func canonicalImportServerURL(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", errors.New("not a valid URL")
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", errors.New("must start with http:// or https://")
	}
	if u.Opaque != "" || u.Hostname() == "" {
		return "", errors.New("must include a host")
	}
	if u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", errors.New("must not contain credentials, a query or a fragment")
	}
	port := u.Port()
	if port == "" {
		port = "80"
		if scheme == "https" {
			port = "443"
		}
	}
	path := strings.TrimRight(u.EscapedPath(), "/")
	return scheme + "://" + net.JoinHostPort(strings.ToLower(u.Hostname()), port) + path, nil
}

// approvedImportServer returns the approved entry matching source and serverURL exactly.
func approvedImportServer(ctx context.Context, st *store.Store, source, serverURL string) (ImportServerDTO, bool) {
	canonical, err := canonicalImportServerURL(serverURL)
	if err != nil || st == nil {
		return ImportServerDTO{}, false
	}
	servers, err := loadImportServers(ctx, st)
	if err != nil {
		return ImportServerDTO{}, false
	}
	for _, s := range servers {
		if s.Source == source && s.URL == canonical {
			return s, true
		}
	}
	return ImportServerDTO{}, false
}

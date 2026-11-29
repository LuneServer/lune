package api

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/library"
)

type MediaFolderDTO struct {
	Name        string `json:"name"`
	Path        string `json:"path"`
	HasChildren bool   `json:"has_children" doc:"The folder has subfolders to browse into"`
	LibraryID   string `json:"library_id,omitempty" doc:"Library already rooted at this folder"`
	LibraryName string `json:"library_name,omitempty"`
}

type MediaFoldersInput struct {
	Path string `query:"path" doc:"Absolute folder to list: the media directory (default) or a folder below it"`
}

type MediaFoldersResponse struct {
	Body struct {
		Root       string           `json:"root" doc:"The media directory (LUNE_MEDIA_DIR)"`
		RootExists bool             `json:"root_exists"`
		Path       string           `json:"path" doc:"The listed folder"`
		Parent     string           `json:"parent,omitempty" doc:"Parent folder, while path is below root"`
		Folders    []MediaFolderDTO `json:"folders"`
		Truncated  bool             `json:"truncated,omitempty" doc:"More than 500 subfolders; only the first 500 are listed"`
	}
}

// registerMediaFolderRoutes lets the admin console offer the folders mounted into the
// server as library roots instead of making admins type a path.
func registerMediaFolderRoutes(api huma.API, libSvc *library.Service, mediaDir string) {
	huma.Register(api, huma.Operation{
		OperationID: "list-media-folders",
		Method:      http.MethodGet,
		Path:        "/api/v1/admin/media-folders",
		Summary:     "List folders inside the media directory to pick as a library root (admin only)",
		Tags:        []string{"Libraries"},
	}, func(ctx context.Context, in *MediaFoldersInput) (*MediaFoldersResponse, error) {
		user, _, ok := currentPrincipal(ctx)
		if !ok {
			return nil, huma.Error401Unauthorized("authentication required")
		}
		if user.Role != "admin" {
			return nil, huma.Error403Forbidden("administrator privileges required")
		}
		listing, err := libSvc.ListMediaFolders(ctx, mediaDir, in.Path)
		if err != nil {
			if errors.Is(err, library.ErrOutsideMediaRoot) {
				return nil, huma.Error422UnprocessableEntity("path is outside the media directory")
			}
			return nil, mapLibraryError(err)
		}
		out := &MediaFoldersResponse{}
		out.Body.Root = listing.Root
		out.Body.RootExists = listing.RootExists
		out.Body.Path = listing.Path
		out.Body.Parent = listing.Parent
		out.Body.Truncated = listing.Truncated
		out.Body.Folders = make([]MediaFolderDTO, 0, len(listing.Folders))
		for _, f := range listing.Folders {
			out.Body.Folders = append(out.Body.Folders, MediaFolderDTO{
				Name: f.Name, Path: f.Path, HasChildren: f.HasChildren, LibraryID: f.LibraryID, LibraryName: f.LibraryName,
			})
		}
		return out, nil
	})
}

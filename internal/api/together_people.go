package api

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/LuneServer/lune/internal/security"
	"github.com/LuneServer/lune/internal/store"
	"github.com/LuneServer/lune/internal/together"
)

// Watch Together people: invite by exact username, people you've watched with, favourites and
// saved groups. Nobody can browse the server's accounts: a person is only reachable by typing
// their exact username, by having been in a room with you, or by being in your household.

const maxInviteTargets = 16

type TogetherPersonDTO struct {
	UserID      string `json:"user_id"`
	Username    string `json:"username"`
	DisplayName string `json:"display_name"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	AvatarIcon  string `json:"avatar_icon,omitempty"`
	Favourite   bool   `json:"favourite"`
	// Household is true for profiles in the caller's own household.
	Household     bool       `json:"household"`
	LastWatchedAt *time.Time `json:"last_watched_at,omitempty"`
}

type TogetherGroupDTO struct {
	ID      string              `json:"id"`
	Name    string              `json:"name"`
	Members []TogetherPersonDTO `json:"members"`
}

type TogetherPeopleResponse struct {
	Body struct {
		// People are favourites first, then people you've watched with (newest first), then the
		// rest of your household.
		People []TogetherPersonDTO `json:"people"`
		Groups []TogetherGroupDTO  `json:"groups"`
		// InvitePolicy is who may invite you: everyone on the server, only your favourites, or
		// nobody. When set to nobody, no one—including your household—can invite you.
		InvitePolicy string `json:"invite_policy" enum:"everyone,favourites,nobody"`
	}
}

type AddTogetherPersonInput struct {
	Body struct {
		Username string `json:"username" minLength:"1" maxLength:"64"`
	}
}

type TogetherPersonResponse struct {
	Body TogetherPersonDTO
}

type SetTogetherFavouriteInput struct {
	UserID string `path:"user_id"`
	Body   struct {
		Favourite bool `json:"favourite"`
	}
}

type SaveTogetherGroupInput struct {
	Body struct {
		Name      string   `json:"name" minLength:"1" maxLength:"60"`
		MemberIDs []string `json:"member_ids" maxItems:"15"`
	}
}

type UpdateTogetherGroupInput struct {
	ID   string `path:"id"`
	Body struct {
		Name      string   `json:"name,omitempty" maxLength:"60"`
		MemberIDs []string `json:"member_ids,omitempty" maxItems:"15" doc:"Replaces the members when present"`
	}
}

type TogetherGroupIDInput struct {
	ID string `path:"id"`
}

type TogetherGroupResponse struct {
	Body TogetherGroupDTO
}

type TogetherSettingsInput struct {
	Body struct {
		InvitePolicy string `json:"invite_policy" enum:"everyone,favourites,nobody"`
		ForUserID    string `json:"for_user_id,omitempty" maxLength:"64" doc:"Who the change is meant for; 409 when a different profile is signed in now"`
	}
}

type TogetherInviteInput struct {
	ID   string `path:"id"`
	Body struct {
		// Usernames must match exactly (case-insensitive).
		Usernames []string `json:"usernames,omitempty" maxItems:"16"`
		// UserIDs and GroupIDs must come from your people list (GET /api/v1/together/people).
		UserIDs  []string `json:"user_ids,omitempty" maxItems:"16"`
		GroupIDs []string `json:"group_ids,omitempty" maxItems:"8"`
	}
}

type TogetherInviteResultDTO struct {
	// Name is the person's display name, or the username as typed when they couldn't be invited.
	Name   string `json:"name"`
	UserID string `json:"user_id,omitempty"`
	// Status: invited; already_here (in the room already); cant_watch (they can't play this
	// title); unavailable (no such person, or they aren't accepting invites from you; the two
	// are deliberately indistinguishable).
	Status string `json:"status" enum:"invited,already_here,cant_watch,unavailable"`
}

type TogetherInviteResponse struct {
	Body struct {
		Results []TogetherInviteResultDTO `json:"results"`
	}
}

type TogetherInviteRoomInput struct {
	RoomID string `path:"room_id"`
}

func togetherPersonDTO(u store.User, viewer store.User) TogetherPersonDTO {
	return TogetherPersonDTO{
		UserID:      u.ID,
		Username:    u.Username,
		DisplayName: u.DisplayName,
		AvatarURL:   avatarURLFor(u),
		AvatarIcon:  u.AvatarIcon,
		Household:   u.HouseholdOwnerID() == viewer.HouseholdOwnerID(),
	}
}

// togetherReachable reports whether viewer may address target at all: an enabled account other
// than themselves, and managed or kids profiles only from inside their own household.
func togetherReachable(viewer, target store.User) bool {
	if target.ID == "" || target.ID == viewer.ID || target.Disabled {
		return false
	}
	if (target.IsManaged() || target.IsKids) && target.HouseholdOwnerID() != viewer.HouseholdOwnerID() {
		return false
	}
	return true
}

// togetherInvitable applies the invitee's "who can invite me" setting on top of reachability.
// Setting "nobody" blocks everyone, including household profiles.
func togetherInvitable(ctx context.Context, st *store.Store, inviter, invitee store.User) bool {
	if !togetherReachable(inviter, invitee) {
		return false
	}
	policy, err := st.TogetherInvitePolicy(ctx, invitee.ID)
	if err != nil {
		return false
	}
	if policy == store.TogetherInvitesNobody {
		return false
	}
	if invitee.HouseholdOwnerID() == inviter.HouseholdOwnerID() {
		return true
	}
	if policy == store.TogetherInvitesFavourites {
		fav, err := st.IsTogetherFavourite(ctx, invitee.ID, inviter.ID)
		return err == nil && fav
	}
	return true
}

// togetherKnownPeople returns which of ids the viewer already knows: their people list or their
// household. IDs from anywhere else are refused so user IDs can't be probed.
func togetherKnownPeople(ctx context.Context, st *store.Store, viewer store.User, ids []string) (map[string]store.User, error) {
	known, err := st.TogetherContactIDs(ctx, viewer.ID, ids)
	if err != nil {
		return nil, err
	}
	household, err := st.ListHouseholdProfiles(ctx, viewer.HouseholdOwnerID())
	if err != nil {
		return nil, err
	}
	inHousehold := map[string]bool{}
	for _, u := range household {
		inHousehold[u.ID] = true
	}
	out := map[string]store.User{}
	for _, id := range ids {
		if !known[id] && !inHousehold[id] {
			continue
		}
		u, err := st.GetUserByID(ctx, id)
		if err != nil || !togetherReachable(viewer, u) {
			continue
		}
		out[id] = u
	}
	return out, nil
}

// recordTogetherCompanions remembers who userID is watching with, for invite suggestions.
func recordTogetherCompanions(ctx context.Context, st *store.Store, mgr *together.Manager, userID, roomID string) {
	if st == nil {
		return
	}
	if others := mgr.RoomUserIDs(roomID, userID); len(others) > 0 {
		_ = st.RecordTogetherCompanions(ctx, userID, others, time.Now())
	}
}

func togetherGroupDTO(ctx context.Context, st *store.Store, viewer store.User, g store.TogetherGroup) TogetherGroupDTO {
	out := TogetherGroupDTO{ID: g.ID, Name: g.Name, Members: []TogetherPersonDTO{}}
	for _, id := range g.MemberIDs {
		u, err := st.GetUserByID(ctx, id)
		if err != nil || !togetherReachable(viewer, u) {
			continue
		}
		out.Members = append(out.Members, togetherPersonDTO(u, viewer))
	}
	return out
}

func validateTogetherGroupMembers(ctx context.Context, st *store.Store, viewer store.User, ids []string) ([]string, error) {
	ids = dedupeStrings(ids)
	if len(ids) > store.MaxTogetherGroupMembers {
		return nil, huma.Error422UnprocessableEntity("a group can have at most 15 people")
	}
	known, err := togetherKnownPeople(ctx, st, viewer, ids)
	if err != nil {
		return nil, huma.Error500InternalServerError("load people", err)
	}
	for _, id := range ids {
		if _, ok := known[id]; !ok {
			return nil, huma.Error422UnprocessableEntity("groups can only include people from your list")
		}
	}
	return ids, nil
}

func dedupeStrings(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func registerTogetherPeopleRoutes(api huma.API, st *store.Store, mgr *together.Manager, edgeGuard *security.EdgeGuard) {
	if st == nil {
		return
	}

	huma.Register(api, huma.Operation{
		OperationID: "get-together-people",
		Method:      http.MethodGet,
		Path:        "/api/v1/together/people",
		Summary:     "List the people and groups you can invite to Watch Together",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, _ *struct{}) (*TogetherPeopleResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		viewer := p.User
		out := &TogetherPeopleResponse{}
		out.Body.People = []TogetherPersonDTO{}
		seen := map[string]bool{viewer.ID: true}
		people, err := st.ListTogetherPeople(ctx, viewer.ID, 60)
		if err != nil {
			return nil, huma.Error500InternalServerError("load people", err)
		}
		for _, person := range people {
			if seen[person.User.ID] || !togetherReachable(viewer, person.User) {
				continue
			}
			seen[person.User.ID] = true
			dto := togetherPersonDTO(person.User, viewer)
			dto.Favourite = person.Favourite
			dto.LastWatchedAt = person.LastWatchedAt
			out.Body.People = append(out.Body.People, dto)
		}
		if household, err := st.ListHouseholdProfiles(ctx, viewer.HouseholdOwnerID()); err == nil {
			for _, u := range household {
				if !seen[u.ID] && togetherReachable(viewer, u) {
					seen[u.ID] = true
					out.Body.People = append(out.Body.People, togetherPersonDTO(u, viewer))
				}
			}
		}
		groups, err := st.ListTogetherGroups(ctx, viewer.ID)
		if err != nil {
			return nil, huma.Error500InternalServerError("load groups", err)
		}
		out.Body.Groups = make([]TogetherGroupDTO, 0, len(groups))
		for _, g := range groups {
			out.Body.Groups = append(out.Body.Groups, togetherGroupDTO(ctx, st, viewer, g))
		}
		if out.Body.InvitePolicy, err = st.TogetherInvitePolicy(ctx, viewer.ID); err != nil {
			return nil, huma.Error500InternalServerError("load settings", err)
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "add-together-person",
		Method:        http.MethodPost,
		Path:          "/api/v1/together/people",
		Summary:       "Add someone to your Watch Together favourites by their exact username",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusCreated,
	}, func(ctx context.Context, in *AddTogetherPersonInput) (*TogetherPersonResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		u, err := st.GetUserByUsername(ctx, strings.TrimSpace(in.Body.Username))
		if err != nil || !togetherReachable(p.User, u) {
			if edgeGuard != nil {
				edgeGuard.RecordAbuse(clientIPFromContext(ctx), "watch together username guessing", 1)
			}
			return nil, huma.Error404NotFound("there's no one with that username you can add")
		}
		if err := st.SetTogetherFavourite(ctx, p.User.ID, u.ID, true); err != nil {
			return nil, huma.Error500InternalServerError("save favourite", err)
		}
		dto := togetherPersonDTO(u, p.User)
		dto.Favourite = true
		return &TogetherPersonResponse{Body: dto}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "set-together-favourite",
		Method:        http.MethodPut,
		Path:          "/api/v1/together/people/{user_id}",
		Summary:       "Mark or unmark someone in your people list as a favourite",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *SetTogetherFavouriteInput) (*struct{}, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		known, err := togetherKnownPeople(ctx, st, p.User, []string{in.UserID})
		if err != nil {
			return nil, huma.Error500InternalServerError("load people", err)
		}
		if _, ok := known[in.UserID]; !ok {
			return nil, huma.Error404NotFound("that person isn't in your list")
		}
		if err := st.SetTogetherFavourite(ctx, p.User.ID, in.UserID, in.Body.Favourite); err != nil {
			return nil, huma.Error500InternalServerError("save favourite", err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "create-together-group",
		Method:        http.MethodPost,
		Path:          "/api/v1/together/groups",
		Summary:       "Save a named group of people to invite together",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusCreated,
	}, func(ctx context.Context, in *SaveTogetherGroupInput) (*TogetherGroupResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		name := strings.TrimSpace(in.Body.Name)
		if name == "" {
			return nil, huma.Error422UnprocessableEntity("give the group a name")
		}
		ids, err := validateTogetherGroupMembers(ctx, st, p.User, in.Body.MemberIDs)
		if err != nil {
			return nil, err
		}
		g, err := st.SaveTogetherGroup(ctx, p.User.ID, "", name, ids)
		if err != nil {
			return nil, huma.Error500InternalServerError("save group", err)
		}
		return &TogetherGroupResponse{Body: togetherGroupDTO(ctx, st, p.User, g)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-together-group",
		Method:      http.MethodPatch,
		Path:        "/api/v1/together/groups/{id}",
		Summary:     "Rename a group or change its people",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *UpdateTogetherGroupInput) (*TogetherGroupResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		var ids []string
		if in.Body.MemberIDs != nil {
			if ids, err = validateTogetherGroupMembers(ctx, st, p.User, in.Body.MemberIDs); err != nil {
				return nil, err
			}
		}
		g, err := st.SaveTogetherGroup(ctx, p.User.ID, in.ID, in.Body.Name, ids)
		if errors.Is(err, store.ErrNotFound) {
			return nil, huma.Error404NotFound("group not found")
		}
		if err != nil {
			return nil, huma.Error500InternalServerError("save group", err)
		}
		return &TogetherGroupResponse{Body: togetherGroupDTO(ctx, st, p.User, g)}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "delete-together-group",
		Method:        http.MethodDelete,
		Path:          "/api/v1/together/groups/{id}",
		Summary:       "Delete a group",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *TogetherGroupIDInput) (*struct{}, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		if err := st.DeleteTogetherGroup(ctx, p.User.ID, in.ID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				return nil, huma.Error404NotFound("group not found")
			}
			return nil, huma.Error500InternalServerError("delete group", err)
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "update-together-settings",
		Method:        http.MethodPut,
		Path:          "/api/v1/together/settings",
		Summary:       "Choose who may invite you to Watch Together",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *TogetherSettingsInput) (*struct{}, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		if err := checkForUser(in.Body.ForUserID, p.User.ID); err != nil {
			return nil, err
		}
		if err := st.SetTogetherInvitePolicy(ctx, p.User.ID, in.Body.InvitePolicy); err != nil {
			return nil, huma.Error422UnprocessableEntity("invalid invite setting")
		}
		return nil, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "invite-to-together-room",
		Method:      http.MethodPost,
		Path:        "/api/v1/together/{id}/invites",
		Summary:     "Invite people to your Watch Together room by username, from your people list, or by group",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *TogetherInviteInput) (*TogetherInviteResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, _, err := mgr.Get(p.SessionID, in.ID)
		if err != nil {
			return nil, mapTogetherError(err)
		}
		var results []TogetherInviteResultDTO
		targets := map[string]store.User{}
		typed := map[string]string{} // user ID -> username as the caller typed it
		var order []string
		add := func(u store.User) {
			if _, ok := targets[u.ID]; !ok {
				targets[u.ID] = u
				order = append(order, u.ID)
			}
		}

		// People the caller already knows (people list, household, their groups' members).
		ids := dedupeStrings(in.Body.UserIDs)
		for _, gid := range dedupeStrings(in.Body.GroupIDs) {
			g, err := st.GetTogetherGroup(ctx, p.User.ID, gid)
			if err != nil {
				return nil, huma.Error404NotFound("group not found")
			}
			ids = append(ids, g.MemberIDs...)
		}
		ids = dedupeStrings(ids)
		known, err := togetherKnownPeople(ctx, st, p.User, ids)
		if err != nil {
			return nil, huma.Error500InternalServerError("load people", err)
		}
		for _, id := range ids {
			if u, ok := known[id]; ok {
				add(u)
			} else {
				results = append(results, TogetherInviteResultDTO{Name: "Someone", Status: "unavailable"})
			}
		}
		// Exact usernames.
		for _, name := range dedupeStrings(in.Body.Usernames) {
			u, err := st.GetUserByUsername(ctx, name)
			if err != nil || !togetherReachable(p.User, u) {
				if edgeGuard != nil {
					edgeGuard.RecordAbuse(clientIPFromContext(ctx), "watch together username guessing", 1)
				}
				results = append(results, TogetherInviteResultDTO{Name: name, Status: "unavailable"})
				continue
			}
			if _, ok := typed[u.ID]; !ok {
				typed[u.ID] = name
			}
			add(u)
		}
		if len(order) > maxInviteTargets {
			return nil, huma.Error422UnprocessableEntity("invite at most 16 people at a time")
		}

		var invitees []together.Invitee
		for _, id := range order {
			u := targets[id]
			dto := TogetherInviteResultDTO{Name: u.DisplayName, UserID: u.ID}
			_, isKnown := known[id]
			// Strangers only ever see back what they typed, never the account's own spelling.
			unavailable := TogetherInviteResultDTO{Name: typed[id], Status: "unavailable"}
			if isKnown {
				unavailable.Name = u.DisplayName
			}
			switch {
			case !togetherInvitable(ctx, st, p.User, u):
				// Same answer as an unknown username, so settings can't be probed.
				dto = unavailable
			default:
				if _, err := togetherAccess(st)(ctx, u, snap.ItemID); err != nil {
					// Only say why to people who already know each other.
					if isKnown {
						dto.Status = "cant_watch"
					} else {
						dto = unavailable
					}
				} else {
					invitees = append(invitees, together.Invitee{User: u, AvatarURL: avatarURLFor(u)})
					continue
				}
			}
			results = append(results, dto)
		}
		if len(invitees) > 0 {
			sent, err := mgr.Invite(p.SessionID, in.ID, invitees)
			if err != nil {
				return nil, mapTogetherError(err)
			}
			for _, inv := range invitees {
				status := sent[inv.User.ID]
				if status == "" {
					continue
				}
				if status == together.InviteSent {
					// Someone you've invited is one of your people from now on.
					_ = st.AddTogetherContact(ctx, p.User.ID, inv.User.ID)
				}
				results = append(results, TogetherInviteResultDTO{Name: inv.User.DisplayName, UserID: inv.User.ID, Status: status})
			}
		}
		out := &TogetherInviteResponse{}
		out.Body.Results = results
		if out.Body.Results == nil {
			out.Body.Results = []TogetherInviteResultDTO{}
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "accept-together-invite",
		Method:      http.MethodPost,
		Path:        "/api/v1/together/invites/{room_id}/accept",
		Summary:     "Join a Watch Together room you were invited to (even if it's locked)",
		Tags:        []string{"Watch Together"},
	}, func(ctx context.Context, in *TogetherInviteRoomInput) (*TogetherRoomResponse, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		snap, memberID, err := mgr.AcceptInvite(ctx, p, in.RoomID)
		if err != nil {
			if errors.Is(err, together.ErrNotFound) {
				return nil, huma.Error404NotFound("that invite has expired")
			}
			return nil, mapTogetherError(err)
		}
		recordTogetherCompanions(ctx, st, mgr, p.User.ID, snap.ID)
		return &TogetherRoomResponse{Body: TogetherRoomResponseBody{Room: snap, MemberID: memberID}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "decline-together-invite",
		Method:        http.MethodDelete,
		Path:          "/api/v1/together/invites/{room_id}",
		Summary:       "Decline a Watch Together invite",
		Tags:          []string{"Watch Together"},
		DefaultStatus: http.StatusNoContent,
	}, func(ctx context.Context, in *TogetherInviteRoomInput) (*struct{}, error) {
		p, err := togetherParticipant(ctx)
		if err != nil {
			return nil, err
		}
		if err := mgr.DeclineInvite(p.User.ID, in.RoomID); err != nil && !errors.Is(err, together.ErrNotFound) {
			return nil, mapTogetherError(err)
		}
		return nil, nil
	})
}

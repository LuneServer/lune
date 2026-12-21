# Lune Server — Route Security Matrix

> **Auto-generated & CI-verified** by [`TestRouteSecurityMatrixCompleteness`](../../internal/api/route_security_matrix_test.go) and [`TestRouteSecurityMatrixDocUpToDate`](../../internal/api/route_security_matrix_test.go).
> Every `/api/*` route is protected by **default-deny middleware** (`defaultDenyAuthMiddleware` in `internal/api/auth_middleware.go`), and every registered endpoint is actively probed in CI against unauthenticated, member, kids-profile, and scoped API-key callers.

To regenerate after intentionally adding or modifying routes:

```bash
LUNE_UPDATE_ROUTE_MATRIX=1 go test ./internal/api -run TestRouteSecurityMatrixDocUpToDate
```

## Summary

| Tier | Count |
|---|---:|
| Public Endpoints (Explicit Allowlist) | 10 |
| Signed Media Delivery Endpoints | 3 |
| Internal Signed IPC Endpoints | 1 |
| Authenticated Endpoints (All Profiles) | 90 |
| Authenticated Top-Level Accounts Only | 13 |
| Administrator-Only Endpoints | 100 |
| **Total registered routes** | **217** |

## Public Endpoints (Explicit Allowlist)

Reachable without a user session; every entry is explicitly allowlisted in `isPublicAPIRoute` or health probing.

| Method | Route | Notes |
|---|---|---|
| `GET` | `/api/v1/invites/{token}` | Inspect 256-bit invite token (per-IP rate-limited) |
| `GET` | `/api/v1/system/info` | Client discovery metadata |
| `GET` | `/healthz` | Liveness probe (operational details hidden from public IPs) |
| `POST` | `/api/v1/auth/device` | RFC 8628 TV/app device login start |
| `POST` | `/api/v1/auth/device/token` | RFC 8628 TV/app device login poll |
| `POST` | `/api/v1/auth/login` | Password + optional TOTP login (rate-limited, Argon2id gated) |
| `POST` | `/api/v1/auth/pair/redeem` | Exchange one-code Airlock pairing code for a Lune session (requires verified Airlock device stamp) |
| `POST` | `/api/v1/auth/refresh` | Rotating refresh token exchange (RFC 9700 reuse revocation) |
| `POST` | `/api/v1/invites/{token}/accept` | Accept 256-bit invite token to create account |
| `POST` | `/api/v1/setup` | First-run setup (requires one-time setup_token remotely; disabled once a user exists) |

## Signed Media Delivery Endpoints

Authenticated via short-lived HMAC-SHA256 stream tokens bound to an active session and re-checked against library ACLs & parental controls.

| Method | Route | Notes |
|---|---|---|
| `GET` | `/stream/direct/{token}` | HMAC-SHA256 signed Direct Play stream (session + ACL rechecked) |
| `GET` | `/stream/hls/{token}/{file}` | HMAC-SHA256 signed HLS manifest/segments |
| `GET` | `/stream/sub/{token}/{file}` | HMAC-SHA256 signed subtitle WebVTT delivery |

## Internal Signed IPC Endpoints

Authenticated via HMAC-SHA256 control signatures from `lune-airlock` over the private Unix socket; unsigned requests return `404`.

| Method | Route | Notes |
|---|---|---|
| `POST` | `/_internal/airlock-event` | Internal HMAC-signed event webhook from lune-airlock (returns 404 without valid control signature) |

## Authenticated Endpoints (All Profiles)

Require a valid session cookie, Bearer token, or scoped API key. Library ACLs and `max_content_rating` apply on all catalog, artwork, and playback routes.

| Method | Route | Notes |
|---|---|---|
| `DELETE` | `/api/v1/airlock/devices/{id}` | Revoke one of caller's Airlock devices |
| `DELETE` | `/api/v1/auth/sessions/{id}` | Revoke one of caller's sessions |
| `DELETE` | `/api/v1/items/{id}/progress` | Reset caller's playback progress |
| `DELETE` | `/api/v1/notifications` | Clear caller's notifications |
| `DELETE` | `/api/v1/notifications/{id}` | Delete single notification |
| `DELETE` | `/api/v1/playback/next-up/{id}` | Hide series from Next Up |
| `DELETE` | `/api/v1/playback/sessions/{id}` | Stop caller's active transcode session |
| `DELETE` | `/api/v1/requests/{id}` | Delete caller's pending request (or any for admins) |
| `DELETE` | `/api/v1/series/track-preferences` | Reset caller's track preference for series |
| `DELETE` | `/api/v1/together/groups/{id}` | Delete Watch Together group |
| `DELETE` | `/api/v1/together/invites/{room_id}` | Decline Watch Together room invite |
| `DELETE` | `/api/v1/together/{id}/members/{member_id}` | Leave or remove member from room |
| `DELETE` | `/api/v1/users/me/avatar` | Remove caller's avatar |
| `DELETE` | `/api/v1/users/me/favorites/{id}` | Remove item from favorites |
| `DELETE` | `/api/v1/users/me/watchlist/{id}` | Remove item from watchlist |
| `GET` | `/api/v1/airlock/devices` | List caller's admitted Airlock devices |
| `GET` | `/api/v1/airlock/status` | Airlock status and device summary |
| `GET` | `/api/v1/artwork/people/{file}` | Cached cast/director photo |
| `GET` | `/api/v1/auth/me` | Current user & session info |
| `GET` | `/api/v1/auth/sessions` | List caller's sessions |
| `GET` | `/api/v1/collections` | List collections (ACL & rating filtered) |
| `GET` | `/api/v1/collections/{id}` | Collection detail (ACL & rating filtered) |
| `GET` | `/api/v1/collections/{id}/artwork/{kind}` | Collection artwork (ACL & rating enforced) |
| `GET` | `/api/v1/events` | ACL-filtered real-time SSE stream |
| `GET` | `/api/v1/items` | Search/list catalog items (ACL & rating filtered) |
| `GET` | `/api/v1/items/{id}` | Media item details (ACL & rating enforced) |
| `GET` | `/api/v1/items/{id}/artwork/chapters/{index}` | Chapter still thumbnail (ACL & rating enforced) |
| `GET` | `/api/v1/items/{id}/artwork/{kind}` | Item poster/backdrop artwork (ACL & rating enforced) |
| `GET` | `/api/v1/items/{id}/next` | Up-next episode resolution |
| `GET` | `/api/v1/items/{id}/progress` | Caller's playback progress |
| `GET` | `/api/v1/items/{id}/similar` | Local similar titles (ACL & rating filtered) |
| `GET` | `/api/v1/items/{id}/trickplay/{sheet}` | Trickplay sprite sheet (ACL & rating enforced) |
| `GET` | `/api/v1/libraries` | List libraries permitted by ACL |
| `GET` | `/api/v1/libraries/{id}/facets` | Library genres/years/studios facets |
| `GET` | `/api/v1/libraries/{id}/recent` | Recently added items in library |
| `GET` | `/api/v1/libraries/{id}/scan` | Library scan status |
| `GET` | `/api/v1/notifications` | Caller's inbox notifications |
| `GET` | `/api/v1/playback/continue` | Continue Watching shelf |
| `GET` | `/api/v1/playback/history` | Caller's playback history |
| `GET` | `/api/v1/playback/history/options` | Caller's playback history filter options |
| `GET` | `/api/v1/playback/next-up` | Next Up shelf |
| `GET` | `/api/v1/playback/probe` | LAN/remote flag + throughput probe bytes for auto quality |
| `GET` | `/api/v1/playback/stats` | Caller's watch insights |
| `GET` | `/api/v1/profiles` | List household profiles for switcher |
| `GET` | `/api/v1/requests` | List caller's media requests (all for admins) |
| `GET` | `/api/v1/requests/discover` | TMDB Discover catalog for media requests |
| `GET` | `/api/v1/series` | List series (ACL & rating filtered) |
| `GET` | `/api/v1/series/artwork/{id}/{kind}` | Series artwork (ACL & rating enforced) |
| `GET` | `/api/v1/series/detail` | Series detail & episodes (ACL & rating filtered) |
| `GET` | `/api/v1/series/track-preferences` | Caller's saved audio/sub track preference for series |
| `GET` | `/api/v1/together` | Watch Together status & rooms |
| `GET` | `/api/v1/together/people` | Watch Together friends/contacts |
| `GET` | `/api/v1/together/{id}` | Get Watch Together room state |
| `GET` | `/api/v1/together/{id}/events` | Watch Together room SSE stream |
| `GET` | `/api/v1/users/me` | Current user profile & preferences |
| `GET` | `/api/v1/users/me/favorites` | Caller's favorites (ACL & rating filtered) |
| `GET` | `/api/v1/users/me/watch-state/export` | Export caller's own watch state JSON |
| `GET` | `/api/v1/users/me/watchlist` | Caller's watchlist (ACL & rating filtered) |
| `GET` | `/api/v1/users/{id}/avatar` | Serve household/visible user avatar |
| `PATCH` | `/api/v1/together/groups/{id}` | Update Watch Together group |
| `PATCH` | `/api/v1/together/{id}` | Update Watch Together room (host only) |
| `PATCH` | `/api/v1/users/me` | Update caller's preferences/display name |
| `POST` | `/api/v1/airlock/pair` | Open short-lived Airlock pairing code for a new device |
| `POST` | `/api/v1/auth/device/approve` | Approve pending device code |
| `POST` | `/api/v1/auth/device/deny` | Deny pending device code |
| `POST` | `/api/v1/auth/device/lookup` | Inspect pending device code before approval |
| `POST` | `/api/v1/auth/logout` | Revoke current session |
| `POST` | `/api/v1/auth/sessions/revoke-others` | Revoke caller's other sessions |
| `POST` | `/api/v1/items/{id}/direct-link` | Mint signed direct-download URL |
| `POST` | `/api/v1/items/{id}/playback` | Negotiate playback & mint signed stream URLs |
| `POST` | `/api/v1/notifications/read-all` | Mark caller's notifications read |
| `POST` | `/api/v1/notifications/{id}/read` | Mark single notification read |
| `POST` | `/api/v1/profiles/switch` | Switch active household profile (PIN/owner-password gated) |
| `POST` | `/api/v1/series/watched` | Mark series/season watched/unwatched for caller |
| `POST` | `/api/v1/together` | Create Watch Together room |
| `POST` | `/api/v1/together/groups` | Create Watch Together group |
| `POST` | `/api/v1/together/invites/{room_id}/accept` | Accept Watch Together room invite |
| `POST` | `/api/v1/together/join` | Join Watch Together room by code |
| `POST` | `/api/v1/together/people` | Add Watch Together contact |
| `POST` | `/api/v1/together/{id}/control` | Watch Together playback control |
| `POST` | `/api/v1/together/{id}/heartbeat` | Watch Together client heartbeat |
| `POST` | `/api/v1/together/{id}/invites` | Invite contacts to Watch Together room |
| `POST` | `/api/v1/users/me/import/watch-state` | Import watch state (JSON for managed/kids; admin-approved servers only for members) |
| `PUT` | `/api/v1/items/{id}/progress` | Save caller's playback progress |
| `PUT` | `/api/v1/series/track-preferences` | Save caller's track preference for series |
| `PUT` | `/api/v1/together/people/{user_id}` | Update Watch Together contact |
| `PUT` | `/api/v1/together/settings` | Update Watch Together presence/invite settings |
| `PUT` | `/api/v1/users/me/avatar` | Upload caller's avatar |
| `PUT` | `/api/v1/users/me/favorites/{id}` | Add item to favorites |
| `PUT` | `/api/v1/users/me/watchlist/{id}` | Add item to watchlist |

## Authenticated Top-Level Accounts Only

Require a valid session belonging to a top-level household account (blocked for Kids and Managed profiles).

| Method | Route | Notes |
|---|---|---|
| `DELETE` | `/api/v1/profiles/{id}` | Delete managed household profile (owner only) |
| `DELETE` | `/api/v1/profiles/{id}/avatar` | Delete managed profile avatar (owner only) |
| `GET` | `/api/v1/users/me/import/servers` | List admin-approved watch-state import servers |
| `PATCH` | `/api/v1/profiles/{id}` | Update managed household profile (owner only) |
| `POST` | `/api/v1/profiles` | Create managed household profile (household owners only) |
| `POST` | `/api/v1/requests` | Submit media request (blocked for kids/managed profiles) |
| `POST` | `/api/v1/users/me/import/test` | Test connection to approved import server |
| `POST` | `/api/v1/users/me/password` | Change own password (blocked for kids/managed profiles) |
| `POST` | `/api/v1/users/me/totp/disable` | Disable TOTP 2FA (top-level accounts only) |
| `POST` | `/api/v1/users/me/totp/enable` | Enable TOTP 2FA (top-level accounts only) |
| `POST` | `/api/v1/users/me/totp/setup` | Begin TOTP 2FA setup (top-level accounts only) |
| `PUT` | `/api/v1/profiles/{id}/avatar` | Upload managed profile avatar (owner only) |
| `PUT` | `/api/v1/users/me/pin` | Set/clear profile PIN (blocked for kids profiles) |

## Administrator-Only Endpoints

Require `role == "admin"` (also blocked externally when `LUNE_ADMIN_LAN_ONLY=true` or through Airlock when `LUNE_AIRLOCK_BLOCK_ADMIN=true`).

| Method | Route | Notes |
|---|---|---|
| `DELETE` | `/api/v1/admin/airlock/devices/{id}` | Revoke any Airlock device and its stream passes |
| `DELETE` | `/api/v1/admin/api-keys/{id}` | Revoke API key |
| `DELETE` | `/api/v1/admin/invites` | Clear inactive invitations |
| `DELETE` | `/api/v1/admin/invites/{id}` | Revoke invitation |
| `DELETE` | `/api/v1/admin/maintenance/backups/{name}` | Delete SQLite backup file |
| `DELETE` | `/api/v1/admin/maintenance/restore` | Cancel staged restore |
| `DELETE` | `/api/v1/admin/notifications/{id}` | Delete notification target |
| `DELETE` | `/api/v1/admin/security/bans/{ip}` | Unban IP |
| `DELETE` | `/api/v1/admin/together/rooms/{id}` | Force-close Watch Together room |
| `DELETE` | `/api/v1/admin/users/{id}` | Delete user |
| `DELETE` | `/api/v1/admin/users/{id}/sessions` | Revoke all user sessions |
| `DELETE` | `/api/v1/admin/users/{id}/totp` | Reset user 2FA |
| `DELETE` | `/api/v1/collections/{id}` | Delete collection |
| `DELETE` | `/api/v1/collections/{id}/items/{item_id}` | Remove item from collection |
| `DELETE` | `/api/v1/items/{id}/images/{kind}` | Reset item artwork lock |
| `DELETE` | `/api/v1/items/{id}/subtitles/{index}` | Delete sidecar subtitle |
| `DELETE` | `/api/v1/libraries/{id}` | Delete media library |
| `DELETE` | `/api/v1/series/images/{kind}` | Reset series artwork lock |
| `GET` | `/api/v1/admin/airlock/devices` | List all admitted and pending Airlock devices |
| `GET` | `/api/v1/admin/alerts/dismissed` | List dismissed admin alerts |
| `GET` | `/api/v1/admin/api-keys` | List scoped API keys |
| `GET` | `/api/v1/admin/artwork` | Artwork settings, storage estimate & backdrop backfill status |
| `GET` | `/api/v1/admin/audit` | Security & admin audit log |
| `GET` | `/api/v1/admin/collections/config` | Collections feature config |
| `GET` | `/api/v1/admin/import/servers` | List approved import servers |
| `GET` | `/api/v1/admin/invites` | List user invitations |
| `GET` | `/api/v1/admin/maintenance` | Maintenance status & config |
| `GET` | `/api/v1/admin/maintenance/backups` | List SQLite backups |
| `GET` | `/api/v1/admin/maintenance/backups/{name}/download` | Download SQLite backup file |
| `GET` | `/api/v1/admin/media-folders` | Browse LUNE_MEDIA_DIR folders |
| `GET` | `/api/v1/admin/network/config` | Get network/edge config |
| `GET` | `/api/v1/admin/network/crowdsec/status` | CrowdSec LAPI status |
| `GET` | `/api/v1/admin/notifications` | List notification targets |
| `GET` | `/api/v1/admin/playback/history` | Server-wide playback history |
| `GET` | `/api/v1/admin/playback/history/options` | Server-wide history filters |
| `GET` | `/api/v1/admin/playback/stats` | Server-wide watch insights |
| `GET` | `/api/v1/admin/ratings` | External ratings status & config |
| `GET` | `/api/v1/admin/requests/config` | Media requests & Arr config |
| `GET` | `/api/v1/admin/security/bans` | List active IP bans |
| `GET` | `/api/v1/admin/streaming/config` | Streaming/transcoding config |
| `GET` | `/api/v1/admin/streams` | List active playback streams |
| `GET` | `/api/v1/admin/together` | Watch Together admin overview |
| `GET` | `/api/v1/admin/users` | List all users |
| `GET` | `/api/v1/admin/users/{id}` | Get user details |
| `GET` | `/api/v1/admin/users/{id}/sessions` | List user sessions |
| `GET` | `/api/v1/items/{id}/images` | List item TMDB artwork candidates |
| `GET` | `/api/v1/metadata/search` | TMDB/IMDb visual identify search |
| `GET` | `/api/v1/series/images` | List series TMDB artwork candidates |
| `PATCH` | `/api/v1/admin/notifications/{id}` | Update notification target |
| `PATCH` | `/api/v1/admin/users/{id}` | Update user |
| `PATCH` | `/api/v1/collections/{id}` | Update collection metadata |
| `PATCH` | `/api/v1/items/{id}/metadata` | Edit & lock item metadata |
| `PATCH` | `/api/v1/libraries/{id}` | Update media library |
| `PATCH` | `/api/v1/series/metadata` | Edit & lock series metadata |
| `POST` | `/api/v1/admin/airlock/devices/{id}/approve` | Approve pending Airlock device |
| `POST` | `/api/v1/admin/airlock/knock` | Create one-time Airlock browser admission knock link |
| `POST` | `/api/v1/admin/airlock/pair` | Open admin-approved Airlock pairing code for a user |
| `POST` | `/api/v1/admin/alerts/dismiss` | Dismiss an admin alert |
| `POST` | `/api/v1/admin/api-keys` | Create scoped API key |
| `POST` | `/api/v1/admin/api-keys/clear-inactive` | Purge revoked/expired API keys |
| `POST` | `/api/v1/admin/artwork/backfill` | Start full-resolution backdrop backfill |
| `POST` | `/api/v1/admin/artwork/backfill/cancel` | Cancel running backdrop backfill |
| `POST` | `/api/v1/admin/invites` | Create user invitation |
| `POST` | `/api/v1/admin/maintenance/backups` | Create hot SQLite backup |
| `POST` | `/api/v1/admin/maintenance/backups/{name}/restore` | Stage backup restore |
| `POST` | `/api/v1/admin/maintenance/cancel` | Cancel running housekeeping task |
| `POST` | `/api/v1/admin/maintenance/restore/upload` | Upload & stage SQLite backup |
| `POST` | `/api/v1/admin/maintenance/run` | Run housekeeping task |
| `POST` | `/api/v1/admin/network/crowdsec/test` | Test CrowdSec LAPI connectivity |
| `POST` | `/api/v1/admin/notifications` | Create notification target |
| `POST` | `/api/v1/admin/notifications/{id}/test` | Send test notification |
| `POST` | `/api/v1/admin/ratings/sync` | Trigger ratings sync |
| `POST` | `/api/v1/admin/ratings/test-mdblist` | Test MDBList API key |
| `POST` | `/api/v1/admin/requests/test` | Test Radarr/Sonarr connection |
| `POST` | `/api/v1/admin/requests/{id}/approve` | Approve media request |
| `POST` | `/api/v1/admin/requests/{id}/decline` | Decline media request |
| `POST` | `/api/v1/admin/security/bans` | Manually ban IP |
| `POST` | `/api/v1/admin/users` | Create user |
| `POST` | `/api/v1/admin/users/{id}/import/watch-state` | Import watch state into user account |
| `POST` | `/api/v1/collections` | Create manual collection |
| `POST` | `/api/v1/collections/{id}/items` | Add items to collection |
| `POST` | `/api/v1/items/{id}/refresh` | Refresh item metadata |
| `POST` | `/api/v1/items/{id}/subtitles/upload` | Upload sidecar subtitle |
| `POST` | `/api/v1/libraries` | Create media library |
| `POST` | `/api/v1/libraries/{id}/scan` | Trigger library scan |
| `POST` | `/api/v1/series/refresh` | Refresh series metadata |
| `PUT` | `/api/v1/admin/artwork/config` | Update artwork download settings |
| `PUT` | `/api/v1/admin/collections/config` | Update Collections config |
| `PUT` | `/api/v1/admin/import/servers` | Update approved import servers |
| `PUT` | `/api/v1/admin/maintenance/config` | Update maintenance schedule |
| `PUT` | `/api/v1/admin/network/config` | Update network/edge config |
| `PUT` | `/api/v1/admin/ratings/config` | Update ratings config |
| `PUT` | `/api/v1/admin/requests/config` | Update media requests config |
| `PUT` | `/api/v1/admin/streaming/config` | Update streaming config |
| `PUT` | `/api/v1/admin/together/config` | Update Watch Together config |
| `PUT` | `/api/v1/collections/{id}/items/order` | Reorder collection items |
| `PUT` | `/api/v1/items/{id}/images/{kind}` | Choose & lock item artwork |
| `PUT` | `/api/v1/items/{id}/images/{kind}/upload` | Upload custom item artwork |
| `PUT` | `/api/v1/series/images/{kind}` | Choose & lock series artwork |
| `PUT` | `/api/v1/series/images/{kind}/upload` | Upload custom series artwork |


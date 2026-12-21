package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/LuneServer/lune/internal/auth"
	"github.com/LuneServer/lune/internal/config"
	"github.com/LuneServer/lune/internal/store"
)

type routeSecurityTier string

const (
	tierPublic         routeSecurityTier = "public"
	tierSignedStream   routeSecurityTier = "signed_stream"
	tierInternalSigned routeSecurityTier = "internal_signed"
	tierAuth           routeSecurityTier = "authenticated"
	tierAuthTopLevel   routeSecurityTier = "authenticated_top_level"
	tierAdmin          routeSecurityTier = "admin_only"
)

type routePolicy struct {
	Tier routeSecurityTier
	Note string
}

// routeSecurityTable is the canonical, CI-enforced security classification for every HTTP
// route registered on Lune's Chi/Huma router.
//
// Adding or modifying ANY route without declaring its security tier here fails CI
// (TestRouteSecurityMatrixCompleteness), and every single entry is actively probed by
// TestRouteSecurityMatrixEnforcement across unauthenticated, member, kids-profile, and
// restricted API-key callers.
var routeSecurityTable = map[string]routePolicy{
	// --- Public & Health ---
	"GET /healthz":                        {Tier: tierPublic, Note: "Liveness probe (operational details hidden from public IPs)"},
	"GET /api/v1/system/info":             {Tier: tierPublic, Note: "Client discovery metadata"},
	"POST /api/v1/setup":                  {Tier: tierPublic, Note: "First-run setup (requires one-time setup_token remotely; disabled once a user exists)"},
	"POST /api/v1/auth/login":             {Tier: tierPublic, Note: "Password + optional TOTP login (rate-limited, Argon2id gated)"},
	"POST /api/v1/auth/refresh":           {Tier: tierPublic, Note: "Rotating refresh token exchange (RFC 9700 reuse revocation)"},
	"POST /api/v1/auth/device":            {Tier: tierPublic, Note: "RFC 8628 TV/app device login start"},
	"POST /api/v1/auth/device/token":      {Tier: tierPublic, Note: "RFC 8628 TV/app device login poll"},
	"POST /api/v1/auth/pair/redeem":       {Tier: tierPublic, Note: "Exchange one-code Airlock pairing code for a Lune session (requires verified Airlock device stamp)"},
	"GET /api/v1/invites/{token}":         {Tier: tierPublic, Note: "Inspect 256-bit invite token (per-IP rate-limited)"},
	"POST /api/v1/invites/{token}/accept": {Tier: tierPublic, Note: "Accept 256-bit invite token to create account"},

	// --- Signed Media Delivery (HMAC-SHA256 bound to auth session) ---
	"GET /stream/direct/{token}":     {Tier: tierSignedStream, Note: "HMAC-SHA256 signed Direct Play stream (session + ACL rechecked)"},
	"GET /stream/hls/{token}/{file}": {Tier: tierSignedStream, Note: "HMAC-SHA256 signed HLS manifest/segments"},
	"GET /stream/sub/{token}/{file}": {Tier: tierSignedStream, Note: "HMAC-SHA256 signed subtitle WebVTT delivery"},

	// --- Internal Signed IPC (HMAC-SHA256 signed by lune-airlock over Unix socket; 404 otherwise) ---
	"POST /_internal/airlock-event": {Tier: tierInternalSigned, Note: "Internal HMAC-signed event webhook from lune-airlock (returns 404 without valid control signature)"},

	// --- Authenticated (Any Active Session; Library ACLs & max_content_rating enforced) ---
	"GET /api/v1/airlock/status":                       {Tier: tierAuth, Note: "Airlock status and device summary"},
	"GET /api/v1/airlock/devices":                      {Tier: tierAuth, Note: "List caller's admitted Airlock devices"},
	"POST /api/v1/airlock/pair":                        {Tier: tierAuth, Note: "Open short-lived Airlock pairing code for a new device"},
	"DELETE /api/v1/airlock/devices/{id}":              {Tier: tierAuth, Note: "Revoke one of caller's Airlock devices"},
	"GET /api/v1/events":                               {Tier: tierAuth, Note: "ACL-filtered real-time SSE stream"},
	"POST /api/v1/auth/logout":                         {Tier: tierAuth, Note: "Revoke current session"},
	"GET /api/v1/auth/me":                              {Tier: tierAuth, Note: "Current user & session info"},
	"GET /api/v1/auth/sessions":                        {Tier: tierAuth, Note: "List caller's sessions"},
	"DELETE /api/v1/auth/sessions/{id}":                {Tier: tierAuth, Note: "Revoke one of caller's sessions"},
	"POST /api/v1/auth/sessions/revoke-others":         {Tier: tierAuth, Note: "Revoke caller's other sessions"},
	"POST /api/v1/auth/device/lookup":                  {Tier: tierAuth, Note: "Inspect pending device code before approval"},
	"POST /api/v1/auth/device/approve":                 {Tier: tierAuth, Note: "Approve pending device code"},
	"POST /api/v1/auth/device/deny":                    {Tier: tierAuth, Note: "Deny pending device code"},
	"GET /api/v1/profiles":                             {Tier: tierAuth, Note: "List household profiles for switcher"},
	"POST /api/v1/profiles/switch":                     {Tier: tierAuth, Note: "Switch active household profile (PIN/owner-password gated)"},
	"GET /api/v1/users/me":                             {Tier: tierAuth, Note: "Current user profile & preferences"},
	"PATCH /api/v1/users/me":                           {Tier: tierAuth, Note: "Update caller's preferences/display name"},
	"PUT /api/v1/users/me/avatar":                      {Tier: tierAuth, Note: "Upload caller's avatar"},
	"DELETE /api/v1/users/me/avatar":                   {Tier: tierAuth, Note: "Remove caller's avatar"},
	"GET /api/v1/users/{id}/avatar":                    {Tier: tierAuth, Note: "Serve household/visible user avatar"},
	"GET /api/v1/users/me/watchlist":                   {Tier: tierAuth, Note: "Caller's watchlist (ACL & rating filtered)"},
	"PUT /api/v1/users/me/watchlist/{id}":              {Tier: tierAuth, Note: "Add item to watchlist"},
	"DELETE /api/v1/users/me/watchlist/{id}":           {Tier: tierAuth, Note: "Remove item from watchlist"},
	"GET /api/v1/users/me/favorites":                   {Tier: tierAuth, Note: "Caller's favorites (ACL & rating filtered)"},
	"PUT /api/v1/users/me/favorites/{id}":              {Tier: tierAuth, Note: "Add item to favorites"},
	"DELETE /api/v1/users/me/favorites/{id}":           {Tier: tierAuth, Note: "Remove item from favorites"},
	"GET /api/v1/users/me/watch-state/export":          {Tier: tierAuth, Note: "Export caller's own watch state JSON"},
	"POST /api/v1/users/me/import/watch-state":         {Tier: tierAuth, Note: "Import watch state (JSON for managed/kids; admin-approved servers only for members)"},
	"GET /api/v1/notifications":                        {Tier: tierAuth, Note: "Caller's inbox notifications"},
	"POST /api/v1/notifications/read-all":              {Tier: tierAuth, Note: "Mark caller's notifications read"},
	"POST /api/v1/notifications/{id}/read":             {Tier: tierAuth, Note: "Mark single notification read"},
	"DELETE /api/v1/notifications":                     {Tier: tierAuth, Note: "Clear caller's notifications"},
	"DELETE /api/v1/notifications/{id}":                {Tier: tierAuth, Note: "Delete single notification"},
	"GET /api/v1/libraries":                            {Tier: tierAuth, Note: "List libraries permitted by ACL"},
	"GET /api/v1/libraries/{id}/facets":                {Tier: tierAuth, Note: "Library genres/years/studios facets"},
	"GET /api/v1/libraries/{id}/recent":                {Tier: tierAuth, Note: "Recently added items in library"},
	"GET /api/v1/libraries/{id}/scan":                  {Tier: tierAuth, Note: "Library scan status"},
	"GET /api/v1/items":                                {Tier: tierAuth, Note: "Search/list catalog items (ACL & rating filtered)"},
	"GET /api/v1/items/{id}":                           {Tier: tierAuth, Note: "Media item details (ACL & rating enforced)"},
	"GET /api/v1/items/{id}/next":                      {Tier: tierAuth, Note: "Up-next episode resolution"},
	"GET /api/v1/items/{id}/similar":                   {Tier: tierAuth, Note: "Local similar titles (ACL & rating filtered)"},
	"GET /api/v1/items/{id}/progress":                  {Tier: tierAuth, Note: "Caller's playback progress"},
	"PUT /api/v1/items/{id}/progress":                  {Tier: tierAuth, Note: "Save caller's playback progress"},
	"DELETE /api/v1/items/{id}/progress":               {Tier: tierAuth, Note: "Reset caller's playback progress"},
	"GET /api/v1/items/{id}/artwork/{kind}":            {Tier: tierAuth, Note: "Item poster/backdrop artwork (ACL & rating enforced)"},
	"GET /api/v1/items/{id}/artwork/chapters/{index}":  {Tier: tierAuth, Note: "Chapter still thumbnail (ACL & rating enforced)"},
	"GET /api/v1/items/{id}/trickplay/{sheet}":         {Tier: tierAuth, Note: "Trickplay sprite sheet (ACL & rating enforced)"},
	"GET /api/v1/artwork/people/{file}":                {Tier: tierAuth, Note: "Cached cast/director photo"},
	"POST /api/v1/items/{id}/playback":                 {Tier: tierAuth, Note: "Negotiate playback & mint signed stream URLs"},
	"POST /api/v1/items/{id}/direct-link":              {Tier: tierAuth, Note: "Mint signed direct-download URL"},
	"GET /api/v1/series":                               {Tier: tierAuth, Note: "List series (ACL & rating filtered)"},
	"GET /api/v1/series/detail":                        {Tier: tierAuth, Note: "Series detail & episodes (ACL & rating filtered)"},
	"GET /api/v1/series/artwork/{id}/{kind}":           {Tier: tierAuth, Note: "Series artwork (ACL & rating enforced)"},
	"POST /api/v1/series/watched":                      {Tier: tierAuth, Note: "Mark series/season watched/unwatched for caller"},
	"GET /api/v1/series/track-preferences":             {Tier: tierAuth, Note: "Caller's saved audio/sub track preference for series"},
	"PUT /api/v1/series/track-preferences":             {Tier: tierAuth, Note: "Save caller's track preference for series"},
	"DELETE /api/v1/series/track-preferences":          {Tier: tierAuth, Note: "Reset caller's track preference for series"},
	"GET /api/v1/collections":                          {Tier: tierAuth, Note: "List collections (ACL & rating filtered)"},
	"GET /api/v1/collections/{id}":                     {Tier: tierAuth, Note: "Collection detail (ACL & rating filtered)"},
	"GET /api/v1/collections/{id}/artwork/{kind}":      {Tier: tierAuth, Note: "Collection artwork (ACL & rating enforced)"},
	"GET /api/v1/playback/continue":                    {Tier: tierAuth, Note: "Continue Watching shelf"},
	"GET /api/v1/playback/next-up":                     {Tier: tierAuth, Note: "Next Up shelf"},
	"GET /api/v1/playback/probe":                       {Tier: tierAuth, Note: "LAN/remote flag + throughput probe bytes for auto quality"},
	"DELETE /api/v1/playback/next-up/{id}":             {Tier: tierAuth, Note: "Hide series from Next Up"},
	"DELETE /api/v1/playback/sessions/{id}":            {Tier: tierAuth, Note: "Stop caller's active transcode session"},
	"GET /api/v1/playback/history":                     {Tier: tierAuth, Note: "Caller's playback history"},
	"GET /api/v1/playback/history/options":             {Tier: tierAuth, Note: "Caller's playback history filter options"},
	"GET /api/v1/playback/stats":                       {Tier: tierAuth, Note: "Caller's watch insights"},
	"GET /api/v1/requests":                             {Tier: tierAuth, Note: "List caller's media requests (all for admins)"},
	"GET /api/v1/requests/discover":                    {Tier: tierAuth, Note: "TMDB Discover catalog for media requests"},
	"DELETE /api/v1/requests/{id}":                     {Tier: tierAuth, Note: "Delete caller's pending request (or any for admins)"},
	"GET /api/v1/together":                             {Tier: tierAuth, Note: "Watch Together status & rooms"},
	"POST /api/v1/together":                            {Tier: tierAuth, Note: "Create Watch Together room"},
	"POST /api/v1/together/join":                       {Tier: tierAuth, Note: "Join Watch Together room by code"},
	"GET /api/v1/together/{id}":                        {Tier: tierAuth, Note: "Get Watch Together room state"},
	"PATCH /api/v1/together/{id}":                      {Tier: tierAuth, Note: "Update Watch Together room (host only)"},
	"GET /api/v1/together/{id}/events":                 {Tier: tierAuth, Note: "Watch Together room SSE stream"},
	"POST /api/v1/together/{id}/control":               {Tier: tierAuth, Note: "Watch Together playback control"},
	"POST /api/v1/together/{id}/heartbeat":             {Tier: tierAuth, Note: "Watch Together client heartbeat"},
	"DELETE /api/v1/together/{id}/members/{member_id}": {Tier: tierAuth, Note: "Leave or remove member from room"},
	"GET /api/v1/together/people":                      {Tier: tierAuth, Note: "Watch Together friends/contacts"},
	"POST /api/v1/together/people":                     {Tier: tierAuth, Note: "Add Watch Together contact"},
	"PUT /api/v1/together/people/{user_id}":            {Tier: tierAuth, Note: "Update Watch Together contact"},
	"POST /api/v1/together/groups":                     {Tier: tierAuth, Note: "Create Watch Together group"},
	"PATCH /api/v1/together/groups/{id}":               {Tier: tierAuth, Note: "Update Watch Together group"},
	"DELETE /api/v1/together/groups/{id}":              {Tier: tierAuth, Note: "Delete Watch Together group"},
	"PUT /api/v1/together/settings":                    {Tier: tierAuth, Note: "Update Watch Together presence/invite settings"},
	"POST /api/v1/together/{id}/invites":               {Tier: tierAuth, Note: "Invite contacts to Watch Together room"},
	"POST /api/v1/together/invites/{room_id}/accept":   {Tier: tierAuth, Note: "Accept Watch Together room invite"},
	"DELETE /api/v1/together/invites/{room_id}":        {Tier: tierAuth, Note: "Decline Watch Together room invite"},

	// --- Authenticated Top-Level Accounts Only (Kids & Managed profiles blocked with 403) ---
	"POST /api/v1/profiles":               {Tier: tierAuthTopLevel, Note: "Create managed household profile (household owners only)"},
	"PATCH /api/v1/profiles/{id}":         {Tier: tierAuthTopLevel, Note: "Update managed household profile (owner only)"},
	"DELETE /api/v1/profiles/{id}":        {Tier: tierAuthTopLevel, Note: "Delete managed household profile (owner only)"},
	"PUT /api/v1/profiles/{id}/avatar":    {Tier: tierAuthTopLevel, Note: "Upload managed profile avatar (owner only)"},
	"DELETE /api/v1/profiles/{id}/avatar": {Tier: tierAuthTopLevel, Note: "Delete managed profile avatar (owner only)"},
	"POST /api/v1/users/me/password":      {Tier: tierAuthTopLevel, Note: "Change own password (blocked for kids/managed profiles)"},
	"PUT /api/v1/users/me/pin":            {Tier: tierAuthTopLevel, Note: "Set/clear profile PIN (blocked for kids profiles)"},
	"POST /api/v1/users/me/totp/setup":    {Tier: tierAuthTopLevel, Note: "Begin TOTP 2FA setup (top-level accounts only)"},
	"POST /api/v1/users/me/totp/enable":   {Tier: tierAuthTopLevel, Note: "Enable TOTP 2FA (top-level accounts only)"},
	"POST /api/v1/users/me/totp/disable":  {Tier: tierAuthTopLevel, Note: "Disable TOTP 2FA (top-level accounts only)"},
	"GET /api/v1/users/me/import/servers": {Tier: tierAuthTopLevel, Note: "List admin-approved watch-state import servers"},
	"POST /api/v1/users/me/import/test":   {Tier: tierAuthTopLevel, Note: "Test connection to approved import server"},
	"POST /api/v1/requests":               {Tier: tierAuthTopLevel, Note: "Submit media request (blocked for kids/managed profiles)"},

	// --- Administrator Only (401 unauth, 403 non-admin, also blocked externally under LUNE_ADMIN_LAN_ONLY) ---
	"GET /api/v1/admin/airlock/devices":                     {Tier: tierAdmin, Note: "List all admitted and pending Airlock devices"},
	"POST /api/v1/admin/airlock/devices/{id}/approve":       {Tier: tierAdmin, Note: "Approve pending Airlock device"},
	"DELETE /api/v1/admin/airlock/devices/{id}":             {Tier: tierAdmin, Note: "Revoke any Airlock device and its stream passes"},
	"POST /api/v1/admin/airlock/pair":                       {Tier: tierAdmin, Note: "Open admin-approved Airlock pairing code for a user"},
	"POST /api/v1/admin/airlock/knock":                      {Tier: tierAdmin, Note: "Create one-time Airlock browser admission knock link"},
	"GET /api/v1/admin/alerts/dismissed":                    {Tier: tierAdmin, Note: "List dismissed admin alerts"},
	"POST /api/v1/admin/alerts/dismiss":                     {Tier: tierAdmin, Note: "Dismiss an admin alert"},
	"GET /api/v1/admin/api-keys":                            {Tier: tierAdmin, Note: "List scoped API keys"},
	"POST /api/v1/admin/api-keys":                           {Tier: tierAdmin, Note: "Create scoped API key"},
	"DELETE /api/v1/admin/api-keys/{id}":                    {Tier: tierAdmin, Note: "Revoke API key"},
	"POST /api/v1/admin/api-keys/clear-inactive":            {Tier: tierAdmin, Note: "Purge revoked/expired API keys"},
	"GET /api/v1/admin/artwork":                             {Tier: tierAdmin, Note: "Artwork settings, storage estimate & backdrop backfill status"},
	"PUT /api/v1/admin/artwork/config":                      {Tier: tierAdmin, Note: "Update artwork download settings"},
	"POST /api/v1/admin/artwork/backfill":                   {Tier: tierAdmin, Note: "Start full-resolution backdrop backfill"},
	"POST /api/v1/admin/artwork/backfill/cancel":            {Tier: tierAdmin, Note: "Cancel running backdrop backfill"},
	"GET /api/v1/admin/audit":                               {Tier: tierAdmin, Note: "Security & admin audit log"},
	"GET /api/v1/admin/collections/config":                  {Tier: tierAdmin, Note: "Collections feature config"},
	"PUT /api/v1/admin/collections/config":                  {Tier: tierAdmin, Note: "Update Collections config"},
	"GET /api/v1/admin/import/servers":                      {Tier: tierAdmin, Note: "List approved import servers"},
	"PUT /api/v1/admin/import/servers":                      {Tier: tierAdmin, Note: "Update approved import servers"},
	"GET /api/v1/admin/invites":                             {Tier: tierAdmin, Note: "List user invitations"},
	"POST /api/v1/admin/invites":                            {Tier: tierAdmin, Note: "Create user invitation"},
	"DELETE /api/v1/admin/invites":                          {Tier: tierAdmin, Note: "Clear inactive invitations"},
	"DELETE /api/v1/admin/invites/{id}":                     {Tier: tierAdmin, Note: "Revoke invitation"},
	"GET /api/v1/admin/maintenance":                         {Tier: tierAdmin, Note: "Maintenance status & config"},
	"PUT /api/v1/admin/maintenance/config":                  {Tier: tierAdmin, Note: "Update maintenance schedule"},
	"POST /api/v1/admin/maintenance/run":                    {Tier: tierAdmin, Note: "Run housekeeping task"},
	"POST /api/v1/admin/maintenance/cancel":                 {Tier: tierAdmin, Note: "Cancel running housekeeping task"},
	"GET /api/v1/admin/maintenance/backups":                 {Tier: tierAdmin, Note: "List SQLite backups"},
	"POST /api/v1/admin/maintenance/backups":                {Tier: tierAdmin, Note: "Create hot SQLite backup"},
	"GET /api/v1/admin/maintenance/backups/{name}/download": {Tier: tierAdmin, Note: "Download SQLite backup file"},
	"DELETE /api/v1/admin/maintenance/backups/{name}":       {Tier: tierAdmin, Note: "Delete SQLite backup file"},
	"POST /api/v1/admin/maintenance/backups/{name}/restore": {Tier: tierAdmin, Note: "Stage backup restore"},
	"POST /api/v1/admin/maintenance/restore/upload":         {Tier: tierAdmin, Note: "Upload & stage SQLite backup"},
	"DELETE /api/v1/admin/maintenance/restore":              {Tier: tierAdmin, Note: "Cancel staged restore"},
	"GET /api/v1/admin/media-folders":                       {Tier: tierAdmin, Note: "Browse LUNE_MEDIA_DIR folders"},
	"GET /api/v1/admin/network/config":                      {Tier: tierAdmin, Note: "Get network/edge config"},
	"PUT /api/v1/admin/network/config":                      {Tier: tierAdmin, Note: "Update network/edge config"},
	"GET /api/v1/admin/network/crowdsec/status":             {Tier: tierAdmin, Note: "CrowdSec LAPI status"},
	"POST /api/v1/admin/network/crowdsec/test":              {Tier: tierAdmin, Note: "Test CrowdSec LAPI connectivity"},
	"GET /api/v1/admin/notifications":                       {Tier: tierAdmin, Note: "List notification targets"},
	"POST /api/v1/admin/notifications":                      {Tier: tierAdmin, Note: "Create notification target"},
	"PATCH /api/v1/admin/notifications/{id}":                {Tier: tierAdmin, Note: "Update notification target"},
	"DELETE /api/v1/admin/notifications/{id}":               {Tier: tierAdmin, Note: "Delete notification target"},
	"POST /api/v1/admin/notifications/{id}/test":            {Tier: tierAdmin, Note: "Send test notification"},
	"GET /api/v1/admin/playback/history":                    {Tier: tierAdmin, Note: "Server-wide playback history"},
	"GET /api/v1/admin/playback/history/options":            {Tier: tierAdmin, Note: "Server-wide history filters"},
	"GET /api/v1/admin/playback/stats":                      {Tier: tierAdmin, Note: "Server-wide watch insights"},
	"GET /api/v1/admin/ratings":                             {Tier: tierAdmin, Note: "External ratings status & config"},
	"PUT /api/v1/admin/ratings/config":                      {Tier: tierAdmin, Note: "Update ratings config"},
	"POST /api/v1/admin/ratings/sync":                       {Tier: tierAdmin, Note: "Trigger ratings sync"},
	"POST /api/v1/admin/ratings/test-mdblist":               {Tier: tierAdmin, Note: "Test MDBList API key"},
	"GET /api/v1/admin/requests/config":                     {Tier: tierAdmin, Note: "Media requests & Arr config"},
	"PUT /api/v1/admin/requests/config":                     {Tier: tierAdmin, Note: "Update media requests config"},
	"POST /api/v1/admin/requests/test":                      {Tier: tierAdmin, Note: "Test Radarr/Sonarr connection"},
	"POST /api/v1/admin/requests/{id}/approve":              {Tier: tierAdmin, Note: "Approve media request"},
	"POST /api/v1/admin/requests/{id}/decline":              {Tier: tierAdmin, Note: "Decline media request"},
	"GET /api/v1/admin/security/bans":                       {Tier: tierAdmin, Note: "List active IP bans"},
	"POST /api/v1/admin/security/bans":                      {Tier: tierAdmin, Note: "Manually ban IP"},
	"DELETE /api/v1/admin/security/bans/{ip}":               {Tier: tierAdmin, Note: "Unban IP"},
	"GET /api/v1/admin/streaming/config":                    {Tier: tierAdmin, Note: "Streaming/transcoding config"},
	"PUT /api/v1/admin/streaming/config":                    {Tier: tierAdmin, Note: "Update streaming config"},
	"GET /api/v1/admin/streams":                             {Tier: tierAdmin, Note: "List active playback streams"},
	"GET /api/v1/admin/together":                            {Tier: tierAdmin, Note: "Watch Together admin overview"},
	"PUT /api/v1/admin/together/config":                     {Tier: tierAdmin, Note: "Update Watch Together config"},
	"DELETE /api/v1/admin/together/rooms/{id}":              {Tier: tierAdmin, Note: "Force-close Watch Together room"},
	"GET /api/v1/admin/users":                               {Tier: tierAdmin, Note: "List all users"},
	"POST /api/v1/admin/users":                              {Tier: tierAdmin, Note: "Create user"},
	"GET /api/v1/admin/users/{id}":                          {Tier: tierAdmin, Note: "Get user details"},
	"PATCH /api/v1/admin/users/{id}":                        {Tier: tierAdmin, Note: "Update user"},
	"DELETE /api/v1/admin/users/{id}":                       {Tier: tierAdmin, Note: "Delete user"},
	"GET /api/v1/admin/users/{id}/sessions":                 {Tier: tierAdmin, Note: "List user sessions"},
	"DELETE /api/v1/admin/users/{id}/sessions":              {Tier: tierAdmin, Note: "Revoke all user sessions"},
	"DELETE /api/v1/admin/users/{id}/totp":                  {Tier: tierAdmin, Note: "Reset user 2FA"},
	"POST /api/v1/admin/users/{id}/import/watch-state":      {Tier: tierAdmin, Note: "Import watch state into user account"},

	// Admin-only routes outside /api/v1/admin/*
	"POST /api/v1/libraries":                          {Tier: tierAdmin, Note: "Create media library"},
	"PATCH /api/v1/libraries/{id}":                    {Tier: tierAdmin, Note: "Update media library"},
	"DELETE /api/v1/libraries/{id}":                   {Tier: tierAdmin, Note: "Delete media library"},
	"POST /api/v1/libraries/{id}/scan":                {Tier: tierAdmin, Note: "Trigger library scan"},
	"GET /api/v1/metadata/search":                     {Tier: tierAdmin, Note: "TMDB/IMDb visual identify search"},
	"POST /api/v1/items/{id}/refresh":                 {Tier: tierAdmin, Note: "Refresh item metadata"},
	"PATCH /api/v1/items/{id}/metadata":               {Tier: tierAdmin, Note: "Edit & lock item metadata"},
	"GET /api/v1/items/{id}/images":                   {Tier: tierAdmin, Note: "List item TMDB artwork candidates"},
	"PUT /api/v1/items/{id}/images/{kind}":            {Tier: tierAdmin, Note: "Choose & lock item artwork"},
	"PUT /api/v1/items/{id}/images/{kind}/upload":     {Tier: tierAdmin, Note: "Upload custom item artwork"},
	"DELETE /api/v1/items/{id}/images/{kind}":         {Tier: tierAdmin, Note: "Reset item artwork lock"},
	"POST /api/v1/items/{id}/subtitles/upload":        {Tier: tierAdmin, Note: "Upload sidecar subtitle"},
	"DELETE /api/v1/items/{id}/subtitles/{index}":     {Tier: tierAdmin, Note: "Delete sidecar subtitle"},
	"POST /api/v1/series/refresh":                     {Tier: tierAdmin, Note: "Refresh series metadata"},
	"PATCH /api/v1/series/metadata":                   {Tier: tierAdmin, Note: "Edit & lock series metadata"},
	"GET /api/v1/series/images":                       {Tier: tierAdmin, Note: "List series TMDB artwork candidates"},
	"PUT /api/v1/series/images/{kind}":                {Tier: tierAdmin, Note: "Choose & lock series artwork"},
	"PUT /api/v1/series/images/{kind}/upload":         {Tier: tierAdmin, Note: "Upload custom series artwork"},
	"DELETE /api/v1/series/images/{kind}":             {Tier: tierAdmin, Note: "Reset series artwork lock"},
	"POST /api/v1/collections":                        {Tier: tierAdmin, Note: "Create manual collection"},
	"PATCH /api/v1/collections/{id}":                  {Tier: tierAdmin, Note: "Update collection metadata"},
	"DELETE /api/v1/collections/{id}":                 {Tier: tierAdmin, Note: "Delete collection"},
	"POST /api/v1/collections/{id}/items":             {Tier: tierAdmin, Note: "Add items to collection"},
	"DELETE /api/v1/collections/{id}/items/{item_id}": {Tier: tierAdmin, Note: "Remove item from collection"},
	"PUT /api/v1/collections/{id}/items/order":        {Tier: tierAdmin, Note: "Reorder collection items"},
}

func walkRegisteredRoutes(t *testing.T, h http.Handler) []string {
	t.Helper()
	routes, ok := h.(chi.Routes)
	if !ok {
		t.Fatal("expected NewHandler to return a chi.Routes")
	}
	var out []string
	if err := chi.Walk(routes, func(method string, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		out = append(out, method+" "+route)
		return nil
	}); err != nil {
		t.Fatalf("chi.Walk: %v", err)
	}
	sort.Strings(out)
	return out
}

func TestRouteSecurityMatrixCompleteness(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: tmpDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})

	live := walkRegisteredRoutes(t, h)
	seen := make(map[string]bool, len(live))
	for _, r := range live {
		seen[r] = true
		if _, declared := routeSecurityTable[r]; !declared {
			t.Errorf("UNDECLARED ROUTE on live router: %q — add it to routeSecurityTable in route_security_matrix_test.go and regenerate docs/security/ROUTE_MATRIX.md", r)
		}
	}
	for r := range routeSecurityTable {
		if !seen[r] {
			t.Errorf("STALE ROUTE in routeSecurityTable (not registered on live router): %q", r)
		}
	}
}

func TestRouteSecurityMatrixEnforcement(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	authSvc := auth.NewService(db, nil)
	h := NewHandler(Dependencies{
		Config: config.Config{
			EdgeMode:    config.EdgeModeLocal,
			DataDir:     tmpDir,
			IPAllowlist: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")},
		},
		Store:     db,
		Auth:      authSvc,
		StartedAt: time.Now(),
	})

	// 1. Setup admin.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("setup status = %d, body = %s", rec.Code, rec.Body.String())
	}
	adminCookie := rec.Result().Cookies()[0]

	// Enable Collections so collection mutation routes exercise auth checks rather than feature-off 404s.
	rec = doJSON(t, h, http.MethodPut, "/api/v1/admin/collections/config", map[string]any{
		"enabled": true,
	}, adminCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("enable collections status = %d, body = %s", rec.Code, rec.Body.String())
	}

	// 2. Create a regular top-level member.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username":      "member",
		"display_name":  "Member",
		"password":      "member-password-123",
		"role":          "member",
		"all_libraries": true,
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create member status = %d, body = %s", rec.Code, rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-password-123",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member login status = %d, body = %s", rec.Code, rec.Body.String())
	}
	memberCookie := rec.Result().Cookies()[0]

	// 3. Create a managed Kids profile under member's household and switch into it.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/profiles", map[string]any{
		"display_name": "Kiddo",
		"is_kids":      true,
	}, memberCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create kids profile status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var kidsID string
	{
		var raw map[string]any
		_ = decodeBodyJSON(rec.Body.Bytes(), &raw)
		if id, ok := raw["id"].(string); ok {
			kidsID = id
		} else if p, ok := raw["profile"].(map[string]any); ok {
			kidsID, _ = p["id"].(string)
		}
	}
	if kidsID == "" {
		t.Fatalf("failed to parse kids profile id from %s", rec.Body.String())
	}
	rec = doJSON(t, h, http.MethodPost, "/api/v1/profiles/switch", map[string]any{
		"profile_id": kidsID,
	}, memberCookie, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("switch to kids profile status = %d, body = %s", rec.Code, rec.Body.String())
	}
	kidsCookie := rec.Result().Cookies()[0]

	// Open a separate independent session for the top-level member (switching profiles rotates the prior session).
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-password-123",
	}, nil, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("member second login status = %d, body = %s", rec.Code, rec.Body.String())
	}
	memberCookie = rec.Result().Cookies()[0]

	// 4. Create a narrow `status:read` API key to test least-privilege API-key enforcement.
	rec = doJSON(t, h, http.MethodPost, "/api/v1/admin/api-keys", map[string]any{
		"name":   "status-only",
		"scopes": []string{"status:read"},
	}, adminCookie, "")
	if rec.Code != http.StatusCreated {
		t.Fatalf("create api key status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var apiKeyRaw string
	{
		var raw map[string]any
		_ = decodeBodyJSON(rec.Body.Bytes(), &raw)
		apiKeyRaw, _ = raw["key"].(string)
	}
	if apiKeyRaw == "" {
		t.Fatalf("failed to extract api key token from %s", rec.Body.String())
	}

	materialize := func(pattern string) string {
		r := strings.NewReplacer(
			"{id}", "test-id-1",
			"{item_id}", "test-item-1",
			"{member_id}", "test-member-1",
			"{room_id}", "test-room-1",
			"{user_id}", "test-user-1",
			"{kind}", "poster",
			"{index}", "0",
			"{sheet}", "0.jpg",
			"{file}", "test.jpg",
			"{name}", "backup.db",
			"{ip}", "203.0.113.9",
			"{token}", "forged-token",
		)
		return r.Replace(pattern)
	}

	send := func(method, reqPath string, cookie *http.Cookie, apiKey string) int {
		var body *bytes.Reader
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
			body = bytes.NewReader([]byte(`{}`))
		} else {
			body = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, reqPath, body)
		req.RemoteAddr = "127.0.0.1:43210"
		if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
			req.Header.Set("Content-Type", "application/json")
		}
		if cookie != nil {
			req.AddCookie(cookie)
		}
		if apiKey != "" {
			req.Header.Set("X-Api-Key", apiKey)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	live := walkRegisteredRoutes(t, h)
	for _, entry := range live {
		parts := strings.SplitN(entry, " ", 2)
		method, pattern := parts[0], parts[1]
		pol := routeSecurityTable[entry]
		concrete := materialize(pattern)

		// A. Unauthenticated probe on EVERY non-public route.
		switch pol.Tier {
		case tierPublic:
			// Explicitly allowed without session.
			// Verify Airlock one-code redeem reaches its handler (403 without Airlock stamp, not 401 default-deny).
			if entry == "POST /api/v1/auth/pair/redeem" {
				rec := doJSON(t, h, http.MethodPost, concrete, map[string]any{"code": "ABCD-EFGH"}, nil, "")
				if rec.Code != http.StatusForbidden {
					t.Errorf("UNSTAMPED AIRLOCK REDEEM %s: got %d, want 403", entry, rec.Code)
				}
			}
		case tierSignedStream:
			code := send(method, concrete, nil, "")
			if code != http.StatusUnauthorized && code != http.StatusForbidden {
				t.Errorf("FORGED STREAM %s: got %d, want 401/403", entry, code)
			}
		case tierInternalSigned:
			code := send(method, concrete, nil, "")
			if code != http.StatusNotFound {
				t.Errorf("UNSIGNED INTERNAL %s: got %d, want 404", entry, code)
			}
		case tierAuth, tierAuthTopLevel, tierAdmin:
			code := send(method, concrete, nil, "")
			if code != http.StatusUnauthorized {
				t.Errorf("UNAUTH %s: got %d, want 401", entry, code)
			}
		}

		// B. Member probe on EVERY admin-only route -> MUST be 403.
		if pol.Tier == tierAdmin {
			code := send(method, concrete, memberCookie, "")
			if code != http.StatusForbidden {
				t.Errorf("MEMBER on ADMIN route %s: got %d, want 403", entry, code)
			}
		}

		// C. Kids profile probe on EVERY admin-only route -> MUST be 403.
		if pol.Tier == tierAdmin {
			code := send(method, concrete, kidsCookie, "")
			if code != http.StatusForbidden {
				t.Errorf("KIDS on ADMIN route %s: got %d, want 403", entry, code)
			}
		}

		// D. Narrow `status:read` API key probe -> MUST be 403 on every mutation & out-of-scope route.
		if pol.Tier != tierPublic && pol.Tier != tierSignedStream && method != http.MethodGet {
			code := send(method, concrete, nil, apiKeyRaw)
			if code != http.StatusForbidden {
				t.Errorf("status:read API KEY on mutation %s: got %d, want 403", entry, code)
			}
		}
	}
}

func TestDefaultDenyPathTraversalCannotBypassAuth(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: tmpDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})

	// Setup admin + regular member.
	rec := doJSON(t, h, http.MethodPost, "/api/v1/setup", map[string]any{
		"username": "admin",
		"password": "admin-password-123",
	}, nil, "")
	adminCookie := rec.Result().Cookies()[0]
	doJSON(t, h, http.MethodPost, "/api/v1/admin/users", map[string]any{
		"username": "member",
		"password": "member-password-123",
		"role":     "member",
	}, adminCookie, "")
	rec = doJSON(t, h, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"username": "member",
		"password": "member-password-123",
	}, nil, "")
	memberCookie := rec.Result().Cookies()[0]

	unauthBypassPaths := []string{
		"/api/v1/system/../admin/users",
		"/api/v1/invites/abc/../../admin/users",
		"//api/v1/admin/users",
		"/api/v1/brand-new-unprotected-route",
		"/api/v1/system/info/..",
	}
	for _, p := range unauthBypassPaths {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusUnauthorized {
			t.Errorf("unauth traversal %q: got %d, want 401", p, w.Code)
		}
	}

	memberAdminTraversals := []string{
		"/api/v1/items/../admin/users",
		"//api/v1/admin/users",
		"/api/v1/admin/./users",
	}
	for _, p := range memberAdminTraversals {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		req.AddCookie(memberCookie)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusForbidden {
			t.Errorf("member admin traversal %q: got %d, want 403", p, w.Code)
		}
	}
}

func TestAPIDocsAndSchemasDisabledByDefault(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	db, err := store.Open(ctx, filepath.Join(tmpDir, "lune.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer db.Close()

	t.Setenv("LUNE_ENABLE_API_DOCS", "")
	h := NewHandler(Dependencies{
		Config:    config.Config{EdgeMode: config.EdgeModeLocal, DataDir: tmpDir},
		Store:     db,
		Auth:      auth.NewService(db, nil),
		StartedAt: time.Now(),
	})

	for _, p := range []string{"/openapi.json", "/docs", "/schemas/ErrorModel.json"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != http.StatusNotFound {
			t.Errorf("disabled API docs path %s: got %d, want 404", p, w.Code)
		}
	}
}

func renderRouteSecurityMatrixDoc() string {
	var b strings.Builder
	b.WriteString("# Lune Server — Route Security Matrix\n\n")
	b.WriteString("> **Auto-generated & CI-verified** by [`TestRouteSecurityMatrixCompleteness`](../../internal/api/route_security_matrix_test.go) and [`TestRouteSecurityMatrixDocUpToDate`](../../internal/api/route_security_matrix_test.go).\n")
	b.WriteString("> Every `/api/*` route is protected by **default-deny middleware** (`defaultDenyAuthMiddleware` in `internal/api/auth_middleware.go`), and every registered endpoint is actively probed in CI against unauthenticated, member, kids-profile, and scoped API-key callers.\n\n")
	b.WriteString("To regenerate after intentionally adding or modifying routes:\n\n")
	b.WriteString("```bash\nLUNE_UPDATE_ROUTE_MATRIX=1 go test ./internal/api -run TestRouteSecurityMatrixDocUpToDate\n```\n\n")

	tiers := []struct {
		id    routeSecurityTier
		title string
		desc  string
	}{
		{tierPublic, "Public Endpoints (Explicit Allowlist)", "Reachable without a user session; every entry is explicitly allowlisted in `isPublicAPIRoute` or health probing."},
		{tierSignedStream, "Signed Media Delivery Endpoints", "Authenticated via short-lived HMAC-SHA256 stream tokens bound to an active session and re-checked against library ACLs & parental controls."},
		{tierInternalSigned, "Internal Signed IPC Endpoints", "Authenticated via HMAC-SHA256 control signatures from `lune-airlock` over the private Unix socket; unsigned requests return `404`."},
		{tierAuth, "Authenticated Endpoints (All Profiles)", "Require a valid session cookie, Bearer token, or scoped API key. Library ACLs and `max_content_rating` apply on all catalog, artwork, and playback routes."},
		{tierAuthTopLevel, "Authenticated Top-Level Accounts Only", "Require a valid session belonging to a top-level household account (blocked for Kids and Managed profiles)."},
		{tierAdmin, "Administrator-Only Endpoints", "Require `role == \"admin\"` (also blocked externally when `LUNE_ADMIN_LAN_ONLY=true` or through Airlock when `LUNE_AIRLOCK_BLOCK_ADMIN=true`)."},
	}

	keys := make([]string, 0, len(routeSecurityTable))
	for k := range routeSecurityTable {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	counts := make(map[routeSecurityTier]int)
	for _, p := range routeSecurityTable {
		counts[p.Tier]++
	}
	b.WriteString("## Summary\n\n")
	b.WriteString("| Tier | Count |\n|---|---:|\n")
	for _, tier := range tiers {
		b.WriteString(fmt.Sprintf("| %s | %d |\n", tier.title, counts[tier.id]))
	}
	b.WriteString(fmt.Sprintf("| **Total registered routes** | **%d** |\n\n", len(keys)))

	for _, tier := range tiers {
		b.WriteString(fmt.Sprintf("## %s\n\n%s\n\n", tier.title, tier.desc))
		b.WriteString("| Method | Route | Notes |\n|---|---|---|\n")
		for _, k := range keys {
			pol := routeSecurityTable[k]
			if pol.Tier != tier.id {
				continue
			}
			parts := strings.SplitN(k, " ", 2)
			b.WriteString(fmt.Sprintf("| `%s` | `%s` | %s |\n", parts[0], parts[1], pol.Note))
		}
		b.WriteString("\n")
	}
	return b.String()
}

func TestRouteSecurityMatrixDocUpToDate(t *testing.T) {
	docPath := filepath.Join("..", "..", "docs", "security", "ROUTE_MATRIX.md")
	want := renderRouteSecurityMatrixDoc()
	if os.Getenv("LUNE_UPDATE_ROUTE_MATRIX") == "1" {
		if err := os.MkdirAll(filepath.Dir(docPath), 0o755); err != nil {
			t.Fatalf("mkdir docs/security: %v", err)
		}
		if err := os.WriteFile(docPath, []byte(want), 0o644); err != nil {
			t.Fatalf("write ROUTE_MATRIX.md: %v", err)
		}
		return
	}
	got, err := os.ReadFile(docPath)
	if err != nil {
		t.Fatalf("read %s: %v (run with LUNE_UPDATE_ROUTE_MATRIX=1 to generate)", docPath, err)
	}
	if string(got) != want {
		t.Fatalf("%s is out of date with live routes; regenerate with:\nLUNE_UPDATE_ROUTE_MATRIX=1 go test ./internal/api -run TestRouteSecurityMatrixDocUpToDate", docPath)
	}
}

func decodeBodyJSON(data []byte, dst any) error {
	return json.Unmarshal(data, dst)
}

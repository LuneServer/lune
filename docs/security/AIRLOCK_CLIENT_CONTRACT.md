# Lune Airlock — Native & TV Client Contract

How native apps (tvOS, iOS, Android TV, Samsung Tizen, LG webOS) talk to a Lune server behind
`lune-airlock`. Browsers use the cookie flow and need none of this.

## Addresses

- **Remote (Airlock):** `https://<exact-domain>`. Every request needs the device token below.
- **LAN:** `http://<host>:5863`. No Airlock and no device token. Sending the header there is harmless.

## 1. Stealth behaviour

Without a valid device token, **every** path returns `404` with the body `404 page not found`
(the same bytes as Lune's own unknown-route 404). A client cannot probe whether a server uses Airlock:
a 404 from a remote address with no stored token means "needs pairing".

## 2. Pairing (get a device token)

A signed-in user opens a code on their phone or the web:

- `POST /api/v1/airlock/pair` `{"label":"Living Room"}` (label optional) → `201 {"code","pair_path","expires_at"}`.
  Codes last **10 minutes** and are single use. A user may have several open at once.
- Admins can use `POST /api/v1/admin/airlock/pair` (`user_id`, `label`, `ttl_minutes` ≤ 15). Those
  devices skip admin approval.

The device then sends:

```
POST /_airlock/pair
Content-Type: application/json

{"code":"ABCD-1234","device_name":"Living Room TV"}
```

Codes are case-insensitive; spaces and dashes are ignored.

| Status | Body | Meaning |
|---|---|---|
| `201` | `{"device_id","device_token","label","pending","message"?}` | Paired. Store `device_token` securely (Keychain/Keystore), per server. |
| `404` | `404 page not found` | Wrong, expired or used code, **or** this IP is temporarily locked out after 10 wrong codes (deliberately indistinguishable). |
| `403` | `{"error":"maximum admitted devices reached"}` | Device limit. The code is **not** consumed; free a slot and retry. |
| `503` | text | Server could not save state; retry later. |

The label typed on the phone wins over `device_name`; `device_name` is used when no label was given.

## 3. Using the token

Send `X-Lune-Airlock-Token: <device_token>` on **every** request to the remote address: API calls,
SSE streams, artwork/image loading, subtitles fetched by the app, and token refresh. Never send it
to other hosts.

| Response | Meaning | Client action |
|---|---|---|
| Normal Lune response | Admitted | — |
| `403` + `X-Lune-Airlock-Error: pending_approval` | Paired, waiting for the server owner | Show a waiting screen; poll `GET /api/v1/system/info` every 5–10 s while visible, with backoff, until it returns `200`. |
| `410` + `X-Lune-Airlock-Error: device_revoked` | This device was removed (admin revoke, user disabled/deleted, self-forget, or 400 idle days) | Delete the token and go back to the pairing screen. Don't retry. Never treat it as an expired session. |
| `404 page not found` | Unknown token (e.g. server data reset) or wrong server | Treat as "needs pairing" if it repeats on `/api/v1/system/info`; network errors and timeouts are never removal. |

Check the `X-Lune-Airlock-Error` header before any session handling. The body's `error` field always
matches it, so use that if a proxy strips the header. A `410` without either is Lune's own (e.g. an
expired stream) and does not mean the device was removed.
Airlock never answers a token holder with `401`, so a `401` always comes from Lune and always
means the Lune session needs refreshing.

Error shapes differ by layer: Airlock replies `{"error": "...", "detail"?: "..."}`; Lune replies
RFC 9457 Problem Details (`{"status","title","detail"}`), with a stable code in a header where
clients need one. `detail` is human-readable text and may change.

## 4. One-code sign-in

After pairing (and approval, if pending), sign in with the **same** code, no password needed:

```
POST /api/v1/auth/pair/redeem
X-Lune-Airlock-Token: <device_token>
Content-Type: application/json

{"code":"ABCD-1234","client_kind":"app","client_name":"Living Room TV"}
```

| Status | `X-Lune-Pair-Error` | Meaning |
|---|---|---|
| `200` | — | Normal `AuthResponse` (`user`, `session_id`, `access_token`, `refresh_token`, `expires_at`). |
| `400` | `pair_ticket_invalid` | Unknown, expired or already used. Fall back to normal sign-in; keep the device token. |
| `403` | `pair_ticket_wrong_device` | Only the device that used this code at `/_airlock/pair` can redeem it. |
| `403` | `account_disabled` | The account was disabled. |
| `429` | — | Too many failed attempts from this device; honour `Retry-After`. |

The ticket lasts as long as the code, or 24 hours when the device is waiting for approval, and
survives a server restart. Redeem never returns `401`, so a failed code can't be confused with an
expired session. Failed attempts are rate limited per device, not per IP.

## 5. Playback

`POST /api/v1/items/{id}/playback` returns a `stream_url` like `/_airlock/s/{device}.{exp}.{mac}/stream/...`.
Resolve it against the base address unchanged. Stream passes need **no** headers or cookies, so
AVPlayer, ExoPlayer/Media3, Tizen AVPlay and webOS `<video>` work as-is. Removing the device
invalidates its stream passes immediately (they return `404`).

## 6. Forget this server

Sign out of Lune first (while the device is still admitted), then remove the device itself:

```
DELETE /_airlock/device
X-Lune-Airlock-Token: <device_token>
```

`204` on success; `404` if the token is unknown or already removed; `503` if the server couldn't
save the change (retry). A valid token is never rate limited here, so a `404` really means "already
gone". This frees the slot in the user's device limit without needing a Lune session. Then delete
the stored token.

## 7. Rate limits

`/_airlock/*` is rate limited per IP (a burst of about 15 requests, then 2 per second), and an IP
that enters 10 wrong pairing codes is locked out of pairing for 10 minutes. Both are deliberately
answered with the stealth `404`, the same as a wrong code, so clients should word the wrong-code
message as e.g. "Check the code. If you've tried several times, wait 10 minutes."

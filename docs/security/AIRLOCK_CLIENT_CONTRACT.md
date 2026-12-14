# Lune Airlock — Native & TV Client Contract

How native apps (tvOS, iOS, Android TV, Samsung Tizen, LG webOS) talk to a Lune server behind
`lune-gate`. Browsers use the cookie flow and need none of this.

## Addresses

- **Remote (Airlock):** `https://<exact-domain>`. Every request needs the device token below.
- **LAN:** `http://<host>:5863`. No gate and no device token. Sending the header there is harmless.

## 1. Stealth behaviour

Without a valid device token, **every** path returns `404` with the body `404 page not found`
(the same bytes as Lune's own unknown-route 404). A client cannot probe whether a server uses Airlock:
a 404 from a remote address with no stored token means "needs pairing".

## 2. Pairing (get a device token)

A signed-in user opens a code on their phone or the web:

- `POST /api/v1/gate/pair` `{"label":"Living Room"}` (label optional) → `201 {"code","pair_path","expires_at"}`.
  Codes last **10 minutes** and are single use. A user may have several open at once.
- Admins can use `POST /api/v1/admin/gate/pair` (`user_id`, `label`, `ttl_minutes` ≤ 15). Those
  devices skip admin approval.

The device then sends:

```
POST /_gate/pair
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

Send `X-Lune-Gate-Token: <device_token>` on **every** request to the remote address: API calls,
SSE streams, artwork/image loading, subtitles fetched by the app, and token refresh. Never send it
to other hosts.

| Response | Meaning | Client action |
|---|---|---|
| Normal Lune response | Admitted | — |
| `403 {"error":"pending_approval"}` | Paired, waiting for the server owner | Show a waiting screen; poll every 5–10 s while visible, with backoff. |
| `401 {"error":"device_revoked"}` | This device was removed (admin revoke, user disabled/deleted, self-forget, or 400 idle days) | Delete the token and go back to the pairing screen. Don't retry. |
| `404 page not found` | Unknown token (e.g. server data reset) or wrong server | Treat as "needs pairing" if it repeats on `/api/v1/system/info`; network errors and timeouts are never removal. |

Error shapes differ by layer: the gate replies `{"error": "...", "detail"?: "..."}`; Lune replies
RFC 9457 Problem Details (`{"status","title","detail"}`).

## 4. One-code sign-in

After pairing (and approval, if pending), sign in with the **same** code, no password needed:

```
POST /api/v1/auth/pair/redeem
X-Lune-Gate-Token: <device_token>
Content-Type: application/json

{"code":"ABCD-1234","client_kind":"app","client_name":"Living Room TV"}
```

| Status | `detail` | Meaning |
|---|---|---|
| `200` | — | Normal `AuthResponse` (`user`, `session_id`, `access_token`, `refresh_token`, `expires_at`). |
| `400` | `pair_ticket_invalid` | Unknown, expired or already used. Fall back to normal sign-in; keep the device token. |
| `403` | `pair_ticket_wrong_device` | Only the device that used this code at `/_gate/pair` can redeem it. |
| `429` | — | Rate limited; honour `Retry-After`. |

The ticket lasts as long as the code, or 24 hours when the device is waiting for approval, and
survives a server restart. Apart from the gate's own `401 device_revoked`, redeem never returns `401`, so a
failed code can't be confused with an expired session.

## 5. Playback

`POST /api/v1/items/{id}/playback` returns a `stream_url` like `/_gate/s/{device}.{exp}.{mac}/stream/...`.
Resolve it against the base address unchanged. Stream passes need **no** headers or cookies, so
AVPlayer, ExoPlayer/Media3, Tizen AVPlay and webOS `<video>` work as-is. Removing the device
invalidates its stream passes immediately (they return `404`).

## 6. Forget this server

Sign out of Lune first (while the device is still admitted), then remove the device itself:

```
DELETE /_gate/device
X-Lune-Gate-Token: <device_token>
```

`204` on success; `404` if the token is unknown or already removed. This frees the slot in the
user's device limit without needing a Lune session. Then delete the stored token.

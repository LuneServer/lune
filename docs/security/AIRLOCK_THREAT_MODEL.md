# Lune Airlock — Security & Threat Model

## Architecture

```
Internet ──► :443 / :80 (ACME)   ┌───────────────────────────────┐
         ──► :5865 (Proxy)   ──► │  lune-gate (uid: lunegate)    │
                                 │  Go stdlib only               │
                                 └──────────────┬────────────────┘
                                                │ Unix socket (/run/lune/app.sock)
                                                │ + HMAC signed X-Lune-Gate-Stamp
                                                ▼
LAN ───────► :5863 (LAN-only) ──►┌───────────────────────────────┐
                                 │  lune (uid: PUID)             │
                                 │  SQLite DB, media, FFmpeg     │
                                 └───────────────────────────────┘
```

- **One container, two processes, two UIDs.** `lune-gate` runs under `lunegate` (distinct UID, zero read access to `/data/lune.db`, `/data/certs`, or media files).
- **Fail-closed supervision.** If `lune-gate` fails to bind or exits, `docker-entrypoint.sh` immediately stops `lune` and exits non-zero.
- **Minimal auditable trust anchor.** `cmd/lune-gate` + `internal/gate` are CI-enforced to import **Go stdlib only**.
- **Gate owns every router-forwarded port.** In `acme` mode, `lune-gate` owns `:443` (with an SNI guard that rejects bare-IP and wrong-hostname handshakes before presenting any certificate) and `:80` (forwarding *only* `GET /.well-known/acme-challenge/[A-Za-z0-9_-]{1,128}` to Lune and redirecting everything else `308` to HTTPS). Enabling wildcard certificates (`LUNE_ACME_WILDCARD=true` with Cloudflare DNS-01) requests `*.parent-domain` so the real subdomain is omitted from Certificate Transparency logs while the SNI and Host guards still strictly accept only the exact configured subdomain. In `proxy` mode, `lune-gate` listens on `:5865` and honors `X-Forwarded-For` / `X-Forwarded-Proto` only from a single explicitly configured proxy IP/CIDR (`LUNE_AIRLOCK_PROXY_IP`).

## Trust Invariants

1. **The gate stamp identifies a device, client IP, and protocol — never a user login.** Compromising `lune-gate` degrades exposure to "no gate" (Lune's own authentication, RBAC, TOTP, and EdgeGuard rate limits still apply). Additionally, Lune always treats gate-stamped requests as non-LAN for `admin_lan_only`, so neither hairpin NAT nor a compromised gate stamping `127.0.0.1` can bypass LAN-only admin enforcement.
2. **Every unadmitted internet request receives a stealth `404`.** Scanners cannot reach `/api/v1/auth/login`, `/api/v1/system/info`, `/stream/*`, or the web UI.
3. **Stream passes are device-bound and revocable.** Playback URLs issued through `lune-gate` are wrapped in `/_gate/s/{device_id}.{exp}.{mac}/stream/...` (bound to Lune's signed stream token). Players that cannot send custom headers (AVPlayer, ExoPlayer, Tizen AVPlay, webOS `<video>`, HLS segment fetches) work transparently; revoking the device kills active stream passes immediately. Responses carry `Referrer-Policy: no-referrer`.
4. **Admin routes are stripped at the gate by default.** `/api/v1/admin/*`, `/api/v1/setup`, and `/console` return `403` from the public gate. Manage Lune from LAN (`:5863`) or Tailscale.
5. **Every admission is audited and alerted.** `lune-gate` posts HMAC-signed events to Lune over `/run/lune/app.sock`, writing an audit entry and triggering admin notifications (Discord, ntfy, Pushover, SMTP, webhooks, in-app).
6. **One-code TV sign-in stays strictly inside Lune.** Pairing codes optionally mint a single-use Lune sign-in ticket (`POST /api/v1/auth/pair/redeem`) that is verified by Lune (never `lune-gate`), rejected if the request did not arrive through `lune-gate` from an active gate device belonging to that user, audited with the issuing admin's ID when admin-initiated, and notifies the target user.
7. **Device expiry policy.** Both browser and native app devices automatically expire on the server after **400 idle days** (browsers carry a 400-day sliding cookie refreshed daily; apps slide via `LastSeenAt` on every request). Active household TVs, phones, and browsers never expire, while abandoned or replaced devices clean themselves up and stop counting toward per-user limits. All devices remain immediately revocable in Console → Network and are automatically revoked when a user is disabled or deleted.

## Threat Matrix

| Attacker | Outcome with Airlock |
|---|---|
| Internet scanner / stranger | Receives `404` on all routes. Bare-IP TLS handshakes fail before returning a certificate. Cannot spoof `X-Lune-Gate-*` or `X-Forwarded-*` headers. |
| Password spraying / Argon2id CPU DoS / pre-auth Lune bug | Unreachable from the internet without an admitted device. |
| Phishing a family member (forwarded invite or pairing code) | **Primary realistic threat.** Mitigated by preview-safe single-use knocks, 2-minute pairing codes with 5-attempt lockout, instant admission notifications, and optional `Require admin approval` mode. |
| Stolen or compromised admitted device | Device token can be copied until revoked (no per-request hardware proof). Revoking the device immediately invalidates both API access and active stream passes. |
| Malicious media file exploiting FFmpeg / ffprobe | **Bypasses the gate entirely** (triggered during library scan or playback). Mitigate via read-only media mounts, `no-new-privileges`, dropped capabilities, and container network egress restrictions. |
| Volumetric DDoS | Home IP is exposed via DNS / CT logs; Airlock limits connections and rate-limits `/_gate/*`, but cannot stop upstream bandwidth exhaustion without a remote VPS relay. |
| Compromise of `lune-gate` | Attacker gains `lunegate` UID, shared secret, and Unix socket access to Lune — roughly "no gate" exposure. The attacker can stamp arbitrary client IPs (which could affect per-IP rate limiting or IP allowlists), so Lune treats all gate-stamped requests as non-LAN for `admin_lan_only`, and still requires valid Lune credentials. The attacker cannot read `/data/lune.db` or mint signed stream tokens. |

## Recommended Container Hardening

- Mount media libraries read-only (`:ro`).
- Avoid `--network host`; run Lune on an isolated Docker bridge network so a compromised container cannot pivot to arbitrary LAN devices (allowlist only required outbound integrations such as Radarr/Sonarr).
- Do not forward `:5863` on your router; keep `:5863` LAN-only.

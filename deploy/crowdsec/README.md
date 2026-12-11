# CrowdSec Integration for Lune

Lune includes a native, zero-dependency CrowdSec LAPI bouncer so you can enforce CrowdSec's global Community Blocklist and local bans directly at Lune's edge—even without a reverse proxy.

## Quick Setup (Docker / Unraid)

1. Run the official `crowdsecurity/crowdsec` container (or install **CrowdSec** from Unraid Community Applications).
2. Register a bouncer API key for Lune by either:
   - Setting `BOUNCER_KEY_lune=<your-random-secret>` on the CrowdSec container, **or**
   - Running `docker exec crowdsec cscli bouncers add lune`.
3. Configure Lune via **Admin Console → Network → CrowdSec LAPI Bouncer** (live, no restart required) or environment variables:
   - `LUNE_CROWDSEC_URL=http://crowdsec:8080` (or `http://<host-ip>:8080` on Unraid)
   - `LUNE_CROWDSEC_API_KEY=<your-random-secret>`
   - `LUNE_CROWDSEC_ENABLED=true` (automatic when both URL and API key are set)

In `acme` mode, blocked IPs are dropped inside Lune's TCP listener before the TLS handshake. In `proxy` mode, blocked IPs are rejected with `403 Forbidden` using the resolved client IP before session lookup. Loopback and `LUNE_IP_ALLOWLIST` CIDRs are always exempt, and Lune fails open if CrowdSec restarts.

## Optional: Feed Lune Security Logs Back Into CrowdSec

To let CrowdSec escalate Lune's `security.ip_banned` events into CrowdSec decisions across your entire host/network:

1. Copy `lune-logs.yaml` into `/etc/crowdsec/parsers/s01-parse/`
2. Copy `lune-ban.yaml` into `/etc/crowdsec/scenarios/`
3. Point a CrowdSec acquisition source at Lune's container logs (with `LUNE_LOG_FORMAT=json`, the default in Lune's Docker image) with label `type: lune`.

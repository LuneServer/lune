<div align="center">
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LuneServer/lune-brand/main/svg/lune-lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/LuneServer/lune-brand/main/svg/lune-lockup-light.svg" />
    <img src="https://raw.githubusercontent.com/LuneServer/lune-brand/main/svg/lune-lockup-dark.svg" alt="Lune" width="216" />
  </picture>

  <h3>Your universe. Your media.</h3>

  <p>A fast, beautiful, self-hosted media server for your movies, TV shows and anime.<br />
  One container. Safe remote access. Hardware transcoding when it's needed. Nothing else to set up.</p>

  <p>
    <a href="https://github.com/LuneServer/lune/releases"><img src="https://img.shields.io/github/v/release/LuneServer/lune?include_prereleases&style=flat-square&color=141417&labelColor=09090B" alt="Release" height="20" /></a>
    <a href="https://github.com/LuneServer/lune/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LuneServer/lune/ci.yml?branch=main&style=flat-square&label=CI&labelColor=09090B" alt="CI" height="20" /></a>
    <a href="https://github.com/LuneServer/lune/pkgs/container/lune"><img src="https://img.shields.io/badge/ghcr.io-luneserver%2Flune-64D2FF?style=flat-square&logo=docker&logoColor=F5F5F7&labelColor=09090B" alt="GHCR Image" height="20" /></a>
    <a href="https://go.dev/"><img src="https://img.shields.io/badge/Go-1.26-00ADD8?style=flat-square&logo=go&logoColor=F5F5F7&labelColor=09090B" alt="Go 1.26" height="20" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-F5F5F7?style=flat-square&labelColor=09090B" alt="AGPL-3.0 License" height="20" /></a>
  </p>

  <p>
    <a href="#quick-start"><strong>Quick start</strong></a> ·
    <a href="#remote-access-with-airlock"><strong>Airlock</strong></a> ·
    <a href="#features"><strong>Features</strong></a> ·
    <a href="#apps"><strong>Apps</strong></a> ·
    <a href="#configuration"><strong>Configuration</strong></a> ·
    <a href="https://github.com/LuneServer/unraid-templates"><strong>Unraid</strong></a> ·
    <a href="https://github.com/LuneServer/lune/issues"><strong>Issues</strong></a>
  </p>
  <br />
</div>

<p align="center">
  <a href="docs/screenshots/home.webp"><img src="docs/screenshots/home.webp" alt="Lune web client: Home with a Continue Watching stage card for Orbital Drift and a Recently Added shelf" width="100%" /></a>
</p>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/library.webp"><img src="docs/screenshots/library.webp" alt="Lune web client: the Movies library, a poster grid with a preview panel showing the synopsis, rating and Resume button for the highlighted film" width="100%" /></a>
      <br />
      <sub><strong>Libraries</strong><br />A poster grid with a live preview, genre filters and Shuffle</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/detail.webp"><img src="docs/screenshots/detail.webp" alt="Lune web client: movie detail page with Resume, Watch Together and Watchlist buttons, and cast and crew below" width="100%" /></a>
      <br />
      <sub><strong>Detail pages</strong><br />Resume where you stopped, or watch together</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/player.webp"><img src="docs/screenshots/player.webp" alt="Lune web client: the player with the Settings menu open, showing Auto quality, Original and the quality ladder from 4K down to 360p" width="100%" /></a>
      <br />
      <sub><strong>Player</strong><br />Auto quality, a clear quality ladder, speed, subtitles and audio tracks</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/requests.webp"><img src="docs/screenshots/requests.webp" alt="Lune web client: Requests, a Discover grid of films, series and anime that aren't in the library yet, each with a Request button" width="100%" /></a>
      <br />
      <sub><strong>Requests</strong><br />Ask for what's next; approved requests go to Radarr and Sonarr</sub>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/console.webp"><img src="docs/screenshots/console.webp" alt="Lune admin console: Overview with four live streams, three Direct Play and one Transcode, each with its client, resolution and a stop button" width="100%" /></a>
      <br />
      <sub><strong>Console</strong><br />Health, live streams and what each one is doing</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/insights.webp"><img src="docs/screenshots/insights.webp" alt="Lune admin console: Insights with plays, watch time, a watch-time-per-day chart, a weekly heatmap, most-watched titles and most active users" width="100%" /></a>
      <br />
      <sub><strong>Insights</strong><br />Watch history, habits and the most-watched titles</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/console-playback.webp"><img src="docs/screenshots/console-playback.webp" alt="Lune admin console: Playback settings with the transcoding engine details, the server-wide Transcoding switch and the remote upload budget" width="100%" /></a>
      <br />
      <sub><strong>Playback settings</strong><br />The Transcoding switch, hardware status and remote limits</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="docs/screenshots/library-light.webp"><img src="docs/screenshots/library-light.webp" alt="Lune web client in the light theme: the Movies library with the preview panel" width="100%" /></a>
      <br />
      <sub><strong>Light theme</strong><br />Dark, Light or Auto. The player is always dark.</sub>
    </td>
  </tr>
</table>

> [!WARNING]
> **Lune is in early development.** It moves quickly and may be unstable between releases. If you're a developer who wants to help shape it, contributions and feedback are very welcome.

<br />

## Why Lune?

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>One container</h4>
      No separate database, cache or reverse proxy. Point Lune at your media folders and start watching.
    </td>
    <td width="33%" valign="top">
      <h4>It just plays</h4>
      Direct Play whenever it can. When it can't, Lune repackages the file or transcodes it, on your GPU if you have one. Away from home, Auto quality picks a stream your connection can hold.
    </td>
    <td width="33%" valign="top">
      <h4>Anime, done properly</h4>
      Anime series and films share one library, absolute episode numbers land in the right season, and Subbed or Dubbed is remembered for every show.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <h4>Made for a household</h4>
      Accounts for friends, profiles for the family, PINs and Kids profiles with age ratings enforced everywhere.
    </td>
    <td width="33%" valign="top">
      <h4>Better together</h4>
      Watch Together keeps everyone in sync. Built-in Requests let people ask for what they want to watch next.
    </td>
    <td width="33%" valign="top">
      <h4>Invisible to strangers</h4>
      <a href="#remote-access-with-airlock">Airlock</a> hides Lune from the internet until you approve a device. No VPN, no cloud account, and it works on TVs.
    </td>
  </tr>
</table>

<br />

## Quick start

### Docker Compose

```yaml
services:
  lune:
    image: ghcr.io/luneserver/lune:latest   # stable; see "Which image tag?"
    container_name: lune
    restart: unless-stopped
    ports:
      - "5863:5863"
    environment:
      PUID: 1000              # 99 on Unraid
      PGID: 1000              # 100 on Unraid
      LUNE_EDGE_MODE: local   # local | acme | proxy | tailscale
    volumes:
      - ./data:/data
      - /path/to/media:/media:ro
    devices:
      - /dev/dri:/dev/dri     # optional: Intel / AMD hardware transcoding
```

```bash
docker compose up -d
```

Then open **http://localhost:5863**, create your admin account and add your libraries.

> [!TIP]
> If you set Lune up from outside your network, or in `acme`, `proxy` or `tailscale` mode, it asks for a one-time **setup code** so nobody else can claim a fresh server. Find it with `docker compose logs lune | grep setup_code`, or choose your own with `LUNE_SETUP_TOKEN`.

**Hardware transcoding.** Pass `/dev/dri` through (as above) for Intel and AMD GPUs. Lune test-encodes with each backend at startup and uses only what your hardware can really do. **Console → Playback** shows what it found. Prefer to never transcode? Turn the **Transcoding** switch off there and the whole server sticks to Direct Play and Direct Stream.

A fuller example with HTTPS, CrowdSec and every optional setting is in [`deploy/docker-compose.yml`](deploy/docker-compose.yml).

**Ports.** `5863` is the local-network port. `80` and `443` are for built-in HTTPS, and `5865` is [Airlock](#remote-access-with-airlock), for a reverse proxy.

### Unraid

Install **Lune** from **Community Applications** ([template](https://github.com/LuneServer/unraid-templates)). Pass `/dev/dri` through as a device for Intel or AMD transcoding; Lune sorts out the GPU permissions itself.

### Which image tag?

| Tag | Channel | What you get |
|---|---|---|
| `latest` | Stable | The latest stable release. **Use this one** unless you have a reason not to. Pin `0.10` or `0.10.1` instead if you'd rather upgrade by hand. |
| `beta` | Beta | The next release a few days early, to help test it. When a stable release ships it moves there too, until the next beta, so you're never behind `latest`. |
| `edge` | Edge | Built from every push to `main`. For development; it can break or migrate your database at any time. |

Before upgrading to a release with database migrations, back up your `/data` folder: migrations can't be undone. Each [release](https://github.com/LuneServer/lune/releases) has upgrade notes. [RELEASING.md](RELEASING.md) explains how releases are made.

<br />

## Remote access with Airlock

Putting a media server on the internet usually means anyone can reach its login page and API, so every bug in it is exposed. Airlock changes that: **nothing on Lune is reachable from the internet until you approve a device.**

- **Strangers see nothing.** Every address returns a plain `404`, including the login page, the API and the web app. Scanners can't tell a Lune server is there.
- **Family get in once, then forget about it.** Send someone a link, or type one code on a TV and it's let in *and* signed in. Phones, browsers and TVs stay approved for as long as they're used.
- **No VPN, no cloud account.** Nothing to install on anyone's devices and no third-party service in the middle. Video plays on any player, including TVs that can't send custom headers.
- **You stay in control.** Every new device triggers a notification. Optionally require your approval for each one, and revoke any device instantly from the Console, which also stops anything it's playing.

**How it works.** Airlock is a small, separate gatekeeper that runs in the same container as Lune, under its own user account, and it's the only thing facing the internet. It checks each request for an approved device and passes only those through to Lune. Lune itself is never directly reachable from outside. It's deliberately tiny and uses only Go's standard library, so it's easy to read and audit.

**Turn it on.** Choose **Built-in HTTPS** (`acme`) or **Reverse proxy** (`proxy`) in **Console → Network** and Airlock is switched on for you.

- **Built-in HTTPS:** forward ports `80` and `443` to Lune. Airlock owns both, and Let's Encrypt certificates are handled automatically. With Cloudflare DNS-01 you can optionally use a wildcard certificate (`*.example.com`), so your exact address doesn't appear in public certificate logs.
- **Reverse proxy:** point your proxy at port `5865`, which is Airlock, not `5863`.

Either way, never forward `5863`: that's the local-network port, and it bypasses Airlock by design.

**Streaming from outside the house.** Away from your network, the player picks a quality your connection can hold, and you can set limits so a few remote viewers can't use up your upload. See [Playback](#playback).

> [!NOTE]
> Read the [threat model](docs/security/AIRLOCK_THREAT_MODEL.md) for exactly what it does and doesn't protect against; for example, an approved device that gets compromised can still reach Lune's login. App developers can find the integration details in the [client contract](docs/security/AIRLOCK_CLIENT_CONTRACT.md).

<br />

## Features

### Playback

Lune Direct Plays whenever it can, repackages the file on the fly when only the container is the problem (Direct Stream), and transcodes as a last resort, tone-mapping HDR and Dolby Vision as needed. The Console shows which of the three each stream is using, and Insights keeps the Direct Play, Direct Stream and Transcode split over time.

| Hardware | Backend | H.264 | HEVC 10-bit HDR | AV1 |
|---|---|:-:|:-:|:-:|
| Intel QuickSync | `qsv` · `vaapi` | ✓ | ✓ | ✓ |
| AMD Radeon | `vaapi` | ✓ | ✓ | ✓ |
| NVIDIA | `nvenc` | ✓ | ✓ | ✓ |
| Apple silicon | `videotoolbox` | ✓ | ✓ | |
| Any CPU | `software` | ✓ | | |

<sub>Lune test-encodes with each backend at startup and only uses what your GPU can actually do. AV1 needs a recent GPU.</sub>

- **Auto quality away from home.** On your own network you get the original. From outside it, the player measures your connection, starts at a quality it can hold, and steps down if playback keeps stalling. It doesn't step back up on its own, and you can always choose a quality yourself.
- **One quality ladder.** Original, then 4K · 40 Mbps, 1080p · 20 Mbps, 1080p · 10 Mbps, 720p · 4 Mbps, 480p · 1.5 Mbps and 360p · 0.7 Mbps. The web player and the Android TV app use the same ladder, and the server maps its own limits onto the same steps.
- **Remote limits for the owner.** Cap a user's remote bitrate in **Console → Users**, and set a total remote upload budget in **Console → Playback**. A full budget lowers quality; it never stops playback. Home-network playback is never limited.
- **A server-wide Transcoding switch.** Off, and Lune only uses Direct Play and Direct Stream (audio can still be converted). Quality choices, picture-subtitle burn-in and remote limits are unavailable, and files a device can't decode won't play there.
- **Skip intro, recap and credits** from MKV chapters, [TheIntroDB](https://theintrodb.org) and [IntroDB](https://introdb.app), with optional auto-skip.
- **Trickplay scrubbing previews** and chapter thumbnails, with black bars cropped out.
- **Continue Watching and Next Up**, with new episodes brought to the front and an Up Next card over the closing credits.
- **Multiple versions and editions** of a film (4K and HD, Director's Cut, IMAX) grouped under a single title.

### Subtitles and audio

- **Fast subtitles.** Embedded and external subtitles load in seconds, without scanning the whole 4K file first.
- **Every common format.** SRT, ASS/SSA (with positioned signs), WebVTT, plus PGS, VobSub and DVB burned in on the server.
- **Remembers your choices** of audio and subtitle track per series.
- **Subtitle styling** (size, colour, background, timing) that follows you to every device.
- **Upload missing subtitles** to any title from its detail page (admins).

### Anime

- Anime series and films can share one library.
- Maps absolute episode numbers to the right season, and understands ordinal seasons (`2nd Season`), OVAs and specials.
- **Subbed or Dubbed** is a per-user choice, separate from your normal subtitle settings.

### Libraries and metadata

- **Library watching.** Changes show up on their own, with a periodic scan as a fallback.
- **Multiple folders per library**, so one library can span several disks.
- **`.luneignore` files** and per-library ignore rules for anything you don't want indexed.
- **Rich metadata** from TMDB, local `.nfo` files and sidecar artwork.
- **Identify** any title by name, TMDB ID or IMDb ID.
- **Metadata and image editors** with per-field locks, so your fixes survive rescans.
- **Collections**, from TMDB or made by hand. They're off by default; turn them on in the Console.
- **Ratings** from IMDb with no setup, plus Rotten Tomatoes and Metacritic through an optional [MDBList](https://mdblist.com) key.
- **Search everything** with the <kbd>⌘</kbd> <kbd>K</kbd> command palette.
- **Quick pages.** Artwork is resized on the server to fit the card, and loading placeholders keep the layout steady, so pages don't jump around.

### People and sharing

- **Accounts and invites.** Expiring invite links, plus per-user access to each library.
- **Household profiles.** Up to 10 per account, with optional PINs, Kids profiles and age-rating limits (G to NC-17).
- **Watch Together.** Synced playback rooms with a lobby where everyone readies up, host controls and drift correction. Invite people by username, from the people you've watched with, from your favourites or as a saved group. Everyone needs an account on the same server.
- **Requests.** Browse what's popular on TMDB, request a film or show, and send approved requests to Radarr and Sonarr (including separate anime instances).
- **Insights.** Live Now playing, full watch history, a Direct Play, Direct Stream and Transcode breakdown, and pages per user and per title. Everyone also gets their own history page.
- **Notifications.** An in-app inbox, plus Discord, ntfy, Pushover, email and signed webhooks for requests, new media, scan errors and bans.
- **Bring your history.** Import or export watch state from Plex, Jellyfin, Emby or JSON.

### Security and operations

- **Four ways in:** LAN, built-in Let's Encrypt HTTPS (including Cloudflare DNS-01 and optional wildcard certificates), behind your own reverse proxy, or over Tailscale. Switching between LAN, proxy and Tailscale takes effect without a restart.
- **[Airlock](#remote-access-with-airlock)** in front of every internet-facing mode: unapproved visitors get a `404` everywhere, and approved devices can be revoked instantly.
- **Account security.** Two-factor authentication with recovery codes, session management and an audit log.
- **Edge protection.** Rate limiting with automatic bans, IP allow and block lists, and an admin-on-LAN-only mode.
- **[CrowdSec](deploy/crowdsec/README.md)** blocklists enforced directly at Lune's edge, no reverse proxy needed.
- **Backups and maintenance.** Automatic online database backups with restore from the Console, and scheduled housekeeping that pauses while someone is watching.
- **Automation.** Scoped API keys, plus targeted scans so Radarr, Sonarr and Bazarr can refresh a single title the moment it lands.
- **Open API.** Set `LUNE_ENABLE_API_DOCS=true` to serve the OpenAPI 3.1 description at `/openapi.json`, with interactive docs at `/docs`.

<br />

## Apps

| | Platform | Status |
|---|---|---|
| **Web** | Any modern browser, desktop or phone | Included with the server |
| **[Lune for Apple](https://github.com/LuneServer/lune-apple)** | Apple TV, iPhone and iPad (tvOS and iOS 26+) | Beta |
| **[Lune for Android TV](https://github.com/LuneServer/lune-android)** | Android TV and Google TV (Android 8.0+) | Beta |

All three talk to the same server and use the same terms, so what you learn in one carries over to the others. The Android TV app follows the same design as the web client and Apple TV, with the same quality ladder, Auto quality and Transcoding switch.

TVs and phones sign in by **pairing**. On your local network the device shows a code that you approve from a signed-in browser. Through [Airlock](#remote-access-with-airlock), you open a code on your phone instead, and typing it on the TV both lets the TV in and signs it in.

<br />

## Configuration

Almost everything (networking, transcoding, Radarr and Sonarr, notifications, backups, maintenance) is set up in the **Console** and takes effect immediately. A few environment variables are useful when the container starts:

| Variable | Default | Description |
|---|---|---|
| `LUNE_EDGE_MODE` | `local` | How you reach Lune: `local` (LAN on `:5863`), `acme` (built-in HTTPS on `:443`), `proxy` or `tailscale` |
| `LUNE_PUBLIC_URL` | | Your external URL (e.g. `https://lune.example.com`), used for invite links and secure cookies |
| `LUNE_DOMAIN` | | Your domain, for built-in HTTPS (`acme` mode) |
| `LUNE_ACME_EMAIL` | | Contact email for Let's Encrypt |
| `LUNE_HW_ACCEL` | `auto` | Force a transcoding backend: `vaapi`, `qsv`, `nvenc`, `videotoolbox` or `software` |
| `LUNE_VAAPI_DEVICE` | auto | Choose a GPU render node (e.g. `/dev/dri/renderD129`) on multi-GPU systems |
| `LUNE_TRUSTED_PROXIES` | | IPs or CIDRs allowed to set `X-Forwarded-For` in `proxy` mode. Lune can only treat a viewer as remote, for quality limits, when it can see their real address. |
| `LUNE_ADMIN_LAN_ONLY` | `false` | Only allow admin actions from your local network or Tailscale |
| `LUNE_AIRLOCK_ENABLED` | `false` | Put [Airlock](#remote-access-with-airlock) in front of `acme` or `proxy` mode (the Console turns this on for you) |
| `LUNE_AIRLOCK_REQUIRE_APPROVAL` | `false` | Require an admin to approve every new device |
| `LUNE_ACME_WILDCARD` | `false` | Request a wildcard certificate for the parent domain (needs Cloudflare DNS-01) |
| `PUID` · `PGID` · `UMASK` | `1000` · `1000` · `002` | File ownership inside `/data` (use `99` · `100` on Unraid) |

The server-wide **Transcoding** switch, the remote upload budget and per-user remote caps are Console settings (**Playback** and **Users**), not environment variables.

<details>
<summary><strong>Every environment variable</strong></summary>
<br />

The full list (TLS, DNS-01, TMDB, MDBList, Radarr and Sonarr overrides, CrowdSec, IP lists, scan interval and logging) is in [`docs/architecture/server.md`](docs/architecture/server.md#4-runtime-configuration-internalconfig).

</details>

<br />

## Development

You'll need **Go 1.26+**, **Node.js 22+** and `ffmpeg` / `ffprobe`.

```bash
# Server on http://localhost:5863
go run ./cmd/lune

# Web client dev server on http://localhost:5173 (proxies /api and /stream to :5863)
npm --prefix web install && npm --prefix web run dev

# Or serve a production web build from Go
npm --prefix web run build && LUNE_WEB_DIR=./web/dist go run ./cmd/lune

# Checks run by CI
gofmt -l $(git ls-files '*.go') && go vet ./... && go test -race -count=1 ./...
npm --prefix web run build
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request, and start with [`AGENTS.md`](AGENTS.md) for the repository layout and core rules. Deeper references are in [`docs/architecture/server.md`](docs/architecture/server.md) and [`docs/architecture/web.md`](docs/architecture/web.md).

<br />

## License

Lune is licensed under the [GNU Affero General Public License v3.0](LICENSE). Third-party notices are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md).

<br />

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="web/public/lune-mark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="web/public/lune-mark-light.svg" />
    <img src="web/public/lune-mark-light.svg" alt="" width="28" />
  </picture>
</p>

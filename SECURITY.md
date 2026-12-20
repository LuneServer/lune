# Security policy

Thanks for helping keep Lune and the people who run it safe.

## Reporting a vulnerability

Please report security problems **privately**, through GitHub: go to the [Security tab](https://github.com/LuneServer/lune/security) of this repository and choose **Report a vulnerability**. Never open a public issue, discussion or pull request for a security problem.

It helps to include:

- what's affected, and the Lune version or image tag,
- how to reproduce it, or a proof of concept,
- what an attacker could do with it.

Leave out real tokens, passwords and addresses from your own server.

## Supported versions

Security fixes go into the **latest stable minor release** (for example, every `0.11.x` once `0.11.0` is out). Fixes ship as a new patch release on the stable channel, and on `beta` and `edge` too.

Older minor releases, betas and `edge` builds aren't supported separately. Please upgrade to the latest stable release.

## Scope

- The Lune server (this repository), including Airlock, the gatekeeper in front of internet-facing servers.
- The web client and admin console bundled with the server.
- The official apps: [Lune for Apple](https://github.com/LuneServer/lune-apple) and [Lune for Android TV](https://github.com/LuneServer/lune-android). You can report app problems here or in the app's own repository.
- The official container image, `ghcr.io/luneserver/lune`.

Problems in third-party software Lune uses (FFmpeg, Go, the base image) are best reported upstream, but tell us too if Lune makes them exploitable. Read the [Airlock threat model](docs/security/AIRLOCK_THREAT_MODEL.md) for what Airlock does and doesn't protect against.

## What happens next

Lune is maintained by one person, so this is best effort:

- You'll get an acknowledgement **within 7 days**.
- We'll work out a fix with you and agree when to publish details. Fixed vulnerabilities are announced in a GitHub security advisory and in the release notes.
- If you'd like credit, you'll be named in the advisory.

Please give us a reasonable chance to fix a problem before you share it publicly.

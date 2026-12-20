# Releasing Lune

Merging to `main` doesn't release anything to users. Releases are deliberate: you cut a beta when a batch of changes is ready, and you promote it to stable by merging the release PR.

## Channels

| Channel | Image tags | Git tag | Who it's for |
|---|---|---|---|
| **Stable** | `latest`, `X.Y`, `X.Y.Z` | `vX.Y.Z` | Everyone. This is what the README examples use. |
| **Beta** | `beta`, `X.Y.Z-beta.N` | `vX.Y.Z-beta.N` | People who want new features a few days early and don't mind reporting problems. Marked as a prerelease on GitHub, and never tagged `latest`. |
| **Edge** | `edge`, `sha-<commit>` | none | You, on your own server. Built from every push to `main`. |

When a stable release ships, `beta` moves to it too, so people on the beta channel aren't left on an older build than stable. The exception is when a beta of a newer version is already out: then `beta` stays on that beta. Moving tags never go backwards: a hotfix for an older line, or a republish of an older release, leaves `latest`, `X.Y` and `beta` alone unless it really is the newest of each.

## How it fits together

- **[release-please](https://github.com/googleapis/release-please)** (`.github/workflows/release-please.yml`) runs on every push to `main`. It keeps one pull request open, titled like `chore(main): release 0.11.0`, with the next version and the new `CHANGELOG.md` entry, worked out from the conventional commit titles since the last release. `feat` bumps the minor version, `fix` and `perf` bump the patch version, and a breaking change (`!` in the title, like `feat(api)!:`) bumps the minor version while Lune is below 1.0.
- **Merging the release PR is the stable release.** release-please creates the `vX.Y.Z` tag and a **draft** GitHub Release (nobody is notified yet), then calls `.github/workflows/release.yml`. That vets, tests and builds again, builds the multi-arch image with a provenance attestation, pushes the stable image tags, and only then publishes the release, with the upgrade notes and the image digest added. If validation or the image build fails, the release stays a draft and no image tag moves. If attestation or publishing the release fails after the image was pushed, the image tags have already moved but the release is still a draft: run `republish` (below) to finish it.
- **Betas** come from the same `release.yml`, started by hand. After the image is built, it creates the `vX.Y.Z-beta.N` tag and a GitHub prerelease itself. release-please ignores beta tags: it only tracks the version in `.release-please-manifest.json`.
- **One release at a time.** `release.yml` runs are queued, never in parallel, so two betas can't take the same number and the moving tags are always decided against the latest state. GitHub keeps only one run waiting in the queue, so if you start a third while two are queued, the waiting one is cancelled: start it again afterwards, or use `republish` if it was a stable release.
- **The version lives in the git tag.** The release build passes it to the binary with `-ldflags` (`internal/version.Version`, without the leading `v`). `.release-please-manifest.json` records the last stable version for release-please. There's no version file to edit by hand.

Pull requests are squash-merged: the title becomes the commit on `main` and the body is dropped. So **pull request titles must be conventional commits** (`feat(web): …`, `fix(stream): …`), because that's all release-please reads, and **a breaking change must have `!` in the title** (`feat(api)!: …`). A `BREAKING CHANGE:` footer in the pull request body never reaches `main`. Upgrade notes still come from the pull request body (see below), because `scripts/release-notes.sh` reads it from GitHub rather than from the commit.

## Cadence

1. **Merge freely to `main`.** Every push builds `edge`. Run `edge` on your own server.
2. **Cut a beta when a batch is ready.** Go to **Actions → Release → Run workflow**, choose `main`, leave mode on `beta` and the version empty. It reads the version from the open release PR (say `0.11.0`) and cuts the next beta, `v0.11.0-beta.1`, then `beta.2` the next time. To pick the name yourself, type it in (it must be newer than the latest stable release).
3. **Let it run for a few days.** If something's wrong, fix it on `main` and cut another beta.
4. **Promote to stable by merging the release PR.** Read through its changelog first. Don't edit the release PR's description: release-please rewrites it on every push, and anything a server owner needs belongs in the upgrade notes of the pull request that made the change. The image, tags and published release follow on their own once the build finishes.

Always merge the release PR from the same commit you beta-tested, or close to it. If a lot has landed on `main` since the last beta, cut another one first.

## Release notes

Each GitHub Release has:

- **The changelog** from release-please (stable) or GitHub's generated list of pull requests since the last stable release (beta), with breaking changes called out.
- **Upgrade notes**, put together by `scripts/release-notes.sh` from:
  - breaking changes, from commit titles with `!`,
  - database migrations added in `internal/store/migrations/`,
  - the "Breaking changes / migrations / upgrade notes" section of each merged pull request (see `.github/PULL_REQUEST_TEMPLATE.md`).

  So write upgrade notes in the pull request, for the person running the server, when you merge it.
- **The container image** reference with its digest.

If a run fails after the tag exists (a stable release left as a draft, or a flaky build), run **Actions → Release → Run workflow** from `main` with mode `republish` and the tag (e.g. `v0.11.0`). It rebuilds **that tag's commit**, so it's for failures outside the code: a flaky runner, a registry outage, a fix to the workflow or to `scripts/release-notes.sh` (it always uses those from `main`). It rewrites the generated part of the notes and publishes the release if it was still a draft, without creating a new tag or release. A bug in Lune itself needs a new patch release instead.

### Abandoning a failed release

If a stable release can't be published because of a bug in Lune (it stays a draft and never gets an image), replace it with a patch release:

1. **Delete the draft release** (on the Releases page, open the draft and choose **Delete**), so nobody publishes it by mistake.
2. **Keep its tag.** release-please uses the `v0.11.0` tag to know where the next release starts. Deleting it would make release-please lose track of what's been released.
3. **Fix it on `main`** with a `fix:` pull request, and merge the release PR it produces (`0.11.1`).

Nothing is lost: the release workflow skips stable tags without a published release when it works out the notes, so `0.11.1`'s upgrade notes cover everything since the last *published* release, including `0.11.0`'s migrations and pull request notes. Its release notes also include `0.11.0`'s changelog under "Also includes 0.11.0". `0.11.0` never gets an image, so nobody can install it.

## Hotfixes

**When `main` is safe to ship**, fix it on `main` as usual with a `fix:` pull request. The release PR now proposes a patch version (say `0.11.1`). Merge it. A beta is optional for small fixes.

**When `main` has unreleased risky work** you don't want to ship yet, fix it on a release branch:

1. Create the branch from the tag you're fixing: `git switch -c release/0.11 v0.11.0 && git push -u origin release/0.11`.
2. Land the fix on `main` first, then cherry-pick it onto `release/0.11` (through a pull request, so CI runs). Only cherry-pick `fix:` and `perf:` commits, so the release stays a patch.
3. release-please opens a release PR against `release/0.11`, proposing `0.11.1`. Merge it. The tag, release and image follow as usual. `0.11.1` and `0.11` move. `latest` only moves if `0.11.1` is the newest stable release, and an older line never becomes GitHub's "Latest" release. `beta` only moves if there's no newer beta.
4. Keep the branch for later `0.11.x` fixes, or delete it once `0.12.0` is out.

The `0.11.1` entry lands in the branch's `CHANGELOG.md` and on the GitHub Release, not in `main`'s `CHANGELOG.md`. That's expected.

If release-please ever proposes the wrong version, push a commit straight to that branch with a `Release-As: 0.11.1` line in its body (`git commit --allow-empty -m "chore: release 0.11.1" -m "Release-As: 0.11.1"`). It has to be a direct push: a squash merge drops the body.

## Database migrations

- **Forward-only.** Add a new numbered file in `internal/store/migrations/`, and never edit or delete one that's been released. There are no down migrations.
- **Old servers can't read a migrated database.** Going back to an older version means restoring a backup from before the upgrade. Upgrade notes say so whenever a release adds a migration.
- **Back up before migrating.** Tell users to back up `/data`, or check they have a recent backup from the Console, before upgrading to any release with a migration. Do the same on your own server before running a new `edge`.
- Keep migrations quick and safe to run on a large library at start-up.

## App compatibility

The Apple and Android apps update on their own schedule, and not everyone updates straight away. A new server must keep working with the previous Apple and Android app releases.

- Only add to the API: new endpoints, new optional fields, new enum values that older apps can safely ignore.
- Don't rename or remove fields or endpoints, or change what they mean, until the apps that use them have been out for at least one release.
- If a change really can't be compatible, call it out as a breaking change in the pull request title (`feat!:`) and in its upgrade notes, and ship the app updates first.
- Land server API changes on `main` before building app changes against them.

## One-time setup

- **`RELEASE_PLEASE_TOKEN` secret** (done). Pull requests opened with the built-in `GITHUB_TOKEN` don't trigger other workflows, so without this the release PR never gets its required CI checks. Create a fine-grained personal access token (or a GitHub App token) for `LuneServer/lune` only, with **Contents: read and write**, **Pull requests: read and write** and **Issues: read and write** (release-please labels its pull requests `autorelease: pending` and `autorelease: tagged` through the Issues API, and beta numbering relies on that label), and save it as the `RELEASE_PLEASE_TOKEN` Actions secret. Until it's set, release-please falls back to `GITHUB_TOKEN`; close and reopen the release PR to make CI run.
- **Squash merging only** (done). The repository allows only squash merges, with the pull request title as the commit title and an empty body, so each pull request is one conventional commit on `main`. Keep it that way: merge commits would bring every work-in-progress commit into the changelog.

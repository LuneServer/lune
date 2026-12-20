#!/usr/bin/env bash
# Resolves and checks the tag for a run of .github/workflows/release.yml, and
# decides which moving image tags (:latest, :X.Y, :beta) it may update.
#
# Run from a full clone (all tags fetched) with HEAD at the commit to release.
# Inputs come from the environment:
#   RELEASE_TAG    stable tag release-please just created (workflow_call), or empty
#   MODE           beta | republish (workflow_dispatch)
#   VERSION_INPUT  beta: optional vX.Y.Z-beta.N; republish: the existing tag
#   REF_NAME       branch the workflow runs on
#   GH_TOKEN       for gh (open release PR lookup, published release lookup)
#
# Writes key=value lines to $GITHUB_OUTPUT (stdout when unset) and a table to
# $GITHUB_STEP_SUMMARY when set.
set -euo pipefail

# SemVer without leading zeros.
num='(0|[1-9][0-9]*)'
core_re="${num}\.${num}\.${num}"
stable_re="^v${core_re}$"
beta_re="^v(${core_re})-beta\.([1-9][0-9]*)$"

fail() {
  echo "::error::$*"
  exit 1
}
tag_exists() { git rev-parse -q --verify "refs/tags/$1" >/dev/null; }
# Stable tags (optionally only those starting with $1), highest last.
stable_tags() { git tag -l "${1:-v}*" | { grep -E "$stable_re" || true; } | sort -V; }
# Beta tags, highest last. sort -V orders X.Y.Z-beta.N correctly among betas.
beta_tags() { git tag -l 'v*-beta.*' | { grep -E "$beta_re" || true; } | sort -V; }
# "v0.11.0-beta.2" -> "0.11.0"
core_of() { local t="${1#v}"; echo "${t%%-*}"; }
# True if version $1 is strictly greater than $2. Only compare like with like
# (two cores, or two betas): sort -V puts X.Y.Z before X.Y.Z-beta.N.
newer_than() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" == "$1" ]]; }

RELEASE_TAG="${RELEASE_TAG:-}"
MODE="${MODE:-}"
VERSION_INPUT="${VERSION_INPUT:-}"
REF_NAME="${REF_NAME:-}"

if [[ -n "$RELEASE_TAG" ]]; then
  # Stable: release-please has created the tag and a draft GitHub Release.
  tag="$RELEASE_TAG"
  [[ "$tag" =~ $stable_re ]] || fail "release-please created '$tag', which isn't a stable vX.Y.Z tag."
  tag_exists "$tag" || fail "Tag '$tag' doesn't exist."
  create_release=false

elif [[ "$MODE" == "republish" ]]; then
  if [[ "$REF_NAME" != "main" && "$REF_NAME" != release/* ]]; then
    fail "Republish runs from 'main' or a 'release/*' branch (got '$REF_NAME')."
  fi
  tag="$VERSION_INPUT"
  [[ -n "$tag" ]] || fail "republish needs the existing tag in 'version' (e.g. v0.11.0)."
  [[ "$tag" =~ $stable_re || "$tag" =~ $beta_re ]] || fail "'$tag' isn't a vX.Y.Z or vX.Y.Z-beta.N tag."
  tag_exists "$tag" || fail "Tag '$tag' doesn't exist."
  # Whether it has a GitHub Release is checked in the publish job: drafts are
  # only visible to a token with contents: write.
  create_release=false

elif [[ "$MODE" == "beta" ]]; then
  if [[ "$REF_NAME" != "main" && "$REF_NAME" != release/* ]]; then
    fail "Betas are cut from 'main' or a 'release/*' branch (got '$REF_NAME')."
  fi

  tag="$VERSION_INPUT"
  if [[ -z "$tag" ]]; then
    title="$(gh pr list --base "$REF_NAME" --state open --label 'autorelease: pending' --json title --jq '.[0].title // ""')"
    base="$(grep -oE '[0-9]+\.[0-9]+\.[0-9]+$' <<<"$title" || true)"
    [[ -n "$base" ]] || fail "No open release PR on '$REF_NAME' to take the version from. Pass a version such as v0.11.0-beta.1."
    last="$(git tag -l "v${base}-beta.*" | sed -nE 's/^v[0-9.]+-beta\.([0-9]+)$/\1/p' | sort -n | tail -n1)"
    tag="v${base}-beta.$((10#${last:-0} + 1))"
    echo "The open release PR proposes ${base}; cutting ${tag}."
  fi

  [[ "$tag" =~ $beta_re ]] || fail "Betas must look like vX.Y.Z-beta.N, without leading zeros (got '$tag')."
  tag_exists "$tag" && fail "Tag '$tag' already exists."

  stable="$(stable_tags | tail -n1)"
  if [[ -n "$stable" ]] && ! newer_than "$(core_of "$tag")" "$(core_of "$stable")"; then
    fail "'$tag' must be a beta of a version newer than the latest stable release (${stable})."
  fi

  if prev="$(git describe --tags --abbrev=0 HEAD 2>/dev/null)"; then
    count="$(git rev-list "${prev}..HEAD" --count)"
    [[ "$count" -gt 0 ]] || fail "No new commits since '${prev}'."
    echo "Found ${count} new commit(s) since ${prev}."
  fi
  create_release=true

else
  fail "Unknown mode '${MODE}'."
fi

version="${tag#v}"
core="$(core_of "$tag")"
IFS=. read -r major minor _ <<<"$core"
minor_version="${major}.${minor}"

# build_tag: what the unprivileged build job checks out. An existing tag (stable,
# republish) is built from the tag itself; a new beta from the workflow's own
# commit (empty build_tag), which is HEAD here.
if tag_exists "$tag"; then
  sha="$(git rev-parse "${tag}^{commit}")"
  build_tag="$tag"
else
  sha="$(git rev-parse HEAD)"
  build_tag=""
fi

# Which moving tags this release may update, so that a hotfix for an older line,
# a republish of an older patch, or an older beta never moves them backwards.
#   is_latest:       :latest and GitHub's "Latest" release (stable only)
#   is_latest_minor: :X.Y (stable only)
#   move_beta:       :beta
stable="$(stable_tags | tail -n1)"
beta="$(beta_tags | tail -n1)"
is_latest=false
is_latest_minor=false
move_beta=false
if [[ "$tag" =~ $stable_re ]]; then
  channel=stable
  [[ -z "$stable" || "$tag" == "$stable" ]] && is_latest=true
  latest_in_minor="$(stable_tags "v${minor_version}." | tail -n1)"
  [[ -z "$latest_in_minor" || "$tag" == "$latest_in_minor" ]] && is_latest_minor=true
  # Stable moves :beta too, so beta users are never behind stable, unless a beta
  # of a newer version is out.
  if [[ "$is_latest" == "true" ]]; then
    move_beta=true
    if [[ -n "$beta" ]] && newer_than "$(core_of "$beta")" "$core"; then
      move_beta=false
    fi
  fi
else
  channel=beta
  move_beta=true
  if [[ -n "$stable" ]] && ! newer_than "$core" "$(core_of "$stable")"; then
    move_beta=false
  fi
  if [[ -n "$beta" ]] && newer_than "${beta#v}" "$version"; then
    move_beta=false
  fi
fi

# Previous *published* stable release before this commit: the base for release
# notes. A stable tag whose release was never published (an abandoned draft, see
# RELEASING.md) is skipped, so its migrations and upgrade notes carry forward;
# it's listed in skipped_releases so its changelog can be included too. This
# job's token can't see drafts, so "no release visible" means "not published".
prev_stable=""
skipped_releases=""
while IFS= read -r t; do
  [[ "$t" =~ $stable_re ]] || continue
  if [[ "$(gh release view "$t" --json isDraft --jq .isDraft 2>/dev/null || true)" == "false" ]]; then
    prev_stable="$t"
    break
  fi
  echo "Skipping ${t} as the notes base: it has no published GitHub Release."
  skipped_releases="${skipped_releases:+${skipped_releases} }${t}"
done < <(git tag -l 'v*' --merged "${sha}^" --sort=-v:refname 2>/dev/null || true)

{
  echo "tag=${tag}"
  echo "version=${version}"
  echo "minor_version=${minor_version}"
  echo "channel=${channel}"
  echo "sha=${sha}"
  echo "build_tag=${build_tag}"
  echo "create_release=${create_release}"
  echo "is_latest=${is_latest}"
  echo "is_latest_minor=${is_latest_minor}"
  echo "move_beta=${move_beta}"
  echo "prev_stable=${prev_stable}"
  echo "skipped_releases=${skipped_releases}"
  echo "build_date=$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
} >>"${GITHUB_OUTPUT:-/dev/stdout}"

if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "### Release ${tag}"
    echo
    echo "| | |"
    echo "|---|---|"
    echo "| Channel | ${channel} |"
    echo "| Commit | \`${sha}\` |"
    echo "| Creates tag and release | ${create_release} |"
    echo "| Moves :latest | ${is_latest} |"
    echo "| Moves :${minor_version} | ${is_latest_minor} |"
    echo "| Moves :beta | ${move_beta} |"
    echo "| Notes since | ${prev_stable:-the first commit} |"
    echo "| Unpublished releases included | ${skipped_releases:-none} |"
  } >>"$GITHUB_STEP_SUMMARY"
fi

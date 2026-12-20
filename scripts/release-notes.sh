#!/usr/bin/env bash
# Prints the "Upgrade notes" section for a release, as Markdown, on stdout.
#
#   scripts/release-notes.sh <previous-tag> <target-ref>
#
# It collects, for every commit in <previous-tag>..<target-ref>:
#   - breaking changes, from "type!:" / "type(scope)!:" commit subjects (pull
#     requests are squash-merged with an empty body, so only the title counts),
#   - database migrations added under internal/store/migrations/,
#   - the "upgrade notes" section of each merged pull request's description
#     (see .github/PULL_REQUEST_TEMPLATE.md), read from GitHub with the gh CLI,
#     not from commit bodies.
#
# Needs git history back to <previous-tag> and, for pull request notes, gh with
# GH_TOKEN set. If gh is missing or a lookup fails, that pull request is skipped
# with a warning on stderr.
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <previous-tag> <target-ref>" >&2
  exit 2
fi

prev="$1"
target="$2"
range="${prev}..${target}"

breaking_re='^[a-z]+(\([^)]*\))?!:'
breaking=()
while IFS= read -r sha; do
  subject="$(git log -1 --format=%s "$sha")"
  if [[ "$subject" =~ $breaking_re ]]; then
    breaking+=("$subject")
  fi
done < <(git rev-list --no-merges "$range")

migrations=()
while IFS= read -r file; do
  [[ -n "$file" ]] && migrations+=("$(basename "$file")")
done < <(git diff --name-only --diff-filter=A "$prev" "$target" -- internal/store/migrations/ | sort)

# Pull request numbers from first-parent commits on the release branch:
# "Merge pull request #123 from ..." and squash-merged "title (#123)".
prs=()
while IFS= read -r subject; do
  num="$(grep -oE '#[0-9]+' <<<"$subject" | tail -n1 | tr -d '#' || true)"
  [[ -n "$num" ]] && prs+=("$num")
done < <(git log --first-parent --format=%s "$range")

# Extracts the upgrade notes section from a PR body on stdin: everything after a
# heading containing "upgrade notes", up to the next heading of the same or a
# higher level, with HTML comments removed. Prints nothing when the section is
# missing, empty, or just says "none".
extract_notes() {
  perl -0777 -ne '
    s/\r//g;
    s/<!--.*?-->//gs;
    if (/^(#{1,6})[^\n]*upgrade notes[^\n]*\n(.*)\z/msi) {
      my ($level, $text) = (length($1), $2);
      # Stop at the next heading of the same or a higher level only.
      $text =~ s/^#{1,$level} .*\z//ms;
      $text =~ s/^\s+|\s+$//g;
      print $text unless $text =~ /^(?:[-*]\s*)?(?:none|n\/a|no|nothing|-)\.?$/i;
    }
  '
}

pr_notes=""
if [[ ${#prs[@]} -gt 0 ]] && command -v gh >/dev/null 2>&1; then
  for num in $(printf '%s\n' "${prs[@]}" | sort -un); do
    if ! json="$(gh pr view "$num" --json title,body,url 2>/dev/null)"; then
      echo "warning: could not read pull request #${num}; skipping its upgrade notes" >&2
      continue
    fi
    notes="$(jq -r '.body // ""' <<<"$json" | extract_notes)"
    if [[ -n "$notes" ]]; then
      title="$(jq -r '.title' <<<"$json")"
      url="$(jq -r '.url' <<<"$json")"
      pr_notes+=$'\n'"### ${title} ([#${num}](${url}))"$'\n\n'"${notes}"$'\n'
    fi
  done
fi

echo "## Upgrade notes"
echo

if [[ ${#breaking[@]} -eq 0 && ${#migrations[@]} -eq 0 && -z "$pr_notes" ]]; then
  echo "Nothing special this time: pull the new image and restart Lune."
  exit 0
fi

if [[ ${#breaking[@]} -gt 0 ]]; then
  echo "**Breaking changes.** Read these before you upgrade:"
  echo
  for subject in "${breaking[@]}"; do
    echo "- ${subject}"
  done
  echo
fi

if [[ ${#migrations[@]} -gt 0 ]]; then
  # shellcheck disable=SC2016 # literal backticks for Markdown code spans
  list="$(printf '`%s`, ' "${migrations[@]}")"
  echo "**Database migrations.** This release adds ${list%, }. Lune runs them when it starts, and they can't be undone, so back up your \`/data\` folder (or check you have a recent backup in the Console) before you upgrade. To go back to an older version afterwards, restore that backup."
  echo
fi

if [[ -n "$pr_notes" ]]; then
  printf '%s' "$pr_notes"
fi

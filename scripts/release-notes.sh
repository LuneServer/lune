#!/usr/bin/env bash
# Prints the "Upgrade notes" section for a release, as Markdown, on stdout.
#
#   scripts/release-notes.sh <previous-tag> <target-ref>
#
# Pass an empty <previous-tag> for a first release: everything up to and
# including <target-ref> is then included.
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
if [[ -n "$prev" ]]; then
  range=("${prev}..${target}")
  diff_base="$prev"
else
  range=("$target")
  diff_base="$(git hash-object -t tree /dev/null)" # the empty tree
fi

breaking_re='^[a-z]+(\([^)]*\))?!:'
breaking=()
while IFS= read -r sha; do
  subject="$(git log -1 --format=%s "$sha")"
  if [[ "$subject" =~ $breaking_re ]]; then
    breaking+=("$subject")
  fi
done < <(git rev-list --no-merges "${range[@]}")

migrations=()
while IFS= read -r file; do
  [[ -n "$file" ]] && migrations+=("$(basename "$file")")
done < <(git diff --name-only --diff-filter=A "$diff_base" "$target" -- internal/store/migrations/ | sort)

# Pull request numbers from first-parent commits on the release branch: only a
# squash merge's trailing "(#123)" or an older "Merge pull request #123 from",
# never other "#123" references in a subject. The release PR itself is skipped:
# its description is the changelog, not upgrade notes.
merge_re='^Merge pull request #([0-9]+) '
squash_re='\(#([0-9]+)\)$'
release_pr_re='^chore(\([^)]*\))?: release '
prs=()
while IFS= read -r subject; do
  [[ "$subject" =~ $release_pr_re ]] && continue
  if [[ "$subject" =~ $merge_re || "$subject" =~ $squash_re ]]; then
    prs+=("${BASH_REMATCH[1]}")
  fi
done < <(git log --first-parent --format=%s "${range[@]}")

# Extracts the upgrade notes section from a PR body on stdin: everything after a
# heading containing "upgrade notes", up to the next heading of the same or a
# higher level, with HTML comments removed. Fenced code blocks are copied as
# they are: a "# comment" inside one isn't a heading. Prints nothing when the
# section is missing, empty, or just says "none".
extract_notes() {
  perl -ne '
    BEGIN { ($fence, $comment, $in, $level, @out) = ("", 0, 0, 0); }
    s/\r?\n\z//;
    my $line = $_;
    if ($fence ne "") {
      # Inside a fenced code block: copy until the closing fence.
      # Closed by a line of the same character, at least as long.
      my ($c, $n) = (substr($fence, 0, 1), length($fence));
      $fence = "" if $line =~ /^ {0,3}\Q$c\E{$n,}\s*$/;
      push @out, $line if $in;
      next;
    }
    if ($comment) {
      next unless $line =~ s/^.*?-->//;
      $comment = 0;
    }
    $line =~ s/<!--.*?-->//g;
    if ($line =~ s/<!--.*//) { $comment = 1; }
    # A backtick fence has no backticks after it (so a line starting with an
    # inline ```code``` span is not a fence); a tilde fence can have anything.
    if ($line =~ /^ {0,3}(`{3,})[^`]*$/ || $line =~ /^ {0,3}(~{3,})/) {
      $fence = $1;
      push @out, $line if $in;
      next;
    }
    if ($line =~ /^(#{1,6})\s/) {
      my $l = length($1);
      if ($in) {
        last if $l <= $level;
      } elsif ($line =~ /upgrade notes/i) {
        ($in, $level) = (1, $l);
        next;
      }
    }
    push @out, $line if $in;
    END {
      # Close a fence the author left open, so it cannot swallow the rest of the release notes.
      push @out, $fence if $in && $fence ne "";
      my $text = join("\n", @out);
      $text =~ s/^\s+|\s+$//g;
      print $text unless $text eq "" || $text =~ /^(?:[-*]\s*)?(?:none|n\/a|no|nothing|-)\.?$/i;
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

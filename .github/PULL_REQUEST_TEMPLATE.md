<!--
Title: use a conventional commit, e.g. "feat(web): add a sort menu to libraries" or "fix(stream): keep subtitles after a seek".
PRs are squash-merged: the title becomes the commit on main and the changelog line, and this body is dropped.
Mark a breaking change with "!" in the title, e.g. "feat(api)!: drop the v0 playback endpoint".
A "BREAKING CHANGE:" footer here doesn't reach main; only the "!" in the title counts.
-->

## What it does

<!-- What changes for people using Lune, and why. Link the issue if there is one ("Closes #123"). -->

## How it was tested

<!-- Tests added or updated, and what you checked by hand (browsers, apps, edge modes). -->

## Breaking changes / migrations / upgrade notes

<!--
Copied into the release notes by scripts/release-notes.sh. Write for the person running the server, or write "None".
- Database migrations (and anything slow about them on a big library)
- New, renamed or removed settings or LUNE_* environment variables
- Anything that stops older Apple, Android or web clients working
- Anything people need to do before or after upgrading
-->

None.

## Checklist

- [ ] The title is a conventional commit (`feat:`, `fix:`, `perf:`, `docs:`, …), with `!` if it breaks something (`feat(api)!: …`)
- [ ] Tests are added or updated, and CI is green
- [ ] It still works with the previous Apple and Android app releases
- [ ] `web/src/lib/api.ts` is updated if API routes or DTOs changed
- [ ] Docs are updated if behaviour, settings or environment variables changed

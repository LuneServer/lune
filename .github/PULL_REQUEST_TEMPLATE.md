<!--
Title: use a conventional commit, e.g. "feat(web): add a sort menu to libraries" or "fix(stream): keep subtitles after a seek".
It becomes the squash commit and the changelog line. Add "!" for a breaking change ("feat!: ...").
-->

## What it does

<!-- What changes for people using Lune, and why. Link the issue if there is one ("Closes #123"). -->

## How it was tested

<!-- Tests added or updated, and what you checked by hand (browsers, apps, edge modes). -->

## Breaking changes / migrations / upgrade notes

<!--
Copied into the release notes. Write for the person running the server, or write "None".
- Database migrations (and anything slow about them on a big library)
- New, renamed or removed settings or LUNE_* environment variables
- Anything that stops older Apple, Android or web clients working
- Anything people need to do before or after upgrading
-->

None.

## Checklist

- [ ] The title is a conventional commit (`feat:`, `fix:`, `perf:`, `docs:`, …), with `!` if it breaks something
- [ ] Tests are added or updated, and CI is green
- [ ] It still works with the previous Apple and Android app releases
- [ ] `web/src/lib/api.ts` is updated if API routes or DTOs changed
- [ ] Docs are updated if behaviour, settings or environment variables changed

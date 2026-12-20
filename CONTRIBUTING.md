# Contributing to Lune

Thanks for wanting to help. Bug reports, ideas and pull requests are all welcome.

## Licence

Lune is licensed under the [GNU Affero General Public License v3.0](LICENSE). By contributing, you agree that your contribution is licensed under the same licence (inbound = outbound). There's no separate agreement to sign.

## Before you start

- **Bugs:** open an issue with the [bug report form](https://github.com/LuneServer/lune/issues/new/choose).
- **Small fixes:** go ahead and open a pull request.
- **Large features or big changes:** open an issue first, so we can agree on the approach before you spend time on it.
- **Security problems:** don't open an issue. Follow [SECURITY.md](SECURITY.md).

## Local setup

You'll need **Go 1.26+**, **Node.js 22+** and `ffmpeg` / `ffprobe`.

```bash
go run ./cmd/lune                                # server on http://localhost:5863
npm --prefix web ci && npm --prefix web run dev  # web client on http://localhost:5173
```

[`AGENTS.md`](AGENTS.md) covers the repository layout and the core rules. Deeper references are in [`docs/architecture/`](docs/architecture/).

## Pull requests

- **Give the pull request a conventional commit title**, like `feat(web): add a sort menu to libraries` or `fix(stream): keep subtitles after a seek`. Pull requests are squash-merged: the title becomes the commit on `main` and the body is dropped. [release-please](RELEASING.md) builds the changelog and picks the next version from those titles. Common types: `feat`, `fix`, `perf`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`.
- **Mark a breaking change with `!` in the title**, like `feat(api)!: drop the v0 playback endpoint`. A `BREAKING CHANGE:` footer in a commit or the pull request body doesn't reach `main`, so only the `!` counts. Explain what breaks in the upgrade notes section of the template.
- **Add or update tests** for what you change.
- **Keep CI green.** Before you push:

  ```bash
  gofmt -l $(git ls-files '*.go')   # should print nothing
  go vet ./...
  go test ./...
  npm --prefix web test && npm --prefix web run build   # if you changed web/
  ```

- **Fill in the template**, especially upgrade notes: anything a server owner needs to know, such as a database migration, a changed setting, or something that stops older apps working. They go straight into the release notes.
- **Keep older apps working.** A new server has to work with the previous Apple and Android app releases, so add to the API rather than changing or removing things.
- **Keep pull requests focused.** One change per pull request is easier to review and to describe in a title.

## Writing

Lune's copy is plain and in sentence case: "Add a library", not "Add A Library". Say what something does in everyday words, and skip jargon where a simpler word works.

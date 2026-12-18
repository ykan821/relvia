# Development guide

This guide covers building and running Relvia from a clean checkout. The `task` commands wrap the native commands shown alongside them; if you prefer not to install [Task](https://taskfile.dev), run the native ones directly.

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Go | 1.26+ | matches `go.mod` |
| Node.js | 26.15.1 | CI reads `frontend/.nvmrc` |
| npm | 11.21.3 | Use the npm bundled with this Node release |
| Task (optional) | 3.x | task runner; install via your package manager |

Run `nvm use` from `frontend/` if you use nvm on Unix. When upgrading Node, update `frontend/.nvmrc` and both engine versions in `frontend/package.json` together, then refresh the lockfile and run `task check`.

Web development requires no desktop tooling. The Taskfile has been verified with Task 3.55.0. The native commands in this guide assume a POSIX shell (Git Bash on Windows); on PowerShell, use the equivalent syntax and add the `.exe` suffix to `-o` targets.

## Setup

```sh
task setup
```

Native equivalent:

```sh
go mod download
npm --prefix frontend ci
```

`setup` prints the tool versions it found and installs only locked dependencies; it changes no global configuration.

## Running in development

```sh
task dev
```

This builds the server binary to `tmp/relvia-dev` and starts two processes:

- the API server on `127.0.0.1:8787`, using a dedicated data directory `./tmp/dev-data` (your normal data is untouched);
- the Vite dev server on `http://127.0.0.1:5173` (bound to loopback only), proxying `/rpc` and `/export/download` to the API server.

Open <http://127.0.0.1:5173>. Stopping the `task dev` process stops both children; if the backend dies, the script shuts Vite down and exits with the backend's exit code.

Native equivalent (two terminals, from the repository root):

```sh
# terminal 1
go run ./cmd/relvia-server -addr 127.0.0.1:8787 -data ./tmp/dev-data

# terminal 2
npm --prefix frontend run dev
```

Hot reload: [Air](https://github.com/air-verse/air) rebuilds and restarts the server on Go changes (`.air.toml`, also pointed at `tmp/dev-data`). Vite hot-reloads the frontend on its own. Air is optional.

## Building

The Go binaries embed the frontend output (`go:embed` in `internal/transport/http/dist`), so the frontend build must run first. After a fresh clone the directory only contains a placeholder, and a server built without the frontend step serves no page.

```sh
task build:server    # frontend build + go build → bin/relvia-server(.exe)
task build:desktop   # frontend build + go build → bin/relvia-desktop(.exe)
```

Native equivalent:

```sh
npm --prefix frontend run build
go build -trimpath -o bin/relvia-server ./cmd/relvia-server
go build -trimpath -o bin/relvia-desktop ./cmd/relvia-desktop
```

The frontend build runs `vue-tsc` (the type check) and then validates its own output (`frontend/scripts/check-dist.mjs`): the built `index.html` must reference a JavaScript entry point, and every referenced asset must be a non-empty file.

Platforms:

- **Windows x64** — server and desktop, both verified.
- **Linux x64** — server, verified in CI. The desktop build compiles only with GTK 4 and WebKitGTK system libraries installed; it is not packaged or tested as a product.
- Other platforms are untested.

To try a built binary, start it with a fresh data directory:

```sh
./bin/relvia-server -addr 127.0.0.1:8787 -data ./tmp/try-data
```

## Testing

```sh
task check             # gofmt, ESLint, design audit, Vitest, builds, go vet, go test
npm --prefix frontend test     # frontend unit tests (Vitest) only
go test ./internal/... ./cmd/...   # Go unit tests only
```

Real-MySQL integration tests are opt-in and run only against the disposable instance named by `RV_TEST_MYSQL_DSN`. They live in `internal/driver/mysql` and skip themselves when the variable is unset.

```sh
task test:integration
```

Native equivalent (the DSN must point at a throwaway server — never at a database you care about):

```sh
RV_TEST_MYSQL_DSN='user:password@tcp(127.0.0.1:3306)/' go test -count=1 ./internal/driver/mysql
```

Notes:

- CI runs `go test -race` on Linux. On Windows, `-race` requires a C toolchain (MinGW), which is why the local Windows check omits it.
- CI also runs `govulncheck` and `npm audit --audit-level=high`; both are supply-chain gates, not part of `task check`.
- `task check` unsets `RV_TEST_MYSQL_DSN` before running `go test`, so integration tests can never run by accident inside it.

## Environment variables and data

| Variable | Meaning |
|---|---|
| `RV_TEST_MYSQL_DSN` | DSN of a disposable MySQL instance for integration tests |
| `RV_PASSPHRASE` | master passphrase for the credential store; when set, saved connection credentials are encrypted into `secrets.bin` in the data directory (server deployment form). When unset, the OS keyring is used (desktop form). |

Server flags: `-addr` (default `127.0.0.1:8787`) and `-data` (default `<user config dir>/relvia`, e.g. `%AppData%\relvia` on Windows, `~/.config/relvia` on Linux; `./data` when the platform provides no config directory). Local storage is SQLite (`relvia.db` in the data directory).

## Network and authentication limits

The web service has **no authentication**. The default listen address is loopback-only, and a non-loopback `-addr` produces a warning at startup. Do not expose the service directly to the internet. The Vite dev server is bound to `127.0.0.1` with `strictPort` for the same reason: its proxy can reach saved connections.

## Troubleshooting

- **Vite refuses to start (strictPort)** — port 5173 is taken or reserved. Stop the other process, or remove a port exclusion (`netsh interface ipv4 show excludedportrange protocol=tcp` on Windows).
- **Server fails with "port … busy"** — the message distinguishes a stale Relvia instance (identified by its pid file and recycled automatically on the next start) from a foreign process holding the port, which you must stop yourself.
- **Built server serves a blank page** — the frontend build has not run since the clone; run `npm --prefix frontend run build` first.
- **`go test -race` fails to build on Windows** — install a C toolchain (MinGW-w64), or rely on CI for race coverage.

## Environment history

- Windows 11 x64: Go 1.26.11, Node 25.1.0 / npm 11.6.2 — full `task check` equivalent, builds, dev lifecycle, and binary smoke test.
- Previous Linux CI runs: GitHub Actions (ubuntu-latest, Node 22, Go per `go.mod`, MySQL 8.4 service container).
- The integration suite has also been run against MySQL 8.0.

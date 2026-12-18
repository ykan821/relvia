# Relvia

[简体中文](README.md) · English

A relational database exploration tool — browse, filter, and query your data, with table relationships made visible.

> **Status: early development.** Features and data formats are still changing. Try it with test data, and include the commit SHA when reporting problems. Installable builds are not available yet.

## What it does

- **Relation-aware exploration** — select a row and matching rows across foreign-key-related tables are highlighted
- **Structured filtering** — build parameterized conditions visually, no hand-written SQL required
- **Multiple result views** — table, tree, ER diagram, master-detail
- **SQL editor** for free-form queries
- **Data export** — csv, json, xlsx

## How it runs

Relvia connects to MySQL databases. Its own data — saved connections and workspace state — is stored locally in SQLite.

Two forms are provided:

- **Desktop application** (Windows x64, built on Wails v3)
- **Self-hosted web service** (a single Go binary; Linux and Windows builds)

Other platforms have not been tested yet. The backend is Go; the frontend is Vue 3 + TypeScript.

> The web service has **no authentication**. By default it listens on `127.0.0.1:8787` only. Do not expose it to the internet.

## Quick start

You need Go 1.26.12 or later, Node.js 26.15.1, and npm 11.21.3. To use the commands below, install [Task](https://taskfile.dev) and run them from the repository root.

```sh
task setup   # install Go and frontend dependencies
task dev     # start the API server and the Vite dev server
```

Then open <http://127.0.0.1:5173>. Without Task — and for builds, tests, and troubleshooting — see [docs/development.md](docs/development.md).

## Documentation

- [Contributing](CONTRIBUTING.md)（含中文快速开始）
- [Development guide](docs/development.md)
- [Design system](docs/design.md) · [API spec](docs/spec-api.md)
- [Security policy](SECURITY.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

## License

[Apache-2.0](LICENSE)

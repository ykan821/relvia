# Contributing to Relvia

Thank you for your interest in contributing. Issues and pull requests are welcome in English or Chinese.

## Picking a task

Look for issues labeled `good first issue` or `help wanted`. Before starting your own change, check open issues to see whether it is already tracked.

Open an issue for discussion first when the change involves a new database driver, an interface or storage change, new write behavior, or a large refactor. Describe the problem and the proposed scope; the maintainer will confirm scope, compatibility, and testing before implementation starts.

## Development setup

Prerequisites: Go 1.26+, Node.js 26.15.1, npm 11.21.3. The [Task](https://taskfile.dev) runner is optional but recommended.

```sh
task setup   # install Go and frontend dependencies
task dev     # run the API server and the Vite dev server
task check   # format check, lint, unit tests, design audit, and builds
```

See [docs/development.md](docs/development.md) for native commands, builds, integration tests, environment variables, and troubleshooting. Web development does not require any desktop tooling.

### 中文快速开始

前置要求：Go 1.26+、Node.js 26.15.1、npm 11.21.3，可选安装 [Task](https://taskfile.dev)。`task setup` 安装依赖；`task dev` 启动本地服务，然后访问 http://127.0.0.1:5173；`task check` 运行格式检查、ESLint、设计审计、单元测试与构建。原生命令、构建与常见问题见 [docs/development.md](docs/development.md)。

## Pull requests

1. Branch from the latest `dev` and target `dev`. Name branches `feat/…`, `fix/…`, `docs/…`, or `refactor/…`. The branch model and merge process are described in [docs/workflow.md](docs/workflow.md).
2. Keep PRs focused: one concern per PR. Open a draft PR while the work is unfinished.
3. Commits follow [Conventional Commits](https://www.conventionalcommits.org/).
4. Verify before submitting: `task check` passes, and driver changes also pass `task test:integration` against a disposable MySQL instance (set `RV_TEST_MYSQL_DSN`). In the PR description, state how you verified the change and what you could not verify.
5. Changes to core logic (`internal/driver`, `internal/service`, and their siblings) come with unit tests.
6. New UI strings go through the i18n layer — no hardcoded copy in components.
7. AI-assisted contributions are welcome. As the submitter, you are responsible for the code, its licensing, and its verification.

Reference issues in PRs targeting `dev` with `Refs #N`. Auto-close keywords such as `Closes #N` only take effect on the default branch, so they belong in the dev-to-main merge PR, after the work has been accepted.

## Reporting issues

- **Bugs**: include the commit SHA, OS, database type and version, minimal reproduction steps, and the actual versus expected result.
- **Feature requests**: describe the use case and what success looks like — not just a proposed solution.
- Never paste real connection strings, passwords, business data, or unredacted logs.
- Security issues do not go through public issues — see [SECURITY.md](SECURITY.md).

## License

By submitting a contribution, you agree it is licensed under [Apache-2.0](LICENSE).

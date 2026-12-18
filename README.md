# Relvia

简体中文 · [English](README.en.md)

Relvia 是一款关系型数据库探索工具。你可以浏览、筛选和查询数据，也可以沿着外键查看其他表中的关联记录。

> **项目处于早期开发阶段。** 功能与数据格式仍会调整。请使用测试数据试用，反馈问题时附上提交 SHA。安装包尚未提供。

## 它能做什么

- **关联浏览**——选中一行，外键关联表中的匹配行同时高亮
- **结构化筛选**——以可视化方式组装参数化条件，无需手写 SQL
- **多种结果视图**——表格、树、ER 图、主从视图
- **SQL 编辑器**——自由执行查询
- **数据导出**——CSV、JSON、XLSX

## 运行方式

Relvia 连接 MySQL 数据库，并使用本地 SQLite 数据库存储连接配置和工作区状态。你可以选择以下两种运行方式。

- **桌面应用**（Windows x64，基于 Wails v3）
- **自托管 Web 服务**（可在 Linux 和 Windows 上构建为单个可执行文件）

其他平台尚未实测。后端是 Go，前端是 Vue 3 + TypeScript。

> Web 服务**没有认证机制**。默认只监听 `127.0.0.1:8787`，请勿暴露到公网。

## 快速开始

开发需要 Go 1.26.12 或更高版本、Node.js 26.15.1 和 npm 11.21.3。安装 [Task](https://taskfile.dev) 后，在仓库根目录运行以下命令。

```sh
task setup   # 安装 Go 与前端依赖
task dev     # 启动 API 服务与 Vite 开发服务器
```

然后打开 <http://127.0.0.1:5173>。不用 Task 的原生命令，以及构建、测试与常见问题，见 [docs/development.md](docs/development.md)。

## 文档

- [贡献指南](CONTRIBUTING.md)（含中文快速开始）
- [开发指南](docs/development.md)
- [设计系统](docs/design.md) · [接口规范](docs/spec-api.md)
- [安全策略](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md)

## 许可证

[Apache-2.0](LICENSE)

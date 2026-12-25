# 接口规范（spec-api）

> 本文只声明方法路由与传输格式。字段语义与行为保证见 `internal/domain`、`internal/service` 的代码注释与防护测试。

## 1. 调用模型

- 方法名 `<服务>.<方法>`，全部小写；参数是一个对象，字段 snake_case。
- 「通道」在本文专指传输通道：

| 通道 | 载体 | 说明 |
|---|---|---|
| 桌面 | Wails bindings（IPC） | 直调结构体方法，按全限定名解析，错误结构化序列化 |
| 浏览器 | `POST /rpc` | 请求 `{method, params}`；响应 `{ok, data}` 或 `{ok: false, error}` |

HTTP 状态只承载传输层语义：`4xx/5xx` 携带 `rpc.forbidden` / `rpc.unsupported_media_type` / `rpc.bad_request` 等错误；业务错误一律 `200 + ok:false`。

## 2. 错误格式

```json
{ "code": "driver.query_failed", "params": {}, "detail": "..." }
```

`params` 携带该错误的上下文值，供前端翻译组装；`detail` 是面向开发者的原始文本。参数校验失败统一返回 `rpc.bad_params`。

错误码全表（来源 `internal/domain/error.go` 与传输层）：

| 段 | 码 |
|---|---|
| `conn` | not_found · invalid · credential_unavailable · read_only |
| `driver` | unknown · dial_failed · ping_failed · query_failed |
| `query` | apply_failed · cancelled · id_conflict |
| `export` | busy |
| `relation` | not_found · invalid · endpoint_missing · duplicate |
| `rpc` | bad_params · internal · unknown_method · forbidden · bad_request · unsupported_media_type |
| `structure` | plan_failed · plan_conflict · drifted |

`structure.plan_conflict` / `structure.plan_failed` 以 `params.reason_code` 细分原因，全表见 `internal/domain/structure_reason.go`（单一来源，穷举测试锁定）。

## 3. 方法路由

| 方法 | 请求 | 响应 |
|---|---|---|
| system.ping | — | Pong |
| system.memory | — | MemoryStats |
| system.documents_dir | — | DocumentsDirResult |
| settings.get | — | AppSettingsResult |
| settings.save | AppSettings | AppSettings |
| connection.list | — | ConnConfig[] |
| connection.save | ConnConfig | ConnConfig |
| connection.delete | ConnectionRef | — |
| connection.close | ConnectionRef | — |
| connection.test | ConnectionRef | ConnectionTestResult |
| connection.test_config | ConnConfig | ConnectionTestResult |
| metadata.schemas | SchemaRequest | Schema[] |
| metadata.tables | TableRequest | TableMeta[] |
| metadata.table_names | SchemaRequest | TableName[] |
| metadata.columns | ColumnRequest | ColumnMeta[] |
| metadata.foreign_keys | ColumnRequest | FK[] |
| metadata.table_info | ColumnRequest | TableInfo |
| query.exec | ExecRequest（QuerySpec） | Result |
| query.exec_sql | SqlRequest | Result |
| query.apply_changes | ApplyChangesRequest | ApplyResult |
| query.cancel | CancelRequest | — |
| query.renew | RenewRequest | — |
| query.export | ExportRequest（QuerySpec + 导出字段） | ExportResult |
| query.export_progress | CancelRequest | ExportProgress |
| relation.list | RelationListRequest | Relation[] |
| relation.save | Relation | Relation |
| relation.lookup | RelationLookupRequest | LookupEdge[] |
| relation.delete | RelationDeleteRequest | — |
| relation.layout | RelationLayoutRequest | RelationLayoutResponse |
| structure.read | ReadRequest | StructureSnapshot |
| structure.plan | PlanRequest | StructurePlan |
| structure.apply | ApplyRequest | StructureApplyResult |

## 4. 传输格式

以下字段清单与 `internal/domain` 各结构体的 json tag 一一对应（`?` = omitempty，括号标复合字段类型）；字段语义与三态约定见结构体注释。

### 查询

| 类型 | 字段 |
|---|---|
| QuerySpec | conn_id, schema, table, columns?, where?, filter?（FilterNode AST，见 `internal/domain/filter.go`）, order?（OrderTerm[]）, cursor?（Cursor）, page（Page）, query_id?, include_total? |
| ExecRequest | QuerySpec |
| OrderTerm | column, dir（asc / desc） |
| Page | offset, limit, mode?（last） |
| Cursor | columns, values |
| Result | columns（ResultColumn[]）, rows, total?, page, elapsed_ms, truncated?, has_more?, sql? |
| ResultColumn | name, type, nullable |
| SqlRequest | conn_id, schema?, sql, row_cap?, query_id? |

### 编辑与导出

| 类型 | 字段 |
|---|---|
| ApplyChangesRequest | conn_id, query_id?, ChangeSet |
| ChangeSet | schema, table, key_columns, batch_id?, updates?（RowUpdate[]）, deletes?（RowDelete[]）, inserts?（RowInsert[]） |
| RowUpdate | key_values, sets（CellChange[]） |
| RowDelete | key_values |
| RowInsert | values（CellChange[]） |
| CellChange | column, value |
| ApplyResult | updated_rows, deleted_rows, inserted_rows, inserted_keys?, updated_data?, inserted_data? |
| ExportRequest | QuerySpec + format, path, filename?, options?（ExportOptions） |
| ExportOptions | delimiter?, null_literal?, formula_guard?, bom?, header?, encoding?, indent?, escape_non_ascii?, cell_type?, insert_verb?, batch_rows?, ddl?, overwrite? |
| ExportResult | rows_written, path, download? |
| ExportProgress | rows_written, running |
| CancelRequest | query_id |
| RenewRequest | query_ids |

### 连接

| 类型 | 字段 |
|---|---|
| ConnConfig | id, name, driver, host, port, user, password?, database, params?, readonly? |
| ConnectionRef | id |
| ConnectionTestResult | ok, latency_ms |

### 元数据

| 类型 | 字段 |
|---|---|
| SchemaRequest | connection_id |
| TableRequest | connection_id, schema |
| ColumnRequest | connection_id, schema, table |
| Schema | name |
| TableMeta | schema, name, kind（table / view）, rows_est |
| TableName | schema, name, kind（table / view）——名单查询专用，零统计列 |
| ColumnMeta | name, type, nullable, is_primary, comment, default?, insert_required?, column_key?, extra?, charset?, collation? |
| FK | name, schema, table, column, ref_schema, ref_table, ref_column |
| TableInfo | schema, name, kind, properties（Property[]）, indexes（IndexMeta[]）, foreign_key_constraints?（ForeignKeyMeta[]）, check_constraints?（CheckMeta[]）, triggers?（TriggerMeta[]） |
| Property | name, value |
| IndexMeta | name, columns, unique, kind, cardinality?, parts?（IndexPartMeta[]）, invisible?, comment? |
| IndexPartMeta | column?, prefix?, desc?, expression? |
| ForeignKeyMeta | name, columns, ref_table, ref_columns, on_update, on_delete |
| CheckMeta | name, expression, enforced |
| TriggerMeta | name, timing, event, body |

### 关系

| 类型 | 字段 |
|---|---|
| Relation | id, from_connection_id, from_schema, from_table, from_column, from_card, to_connection_id, to_schema, to_table, to_column, to_card, type（1:N / 1:1 / N:N）, name, note |
| RelationListRequest / RelationLookupRequest | 空对象 |
| LookupEdge | source（manual / fk）, id?, type?, name?, from_card?, to_card?, from_connection_id, from_schema, from_table, from_column, to_connection_id, to_schema, to_table, to_column |
| RelationDeleteRequest | id |
| RelationLayoutRequest | positions?（带为写，不带为读） |
| RelationLayoutResponse | positions |

### 结构变更

| 类型 | 字段 |
|---|---|
| ReadRequest | connection_id, schema, table |
| StructureSnapshot | schema, table, options, primary_key, columns, indexes, foreign_keys, checks, triggers（快照子结构见 `internal/domain/structure_snapshot.go`） |
| PlanRequest | connection_id, snapshot（StructureSnapshot）, StructureDraft |
| ApplyRequest | connection_id, query_id?, confirm_hash, snapshot（StructureSnapshot）, StructureDraft |
| StructureDraft | table_comment?, engine?, charset?, collation?, row_format?, auto_increment?, columns（StructureColumn[]）, primary_columns?, indexes（StructureIndex[]）, foreign_keys?（StructureForeignKey[]）, checks?（StructureCheck[]）, triggers?（StructureTrigger[]） |
| StructureColumn | origin, name, type, nullable, default?, comment, primary?, auto_increment?, on_update?, charset?, collation?, invisible? |
| StructureIndex | origin, name, kind?, unique?, parts（StructureIndexPart[]）, invisible?, comment? |
| StructureIndexPart | column?, prefix?, desc?, expression? |
| StructureForeignKey | origin, name, columns, ref_table, ref_columns, on_update?, on_delete? |
| StructureCheck | origin, name, expression, enforced? |
| StructureTrigger | origin, name, timing, event, body |
| StructurePlan | statements（StructureStatement[]）, worst_tier, confirm_hash |
| StructureStatement | kind（add / drop / modify / rename）, column, sql, tier（instant / rebuild / data_loss） |
| StructureApplyResult | statuses（StructureStatementStatus[]）, applied |
| StructureStatementStatus | index, status（applied / failed / skipped）, error?（Error） |

### 系统

| 类型 | 字段 |
|---|---|
| Pong | version |
| MemoryStats | rss_bytes, heap_bytes |
| DocumentsDirResult | dir |

### 设置

| 类型 | 字段 |
|---|---|
| AppSettingsResult | exists, settings（AppSettings）。记录缺失或无法解析为 JSON 对象时，exists 为 false，settings 返回默认值。单个字段无效时只回退该字段，exists 仍为 true。 |
| AppSettings | version, locale, theme, theme_pack, ui_scale, font_mono, font_sans, data_font_size, grid_line, radius, density, filter_mode, page_size, null_style, row_stripe, row_numbers, header_type_icons, header_types, header_comments, export_options（ExportOptionsSettings \| null） |
| ExportOptionsSettings | format, delimiter, null_literal, header, bom, formula_guard, encoding, records, escape_non_ascii, cell_type, insert_verb, batch_rows（number \| null）, ddl |

# 设计系统（design）

> 样式的取值只有一个来源：`frontend/src/style.css` 的 token 定义；数值与档位类规则由 `npm run design:audit` 在 CI 中强制（任意值字号、硬编码颜色、主色预算、全宽 hover、间距档位、动效值）；组件与变体的现行参照在开发目录页 `#/dev/design`。本文只记录源码与脚本答不出的规则：层级判据、语义约定与跨实现契约。

## 1. 分层与表面

### 分层

样式分五层，自由度逐层递减：token（`style.css`）→ 控件原语（`components/ui/`）→ 模式组件 → 特性组件 → 产品形态（只有布局）。

- 控件缺变体时扩展原语，不在使用处手写样式。
- 跨功能的结构模式在第三个实例出现时提取，不足三个先容忍重复。
- 特性组件的一切取值来自 token 与下层组件，后两层不产生新的样式值。

### 表面四层

| 层级 | 承载区域 | 视觉角色 | 说明 |
|---|---|---|---|
| 框架 | 菜单栏、状态栏、左侧导航 Rail、数据库面板、对象详情面板 | 窗框灰（`--background`） | 数据库面板的树列表在浅色主题下混合 55% 的 `--card` 与 45% 的 `--background`，深色主题沿用 `--background`。吸顶行与列表底色一致、不透明、无投影，仅以下缘细线分隔 |
| 次级面 | 页签条、表头、附属工具条 | 次级灰（`--head`） | 浅色由卡白与 `muted-foreground` 按比例混出，深色取定值，主题包可覆盖；条上的输入框保持纸面底 + 边界 |
| 纸面 | 网格、编辑器、查询栏与执行上下文栏、结构页、空态页 | 卡白（`--card`） | 主内容工作面 |
| 板面 | ER 画布 | 板灰（`--board`） | 不手挑色值，由 `--background` 按公式降一档亮度派生，主题包自动携带 |

- **深色明度关系**：深色下框架最深，纸面略高于框架，次级面与 accent 依次更亮；此次序不作调整。
- **边界规则**：纸面与框架之间用 `--seam` 分界，垂直分界缝从菜单栏下缘贯通到底部状态栏；框架之内与纸面之内的分隔走 hairline；平级表面互不投影。

## 2. 色彩

### 主色

`primary` 只用于三类场合：**选中态指示、关系连线、主行动按钮**，出现数量由 `design:audit` 预算强制。

| 档位 | Token | 浅色 | 深色 | 用途 |
|---|---|---|---|---|
| 强调档 | `--primary` | 见 `style.css` | `#989fff` | 文字、描边、染色、焦点环 |
| 填充档 | `--primary-fill` | `#4656c8` | `#515cc4` | 实底按钮、勾选与滑杆填充（压白字对比度由 audit 强制） |

- **预算与去留判据**：预算用满时修改脚本常量提高上限，不拆除机器检查；表达力不足的解法是扩充调色板，不是放宽使用。移除一条蓝色后用户会误操作，则用 `primary`；不影响操作则属装饰，用 `muted`。
- 对象类页签图标沿用对象类型色（如表绿 `--icon-table`），不占 `primary` 预算；工具类页签图标一律 `muted`；拖拽把手这类纯提示性 hover 用 `muted-foreground`。

### 状态色

四个语义各定一个基色，其余全部派生，不允许手选档位：

| 语义 | 色相约定 | 深色基色定值 | 典型用途 |
|---|---|---|---|
| `success` | 恒取正绿系 | `#65d7a5` | 新增行标记 |
| `warning` | — | `#f1c17a` | 主键标识、未提交修改、搜索命中 |
| `error` | — | `#ff898e` | 错误、危险动作、连接失败 |
| `info` | 恒取青系（不与 `primary` 共用色相） | `#8ac7ff` | 信息标注（如外键徽章） |

- **派生规则**：浅色文字取基色降一档亮度、不足 WCAG AA 地板时取地板档（深色直接用基色作文字），文字对所在面板的对比度由 audit 强制 AA（浅色下对自身 12% 淡底的复合色同测）；徽章底与格子高亮取基色 12% 透明度叠于所在表面；小字形图标直接用基色，不另设档位。深色基色取定值，不再由浅色公式提亮。
- **修改与搜索命中分层**：未提交修改走低饱和结构态（单元格 `warning` 8% 底 + 左上角实心折角标，页签显 `warning` 圆点）；搜索命中走瞬态文本态——字级荧光与边框环各两档（`--find-hit-fill` / `--find-hit-fill-active`、`--find-hit-border` / `--find-hit-border-active`，当前命中的命中文字反色取 `--find-hit-ink`）；表格命中不涂单元格背景，两者叠加互不遮挡。
- **深色徽章底**：12% 淡底复合底对最深基色达不到 AA，徽章文字以对面板的配对为准。

## 3. 浮层与交互态

### 浮层组合

浮起高度、圆角、背景、投影是绑定组合，按场景取整组，不单独选择。圆角由 token 定值并提供两档：**标准档（默认）为平面 `0`、控件 `rounded = 4px`、浮层 `rounded-md` / `rounded-lg = 8px`；紧凑档对应 `0 / 2px / 4px`**。

| 场景 | 组件 | 圆角 | 背景与材质 | 投影 | 遮罩与补充 |
|---|---|---|---|---|---|
| 轻浮层 | `UiPopoverMenu`、`UiPopover`、`UiSelect` | `rounded-md` | `bg-popover/90` 毛玻璃 | `shadow-2` | 列表容器 `p-1`，条目为 `rounded` 全宽行 |
| 检索面板 | Spotlight（`UiSearchPanel`） | `rounded-md` | `bg-popover/90` 毛玻璃 | `shadow-3` | `overflow-hidden`、`bg-black/15`；顶栏 `h-9 px-3`，列表与顶/底栏共 12px 左轴线 |
| 对话框与窗口 | `UiDialog`、`UiWindow` | `rounded-lg` | 实色 `bg-card` | `shadow-3` | `overflow-hidden`、`bg-black/25` |
| 瞬态通知 | `UiToast` | `rounded-md` | 实色 `bg-card` | `shadow-2` | 层级恒在模态之上 |
| 提示气泡 | `UiTooltip` | `rounded-md` | 实色 `bg-popover` | `shadow-2` | `text-2xs`；单条短句，悬停与键盘聚焦显现，贴边自动翻转 |
| 覆盖 dock 与内容区 | 数据库面板、对象详情面板（`UiDock`） | `0`（直角） | 内容 `bg-card`，数据库面板与对象详情面板 `bg-background` | `shadow-overlay`（朝内容） | 以 `bg-seam` 分隔 |
| 平面 | 常规控件与平级面板 | 控件 `rounded` | 实色 | 无 | 平级表面互不投影 |

- **通用约束**：内嵌块圆角比宿主小一档（`8 → 4`）；页签恒取直角，活动页签置纸面底、字重 `500`、底缘以 `2px` `primary` 线指示，有未提交修改时关闭位显状态圆点、悬停切回关闭图标；毛玻璃只用于轻浮层与 Spotlight；全屏遮罩一律用黑底透明（`bg-black/*`），禁止用 `bg-foreground/*`（深色下会泛白雾）。
- **列表行约定**：菜单行用 `UiPopoverItem`（键盘游标态由所在菜单原语注入，自身只承载外观）；Combobox 驱动的选项列表（`FilterBar` 补全、`UiSearchPanel`）统一用共享选项行（`optionRow.ts`，`px-2 py-1`），分组头统一 `px-2 py-1 text-3xs text-muted-foreground`。行内主标题占主体（`min-w-0 flex-1 truncate`），右侧辅助信息必须限宽截断（`max-w-[28%]`–`max-w-[40%] truncate` 配 `title`），绝不挤压主信息。

### 交互状态阶梯

所有可交互控件与列表行遵循同一套互斥状态阶梯，不互相覆盖：

| 状态 | 样式 | 约束 |
|---|---|---|
| 悬停轻扫（Hover） | `bg-foreground/5` | 用于按钮、图标按钮、菜单项；不得叠加在游标行上覆盖键盘游标高亮 |
| 按下 / 锁存（Press / Latched） | 按下 `active:bg-foreground/10`，常规锁存 `bg-foreground/5 text-foreground`；纯图标开关锁存 `bg-(--active-tint) text-(--label-accent)`（悬停 `bg-(--active-tint-hover)`） | 纯图标开关统一取 `rounded`（4px）与轻透主色底 |
| 键盘游标（Active） | `bg-accent`（圆角内嵌块） | Combobox `data-highlighted`；指针悬停同样驱动游标，无独立悬停轻扫层，优先级高于 Hover |
| 已选值（Selected） | `font-medium text-primary` | 枚举型下拉的当前已选项，可与 `Active` 叠加 |
| 不可用 / 计划中（Disabled / Muted） | 控件 `opacity-50 pointer-events-none`；计划项 `text-muted-foreground/60` | 计划项行本身不硬写 `text-foreground` 造成撞色 |
| 危险动作（Danger） | 文字 `text-error-text hover:bg-error/10`；实底 `bg-error/85 hover:bg-error text-error-foreground` | — |

### 行类别与悬停

行的悬停按交互模型分两类处理，判据为**悬停是否等于选中该行**——相等的走游标灰片（选项行），不等的走悬停轻扫（菜单行、导航行、数据行）：

| 行类别 | 例子 | 悬停 | 点击 |
|---|---|---|---|
| 菜单行 | 菜单与右键菜单条目 | 轻扫（`bg-foreground/5`） | 执行动作 |
| 导航行 | 树行、连接列表、页签 | 轻扫（`bg-foreground/5`） | 跳转；当前项由持久的选中态标记 |
| 选项行 | 下拉选项、补全与搜索结果、部件补全 | 灰片（`bg-accent`，悬停即游标） | 选值 |
| 数据行 | 网格行 | 轻扫（`bg-foreground/5`） | 进入编辑与选择，网格自有机制 |

### 补全弹窗契约

`FilterBar` 补全与编辑器补全共享同一视觉契约：`rounded-md` 卡片（border + `shadow-2`）、内嵌圆角条目、`accent` 选中态、`sans` 字体（`mono` 只属于编辑器内容）、`max-h 14rem`。两者底色均取实色、不入毛玻璃轻浮层：查询栏补全取次级面（`bg-(--head)`），编辑器补全取浮层面（`--popover`）。

## 4. 节奏与图标

### 高度与缩放节奏

数据区行高锁定 `px`，chrome 区全部基于 `rem`；两区缩放各自独立，不作联动。

| 区域 / 控件 | 标准档高度 | Token / 单位 | 说明 |
|---|---|---|---|
| 顶部菜单栏 | `30px` | `--chrome-menu: 1.875rem` | 固定档；纯图标开关按钮取 `24×24px` |
| 底部状态栏 | `24px` | `h-6`（`1.5rem`） | 固定档 |
| 左侧导航 Rail | `36px`（宽） | `--chrome-rail: 2.25rem` | 常驻左缘，活动项以左侧 `2px` `bg-primary` 竖条指示 |
| 中间单行 chrome | `34px` | `--chrome-row`（`calc(var(--chrome-height) + 0.375rem)`，`2.125rem`） | 同级相邻横向条共用此档 |
| 行内控件 | `26px` | `--chrome-control`（`calc(var(--chrome-height) - 0.125rem)`，`1.625rem`） | 按钮、输入框、子页签、ghost 下拉；同一控件族必须同档 |
| 辅助控件档 | `24px` | `h-6`（`1.5rem`） | 微型嵌入面：浮层行内编辑、行内小输入、2xs 下拉、行内小按钮；同一控件族必须同档 |
| 对话框与窗口标题栏 | `36px` | `rem` | 唯一高一档的例外 |
| 数据行 | `28px` | `ROW_HEIGHT`（锁定 `px`） | 密度三档 `24 / 28 / 32px` 只动行高不动字号，`--chrome-height` 随档改设（`1.5 / 1.75 / 2rem`） |

### 图标尺寸与来源

| 类别 | 尺寸档位 | 说明 |
|---|---|---|
| 行内图标（菜单项、按钮、徽章内嵌） | `text-xs` 配 `size-3`；高密度行与徽章配 `size-2.5`；状态面板与标题用 `size-4` / `size-5` | 跟随所在文字档位 |
| 对象图标（树与列表中代表对象本身） | 固定 `size-4` | 可大于所在行的文字 |

- **单一来源**：图标库以 `lucide-vue-next` 为单一来源，引入第二个库需要设计裁定；库里缺失的语义自行绘制进 `components/icons/`，对齐 `24 viewBox`、`2px` 描边与 `currentColor`，新图标登记到 `#/dev/design` Catalog 页。进行中状态的光标用原生 `cursor-progress`。

### 图标语义映射

同一语义在整个应用使用同一个图标；新增动作先查本表，缺失的新造图标后登记：

| 语义 | 图标 | 语义 | 图标 |
|---|---|---|---|
| 停止 | `CircleStop` | 进行中 | `Loader2`（配 `animate-spin`） |
| 刷新与重试 | `RotateCw` | 重置 | `RotateCcw` |
| 撤销 | `Undo2` | 提交 | `Check` |
| 删除 | `Trash2` | 复制 | `Copy` |
| 新增 | `Plus` | 编辑 | `SquarePen` |
| 关闭 | `X` | 搜索 | `Search` |
| 展开 / 收起 | `ChevronRight` / `ChevronDown` | 上移 / 下移 | `ArrowUp` / `ArrowDown` |
| 警告与错误 | `TriangleAlert` | 打开或选择文件夹 | `FolderOpen` |
| 打开连接 | `PlugZap` | 关闭连接 | `Unplug` |
| 主键 | `KeyRound` | 表 | `Table` |
| 视图 | `ScanEye` | 视图组 | `Eye` |
| 命令 | `Command` | 对象详情 | `PanelRight` |
| 数据库 | `Database` | 收藏 | `Star` |
| 最近访问 | `History` | SQL 查询（Rail） | `CodeXml` |
| 页签列表 | `List` | | |

### 树节点着色规则

连接图标表示连接状态。库、视图、视图组和表的图标表示对象类型。字段图标表示数据类型，无法识别时留空对齐。`PK`、`FK` 徽章独立表示键属性。

字段行优先显示名称，不常驻类型文字和 `NULL` 标记。悬停或用方向键定位字段时，紧凑提示显示完整名称、类型、可空性、默认值以及已有的外键目标和注释。提示只读取已加载的元数据，不移动键盘焦点。

| 节点 | 状态 / 类型 | 浅色 | 深色 | 说明 |
|---|---|---|---|---|
| 连接行 | 已打开 / 未打开 / 失败 / 打开中 | 驱动品牌色 / `muted` / `error` 红 / `Loader2` | 同左 | `error` 红是唯一持续存在的失败信号 |
| 库行 | 表名已加载 / 加载中或加载失败 | 库金（`--icon-db`） / `muted`（60%） | `#e5bb73` / `muted`（60%） | — |
| 表行 | 对象类型 | 表绿（`--icon-table`） | `#6ecba4` | 浅色取定值，深色同色相提亮，主题包可整体覆盖三枚 `--icon-*` |
| 视图 / 视图组 | 对象类型 | 视图紫（`--icon-view`） | `#bc9bee` | 同上 |

## 5. 交互、拖拽与文案

### 交互约定

- `Esc` 表示取消或关闭；`Enter` 表示确认或执行。
- **列表搜索形态**：常驻搜索框仅设于数据库面板与列面板；其余列表不设常驻输入框，获得焦点后直接键入即筛选，左下角显示临时指示条。
- **滚动条**：一律用标准细样式（`scrollbar-width: thin` + `scrollbar-color` 定 thumb 颜色），不用 WebKit 自绘样式。
- **文本选择**：全局禁用；数据区与输入框豁免。
- **原生弹层控件**：禁用原生 `<select>` 与原生日期控件，一律用自绘控件。

### 拖拽排序

只有两个模型，按宿主是否自己渲染行 DOM 选择；第三种模型需要设计裁定：

| 宿主类型 | 适用场景 | 交互模型 |
|---|---|---|
| 自渲染行宿主 | 页签条、面板行列表 | 拖影 + 占位块 + 同级 FLIP 滑移（`150ms / 150ms`） |
| 虚拟网格（按槽位渲染） | 虚拟表格行 | 拖拽把手全程高亮 + 槽位滑移 + 落位行播放一次呼吸动画 |

### UI 英文文案

| 场景 | 规则 |
|---|---|
| 按钮、菜单项、对话框与窗口标题 | Title Case（短介词与冠词小写） |
| 完整句子（提示、toast、确认正文、占位符） | sentence case |
| 分区小标签 | 文案源保持 Title Case，全大写由 CSS `uppercase` 实现 |
| 格式标识符 | 小写（`csv`、`json`、`xlsx`） |
| SQL 关键词短语与专名 | 保持原样（`is null`、`LIKE`、`Relvia`） |

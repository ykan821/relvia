# 设计系统

样式的取值只有一个来源：`frontend/src/style.css` 的 token 定义；数值与档位类的规则由
`npm run design:audit` 在 CI 中强制（任意值字号、硬编码颜色、主色预算、全宽 hover、
间距档位、动效值）。组件与变体的现行参照在开发目录页 `#/dev/design`。本文只记录源码
与脚本答不出的规则：层级判据、语义约定与跨实现的契约。

## 分层

样式分五层，自由度逐层递减：token（`style.css`）→ 控件原语（`components/ui/`）→ 模式
组件 → 特性组件 → 产品形态（只有布局）。判据：控件缺变体时扩展原语，不在使用处手写
样式；跨功能的结构模式在第三个实例出现时提取，不足三个先容忍重复；特性组件的一切
取值来自 token 与下层组件，后两层不产生新的样式值。

## 表面

窗口表面分四层：框架（菜单栏、状态栏、Schema 树、检视器 dock）取窗框灰；
次级面（页签条、表头、附属工具条）取次级灰；纸面（网格、编辑器、结构页、
空态页）取卡白；板面（ER 画布）取板灰。判据：窗口外框与 Schema 树、检视器 dock 在
灰上，页签条、表头与附属工具条在次级灰上，内容区在白上，ER 画布在板上。深色下框架
最深，纸面略高于框架，次级面与 accent 依次更亮——次级面浮在纸面上方是刻意的。纸面与
框架之间用 `--seam` 分界，平级表面互不投影，框架之内与纸面之内的分隔走 hairline。
板面不手挑色值：`--board` 由
`--background` 按公式降一档亮度派生，主题包自动携带。浅色 `--head` 由卡白与
muted-foreground 按比例混出，深色取定值，主题包可覆盖。Schema 树的吸顶行取框架实色底，不加投影，仅以下缘
hairline 与下方分隔。

## 主色

primary 只用于三类场合：选中态指示、关系连线、主行动按钮；出现数量由
audit 预算强制。primary 分两枚 token：强调档 `--primary`（文字、描边、染色、
焦点环；深色取定值 `#989fff`）与填充档 `--primary-fill`（实底按钮、
勾选与滑杆填充；浅色 `#4656c8`、深色 `#515cc4`，实底压白字的对比度由 audit 强制）。
预算用满时修改脚本常量提高上限，不拆除机器检查；表达力不足的解法是
扩充调色板，不是放宽使用。判定一条蓝色的去留：移除后用户会误操作，则它承载真实语义，
用 primary；移除后不影响操作，则它是装饰，用 muted。页签的图标是种类标注，一律
muted；拖拽
把手这类纯提示性 hover 用 muted-foreground。

## 状态色

success、warning、error、info 四个语义各定一个基色，其余全部派生，不允许手选档位：
文字取基色降一档亮度、不足 AA 地板时取地板档（深色下直接用基色作文字），
文字对所在面板的对比度由 audit 强制 WCAG AA，浅色下对自身 12% 淡底的复合色同测；徽
章底与格子高亮取基色 12% 透明度，叠于所在表面底色；小字形图标直接用基色，不另设档位。
深色基色取定值（success `#65d7a5`、warning `#f1c17a`、error
`#ff898e`、info `#8ac7ff`），不再由浅色基色按公式提亮。success 恒取正绿系，info 恒取青系；primary 承
载行动，info 承载信息（外键徽章），两色不共用色相。搜索命中是词表外
的具名角色：warning 40%／70% 两档作高亮，不入淡底体系。已知代价：success 与 error 基
色明度几乎重合，红绿色弱只剩色相可辨；深色 12% 淡底复合底对最深的基色达不到 AA，深色
徽章文字以对面板的配对为准。

## 浮层

浮起高度、圆角、背景、投影是绑定组合，按场景取整组，不单独选择；圆角由
token 定值：平面 0、控件档 `rounded`=4、浮层档 `rounded-md` 与 `rounded-lg`=8，
Tailwind 缺省尺度被 token 覆盖：

- 轻浮层（菜单 `UiPopoverMenu`、锚定弹层 `UiPopover`、下拉 `UiSelect`、补全弹窗）：
  `rounded-md` 卡片、`bg-popover/90` 毛玻璃、`shadow-2`；列表容器 `p-1`，条目是
  `rounded` 全宽行。菜单行用 `UiPopoverItem`（键盘游标态由所在菜单原语注入，
  自身只承载外观）；键盘游标与回车选择由 Combobox 原语驱动的选项列表（`FilterBar`
  补全、`UiSearchPanel`）统一用共享选项行（`optionRow.ts`，`px-2 py-1`），分组头
  统一 `px-2 py-1 text-3xs text-muted-foreground`。
  行内主标题占主体（`min-w-0 flex-1 truncate`），右侧辅助信息必须限宽截断
  （如 `max-w-[28%]`–`max-w-[40%] truncate` 配 `title`），绝不挤压主信息。
- 检索面板（Spotlight `UiSearchPanel`）：`rounded-md`、`bg-popover/90` 毛玻璃、
  `shadow-3`、`overflow-hidden`，轻暗遮罩 `bg-black/15`；顶栏 `h-9 px-3`，列表用
  共享选项行（与顶栏/底栏同一条 12px 垂直左对齐轴线）。
- 对话框与窗口（`UiDialog`、`UiWindow`）：`rounded-lg` 实色 `bg-card`、`shadow-3`、
  `overflow-hidden`，暗遮罩 `bg-black/25`。全屏遮罩一律用黑底透明（`bg-black/*`），
  禁止用 `bg-foreground/*`（深色主题下会泛白雾）。
- 瞬态通知（`UiToast`）：`rounded-md` 实色 `bg-card`、`shadow-2`；层级恒在
  模态之上。
- 提示气泡（`UiTooltip`）：`rounded-md` 实色 `bg-popover`、`shadow-2`、
  `text-2xs`；单条短句，悬停与键盘聚焦显现，贴边自动翻转。
- 覆盖 dock 与内容区：直角实色，`shadow-overlay` 朝内容；内容区为
  `bg-card`，Schema 树与检视器 dock 为 `bg-background`，以 `bg-seam` 分隔。
- 平面：控件 `rounded`，零投影，平级表面互不投影。

内嵌块的圆角比宿主小一档（8 → 4）；页签恒取直角；毛玻璃用于轻浮层与 Spotlight。

### 交互状态阶梯

所有可交互控件与列表行遵循同一套互斥状态阶梯，不互相覆盖：

- **悬停轻扫（Hover）**：`bg-foreground/5`（按钮、图标按钮、菜单项）；不得叠加在
  游标行上覆盖键盘游标高亮。
- **按下 / 锁存（Press / Latched）**：按下 `active:bg-foreground/10`，开关锁存态
  `bg-foreground/5 text-foreground`。
- **键盘游标（Active）**：选项列表的游标行（Combobox 的 `data-highlighted`；指针
  悬停同样驱动游标，行上没有独立的悬停轻扫层）用 `bg-accent`（圆角内嵌块），
  优先级高于悬停轻扫。
- **已选值（Selected）**：枚举型下拉的当前已选项用 `font-medium text-primary`，可与
  `active` 叠加。
- **不可用 / 计划中（Disabled / Muted）**：控件用 `opacity-50 pointer-events-none`，
  列表计划项用 `text-muted-foreground/60`（行本身不硬写 `text-foreground` 造成撞色）。
- **危险动作（Danger）**：文字 `text-error-text` + `hover:bg-error/10`，实底按钮
  `bg-error/85 hover:bg-error text-error-foreground`。

## 节奏

单行 chrome（界面框架条：页签条、菜单栏、dock 头、筛选条、页脚）与数据行共用 28px 行
高（`ROW_HEIGHT`）；行内控件可整体降一档到 24px，同一控件族必须同档；对话框与窗口标题
栏 36px 是唯一高一档的例外。图标分两类：行内图标（菜单项、按钮与徽章内嵌）跟随所在
文字档位——`text-xs` 配 `size-3`，高密度行与徽章配 `size-2.5`，状态面板与标题用
`size-4/5`；对象图标（树与列表中代表对象本身的图形）固定 `size-4`，可大于所在行的
文字。同类表面必须同档。数据区锁定 px，
chrome 区基于 rem；缩放时两区不同步是刻意的设计。

## 拖拽排序

只有两个模型，按宿主是否自己渲染行 DOM 选择：自渲染行的宿主（页签条、面板行列表）
用拖影加占位块加同级 FLIP 滑移（150ms/150ms）；虚拟网格（行按槽位渲染）用拖拽把手
全程高亮加槽位滑移，落位的行播放一次呼吸动画。第三种模型需要设计裁定。

## UI 英文文案

按钮、菜单项、对话框与窗口标题用 Title Case（短介词与冠词小写）；完整句子（提示、
toast、确认正文、占位符）用 sentence case；分区小标签的 ALL CAPS 由 CSS 的
`uppercase` 实现，文案源保持 Title Case。格式标识符小写（`csv`、`json`、`xlsx`）；
SQL 关键词短语保持原样（`is null`、`LIKE`）；专名保持原样（`Relvia`）。

## 图标语义

同一语义在整个应用使用同一个图标；新增动作先查本表，表里没有的语义新造图标后登记。
图标库以 lucide-vue-next 为单一来源，引入第二个库需要设计裁定；图标库没有的语义自行
绘制进 `components/icons/`，对齐 24 viewBox、2px 描边与 currentColor。进行中状态的光标
用原生 `cursor-progress`。映射：停止 CircleStop；进行中 Loader2 加 `animate-spin`；
刷新与重试 RotateCw；重置 RotateCcw；撤销 Undo2；提交 Check；删除 Trash2；复制
Copy；新增 Plus；主键 KeyRound；视图 ScanEye；视图组 Eye；编辑 SquarePen；展开与收起 ChevronRight 与
ChevronDown；上移与下移 ArrowUp 与 ArrowDown；警告与错误 TriangleAlert；打开或选择文件夹
FolderOpen；关闭 X；搜索 Search；打开连接 PlugZap；关闭连接 Unplug；表 Table；命令 Command。

树节点图标的颜色分两段：连接行的颜色说状态，其下各行（视图、视图组、表、列）的颜色说对象
类型。连接行的驱动品牌色＝已打开，muted＝未打开，error 红＝失败（唯一持续存在的失败
信号），Loader2＝打开中；库行取库金＝表名名单在手，muted（60%）＝名单在途或拉取失
败。对象类型色浅色取定值——表绿 `--icon-table`、库金 `--icon-db`、视图紫
`--icon-view`，深色取定值（表 `#6ecba4`、库 `#e5bb73`、视图 `#bc9bee`，与浅色
同色相提亮），主题包可整体覆盖这三个 token；列行无图标。形状说对象，徽章（PK、FK）与
可空斜体标记（NULL）说属性。

## 交互约定

- Esc 表示取消或关闭；Enter 表示确认或执行；Ctrl+Enter 运行光标所在的语句。
- 列表的搜索形态：常驻搜索框只设两处——Schema 树与列面板；其余列表不设——获得
  焦点后直接键入即筛选，左下角显示临时
  指示条。Schema 树搜索的行为细节（命中呈现、走行、焦点流转）归组件代码注释。
- 滚动条一律用标准细样式（`scrollbar-width: thin` 加 `scrollbar-color` 定 thumb
  颜色），不用 WebKit 自绘样式。
- 文本选择全局禁用；数据区与输入框豁免。
- 主区是二叉 pane 树：tab 内容组件不得假设自己独占主区。
- 禁用原生 `<select>` 与原生日期控件：OS 级弹层在 webview 壳里不可靠，一律用
  UiSelect 自绘。

## 补全弹窗契约

FilterBar 的补全与 CodeMirror 的补全共享同一契约：`rounded-md` 卡片（border 加
`shadow-2`）、内嵌圆角条目、accent 选中态、sans 字体（mono 只属于编辑器内容）、
max-h 14rem。CodeMirror 的 baseTheme 硬编码 monospace，须以同等优先级用
`var(--font-sans)` 覆盖；升级时复查其 autocomplete 包内的硬编码。

## 工程与验收

组件命名使用多个词；新原语放进 `components/ui/` 并登记到 Catalog 页；第三方组件的
样式以变量覆盖，升级时复查硬编码。chrome 层（布局、菜单、面板）的改动在验收时附
改动前后的截图。已知缺口：层级越界检测未入 audit。

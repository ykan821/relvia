/**
 * Workspace state: open tabs (table and query kinds) and the (future)
 * pane layout. Persisted to localStorage so a restart restores the
 * working set.
 */
import { defineStore } from 'pinia'
import { uuid } from '@/lib/id'
import { listConnections } from '@/api/connection'
import type { ReadoutEntry } from '@/lib/readout'

export interface TableTab {
  kind: 'table'
  id: string // connectionId: schema.table
  connectionId: string
  schema: string
  table: string
}

/** A free-form SQL editor tab; the schema is the execution context and
 *  can be switched in the tab itself. `sequence` numbers the title so
 *  parallel editors stay distinguishable. */
export interface QueryTab {
  kind: 'query'
  id: string
  sequence: number
  connectionId: string
  schema: string
  /** Seed text (a history-panel reopen); consumed by the editor's
   *  first mount — later edits live in the editor, not here. */
  initialSql?: string
}

/** The global ER canvas — a singleton tab (one canvas, any connections). */
export interface CanvasTab {
  kind: 'canvas'
  id: string
}

/** A table's structure editor tab; one per table (same table reuses the
 *  open tab), beside its data tab. */
export interface StructureTab {
  kind: 'structure'
  id: string // structure:connectionId:schema.table
  connectionId: string
  schema: string
  table: string
}

export type WorkspaceTab = TableTab | QueryTab | CanvasTab | StructureTab

/** The execution context a tab carries for a new query. */
export type QueryContext = Pick<DockContext, 'connectionId' | 'schema'>

/** The per-kind projections. */
function readTableContext(tab: TableTab | StructureTab): DockContext {
  return { connectionId: tab.connectionId, schema: tab.schema, table: tab.table }
}

function readQueryContext(tab: TableTab | QueryTab): QueryContext {
  return { connectionId: tab.connectionId, schema: tab.schema }
}

/** What each tab kind carries, one row per kind. A new kind states
 *  both cells here (or disclaims them with null) before it compiles:
 *  the tree highlight, the startup reveal, the dock follow, and the
 *  new-query context all read this one table. */
const tabContexts = {
  table: { table: readTableContext, query: readQueryContext },
  structure: { table: readTableContext, query: null },
  query: { table: null, query: readQueryContext },
  canvas: { table: null, query: null },
} satisfies {
  [Kind in WorkspaceTab['kind']]: {
    table: ((tab: TableTab | StructureTab) => DockContext) | null
    query: ((tab: TableTab | QueryTab) => QueryContext) | null
  }
}

/** The table a tab works on, read from its kind's row; null when the
 *  kind carries none (query, canvas). */
export function tableContextOf(tab: WorkspaceTab | undefined): DockContext | null {
  if (!tab) return null
  // Safe: the row is keyed by tab.kind, and a row's reader only sees
  // the kinds its cell declares.
  const read = tabContexts[tab.kind].table as ((tab: WorkspaceTab) => DockContext) | null
  return read ? read(tab) : null
}

/** The execution context a tab carries for a new query; null when the
 *  kind carries none (structure, canvas). */
export function queryContextOf(tab: WorkspaceTab | undefined): QueryContext | null {
  if (!tab) return null
  const read = tabContexts[tab.kind].query as ((tab: WorkspaceTab) => QueryContext) | null
  return read ? read(tab) : null
}

/** The inspected object of the right dock: captured when the dock opens, followed
 *  between table tabs, persisted with the dock's open state. */
export interface DockContext {
  connectionId: string
  schema: string
  table: string
}

/** The structure editor's latest completed apply — the inspector panels'
 *  refresh signal (a seq, not a flag: two applies of the same table
 *  must both re-fetch). Never persisted. */
export interface StructureApplied extends DockContext {
  seq: number
}

/** The right dock's internal views (the object inspector's sub-tabs). */
export type DockView = 'ddl' | 'info'

/** Focused-cell projection shown in the value editor; the owning tab
 *  writes it, the dock reads it — lifted out of the tab component when
 *  the preview became a shell-level panel. row/tabId/editable enable
 *  the return direction: an edit made in the dock routes back into
 *  the owning tab's edit buffer. */
export interface PreviewCell {
  row: number
  column: string
  type: string
  value: unknown
  /** Owning tab; set by table tabs (the only editable hosts). */
  tabId?: string
  /** False (or absent) on hosts that cannot edit — the dock stays
   *  read-only for them. */
  editable?: boolean
  /** 'insert' when the focused cell lives in the grid's trailing insert
   *  block (row is a display row; the host resolves it to the insert
   *  buffer by id, and the empty-text rule differs); absent = a current
   *  page row. */
  origin?: 'insert'
}

/** One dock-side edit, addressed to the owning tab's buffer. seq
 *  separates consecutive edits of the same cell. */
export interface PreviewEdit {
  tabId: string
  row: number
  column: string
  /** Raw text; empty string stages NULL on current rows (same rule as grid
   *  edits) and runs the insert empty-text rule on insert-block rows. */
  text: string
  seq: number
  /** Mirrors PreviewCell.origin — routes the edit to the right buffer. */
  origin?: 'insert'
}

const STORAGE_KEY = 'relvia.workspace'

/** A table the user opened — the empty panel's resume list. */
export interface RecentTableRef {
  connectionId: string
  schema: string
  table: string
  at: number
}

/** An executed statement — the empty panel's query history. */
export interface QueryHistoryEntry {
  sql: string
  connectionId: string
  schema: string
  at: number
}

interface PersistedState {
  tabs: WorkspaceTab[]
  activeTabId: string
  sidebarOpen: boolean
  sidebarWidth: number
  /** Right dock (panel views): exists only while a view is open;
   *  width persists so an opened layout stays as the user shaped it. */
  dockOpen: boolean
  dockWidth: number
  /** Which inspector sub-view the dock shows; a shape preference like
   *  width, so it persists too. */
  dockView: DockView
  /** The inspected object reopens with the dock: a restart restores the
   *  inspector as it stood, not contextless. */
  dockContext: DockContext | null
  /** The value editor's height; a start always opens it closed. */
  valueEditorHeight: number
  /** Resume lists for the empty panel — newest first, capped (see
   *  noteRecentTable / pushQueryHistory). */
  recentTables: RecentTableRef[]
  queryHistory: QueryHistoryEntry[]
}

/** Set when the last loadPersisted() found saved state it could not
 *  read — the store turns it into the reset notice. */
let loadPersistedCorrupted = false

/** A persisted dock context is trusted only when all three fields are
 *  strings; anything else reopens contextless. */
function dockContextOf(value: unknown): DockContext | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Partial<DockContext>
  if (
    typeof candidate.connectionId !== 'string' ||
    typeof candidate.schema !== 'string' ||
    typeof candidate.table !== 'string'
  ) {
    return null
  }
  return { connectionId: candidate.connectionId, schema: candidate.schema, table: candidate.table }
}

function loadPersisted(): PersistedState {
  loadPersistedCorrupted = false
  // Absent storage is a first launch, not a reset — quiet defaults. Only
  // a blob that exists and fails to parse counts as lost work.
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedState>
      // Tabs saved before the query kind existed carry no `kind`.
      const tabs = (parsed.tabs ?? []).map((tab) =>
        tab.kind === 'query' || tab.kind === 'canvas' || tab.kind === 'structure'
          ? tab
          : ({ ...tab, kind: 'table' } as TableTab),
      )
      return {
        tabs,
        activeTabId: parsed.activeTabId ?? '',
        sidebarOpen: parsed.sidebarOpen !== false,
        sidebarWidth: parsed.sidebarWidth ?? 240,
        dockOpen: parsed.dockOpen === true,
        dockWidth: parsed.dockWidth ?? 280,
        dockView: parsed.dockView === 'info' ? 'info' : 'ddl',
        dockContext: dockContextOf(parsed.dockContext),
        // The pre-rename key answers once: users who resized the old
        // dock keep their height across the rename.
        valueEditorHeight:
          parsed.valueEditorHeight ?? (parsed as { bottomHeight?: number }).bottomHeight ?? 120,
        recentTables: (parsed.recentTables ?? [])
          .filter(
            (entry) =>
              typeof entry.connectionId === 'string' &&
              typeof entry.schema === 'string' &&
              typeof entry.table === 'string',
          )
          .map((entry) => ({ ...entry, at: entry.at ?? 0 }))
          .slice(0, 8),
        queryHistory: (parsed.queryHistory ?? [])
          .filter(
            (entry) => typeof entry.sql === 'string' && typeof entry.connectionId === 'string',
          )
          .map((entry) => ({ ...entry, at: entry.at ?? 0 }))
          .slice(0, 50),
      }
    } catch {
      loadPersistedCorrupted = true
    }
  }
  return {
    tabs: [],
    activeTabId: '',
    sidebarOpen: true,
    sidebarWidth: 240,
    dockOpen: false,
    dockWidth: 280,
    dockView: 'ddl',
    dockContext: null,
    valueEditorHeight: 120,
    recentTables: [],
    queryHistory: [],
  }
}

export const useWorkspaceStore = defineStore('workspace', {
  state: (): PersistedState & {
    navigationStack: string[]
    tabFilters: Record<string, string>
    closeCount: number
    previewCell: PreviewCell | null
    previewEdit: PreviewEdit | null
    valueEditorOpen: boolean
    valueEditorFocusTick: number
    dockContext: DockContext | null
    structureApplied: StructureApplied | null
    tabStatus: Record<string, { busy: boolean; pending: number }>
    tabReadout: Record<string, ReadoutEntry | null>
    overlayRisk: number
    closeWindowRequested: boolean
    workspaceReset: boolean
  } => ({
    ...loadPersisted(),
    navigationStack: [], // tab back-history for the mouse back button
    tabFilters: {}, // jump-injected filters, one-shot per tab
    closeCount: 0, // bumps on every close; kept for store spec assertions
    previewCell: null, // focused-cell mirror for the value editor
    previewEdit: null, // editor→tab edit channel, consumed by the owning tab
    valueEditorOpen: false, // panel visibility; a start always opens closed
    valueEditorFocusTick: 0, // the open verb's focus request (never persisted)
    structureApplied: null, // the inspector panels' refresh signal (never persisted)
    tabStatus: {}, // per-tab busy/dirty for the tab strip (never persisted)
    tabReadout: {}, // per-tab status/SQL line shown in the window footer (never persisted)
    overlayRisk: 0, // window-level risk (the export window), outside any tab (never persisted)
    closeWindowRequested: false, // native-close handshake, answered by WorkspaceMain
    // The persisted state was unreadable and the session started from
    // scratch — the notice owes the user that fact (never persisted).
    workspaceReset: loadPersistedCorrupted,
  }),

  getters: {
    activeTab(state): WorkspaceTab | undefined {
      return state.tabs.find((tab) => tab.id === state.activeTabId)
    },
    /** Execution context for a new query: the active tab's when it has
     *  one, else the newest tab that does (canvas tabs carry none). */
    latestQueryContext(state): QueryContext | undefined {
      const direct = queryContextOf(state.tabs.find((tab) => tab.id === state.activeTabId))
      if (direct) return direct
      for (const tab of [...state.tabs].reverse()) {
        const context = queryContextOf(tab)
        if (context) return context
      }
      return undefined
    },
    /** A tab holds unsaved work — staged edits or a query in flight.
     *  The single predicate behind every close/discard guard. */
    tabAtRisk(state): (id: string) => boolean {
      return (id) => {
        const status = state.tabStatus[id]
        return !!status && (status.pending > 0 || status.busy)
      }
    },
    anyTabAtRisk(state): boolean {
      return this.tabs.some((tab) => this.tabAtRisk(tab.id)) || state.overlayRisk > 0
    },
    activeTabReadout(state): ReadoutEntry | null {
      return state.activeTabId ? (state.tabReadout[state.activeTabId] ?? null) : null
    },
    /** The bottom chrome the value editor clears on the active page:
     *  grid pages carry a verb bar (a 1.75rem button row over a 1px
     *  border); their status/SQL readout lives in the window footer.
     *  The pages themselves reserve the panel's height in their layout,
     *  so the grid's scrollbar stays flush above the panel. The other
     *  pages have no strip. Built in rem so the inset tracks UI scale
     *  above 100%, and derived from the active tab because pages stay
     *  mounted inside KeepAlive. */
    valueEditorInset(state): string {
      const kind = state.tabs.find((tab) => tab.id === state.activeTabId)?.kind
      return kind === 'table' || kind === 'structure' ? 'calc(1.75rem + 1px)' : '0px'
    },
  },

  actions: {
    persist(): void {
      // A full quota or blocked storage must not break the action that
      // called this — the session keeps its in-memory state; only the
      // cross-session restore degrades.
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            tabs: this.tabs,
            activeTabId: this.activeTabId,
            sidebarOpen: this.sidebarOpen,
            sidebarWidth: this.sidebarWidth,
            dockOpen: this.dockOpen,
            dockWidth: this.dockWidth,
            dockView: this.dockView,
            dockContext: this.dockContext,
            valueEditorHeight: this.valueEditorHeight,
            recentTables: this.recentTables,
            queryHistory: this.queryHistory,
          }),
        )
      } catch {
        // storage unavailable — the session state stands in
      }
    },

    /** The reset notice was seen: clear the flag and overwrite the
     *  unreadable blob with valid storage, so reloads stop noticing. */
    acknowledgeWorkspaceReset(): void {
      this.workspaceReset = false
      this.persist()
    },

    /** Activate a tab, recording the previous one for back navigation. */
    activateTab(tabId: string): void {
      if (tabId === this.activeTabId) return
      if (this.activeTabId) this.navigationStack.push(this.activeTabId)
      this.activeTabId = tabId
      this.previewCell = null // the bottom-dock mirror belongs to a tab's focus
      this.followDockContext()
      this.persist() // without this, a reload restores a stale active tab
    },

    /** Route a dock-side cell edit to the owning tab's buffer; the tab
     *  consumes and clears it. */
    stagePreviewEdit(edit: Omit<PreviewEdit, 'seq'>): void {
      this.previewEdit = { ...edit, seq: this.previewEdit ? this.previewEdit.seq + 1 : 1 }
    },

    /** The dock's edit event, unwrapped from the focused-cell mirror and
     *  routed to the owning tab (null when nothing is focused). */
    stagePreviewEditFromCell(text: string): void {
      const cell = this.previewCell
      if (!cell?.tabId) return
      this.stagePreviewEdit({
        tabId: cell.tabId,
        row: cell.row,
        column: cell.column,
        text,
        origin: cell.origin,
      })
    },

    /** Mouse-back navigation: pop the tab history. Returns the tab to
     *  activate, or null when there is nowhere to go back to. */
    backTab(): string | null {
      while (this.navigationStack.length > 0) {
        const candidate = this.navigationStack.pop() as string
        if (this.tabs.some((tab) => tab.id === candidate)) return candidate
      }
      return null
    },

    /** One-shot WHERE text for a tab (endpoint jump): consumed by the
     *  tab on arrival and replaced wholesale. */
    setTabFilter(tabId: string, whereText: string): void {
      this.tabFilters[tabId] = whereText
    },

    clearTabFilter(tabId: string): void {
      delete this.tabFilters[tabId]
    },

    /** Open a table tab (or activate it when already open). */
    openTable(connectionId: string, schema: string, table: string): void {
      const id = `${connectionId}:${schema}.${table}`
      const existing = this.tabs.find((tab) => tab.id === id)
      if (!existing) {
        this.tabs.push({ kind: 'table', id, connectionId, schema, table })
      }
      this.noteRecentTable(connectionId, schema, table)
      this.activateTab(id)
      this.persist()
    },

    /** Open a table's structure tab (or activate it when already open). */
    openStructure(connectionId: string, schema: string, table: string): void {
      const id = `structure:${connectionId}:${schema}.${table}`
      if (!this.tabs.some((tab) => tab.id === id)) {
        this.tabs.push({ kind: 'structure', id, connectionId, schema, table })
      }
      this.activateTab(id)
      this.persist()
    },

    /** Open a new query tab; every one is its own editor (no reuse).
     *  `initialSql` seeds the editor (a history reopen). */
    openQuery(connectionId: string, schema: string, initialSql = ''): void {
      const id = `query:${uuid()}`
      // Open-set-local numbering: one past the highest in use, so open
      // tabs never collide and the count restarts naturally once every
      // query tab is closed. Derived at open time, never persisted —
      // the number exists for the title, not as product state.
      const sequence =
        Math.max(
          0,
          ...this.tabs.filter((tab) => tab.kind === 'query').map((tab) => tab.sequence),
        ) + 1
      this.tabs.push({ kind: 'query', id, sequence, connectionId, schema, initialSql })
      this.activateTab(id)
      this.persist()
    },

    /** Record a table open for the empty panel's resume list (newest
     *  first, capped; callers persist alongside their own writes). */
    noteRecentTable(connectionId: string, schema: string, table: string): void {
      this.recentTables = [
        { connectionId, schema, table, at: Date.now() },
        ...this.recentTables.filter(
          (entry) =>
            !(
              entry.connectionId === connectionId &&
              entry.schema === schema &&
              entry.table === table
            ),
        ),
      ].slice(0, 8)
    },

    /** Record an executed statement for the empty panel's history
     *  (newest first, capped; a consecutive repeat refreshes its
     *  timestamp instead of piling up). */
    pushQueryHistory(sql: string, connectionId: string, schema: string): void {
      const trimmed = sql.trim()
      if (!trimmed) return
      const head = this.queryHistory[0]
      if (head && head.sql === trimmed && head.connectionId === connectionId) {
        head.at = Date.now()
        this.persist()
        return
      }
      this.queryHistory = [
        { sql: trimmed, connectionId, schema, at: Date.now() },
        ...this.queryHistory,
      ].slice(0, 50)
      this.persist()
    },

    /** New query on the best context available: the active tab's (or
     *  the newest contextful one), else the first connection's default
     *  database — the menu, Ctrl+T, and the strip's double-click stay
     *  alive with zero tabs open. */
    async newQuery(): Promise<void> {
      const context = this.latestQueryContext
      if (context) {
        this.openQuery(context.connectionId, context.schema)
        return
      }
      const first = (await listConnections())[0]
      if (first) this.openQuery(first.id, first.database)
    },

    /** Open (or activate) the ER canvas tab — there is only one. */
    openCanvas(): void {
      if (!this.tabs.some((tab) => tab.kind === 'canvas')) {
        this.tabs.push({ kind: 'canvas', id: 'canvas' })
      }
      this.activateTab('canvas')
      this.persist()
    },

    /** Switch a query tab's execution context (connection or schema). */
    setQueryContext(tabId: string, connectionId: string, schema: string): void {
      const tab = this.tabs.find((entry) => entry.id === tabId)
      if (tab?.kind !== 'query') return
      tab.connectionId = connectionId
      tab.schema = schema
      this.persist()
    },

    /** Move a tab to the given slot (drag-to-sort); callers persist. */
    moveTab(id: string, index: number): void {
      const from = this.tabs.findIndex((tab) => tab.id === id)
      if (from < 0 || from === index) return
      const [moved] = this.tabs.splice(from, 1)
      this.tabs.splice(index > from ? index - 1 : index, 0, moved)
    },

    closeTab(id: string): void {
      const index = this.tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      this.tabs.splice(index, 1)
      delete this.tabFilters[id]
      delete this.tabStatus[id]
      delete this.tabReadout[id]
      if (this.activeTabId === id) {
        const next = this.tabs[Math.min(index, this.tabs.length - 1)]
        this.activeTabId = next?.id ?? ''
        this.previewCell = null // closes bypass activateTab; same reset applies
        this.followDockContext()
      }
      this.closeCount++
      this.persist()
    },

    /** Batch close (close-others / close-to-the-right). Falls back to
     *  the first tab when the active one is among the closed. */
    closeTabs(ids: string[]): void {
      if (ids.length === 0) return
      const closing = new Set(ids)
      this.tabs = this.tabs.filter((tab) => !closing.has(tab.id))
      for (const id of ids) {
        delete this.tabFilters[id]
        delete this.tabStatus[id]
        delete this.tabReadout[id]
      }
      if (closing.has(this.activeTabId)) {
        this.activeTabId = this.tabs[0]?.id ?? ''
        this.previewCell = null // closes bypass activateTab; same reset applies
        this.followDockContext()
      }
      this.closeCount++
      this.persist()
    },

    /** Ids of every open tab scoped to a connection (excludes global tabs
     *  like the ER canvas). */
    connectionTabIds(connectionId: string): string[] {
      return this.tabs
        .filter((tab) => tab.kind !== 'canvas' && tab.connectionId === connectionId)
        .map((tab) => tab.id)
    },

    /** Tear down a connection's workspace surface: close its tabs and
     *  release the inspector dock if it was inspecting an object on that
     *  connection. */
    closeConnectionWorkspace(connectionId: string): void {
      const ids = this.connectionTabIds(connectionId)
      if (ids.length > 0) {
        const closing = new Set(ids)
        this.closeTabs(ids)
        this.navigationStack = this.navigationStack.filter((id) => !closing.has(id))
        if (this.previewCell?.tabId && closing.has(this.previewCell.tabId)) {
          this.previewCell = null
        }
        if (this.previewEdit && closing.has(this.previewEdit.tabId)) {
          this.previewEdit = null
        }
      }
      if (this.structureApplied?.connectionId === connectionId) {
        this.structureApplied = null
      }
      if (this.dockContext?.connectionId === connectionId) {
        this.dockContext = tableContextOf(this.activeTab)
        this.persist()
      }
    },

    /** Per-tab current status for the tab strip (busy sweep, dirty dot);
     *  owned by the mounted tab component, cleared on close. */
    setTabStatus(id: string, status: { busy: boolean; pending: number }): void {
      this.tabStatus[id] = status
    },

    clearTabStatus(id: string): void {
      delete this.tabStatus[id]
    },

    /** Per-tab readout entry (executed SQL, apply error, or status note)
     *  displayed in the window footer for the active tab. */
    setTabReadout(id: string, entry: ReadoutEntry | null): void {
      if (entry && entry.text !== '') this.tabReadout[id] = entry
      else delete this.tabReadout[id]
    },

    clearTabReadout(id: string): void {
      delete this.tabReadout[id]
    },

    /** Toggle the left database panel open or closed and persist. */
    toggleSidebar(): void {
      this.sidebarOpen = !this.sidebarOpen
      this.persist()
    },

    /** Ensure the left database panel is visible (e.g. reveal-in-tree). */
    openSidebar(): void {
      if (this.sidebarOpen) return
      this.sidebarOpen = true
      this.persist()
    },

    /** Clamp the sidebar width without persisting — the drag loop calls
     *  this every frame; persistence happens once on drag end. Only a
     *  floor here: the physical max (leave the main area its strip) is a
     *  render-time clamp in useSidebarResize. */
    setSidebarWidth(width: number): void {
      this.sidebarWidth = Math.max(180, width)
    },

    /** Same protocol for the right dock's drag loop. */
    setDockWidth(width: number): void {
      this.dockWidth = Math.max(200, width)
    },

    /** Switch the inspector's sub-view (DDL / table info). */
    setDockView(view: DockView): void {
      this.dockView = view
      this.persist()
    },

    /** Open the dock for a context. Every entry point (menu, top-bar
     *  toggle, tree) comes through here: an explicit context wins, else
     *  the active tab's table context, else the previously inspected
     *  object stays. */
    openDock(context?: DockContext): void {
      this.dockContext = context ?? tableContextOf(this.activeTab) ?? this.dockContext
      this.dockOpen = true
      this.persist()
    },

    /** While open, the inspector follows tabs carrying a table
     *  context; other tab kinds leave the inspected object alone. */
    followDockContext(): void {
      if (!this.dockOpen) return
      const context = tableContextOf(this.activeTab)
      if (context) this.dockContext = context
    },

    /** The structure editor applied statements to a table: the
     *  inspector panels showing that table re-fetch their DDL and info. */
    bumpStructureApplied(context: DockContext): void {
      this.structureApplied = { ...context, seq: (this.structureApplied?.seq ?? 0) + 1 }
    },

    /** Open/dismiss the dock; an opening persists the shape the user
     *  left it in, a dismiss only the width. Closing keeps the context
     *  for the session — reopening shows the last object without a
     *  flash of the hint. */
    toggleDock(): void {
      if (this.dockOpen) {
        this.dockOpen = false
        this.persist()
        return
      }
      this.openDock()
    },

    /** A floor here, the physical max at render (the overlay must not
     *  eat the main area). */
    setValueEditorHeight(height: number): void {
      this.valueEditorHeight = Math.max(72, height)
    },

    toggleValueEditor(): void {
      this.valueEditorOpen = !this.valueEditorOpen
      this.persist()
    },
    /** The value editor's one verb: open the panel and put the caret
     *  in its textarea — feedback exists in every panel state. */
    openValueEditor(): void {
      this.valueEditorOpen = true
      this.valueEditorFocusTick++
    },
    /** The verb-bar button's press: the button reads the panel's open
     *  state, so the press follows it — closed opens (with the caret),
     *  open closes. */
    pressValueEditor(): void {
      if (this.valueEditorOpen) this.toggleValueEditor()
      else this.openValueEditor()
    },
  },
})

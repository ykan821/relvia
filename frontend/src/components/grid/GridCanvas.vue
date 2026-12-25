<script setup lang="ts">
/**
 * The grid's canvas body: one bitmap glued to the viewport paints the
 * visible cells while rows stay out of the DOM. The scroll container
 * keeps its full content size, so native scrolling, the scrollbars
 * and the container-level event routing (press/click resolving
 * through `cellAt`) are untouched — the bitmap rides the scroll
 * offsets and repaints per frame.
 *
 * Paint inputs must be traceable: every state that alters the picture
 * flows through the paint watches below — the structural list, the
 * session-gated data pair, the fill-preview witness — or the live
 * scroll/resize listeners; a missed input means a stale bitmap. The
 * session gates exist because a plain edit's own staged flips paint
 * nothing: its text lives on the DOM editor above the bitmap.
 * Theme, dark-mode, UI-scale and font flips land on the
 * documentElement's class/style, watched by a MutationObserver that
 * invalidates the resolved-color caches and schedules a redraw.
 *
 * Colors come from a hidden probe element carrying the cells' exact
 * classes and color-mix recipes — computed styles hand back the
 * browser's own resolution (oklch, oklab mixing, alpha variants), so
 * the bitmap matches the stylesheet by construction.
 *
 * Layer order follows the stylesheet's paint rules: backdrop, row
 * bands, changed fills, the pane's opaque frozen backgrounds, then
 * the shadow-stack tints (selection/fill/ghost) and separators OVER
 * those backgrounds (box-shadows paint above the cell's own
 * background), then text (an open edit session's glyphs belong to
 * the DOM editor; checkbox and icon cells ride the DOM overlay
 * layer), and the pane-edge shadow.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { binaryLabel, cellDisplay, cellMarks, isBinaryValue } from '@/lib/cellDisplay'
import { frozenBgRecipe, mutedItalicOf } from './paint'
import { isMagnitudeType } from '@/lib/mysqlTypes'
import { densityRowHeight } from '@/lib/appearance'
import type { BodyDecorations, GridView, RowTone } from './contract'
import type { CellSet } from './cellSelection'

interface RowItem {
  index: number
  start: number
}

/** One column's resolved paint facts for a frame: the geometry (the
 *  ghost-floated x, the pane-clipped visible span) plus the facts the
 *  text pipeline used to pay per cell — the editor kind, the
 *  alignment heuristic, the identity marks, the font strings. */
interface ColumnPlan {
  view: GridView
  x: number
  left: number
  vw: number
  /** The visible span is trimmed on the left (pane edge or viewport
   *  left) — the only text that can spill without an explicit clip. */
  needsClip: boolean
  checkbox: boolean
  magnitude: boolean
  pk: boolean
  fk: boolean
  fontPlain: string
  fontItalic: string
}

const props = defineProps<{
  /** The scroll element — the bitmap glues to its live offsets and
   *  repaints on its scroll events. */
  viewport: HTMLElement | null
  rows: unknown[][]
  /** The rendered column set: the pinned pane in full plus the
   *  scrolled window (the same list Grid derives). */
  gridCells: GridView[]
  /** The virtual row window. */
  virtualRows: RowItem[]
  /** The content's scroll width — row bands and separators span the
   *  content, not the viewport (a narrow table must not stripe past
   *  its last column). */
  contentWidth: number
  focusedCell: { row: number; column: number } | null
  /** Whether an edit session is open. Its own staged flips paint
   *  nothing (the session gates in the paint watches below); the flag
   *  is those gates' witness. */
  editing: boolean
  /** The machine's row tones and column marks — the one projection
   *  every consumer reads. Its identity changes whenever a paint input
   *  (hover, focus, selection, the ghost column's name) moves. */
  decorations: BodyDecorations
  /** The fill draft's text override — the machine query every cell
   *  routes its value through. */
  previewText: (row: number, index: number, value: unknown) => unknown
  /** The edit draft's current text — a paint-input witness only: the
   *  fill preview resolves through `previewText`, which reads the
   *  draft. Its keystrokes schedule a repaint only while the last
   *  painted frame showed a pending cell (the watch below). */
  fillDraft: string
  /** Column-kind probes: either kind skips the bitmap's text (the
   *  overlay layer paints them). The checkbox kind is the contract's
   *  column-level probe (row null); the icon presence follows the
   *  value and stays per-cell. */
  isCheckboxCell: (row: number | null, column: number) => boolean
  isIconCell: (row: number, column: number) => boolean
  /** The selection box's ownership per zone: while a box element paints
   *  a contiguous range, its cells skip the per-cell tint — the
   *  handoff these flags name. */
  boxPaintsPane: boolean
  boxPaintsScrolled: boolean
  /** The pane-edge shadow draws only while the grid can scroll. */
  paneScrolls: boolean
  /** The floating column during a header drag: its name and its
   *  floating left (grab base + live ghost dx) in content coordinates. */
  ghost: { name: string; left: number } | null
  changedCells?: CellSet
  findQuery?: string
  activeFindCell?: { row: number; column: number } | null
}>()

const settings = useSettingsStore()
const canvasEl = ref<HTMLCanvasElement | null>(null)
const probeEl = ref<HTMLElement | null>(null)

// --- theme inputs -------------------------------------------------------

/** Bumped whenever the documentElement's class or style flips (dark
 *  mode, theme packs, UI scale, font stacks, grid-line strength) —
 *  the palette rebuilds and the bitmap repaints. */
const themeEpoch = ref(0)
let themeObserver: MutationObserver | null = null
let fontObserver: ResizeObserver | undefined
let dprMedia: MediaQueryList | null = null

const onThemeFlip = (): void => {
  mixCache.clear()
  fitCache.clear()
  widthCache.clear()
  paletteCache = null
  themeEpoch.value++
  schedule()
}

const onDprFlip = (): void => {
  armDpr()
  schedule()
}

function armDpr(): void {
  dprMedia?.removeEventListener('change', onDprFlip)
  dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
  dprMedia.addEventListener('change', onDprFlip)
}

onMounted(() => {
  document.fonts?.addEventListener('loadingdone', onThemeFlip)
  // The root mutation starts the font transition. The probe's 1em width
  // tracks the size actually used by the editor, including the final frame.
  const font = probeEl.value?.querySelector('[data-pal="font"]')
  if (font) {
    fontObserver = new ResizeObserver(onThemeFlip)
    fontObserver.observe(font)
  }
  themeObserver = new MutationObserver(onThemeFlip)
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  })
  armDpr()
})

// --- palette ------------------------------------------------------------

interface Palette {
  backdrop: string
  foreground: string
  nullForeground: string
  fkForeground: string
  rowLine: string
  columnLine: string
  font: string
  fontSize: number
  /** The data font's line-box half (TextMetrics font bounding box):
   *  the canvas places its glyphs by the same half-leading rule the
   *  DOM editor's line-height follows, so the focused input and the
   *  bitmap agree on where the text sits (the ink-measured parity the
   *  px text rhythm established). Bold and italic share the em box —
   *  one measurement serves every variant. */
  fontAscent: number
  fontDescent: number
  /** Scrolled cells: the translucent row-tone fills. */
  tone: { deleted: string; moved: string; focused: string; hovered: string }
  zebra: string
  changed: string
  changedCorner: string
  findText: string
  findTextActive: string
  findBorder: string
  findBorderActive: string
  findHitInk: string
  /** The shadow stack's tints and lines (mix recipes, resolved). */
  selectionTint: string
  focusTint: string
  pendingTint: string
  ghostTint: string
  boundary: string
  paneEdge: string
}

let paletteCache: Palette | null = null

/** Recipe strings resolve to their computed value once each. The
 *  cache clears with the palette: the same recipe resolves
 *  differently under another theme, so a stale entry would outlive
 *  the flip. */
const mixCache = new Map<string, string>()

function resolveColor(recipe: string): string {
  const cached = mixCache.get(recipe)
  if (cached) return cached
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  probe.style.backgroundColor = recipe
  const resolved = getComputedStyle(probe).backgroundColor
  mixCache.set(recipe, resolved)
  return resolved
}

/** Foreground tokens resolve through the `color` property the same
 *  way the background recipes go through backgroundColor. */
function resolveForegroundColor(recipe: string): string {
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  probe.style.color = recipe
  return getComputedStyle(probe).color
}

// A scratch context for the font's line-box metrics; the bitmap's own
// context works too, but the palette can build before the first draw.
let metricsCtx: CanvasRenderingContext2D | null = null

/** The data font's ascent and descent, as the layout engine reports
 *  them — the same numbers a line box's half-leading divides. */
function fontBoxMetrics(fontStyle: CSSStyleDeclaration): { fontAscent: number; fontDescent: number } {
  metricsCtx ??= document.createElement('canvas').getContext('2d')
  if (!metricsCtx) return { fontAscent: Number.parseFloat(fontStyle.fontSize) || 0, fontDescent: 0 }
  metricsCtx.font = `${Number.parseFloat(fontStyle.fontSize)}px ${fontStyle.fontFamily}`
  const metrics = metricsCtx.measureText('0')
  return {
    fontAscent: metrics.fontBoundingBoxAscent,
    fontDescent: metrics.fontBoundingBoxDescent,
  }
}

function palette(): Palette {
  if (paletteCache) return paletteCache
  const probe = probeEl.value
  if (!probe) throw Error('palette probe missing')
  const fontStyle = getComputedStyle(probe.querySelector<HTMLElement>('[data-pal="font"]')!)
  mixCache.clear()
  fitCache.clear()
  widthCache.clear()
  // Text tokens live on `color`, the line tokens on their border side;
  // everything else is a background.
  const read = (
    name: string,
    property: 'backgroundColor' | 'color' | 'borderBottomColor' | 'borderLeftColor' = 'backgroundColor',
  ): string =>
    getComputedStyle(probe.querySelector<HTMLElement>(`[data-pal="${name}"]`)!)[property]
  const stack = (base: string, token: string, part: number): string =>
    resolveColor(`color-mix(in oklab, ${token} ${part}%, ${base})`)
  const value: Palette = {
    // The grid root paints bg-card; the backdrop must match it, not
    // the app shell's --background.
    backdrop: read('backdrop'),
    foreground: read('foreground', 'color'),
    nullForeground: read('nullForeground', 'color'),
    fkForeground: resolveForegroundColor('var(--primary)'),
    rowLine: read('rowLine', 'borderBottomColor'),
    columnLine: read('columnLine', 'borderLeftColor'),
    font: fontStyle.fontFamily,
    fontSize: Number.parseFloat(fontStyle.fontSize),
    ...fontBoxMetrics(fontStyle),
    tone: {
      deleted: read('deleted'),
      moved: read('moved'),
      focused: resolveColor('color-mix(in oklab, var(--primary) 10%, transparent)'),
      hovered: read('hovered'),
    },
    zebra: read('zebra'),
    changed: read('changed'),
    changedCorner: resolveColor('var(--warning)'),
    findText: resolveColor('var(--find-hit-fill)'),
    findTextActive: resolveColor('var(--find-hit-fill-active)'),
    findBorder: resolveColor('var(--find-hit-border)'),
    findBorderActive: resolveColor('var(--find-hit-border-active)'),
    findHitInk: resolveColor('var(--find-hit-ink)'),
    selectionTint: stack('transparent', 'var(--primary)', 10),
    focusTint: stack('transparent', 'var(--primary)', 25),
    pendingTint: stack('transparent', 'var(--primary)', 7),
    ghostTint: stack('transparent', 'var(--primary)', 5),
    boundary: stack('transparent', 'var(--primary)', 100),
    paneEdge: stack('transparent', 'var(--foreground)', 30),
  }
  paletteCache = value
  return value
}

/** A frozen cell's opaque background — the shared recipe (grid/paint)
 *  resolved to its computed value; resolveColor caches per recipe
 *  string, so each combination costs one resolution. */
function frozenBg(
  tone: RowTone | null,
  zebra: boolean,
  fillPending: boolean,
  changed: boolean,
): string {
  return resolveColor(frozenBgRecipe(tone, zebra, fillPending, changed))
}

// --- paint inputs -------------------------------------------------------

/** The structural paint inputs: any flip redraws. Data and draft
 *  inputs split out below — their flips can be invisible mid-session.
 *  A new input joins here or the bitmap goes stale. */
const paintInputs = computed(() => [
  props.gridCells,
  props.virtualRows,
  props.focusedCell,
  props.editing,
  props.decorations,
  props.ghost,
  props.contentWidth,
  props.findQuery,
  props.activeFindCell,
  densityRowHeight.value,
  settings.nullStyle,
  settings.rowStripe,
  themeEpoch.value,
])
watch(paintInputs, schedule)

/** Whether the last painted frame showed any fill-pending cell — the
 *  picture's own witness, not the session's (pending cells offscreen
 *  paint nothing). Assigned at the end of the shadow-stack layer,
 *  which walks every visible cell. */
let paintedPending = false

/** Staged-data flips during a plain single-cell edit paint nothing:
 *  the native input draws the draft throughout the edit session.
 *  The commit's flip lands after `editing` has cleared,
 *  so it repaints; a host replacing data mid-session bumps dataEpoch,
 *  which aborts the session before its rows arrive. */
watch([() => props.rows, () => props.changedCells], () => {
  if (props.editing && !paintedPending) return
  schedule()
})

/** The fill preview's text moves per keystroke, and only a frame with
 *  pending cells shows it: a fill session publishes nothing per
 *  keystroke, so this witness is the one signal its typing needs. */
watch(() => props.fillDraft, () => {
  if (paintedPending) schedule()
})

// --- draw ---------------------------------------------------------------

let raf = 0

function schedule(): void {
  if (raf) return
  raf = requestAnimationFrame(() => {
    raf = 0
    draw()
  })
}

const CELL_PADDING = 8
const ELLIPSIS = '…'

/** Measured widths per (font variant, text): every visible cell paid
 *  a measureText per frame just to learn its text fits. The variant
 *  prefix keeps italic and bold widths apart; the cache clears with
 *  the palette, whose font is part of what it measures. */
const widthCache = new Map<string, number>()

function textWidth(ctx: CanvasRenderingContext2D, variant: string, text: string): number {
  const key = variant + '\u0000' + text
  let width = widthCache.get(key)
  if (width === undefined) {
    width = ctx.measureText(text).width
    if (widthCache.size > 4000) widthCache.clear()
    widthCache.set(key, width)
  }
  return width
}

/** The truncate contract: cut to fit and close with an ellipsis.
 *  Overflow re-measures per candidate length — the widths come from
 *  the cache above, and the fitted result caches per (variant, text,
 *  width) until the next palette rebuild changes the font. The
 *  caller has set ctx.font to the variant's own. */
const fitCache = new Map<string, string>()

function fitText(
  ctx: CanvasRenderingContext2D,
  variant: string,
  text: string,
  maxWidth: number,
): string {
  if (textWidth(ctx, variant, text) <= maxWidth) return text
  const key = variant + '\u0000' + text + '\u0000' + maxWidth
  const cached = fitCache.get(key)
  if (cached) return cached
  const suffix = textWidth(ctx, variant, ELLIPSIS)
  let keep = text.length
  while (keep > 0 && textWidth(ctx, variant, text.slice(0, keep)) + suffix > maxWidth) keep--
  const fitted = text.slice(0, keep) + ELLIPSIS
  if (fitCache.size > 2000) fitCache.clear()
  fitCache.set(key, fitted)
  return fitted
}

/** Display text per row array: the string pipeline runs per cell per
 *  frame, and its garbage was a measured GC spike. The row array's
 *  identity is the invalidation — hosts replace the array on edit —
 *  and the NULL style rides alongside as a second key part. Fill
 *  draft previews bypass the cache: their text moves per keystroke. */
const textCache = new WeakMap<unknown[], { style: string; text: string[] }>()

function displayedText(index: number, view: GridView, pending: boolean): string {
  const row = props.rows[index]
  if (!row || pending) {
    const value = props.previewText(index, view.index, row?.[view.index] ?? null)
    return isBinaryValue(value)
      ? binaryLabel(value)
      : cellMarks(cellDisplay(value, settings.nullStyle))
  }
  let entry = textCache.get(row)
  if (!entry || entry.style !== settings.nullStyle) {
    entry = { style: settings.nullStyle, text: [] }
    textCache.set(row, entry)
  }
  let cached = entry.text[view.index]
  if (cached === undefined) {
    const value = row[view.index] ?? null
    cached = isBinaryValue(value)
      ? binaryLabel(value)
      : cellMarks(cellDisplay(value, settings.nullStyle))
    entry.text[view.index] = cached
  }
  return cached
}

/**
 * Check changes to text placement against the input in Grid.vue. At 150%
 * display scale, resize the grid by one CSS pixel at a time, then scroll
 * and select part of a hyphenated value in both pinned and scrolling columns.
 * Strokes should stay sharp and the text should stay put when editing starts.
 */
function draw(): void {
  const canvas = canvasEl.value
  const el = props.viewport
  if (!canvas || !el) return
  const width = el.clientWidth
  const height = el.clientHeight
  if (!width || !height) return
  // The bitmap starts at a snapped position, but the input keeps the
  // viewport's fractional CSS offset. Apply that difference to text only.
  const viewportLeft = el.getBoundingClientRect().left
  const textOffset = viewportLeft - Math.round(viewportLeft)
  const dpr = window.devicePixelRatio || 1
  const bw = Math.round(width * dpr)
  const bh = Math.round(height * dpr)
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw
    canvas.height = bh
  }
  // At 150% scale, 1161 CSS pixels need 1742 bitmap pixels. Fitting them
  // back into 1741.5 pixels can blur every glyph. If the observed pixel
  // size matches the CSS size within rounding, layout snaps before display
  // scaling. Use the transform below to preserve the fractional remainder.
  const pixels = observed?.devicePixelContentBoxSize?.[0]
  const cssSnapped =
    dpr !== 1 && observed && pixels && Math.abs(pixels.inlineSize - observed.contentRect.width) <= 1
  canvas.style.width = (cssSnapped ? width : bw / dpr) + 'px'
  canvas.style.height = (cssSnapped ? height : bh / dpr) + 'px'
  // An opaque surface lets the browser use subpixel antialiasing like the
  // input where supported. Paint the entire backdrop before drawing text.
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) return
  const pal = palette()
  // Translate and paint with the same whole-device-pixel offset so scrolling
  // at fractional display scales doesn't resample the text between pixels.
  const scrollLeft = Math.round(el.scrollLeft * dpr) / dpr
  const scrollTop = Math.round(el.scrollTop * dpr) / dpr
  // Sticky cells stay at the viewport edge even when the bitmap shifts.
  const pinnedTextOffset = textOffset + (el.scrollLeft - scrollLeft)
  const scale = cssSnapped ? ` scale(${bw / (width * dpr)}, ${bh / (height * dpr)})` : ''
  canvas.style.transform = `translate(${scrollLeft}px, ${scrollTop}px)${scale}`
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  // Match the input's baseline before applying the scroll offset. An odd
  // pixel of extra line spacing belongs below the text.
  const rowHeight = densityRowHeight.value
  ctx.textBaseline = 'alphabetic'
  const textBase = Math.floor((rowHeight + pal.fontAscent - pal.fontDescent) / 2)
  // Row bands and separators span the content, not the viewport.
  const span = Math.max(0, Math.min(width, props.contentWidth - scrollLeft))

  // The pane's right edge: scrolled columns clip against it, under
  // the pane's opaque paint.
  let paneRight = 0
  for (const view of props.gridCells) {
    if (view.pinned) paneRight = Math.max(paneRight, view.left + view.width)
  }
  // One column's resolved paint facts, built once per frame: the
  // geometry (ghost-floated x, pane-clipped visible span) and the
  // column-level facts the text pipeline paid per cell — the editor
  // kind (the contract's column-level probe), the alignment
  // heuristic, the identity marks, the font strings.
  const plans: ColumnPlan[] = props.gridCells.map((view) => {
    const x =
      props.ghost && view.column.name === props.ghost.name
        ? props.ghost.left - (view.pinned ? 0 : scrollLeft)
        : view.pinned
          ? view.left
          : view.left - scrollLeft
    const left = view.pinned ? x : Math.max(x, paneRight)
    const marks = props.decorations.columnMarks(view.index)
    const pk = marks.includes('primary-key')
    const size = `${pal.fontSize}px ${pal.font}`
    return {
      view,
      x,
      left,
      vw: view.pinned ? view.width : x + view.width - left,
      needsClip: !view.pinned && left > x,
      checkbox: props.isCheckboxCell(null, view.index),
      magnitude: isMagnitudeType(view.column.type),
      pk,
      fk: marks.includes('foreign-key'),
      fontPlain: pk ? `600 ${size}` : size,
      fontItalic: pk ? `italic 600 ${size}` : `italic ${size}`,
    }
  })

  // Layer 1 — backdrop and row bands: the tone, else the zebra stripe.
  // The border sits inside the row box, so the band is one pixel short.
  ctx.fillStyle = pal.backdrop
  ctx.fillRect(0, 0, bw / dpr, bh / dpr)
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + rowHeight <= 0 || y >= height) continue
    const index = row.index
    const tone = props.decorations.rowTone(index)
    const zebra = !tone && settings.rowStripe && index % 2 === 1
    const fill = tone
      ? tone === 'row-deleted'
        ? pal.tone.deleted
        : tone === 'row-moved'
          ? pal.tone.moved
          : tone === 'row-focused'
            ? pal.tone.focused
            : pal.tone.hovered
      : zebra
        ? pal.zebra
        : null
    if (fill && span > 0) {
      ctx.fillStyle = fill
      ctx.fillRect(0, y, span, rowHeight - 1)
    }
  }

  // Layer 2 — the scrolled cells' changed tint, stacked over the band
  // the same way the cell class stacks over the row's. Under-pane
  // portions are covered by the pane's opaque backgrounds below.
  if (props.changedCells) {
    ctx.fillStyle = pal.changed
    for (const plan of plans) {
      if (plan.view.pinned) continue // frozen cells tint via their own recipe
      if (plan.vw <= 0 || plan.left >= width) continue
      for (const row of props.virtualRows) {
        const y = row.start - scrollTop
        if (y + rowHeight <= 0 || y >= height) continue
        if (props.changedCells.get(row.index)?.has(plan.view.index)) {
          ctx.fillRect(plan.left, y, plan.vw, rowHeight - 1)
        }
      }
    }
  }

  // Layer 3 — the pane's opaque frozen backgrounds, checkbox and icon
  // cells included (they skip only the text): everything the pane
  // covers must not leak the scrolled content sliding beneath.
  for (const plan of plans) {
    if (!plan.view.pinned) continue
    if (plan.x + plan.view.width <= 0 || plan.x >= width) continue
    for (const row of props.virtualRows) {
      const y = row.start - scrollTop
      if (y + rowHeight <= 0 || y >= height) continue
      const index = row.index
      const tone = props.decorations.rowTone(index)
      const zebra = !tone && settings.rowStripe && index % 2 === 1
      ctx.fillStyle = frozenBg(
        tone,
        zebra,
        props.decorations.isMarked(index, plan.view.index, 'fill-pending'),
        props.changedCells?.get(index)?.has(plan.view.index) ?? false,
      )
      ctx.fillRect(plan.x, y, plan.view.width, rowHeight - 1)
    }
  }

  // Layer 3b — staged-edit corner triangles (top-left 5×5px amber dog-ear)
  // over both scrolled and pinned cells, staying clear of text and
  // transient find borders.
  if (props.changedCells) {
    ctx.fillStyle = pal.changedCorner
    for (const plan of plans) {
      if (plan.vw <= 0 || plan.left >= width) continue
      const cornerX = plan.x
      if (!plan.view.pinned && cornerX + 5 <= paneRight) continue
      for (const row of props.virtualRows) {
        const y = row.start - scrollTop
        if (y + rowHeight <= 0 || y >= height) continue
        if (props.changedCells.get(row.index)?.has(plan.view.index)) {
          const left = Math.max(cornerX, plan.left)
          const right = Math.min(cornerX + 5, plan.left + plan.vw)
          if (right <= left) continue
          ctx.beginPath()
          ctx.moveTo(left, y)
          ctx.lineTo(right, y)
          ctx.lineTo(left, y + (right - left))
          ctx.closePath()
          ctx.fill()
        }
      }
    }
  }

  // Layer 4 — the shadow stack's fills and boundary lines, painted
  // above the backgrounds, the paint order box-shadows follow in CSS:
  // per-cell selection tint where no box element owns the
  // range, the fill draft's tint, the ghost column's tint.
  const painted = (plan: ColumnPlan): boolean =>
    plan.view.pinned ? !props.boxPaintsPane : !props.boxPaintsScrolled
  const marked = (r: number, c: number): boolean => props.decorations.isMarked(r, c, 'selected')
  let pendingSeen = false
  for (const plan of plans) {
    if (plan.vw <= 0 || plan.left >= width) continue
    for (const row of props.virtualRows) {
      const y = row.start - scrollTop
      if (y + rowHeight <= 0 || y >= height) continue
      if (painted(plan) && marked(row.index, plan.view.index)) {
        ctx.fillStyle = pal.selectionTint
        ctx.fillRect(plan.left, y, plan.vw, rowHeight - 1)
        ctx.fillStyle = pal.boundary
        if (!marked(row.index - 1, plan.view.index)) ctx.fillRect(plan.left, y, plan.vw, 1)
        if (!marked(row.index + 1, plan.view.index))
          ctx.fillRect(plan.left, y + rowHeight - 2, plan.vw, 1)
        if (!marked(row.index, plan.view.index - 1)) ctx.fillRect(plan.x, y, 1, rowHeight - 1)
        if (!marked(row.index, plan.view.index + 1))
          ctx.fillRect(plan.x + plan.view.width - 1, y, 1, rowHeight - 1)
      }
      if (props.decorations.isMarked(row.index, plan.view.index, 'fill-pending')) {
        pendingSeen = true
        ctx.fillStyle = pal.pendingTint
        ctx.fillRect(plan.left, y, plan.vw, rowHeight - 1)
      }
      // Paint beneath the glyphs so focus never tints the ink.
      if (
        props.focusedCell?.column === plan.view.index &&
        props.focusedCell.row === row.index &&
        !props.editing &&
        !plan.checkbox &&
        !props.isIconCell(row.index, plan.view.index)
      ) {
        ctx.fillStyle = pal.focusTint
        ctx.fillRect(plan.left, y, plan.vw, rowHeight - 1)
      }
    }
    if (props.ghost && plan.view.column.name === props.ghost.name) {
      ctx.fillStyle = pal.ghostTint
      ctx.fillRect(plan.left, 0, plan.vw, height)
    }
  }
  paintedPending = pendingSeen

  // Layer 5 — separators: every row's bottom line and every column's
  // left edge but the first (the pane's own internals included — the
  // opaque backgrounds must not erase them).
  ctx.fillStyle = pal.rowLine
  for (const row of props.virtualRows) {
    const y = row.start - scrollTop
    if (y + rowHeight <= 0 || y >= height) continue
    if (span > 0) ctx.fillRect(0, y + rowHeight - 1, span, 1)
  }
  ctx.fillStyle = pal.columnLine
  for (const plan of plans) {
    if (plan.view.left === 0) continue
    const x = plan.x + 0.5
    if (x < paneRight && !plan.view.pinned) continue
    if (x < 0 || x >= width) continue
    ctx.fillRect(x, 0, 1, height)
  }

  // Layer 6 — text, one column at a time: the column-kind probes, the
  // identity marks, the fonts and the alignment resolve once per
  // column, and the straddling column's clip covers its rows in one
  // save/restore. The input draws the active draft.
  // Checkbox columns ride the DOM overlay layer whole;
  // icon cells stay a per-cell probe (their presence follows the
  // value).
  const findNeedle = props.findQuery ? props.findQuery.toLowerCase() : ''
  const hlTopOffset = Math.max(2, (rowHeight - pal.fontAscent - pal.fontDescent) / 2 - 1)
  const hlHeight = Math.min(rowHeight - 4, pal.fontAscent + pal.fontDescent + 2)
  for (const plan of plans) {
    if (plan.checkbox || plan.vw <= 0 || plan.left >= width) continue
    const view = plan.view
    const focusRow =
      props.focusedCell?.column === view.index ? (props.focusedCell?.row ?? -1) : -1
    const columnAlign = plan.magnitude ? 'right' : 'left'
    ctx.textAlign = columnAlign
    // Anchor at the cell's full x — the pane clip trims the under-pane
    // glyphs exactly as the pane's opaque paint covers them.
    const textX = plan.x + (view.pinned ? pinnedTextOffset : textOffset) +
      (plan.magnitude ? view.width - CELL_PADDING : CELL_PADDING)
    // The font is assigned only on change: a column's cells usually
    // share one variant, so the per-cell assignment collapses to a
    // couple per column. Scoped to the column — the clip's restore
    // reverts the canvas state this tracker mirrors.
    let font = ''
    if (plan.needsClip) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(plan.left, 0, plan.vw, height)
      ctx.clip()
    }
    for (const row of props.virtualRows) {
      const y = row.start - scrollTop
      if (y + rowHeight <= 0 || y >= height) continue
      const index = row.index
      // The input draws even an unchanged draft. Splitting text and selection
      // across two renderers can change glyphs as the selection moves.
      if (index === focusRow && props.editing) continue
      if (props.isIconCell(index, view.index)) continue
      const value = props.previewText(index, view.index, props.rows[index]?.[view.index] ?? null)
      const text = displayedText(
        index,
        view,
        props.decorations.isMarked(index, view.index, 'fill-pending'),
      )
      if (!text) continue
      const mutedItalic = mutedItalicOf(value, settings.nullStyle)
      const textFill = mutedItalic
        ? pal.nullForeground
        : plan.fk
          ? pal.fkForeground
          : pal.foreground
      const want = mutedItalic ? plan.fontItalic : plan.fontPlain
      if (want !== font) {
        ctx.font = want
        font = want
      }
      const variant = mutedItalic ? (plan.pk ? 'ib' : 'i') : plan.pk ? 'b' : ''
      const shown = fitText(ctx, variant, text, view.width - CELL_PADDING * 2)
      const isFindHit = findNeedle !== '' && text.toLowerCase().includes(findNeedle)
      const isCurrentHit =
        isFindHit &&
        props.activeFindCell?.row === index &&
        props.activeFindCell?.column === view.index
      const shownLower = isFindHit ? shown.toLowerCase() : ''
      const hasShownHit = shownLower.includes(findNeedle)
      if (isFindHit && hasShownHit) {
        const startX = plan.magnitude ? textX - textWidth(ctx, variant, shown) : textX
        ctx.fillStyle = isCurrentHit ? pal.findTextActive : pal.findText
        let from = 0
        while (true) {
          const hitAt = shownLower.indexOf(findNeedle, from)
          if (hitAt === -1) break
          const preW = hitAt > 0 ? ctx.measureText(shown.slice(0, hitAt)).width : 0
          const hitW = ctx.measureText(shown.slice(hitAt, hitAt + findNeedle.length)).width
          ctx.fillRect(startX + preW, y + hlTopOffset, hitW, hlHeight)
          from = hitAt + findNeedle.length
        }
      }
      ctx.fillStyle = textFill
      ctx.fillText(shown, textX, y + textBase)
      // The active match's ink flips to the token's contrast color —
      // the fluorescent fill alone doesn't single the cell out.
      if (isCurrentHit && hasShownHit) {
        const startX = plan.magnitude ? textX - textWidth(ctx, variant, shown) : textX
        ctx.fillStyle = pal.findHitInk
        // The slice x is left-anchored (startX + preW): draw with 'left' —
        // the column's right-align would stamp each slice a width to the
        // left of its fluorescent fill.
        ctx.textAlign = 'left'
        let from = 0
        while (true) {
          const hitAt = shownLower.indexOf(findNeedle, from)
          if (hitAt === -1) break
          const preW = hitAt > 0 ? ctx.measureText(shown.slice(0, hitAt)).width : 0
          ctx.fillText(shown.slice(hitAt, hitAt + findNeedle.length), startX + preW, y + textBase)
          from = hitAt + findNeedle.length
        }
        ctx.textAlign = columnAlign
      }
      if (isFindHit) {
        const bw = isCurrentHit ? 2 : 1
        ctx.strokeStyle = isCurrentHit ? pal.findBorderActive : pal.findBorder
        ctx.lineWidth = bw
        ctx.strokeRect(plan.x + bw / 2, y + bw / 2, view.width - bw, rowHeight - 1 - bw)
      }
      if (plan.fk) {
        // The dashed underline sits on the text baseline, two pixels
        // below it (the DOM's underline-offset-2).
        const labelWidth = textWidth(ctx, variant, shown)
        ctx.strokeStyle = pal.fkForeground
        ctx.lineWidth = 1
        ctx.setLineDash([2, 2])
        ctx.beginPath()
        const from = plan.magnitude ? textX - labelWidth : textX
        const underY = y + textBase + 2
        ctx.moveTo(from + 0.5, underY)
        ctx.lineTo(from + labelWidth + 0.5, underY)
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
    if (plan.needsClip) ctx.restore()
  }

  // Layer 7 — the pane-edge shadow sits above the scrolled text (the
  // pinned cells' box-shadow floats over the sliding content).
  if (props.paneScrolls && paneRight > 0 && paneRight < width) {
    const gradient = ctx.createLinearGradient(paneRight, 0, paneRight + 4, 0)
    gradient.addColorStop(0, pal.paneEdge)
    gradient.addColorStop(1, 'transparent')
    ctx.fillStyle = gradient
    ctx.fillRect(paneRight, 0, 4, height)
  }

}

// --- wiring -------------------------------------------------------------

let observer: ResizeObserver | undefined
let observed: ResizeObserverEntry | undefined

watch(
  () => props.viewport,
  (el, previous) => {
    if (previous) {
      previous.removeEventListener('scroll', schedule)
      observer?.unobserve(previous)
    }
    observed = undefined
    if (!el) return
    el.addEventListener('scroll', schedule, { passive: true })
    observer ??= new ResizeObserver(([entry]) => {
      observed = entry
      schedule()
    })
    observer.observe(el, {
      box: typeof ResizeObserverEntry !== 'undefined' &&
        'devicePixelContentBoxSize' in ResizeObserverEntry.prototype
        ? 'device-pixel-content-box'
        : 'content-box',
    })
    schedule()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  if (raf) cancelAnimationFrame(raf)
  props.viewport?.removeEventListener('scroll', schedule)
  observer?.disconnect()
  document.fonts?.removeEventListener('loadingdone', onThemeFlip)
  fontObserver?.disconnect()
  themeObserver?.disconnect()
  dprMedia?.removeEventListener('change', onDprFlip)
})
</script>

<template>
  <!-- Rounding the bitmap outwards must not extend the scroll range. -->
  <div class="pointer-events-none absolute inset-0 overflow-clip" aria-hidden="true">
    <canvas ref="canvasEl" class="absolute left-0 top-0 origin-top-left"></canvas>
  </div>
  <!-- The palette probe: computed styles resolve only while displayed,
       so it hides by geometry instead of `display`. -->
  <div
    ref="probeEl"
    class="pointer-events-none absolute h-0 w-0 overflow-hidden invisible"
    aria-hidden="true"
  >
    <div class="bg-card" data-pal="backdrop"></div>
    <div class="text-foreground" data-pal="foreground"></div>
    <div class="text-muted-foreground/60 italic" data-pal="nullForeground"></div>
    <div class="border-b border-(--grid-line)" data-pal="rowLine"></div>
    <div class="border-l border-border/70" data-pal="columnLine"></div>
    <span class="block w-[1em] font-data text-data tabular-nums" data-pal="font">0</span>
    <div class="bg-error/12" data-pal="deleted"></div>
    <div class="bg-warning/15" data-pal="moved"></div>
    <div class="bg-muted/40" data-pal="hovered"></div>
    <div class="bg-muted/30" data-pal="zebra"></div>
    <div class="bg-warning/8" data-pal="changed"></div>
  </div>
</template>

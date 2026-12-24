/**
 * The grid header's context menu — the column panel's right-click
 * reuses it verbatim (fromPanel). The three-state sort segment
 * leads; the column verbs follow: copy name, hide (through the
 * host's discard guard), pin. The sort and pin verbs themselves
 * stay with the query/view domain; this is their menu projection
 * plus the pinned-state read the freeze entry renders.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowDown, ArrowUp, X } from 'lucide-vue-next'
import { copyText } from '@/lib/clipboard'

export function useHeaderMenu(
  context: () => {
    sortTerms: { column: string; dir: 'asc' | 'desc' }[]
    pinnedColumns: Set<string>
    setSort: (column: string, dir: 'asc' | 'desc') => void
    clearSort: (column: string) => void
    requestHide: (name: string) => void
    togglePin: (name: string) => void
  },
) {
  const { t } = useI18n()

  // Acts on the right-clicked column — the menu's object, not the
  // selection's.
  const headerMenu = ref<{ x: number; y: number; column: string; fromPanel?: boolean } | null>(null)

  function onHeaderMenu(payload: { x: number; y: number; column: string }): void {
    headerMenu.value = { ...payload, fromPanel: false }
  }

  /** A panel-row right-click reuses the header's column menu verbatim —
   *  its actions all read headerMenu.column, so this is just another
   *  way to open it. */
  function onPanelMenu(payload: { x: number; y: number; name: string }): void {
    headerMenu.value = { x: payload.x, y: payload.y, column: payload.name, fromPanel: true }
  }

  function hideColumn(name: string): void {
    headerMenu.value = null
    context().requestHide(name)
  }

  function copyColumnName(name: string): void {
    copyText(name)
    headerMenu.value = null
  }

  /** The menu column's current radio state: asc / desc / null (= none). */
  function sortDirOf(column: string | undefined): 'asc' | 'desc' | null {
    return context().sortTerms.find(term => term.column === column)?.dir ?? null
  }

  // Sort segment: the three states in one row of content-width pills —
  // the row spans the menu without stretching the pills. The active
  // state highlights, including "none": the segment always shows where
  // the column stands.
  const sortOptions = computed(() => [
    {
      dir: 'asc' as const,
      icon: ArrowUp,
      short: t('headerMenu.sortAsc'),
      label: t('headerMenu.sortAsc'),
    },
    {
      dir: 'desc' as const,
      icon: ArrowDown,
      short: t('headerMenu.sortDesc'),
      label: t('headerMenu.sortDesc'),
    },
    { dir: null, icon: X, short: t('headerMenu.sortNone'), label: t('headerMenu.removeSort') },
  ])

  function pickSort(dir: 'asc' | 'desc' | null): void {
    const menu = headerMenu.value
    if (!menu) return
    if (dir) context().setSort(menu.column, dir)
    else context().clearSort(menu.column)
    headerMenu.value = null
  }

  /** The menu's single freeze entry reflects the clicked column's own
   *  state — pin it / unpin it, no separate unfreeze verb. */
  const menuColumnPinned = computed(() =>
    context().pinnedColumns.has(headerMenu.value?.column ?? ''),
  )

  return {
    headerMenu,
    onHeaderMenu,
    onPanelMenu,
    hideColumn,
    copyColumnName,
    sortDirOf,
    sortOptions,
    pickSort,
    menuColumnPinned,
  }
}

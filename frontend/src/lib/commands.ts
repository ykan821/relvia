/**
 * Menu registry: the single source the menubar renders and the search
 * panel's command source flattens; a future shortcut-settings page
 * would read it too. Titles stay as i18n keys — every consumer renders
 * in its own locale.
 */
import { PACK_KEYS, themeChoice, type ThemeChoice } from '@/lib/appearance'

export interface MenuAction {
  key: string
  shortcut?: string
  planned?: boolean
  /** Submenu children: the row opens a flyout instead of running. */
  children?: MenuAction[]
  /** Live checkmark state (e.g. the active theme); the search panel ignores it. */
  checked?: () => boolean
}

export interface Menu {
  key: string
  items: MenuAction[]
}

export const menus: Menu[] = [
  {
    key: 'file',
    items: [
      { key: 'newQuery', shortcut: 'Ctrl+T' },
      { key: 'newConnection' },
      { key: 'closeTab', shortcut: 'Ctrl+W', planned: true },
      { key: 'export', planned: true },
    ],
  },
  {
    key: 'view',
    items: [
      {
        key: 'theme',
        children: (['system', 'light', 'dark', ...PACK_KEYS] as ThemeChoice[]).map((choice) => ({
          key: choice,
          checked: () => themeChoice.value === choice,
        })),
      },
      { key: 'databasePanel' },
      { key: 'relations' },
      { key: 'inspector' },
    ],
  },
  {
    key: 'tools',
    items: [
      { key: 'connections' },
      { key: 'relations' },
      { key: 'settings' },
      { key: 'globalSearch', shortcut: 'Shift Shift' },
    ],
  },
  {
    key: 'help',
    items: [
      { key: 'shortcuts', planned: true },
      { key: 'about', planned: true },
      // Dev-only reference page; the entry must not exist in prod
      // builds (the route is gated the same way in App.vue).
      ...(import.meta.env.DEV ? [{ key: 'designStudio' } satisfies MenuAction] : []),
    ],
  },
]

/** Flattened view for the search panel's command source (group headers
 *  preserved); submenu children surface as their own commands. */
export interface SearchCommand {
  id: string
  titleKey: string
  groupKey: string
  action: MenuAction
}

export function searchCommands(): SearchCommand[] {
  return menus.flatMap((menu) =>
    menu.items.flatMap((action) => {
      if (!action.children) {
        return [
          {
            id: `${menu.key}.${action.key}`,
            titleKey: `menuItems.${menu.key}.${action.key}`,
            groupKey: `menu.${menu.key}`,
            action,
          },
        ]
      }
      return action.children.map((leaf) => ({
        id: `${menu.key}.${action.key}.${leaf.key}`,
        titleKey: `menuItems.${menu.key}.${action.key}.${leaf.key}`,
        groupKey: `menu.${menu.key}`,
        action: leaf,
      }))
    }),
  )
}

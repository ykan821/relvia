<script setup lang="ts">
/**
 * Schema tree form reference: one skeleton, three scenario snapshots —
 * resting, loading, searching. The rows reuse the real component's
 * classes so the two stay in sync by construction; the differences
 * between the snapshots ARE the behavior contract. The live tree over
 * real connections is the app's sidebar.
 */
import DocSection from '../DocSection.vue'
import DocShell from '../DocShell.vue'
import UiDriverIcon from '@/components/ui/UiDriverIcon.vue'
import {
  ChevronRight,
  Database,
  Eye,
  GitBranch,
  KeyRound,
  Loader2,
  Network,
  Plus,
  ScanEye,
  Search,
  Settings2,
  Table as TableIcon,
  X,
} from 'lucide-vue-next'

const restingNotes = [
  'Row skeleton: one uniform 1.5rem line, gap-1, px-1.5, rounded; two 16px slots (chevron, icon) lead every row, so names align across levels',
  'Indent: one 1rem positional step per path depth — the view group shares the table depth, views sit a step deeper, their columns another',
  'Views lead as a collapsible group pinned above the flat table list; the group renders whenever the name list is loaded — zero views reads as a leaf line (no chevron, crm)',
  'The header keeps the two-slot skeleton (chevron, Eye in the type tint, label); default collapsed, expansion is remembered per schema, and the tree carries no counts',
  'Icon pair, one family in the type tint: the plain Eye on the header names the category, the framed ScanEye on the row the concrete view',
  'Group interaction mirrors a schema row: click selects, double-click / Enter / arrow-right toggles',
  'Color says data-in-hand only: brand = connection open, green = list in hand (an empty list is still in hand), dim = not in hand, red = connection failure only',
  'Shape says the object (database / table / view icons); badges say attributes (PK, FK)',
]
const loadingNotes = [
  'Spinners live in the icon slot; the chevron stays and reads expanded while the child list is in flight',
  'A known-empty schema needs no spinner: green icon, no chevron glyph, slot reserved',
  'A view loads its columns like a table — same spinner slot under the group header, same in-flight read',
]
const searchingNotes = [
  'Filter, not locate: only the name hits and their ancestor paths render — the candidate list is the tree itself',
  'A group header renders only when its kind has hits; matched tables stay flat (the query below matches no view, so no header)',
  'No auto-jump: typing never selects, scrolls, or steals focus (the counter reads 0/1 until the user walks)',
  'The reveal is render-only — clearing restores the tree; a search-time selection adds its own reveal',
  'Columns are neither hits nor paths: an expanded table reads as a leaf while the query is active',
  'The hit wash is the warning 40% recipe, the same named step the SQL editor uses',
]
const emptyNotes = [
  'Zero hits say so in one muted line — the tree must not read as broken or as still loading',
  'Opened-but-quiet connections vanish (searched, genuinely absent); unopened ones stay as muted rows marking the scope',
]
</script>

<template>
  <DocShell
    name="Schema tree"
    purpose="One row skeleton, three scenario snapshots — resting, loading, searching. The differences between them are the behavior contract."
  >
    <DocSection title="Resting">
      <div class="flex max-w-md flex-col border border-border bg-background">
        <div class="flex h-(--chrome-row) shrink-0 items-center gap-1.5 border-b border-border px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-muted-foreground/60">Search</div>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
            <span
              class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
            >
              Read only
            </span>
          </div>
          <div class="ml-4">
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <!-- the view group, default collapsed: the label alone
                   marks the category -->
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <Eye class="size-4 shrink-0 text-info" />
                <span class="truncate font-medium">Views</span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded bg-accent/80 px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">users</span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="tabular-nums text-muted-foreground">1,234</span>
                </span>
              </div>
              <div class="ml-4">
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate font-semibold">id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-warning/12 px-1 text-3xs font-semibold text-warning-text"
                  >
                    <KeyRound class="size-2.5" />
                    PK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">user_id</span>
                  <span
                    class="inline-flex items-center gap-0.5 rounded bg-info/12 px-1 text-3xs font-semibold text-info-text"
                  >
                    <GitBranch class="size-2.5" />
                    FK
                  </span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">int</span>
                </div>
                <div class="flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="size-4 shrink-0"></span>
                  <span class="size-4 shrink-0"></span>
                  <span class="truncate">created_at</span>
                  <span class="ml-auto shrink-0 text-3xs tabular-nums text-muted-foreground">datetime</span>
                </div>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">order_items</span>
              </div>
            </div>
            <!-- a schema with zero views: the group still leads, as a
                 leaf — no chevron, slot reserved -->
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">crm</span>
            </div>
            <div class="ml-4">
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="size-4 shrink-0"></span>
                <Eye class="size-4 shrink-0 text-info" />
                <span class="truncate font-medium">Views</span>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">customers</span>
              </div>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="size-4 shrink-0"></span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">empty_db</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate text-muted-foreground">information_schema</span>
            </div>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="muted" class="size-4" />
            <span class="truncate font-medium">Warehouse</span>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="error" class="size-4" />
            <span class="truncate font-medium">Broken Host</span>
          </div>
        </div>
      </div>
      <template #notes>
        {{ restingNotes.join(' · ') }}
      </template>
    </DocSection>

    <DocSection title="Loading">
      <div class="flex max-w-md flex-col border border-border bg-background">
        <div class="flex h-(--chrome-row) shrink-0 items-center gap-1.5 border-b border-border px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-muted-foreground/60">Search</div>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <!-- a connection opening: the icon slot spins -->
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
            <span class="truncate font-medium">Replica</span>
          </div>
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
          </div>
          <div class="ml-4">
            <!-- a schema list in flight -->
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
              <span class="truncate font-medium">staging</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <!-- the group expanded: a view loads its columns like a
                   table — spinner in the icon slot, no rows yet -->
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                </span>
                <Eye class="size-4 shrink-0 text-info" />
                <span class="truncate font-medium">Views</span>
              </div>
              <div class="ml-4">
                <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
                  </span>
                  <Loader2 class="size-4 shrink-0 animate-spin text-muted-foreground" />
                  <span class="truncate">v_sales</span>
                </div>
                <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                  <span class="flex size-4 shrink-0 items-center justify-center">
                    <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                  </span>
                  <ScanEye class="size-4 shrink-0 text-info" />
                  <span class="truncate">v_monthly</span>
                </div>
              </div>
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">order_items</span>
              </div>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="size-4 shrink-0"></span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">empty_db</span>
            </div>
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate text-muted-foreground">information_schema</span>
            </div>
          </div>
        </div>
      </div>
      <template #notes>
        {{ loadingNotes.join(' · ') }}
      </template>
    </DocSection>

    <DocSection title="Searching">
      <div class="flex max-w-md flex-col border border-border bg-background">
        <div class="flex h-(--chrome-row) shrink-0 items-center gap-1.5 border-b border-border px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-foreground">use</div>
          <span class="shrink-0 text-3xs tabular-nums text-muted-foreground">0/1</span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <X class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <!-- the filtered render: only the hit and its ancestor paths
               exist — everything else is simply not rendered -->
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="brand" class="size-4" />
            <span class="truncate font-medium">Local Dev</span>
            <span
              class="shrink-0 rounded-full bg-warning/12 px-1.5 py-px text-3xs font-medium text-warning-text"
            >
              Read only
            </span>
          </div>
          <div class="ml-4">
            <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
              <span class="flex size-4 shrink-0 items-center justify-center">
                <ChevronRight class="size-3 shrink-0 rotate-90 text-muted-foreground" />
              </span>
              <Database class="size-4 shrink-0 text-success" />
              <span class="truncate font-medium">shop</span>
            </div>
            <div class="ml-4">
              <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
                <span class="flex size-4 shrink-0 items-center justify-center">
                  <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
                </span>
                <TableIcon class="size-4 shrink-0 text-primary" />
                <span class="truncate">
                  <span class="search-hit">use</span>rs
                </span>
                <span class="ml-auto flex shrink-0 items-center gap-1 text-3xs">
                  <span class="tabular-nums text-muted-foreground">1,234</span>
                </span>
              </div>
              <!-- a hit renders as a leaf: columns hide under the query
                   and return with the expansion state on clear -->
            </div>
          </div>
          <!-- an unopened connection stays as a muted row: it was never
               searched, so its silence says nothing (scope boundary) -->
          <div class="group flex h-6 w-full items-center gap-1 rounded px-1.5 text-left">
            <span class="flex size-4 shrink-0 items-center justify-center">
              <ChevronRight class="size-3 shrink-0 text-muted-foreground" />
            </span>
            <UiDriverIcon driver="mysql" state="muted" class="size-4" />
            <span class="truncate text-muted-foreground">Warehouse</span>
          </div>
        </div>
      </div>
      <template #notes>
        {{ searchingNotes.join(' · ') }}
      </template>
    </DocSection>

    <DocSection title="Empty result">
      <div class="flex max-w-md flex-col border border-border bg-background">
        <div class="flex h-(--chrome-row) shrink-0 items-center gap-1.5 border-b border-border px-2">
          <Search class="size-3 shrink-0 text-muted-foreground" />
          <div class="h-full min-w-0 flex-1 text-2xs leading-6 text-foreground">zzz</div>
          <span class="shrink-0 text-3xs tabular-nums text-muted-foreground">0/0</span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <X class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Network class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Settings2 class="size-3" />
          </span>
          <span class="flex size-6 shrink-0 items-center justify-center text-muted-foreground">
            <Plus class="size-3" />
          </span>
        </div>
        <div class="relative flex-1 overflow-auto p-1 text-2xs">
          <p class="px-2 py-1 text-3xs text-muted-foreground">No matches</p>
        </div>
      </div>
      <template #notes>
        {{ emptyNotes.join(' · ') }}
      </template>
    </DocSection>
  </DocShell>
</template>

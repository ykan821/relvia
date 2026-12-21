/**
 * Sidebar and dock resize: dragging the border updates the widths in the
 * workspace store, a render-time clamp keeps the main area usable on
 * narrow windows (the saved preference stays untouched), and the drag
 * end persists. Extracted so the shell component stays assembly.
 */
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useWorkspaceStore } from '@/stores/workspace'

const MIN_MAIN_WIDTH = 480
/** The main area keeps this much height above the value editor (the
 *  tab strip plus a screenful of data rows). */
const MIN_MAIN_HEIGHT = 360
/** TopMenuBar (30px) + status footer (24px), the fixed chrome rows. */
const CHROME_HEIGHT = 54

export function useSidebarResize() {
  const workspace = useWorkspaceStore()
  const resizing = ref(false)

  function onResizeStart(event: MouseEvent): void {
    event.preventDefault()
    resizing.value = true
  }
  function onResizeMove(event: MouseEvent): void {
    if (resizing.value) workspace.setSidebarWidth(event.clientX)
  }
  function onResizeEnd(): void {
    if (!resizing.value) return
    resizing.value = false
    workspace.persist()
  }

  // Render-time clamp: the saved width must never eat the main area on
  // a narrow window; the preference itself stays untouched.
  const viewportWidth = ref(window.innerWidth)
  const effectiveSidebarWidth = computed(() =>
    Math.min(workspace.sidebarWidth, Math.max(180, viewportWidth.value - MIN_MAIN_WIDTH)),
  )
  // Same contract for the dock, minus what the sidebar and the tool
  // strip already claim (w-8 = 32px).
  const effectiveDockWidth = computed(() =>
    Math.min(
      workspace.dockWidth,
      Math.max(200, viewportWidth.value - effectiveSidebarWidth.value - 32 - MIN_MAIN_WIDTH),
    ),
  )
  // And for the value editor panel: at most the content column's height
  // minus the main area's readable height.
  const viewportHeight = ref(window.innerHeight)
  const effectiveValueEditorHeight = computed(() =>
    Math.min(
      workspace.valueEditorHeight,
      Math.max(72, viewportHeight.value - CHROME_HEIGHT - MIN_MAIN_HEIGHT),
    ),
  )

  function onWindowResize(): void {
    viewportWidth.value = window.innerWidth
    viewportHeight.value = window.innerHeight
  }

  onMounted(() => {
    window.addEventListener('resize', onWindowResize)
    window.addEventListener('mousemove', onResizeMove)
    window.addEventListener('mouseup', onResizeEnd)
  })
  onUnmounted(() => {
    window.removeEventListener('resize', onWindowResize)
    window.removeEventListener('mousemove', onResizeMove)
    window.removeEventListener('mouseup', onResizeEnd)
  })

  return { effectiveSidebarWidth, effectiveDockWidth, effectiveValueEditorHeight, onResizeStart }
}

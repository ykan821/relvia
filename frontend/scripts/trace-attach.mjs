/**
 * Attach to a Chromium the user drives manually (started with
 * --remote-debugging-port) and record their UI session: pointer, key,
 * input and IME events plus page errors, appended as JSON lines to
 * trace.jsonl in the output directory. Prints the trace path, then
 * keeps running until the browser exits. One instance per port.
 */
import { appendFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import puppeteer from 'puppeteer-core'

const PORT = process.argv[2] ?? '9222'
const OUT_DIR = path.join(tmpdir(), 'rv-trace')
const LOG = path.join(OUT_DIR, 'trace.jsonl')

// Injected into the page: a curated event tap. data-* attributes
// carry the grid vocabulary (data-col, data-index, data-grid-editor),
// so the trace names elements the way the app does.
const RECORDER = `(() => {
  if (window.__kfRecorder) return
  window.__kfRecorder = true
  const desc = (el) => {
    if (!(el instanceof Element)) return String(el)
    const parts = []
    for (let node = el, i = 0; node && i < 5; node = node.parentElement, i++) {
      let part = node.tagName.toLowerCase()
      if (node.id) part += '#' + node.id
      const data = []
      for (const attr of node.attributes) {
        if (attr.name.startsWith('data-') && attr.value !== '') data.push(attr.name + '=' + attr.value)
      }
      if (data.length) part += '[' + data.join(' ') + ']'
      parts.unshift(part)
    }
    return parts.join(' > ')
  }
  const out = (kind, fields) => {
    try { window.__kfOut({ t: Date.now(), kind, ...fields }) } catch {}
  }
  document.addEventListener('pointerdown', (e) => out('pointerdown', { x: e.clientX, y: e.clientY, button: e.button, on: desc(e.target) }), true)
  document.addEventListener('click', (e) => out('click', { x: e.clientX, y: e.clientY, detail: e.detail, shift: e.shiftKey, on: desc(e.target) }), true)
  document.addEventListener('contextmenu', (e) => out('contextmenu', { x: e.clientX, y: e.clientY, on: desc(e.target) }), true)
  document.addEventListener('mouseover', (e) => { if (e.buttons) out('drag-over', { on: desc(e.target) }) }, true)
  document.addEventListener('keydown', (e) => {
    if (e.repeat) return
    out('keydown', { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, on: desc(e.target) })
  }, true)
  document.addEventListener('input', (e) => out('input', { on: desc(e.target), value: String(e.target.value ?? '').slice(0, 80) }), true)
  document.addEventListener('focusin', (e) => out('focus', { on: desc(e.target) }), true)
  document.addEventListener('compositionstart', () => out('compositionstart', {}), true)
  document.addEventListener('compositionend', (e) => out('compositionend', { data: String(e.data ?? '').slice(0, 40) }), true)
  window.addEventListener('error', (e) => out('error', { message: String(e.message).slice(0, 200) }))
  window.addEventListener('unhandledrejection', (e) => out('rejection', { reason: String(e.reason).slice(0, 200) }))
  out('recorder-ready', { url: location.href })
})()`

mkdirSync(OUT_DIR, { recursive: true })

const record = (entry) => appendFileSync(LOG, JSON.stringify(entry) + '\n')
const stamp = () => new Date().toISOString().slice(11, 23)

let browser
try {
  browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${PORT}`, defaultViewport: null })
} catch {
  console.error(`cannot reach 127.0.0.1:${PORT} — start Chrome with --remote-debugging-port=${PORT} first`)
  process.exit(1)
}
console.log(`${stamp()} connected to ${await browser.version()}`)
console.log(LOG)

let current = null
async function attachTab() {
  const page = (await browser.pages()).find((candidate) => /localhost:5173|127\.0\.0\.1:5173/.test(candidate.url()))
  if (!page || page === current?.page) return
  await page.exposeFunction('__kfOut', (entry) => record({ src: 'page', ...entry }))
  await page.evaluateOnNewDocument(RECORDER)
  await page.evaluate(RECORDER).catch(() => {})
  page.on('console', (message) => {
    if (message.type() === 'error') {
      record({ t: Date.now(), kind: 'console.error', text: message.text().slice(0, 300) })
    }
  })
  page.on('pageerror', (error) => record({ t: Date.now(), kind: 'pageerror', text: String(error).slice(0, 300) }))
  current = { page }
  console.log(`${stamp()} attached ${page.url()}`)
}

try {
  await attachTab()
} catch (error) {
  console.error(`attach failed: ${error.message}`)
  console.error('a stale binding from a previous run swallows events — reload the 5173 tab and retry')
  process.exit(1)
}
// The tab may not exist yet or may be replaced mid-session; sweep again.
setInterval(() => attachTab().catch(() => {}), 2000)
browser.on('disconnected', () => {
  console.log(`${stamp()} browser disconnected`)
  process.exit(0)
})

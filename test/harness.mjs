/** Lo común de las pruebas con navegadores: abrir páginas, leer el QR de la imagen y comparar bytes. */
import { chromium, devices } from 'playwright'
import { createRequire } from 'node:module'
import { mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const jsQR = require('jsqr').default || require('jsqr')
const { PNG } = require('pngjs')
export const BASE = process.env.QRSHARE_BASE || 'http://127.0.0.1:8788/'
const OUT = process.env.OUT_DIR || path.join(tmpdir(), 'qrshare-e2e')
mkdirSync(OUT, { recursive: true })

let bad = 0
export const check = (name, ok, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }
export const sha = (b) => createHash('sha256').update(b).digest('hex')

/** Graba lo que entra y sale por el WebSocket; con `noRtc`, un navegador sin canal directo. */
const RECORDER = (noRtc) => {
  if (noRtc) delete window.RTCPeerConnection
  window.__frames = []
  const NativeWS = window.WebSocket
  const text = (d) => typeof d === 'string' ? d : new TextDecoder('latin1').decode(d)
  window.WebSocket = class extends NativeWS {
    constructor (...a) { super(...a); this.addEventListener('message', (e) => { if (!(e.data instanceof Blob)) window.__frames.push(text(e.data)) }) }
    send (d) { window.__frames.push(text(d)); return super.send(d) }
  }
}
export const browser = await chromium.launch()
const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
export const contextOptions = ({ phone = false, dark = false } = {}) => ({ ...(phone ? pixel : { viewport: { width: 1100, height: 900 } }), locale: 'es-EC', colorScheme: dark ? 'dark' : 'light', acceptDownloads: true })
/** Una página nueva en `ctx`, con sus errores a la vista. */
export async function openIn (ctx, tag, url, { noRtc = false } = {}) {
  await ctx.addInitScript(RECORDER, noRtc)
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('[qrshare]')) console.log(`   (${tag}) ${m.text().slice(0, 200)}`) })
  page.on('pageerror', (e) => { bad++; console.log(`FAIL (${tag}) ${e.message}`) })
  await page.goto(url)
  return page
}
export const open = async (tag, url, o = {}) => openIn(await browser.newContext(contextOptions(o)), tag, url, o)
export const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') })
export async function scan (page, id) {
  const el = page.locator(`[data-testid="${id}"]`)
  await el.waitFor({ timeout: 30000 })
  const png = PNG.sync.read(await el.screenshot())
  const got = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data
  check(`el QR (${id}) se lee con un decodificador de verdad`, got === await el.getAttribute('data-url'), `${got?.length} caracteres`)
  return got
}
/** Lo que llegó a una página: nombre → sha256. */
export const arrived = (page) => page.evaluate(async () => {
  const out = {}
  for (const x of window.qrshareApp.incoming.values()) {
    if (!x.file) continue
    const d = await crypto.subtle.digest('SHA-256', await x.file.arrayBuffer())
    out[x.file.name] = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  return out
})
export const same = (got, files) => files.every((f) => got[f.name] === sha(f.buffer)) && Object.keys(got).length === files.length
export const allIn = (page) => page.waitForSelector('[data-testid="in-status"][data-done="true"]', { timeout: 90000 })

/** Fotos de verdad, para ver las miniaturas. @param {number} count */
export async function makePhotos (count) {
  const painter = await open('fotos', 'about:blank')
  const photos = []
  for (let i = 0; i < count; i++) {
    const b64 = await painter.evaluate((n) => {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 900
      const g = c.getContext('2d'); const l = g.createLinearGradient(0, 0, 1200, 900)
      l.addColorStop(0, `hsl(${n * 67} 70% 60%)`); l.addColorStop(1, `hsl(${n * 67 + 80} 70% 35%)`)
      g.fillStyle = l; g.fillRect(0, 0, 1200, 900); g.fillStyle = '#fff'; g.beginPath(); g.arc(300 + n * 140, 420, 170, 0, 7); g.fill()
      return c.toDataURL('image/jpeg', 0.95).split(',')[1]
    }, i)
    photos.push({ name: `cena-${i + 1}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') })
  }
  return photos
}

export async function end () {
  await browser.close()
  console.log(bad ? `\n${bad} FALLOS` : '\ntodo pasa')
  process.exit(bad ? 1 : 0)
}

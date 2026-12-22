/**
 * De punta a punta, con navegadores y el proxio de PRODUCCIÓN (hace falta red):
 *
 *   npm run build && npm run preview &     # http://127.0.0.1:8788/
 *   npm run test:e2e                       # o QRSHARE_BASE=https://qrshare.dotrino.com/
 *
 * El QR se lee de la imagen con jsQR, no se copia del DOM. Se comprueba: varias fotos a DOS
 * teléfonos con el mismo QR; el teléfono que escanea y le manda a la computadora; que llegan byte a
 * byte; que sin canal directo también llegan (por el proxio); que por el socket no viaja nada
 * legible, y que lo que entra en claro se descarta.
 */
import { chromium, devices } from 'playwright'
import { createRequire } from 'node:module'
import { writeFileSync, mkdirSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const jsQR = require('jsqr').default || require('jsqr')
const { PNG } = require('pngjs')
const BASE = process.env.QRSHARE_BASE || 'http://127.0.0.1:8788/'
const OUT = process.env.OUT_DIR || path.join(tmpdir(), 'qrshare-e2e')
mkdirSync(OUT, { recursive: true })

let bad = 0
const check = (name, ok, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`) }
const sha = (b) => createHash('sha256').update(b).digest('hex')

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
const browser = await chromium.launch()
async function open (tag, url, { phone = false, noRtc = false, dark = false } = {}) {
  const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
  const ctx = await browser.newContext({ ...(phone ? pixel : { viewport: { width: 1100, height: 900 } }), locale: 'es-EC', colorScheme: dark ? 'dark' : 'light', acceptDownloads: true })
  await ctx.addInitScript(RECORDER, noRtc)
  const page = await ctx.newPage()
  page.on('console', (m) => { if (m.type() === 'error' || m.text().includes('[qrshare]')) console.log(`   (${tag}) ${m.text().slice(0, 200)}`) })
  page.on('pageerror', (e) => { bad++; console.log(`FAIL (${tag}) ${e.message}`) })
  await page.goto(url)
  return page
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') })
async function scan (page, id) {
  const el = page.locator(`[data-testid="${id}"]`)
  await el.waitFor({ timeout: 30000 })
  const png = PNG.sync.read(await el.screenshot())
  const got = jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data
  check(`el QR (${id}) se lee con un decodificador de verdad`, got === await el.getAttribute('data-url'), `${got?.length} caracteres`)
  return got
}
/** Lo que llegó a una página: nombre → sha256. */
const arrived = (page) => page.evaluate(async () => {
  const out = {}
  for (const x of window.qrshareApp.incoming.values()) {
    if (!x.file) continue
    const d = await crypto.subtle.digest('SHA-256', await x.file.arrayBuffer())
    out[x.file.name] = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
  }
  return out
})
const same = (got, files) => files.every((f) => got[f.name] === sha(f.buffer)) && Object.keys(got).length === files.length
const allIn = (page) => page.waitForSelector('[data-testid="in-status"][data-done="true"]', { timeout: 90000 })

// Fotos de verdad (para ver las miniaturas) y un archivo con bytes al azar, de varias piezas.
const painter = await open('fotos', 'about:blank')
const photos = []
for (let i = 0; i < 5; i++) {
  const b64 = await painter.evaluate((n) => {
    const c = document.createElement('canvas'); c.width = 1200; c.height = 900
    const g = c.getContext('2d'); const l = g.createLinearGradient(0, 0, 1200, 900)
    l.addColorStop(0, `hsl(${n * 67} 70% 60%)`); l.addColorStop(1, `hsl(${n * 67 + 80} 70% 35%)`)
    g.fillStyle = l; g.fillRect(0, 0, 1200, 900); g.fillStyle = '#fff'; g.beginPath(); g.arc(300 + n * 140, 420, 170, 0, 7); g.fill()
    return c.toDataURL('image/jpeg', 0.95).split(',')[1]
  }, i)
  photos.push({ name: `cena-${i + 1}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') })
}
const video = { name: 'brindis <b>.mp4', mimeType: 'video/mp4', buffer: randomBytes(3 * 1024 * 1024 + 123) }
const batch = [...photos, video]

console.log('\n— una pantalla a dos teléfonos con el mismo QR —')
const host = await open('pantalla', BASE)
await host.waitForSelector('[data-testid="qr-give"]', { timeout: 30000 })
await shot(host, '1-inicio-pc')
await host.setInputFiles('#pick-photos', batch)
const getUrl = await scan(host, 'qr-get')
check('el enlace va en el #fragment', getUrl.includes('#1.') && !getUrl.includes('?'))
const a = await open('teléfono A', getUrl, { phone: true })
const b = await open('teléfono B, sin canal directo', getUrl, { phone: true, noRtc: true })
await allIn(a); await allIn(b)
check('al teléfono A le llegan las 6, byte a byte', same(await arrived(a), batch))
check('al teléfono B, sin canal directo, también (por el proxio)', same(await arrived(b), batch))
await host.waitForFunction(() => { const p = [...document.querySelectorAll('[data-testid="peer"]')]; return p.length === 2 && p.every((x) => x.dataset.state === 'done') }, null, { timeout: 30000 })
check('la pantalla dice que les llegó todo, por acuse', true)
await shot(host, '2-envio-pc'); await shot(a, '3-recibido-tel')
check('un nombre con HTML se enseña como texto', await a.evaluate(() => !document.querySelector('#app small b')))
await host.setInputFiles('#pick-files', { name: 'despues.txt', mimeType: 'text/plain', buffer: Buffer.from('uno más') })
await a.waitForFunction(() => [...window.qrshareApp.incoming.values()].filter((x) => x.file).length === 7, null, { timeout: 30000 })
check('lo que se agrega después sale solo, sin escanear otra vez', true)

console.log('\n— el teléfono escanea la computadora y le manda —')
const pc = await open('computadora', BASE, { dark: true })
const giveUrl = await scan(pc, 'qr-give')
const phone = await open('teléfono', giveUrl, { phone: true, dark: true })
await phone.waitForSelector('[data-testid="link-status"][data-linked="true"]', { timeout: 30000 })
await pc.waitForSelector('[data-testid="phone-linked"]', { timeout: 30000 })
await shot(phone, '4-mandar-tel')
await phone.setInputFiles('#pick-photos', photos)
await allIn(pc)
check('a la computadora le llegan las 5, byte a byte', same(await arrived(pc), photos))
await phone.waitForSelector('[data-testid="peer"][data-state="done"]', { timeout: 30000 })
await shot(pc, '5-recibido-pc')
const dl = []; pc.on('download', (d) => dl.push(d.suggestedFilename()))
await pc.click('[data-testid="save-all"]'); await pc.waitForTimeout(3000)
check('«Guardar todo» baja las cinco', dl.length === 5, dl.join(', '))

console.log('\n— un solo archivo se descarga solo; un enlace viejo lo dice —')
const h1 = await open('pantalla 2', BASE)
await h1.setInputFiles('#pick-files', { name: 'vacio.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) })
const one = await browser.newPage({ acceptDownloads: true })
const wait = one.waitForEvent('download', { timeout: 30000 })
await one.goto(await scan(h1, 'qr-get'))
check('descarga sin tocar nada (y un archivo vacío llega)', (await wait).suggestedFilename() === 'vacio.txt')
const old = await open('enlace viejo', BASE + '?peer=ABCD')
check('un enlace de antes se dice', await old.locator('[data-testid="stale-link"]').isVisible())

console.log('\n— nada legible por el socket —')
for (const [tag, page] of [['pantalla', host], ['teléfono A', a], ['teléfono B', b], ['computadora', pc], ['teléfono', phone]]) {
  const frames = await page.evaluate(() => window.__frames)
  const leaks = frames.filter((f) => /cena-\d|brindis|"type":"(hello|piece|welcome|got)"|JFIF/.test(f))
  check(`${tag}: ni nombres, ni fotos, ni saludo`, frames.length > 0 && !leaks.length, `${frames.length} tramas${leaks.length ? ' ' + leaks[0].slice(0, 160) : ''}`)
}
const stranger = await open('intruso', BASE)
await host.evaluate(() => { window.__got = []; const s = window.qrshareApp; const r = s.receive.bind(s); s.receive = (f, m) => { window.__got.push(m); r(f, m) } })
await stranger.evaluate((pub) => new Promise((resolve) => {
  const ws = new WebSocket('wss://proxy.dotrino.com')
  ws.onmessage = (e) => { if (JSON.parse(e.data).type === 'connected') { ws.send(JSON.stringify({ to_publickey: [pub], message: JSON.stringify({ type: 'hello', sid: 'x', publickey: 'x', encPub: 'x', token: 'x' }) })); setTimeout(resolve, 2500) } }
}), await host.evaluate(() => window.qrshareApp.keys.publickey))
check('lo que entra en claro se descarta', (await host.evaluate(() => window.__got.length)) === 0)

await browser.close()
console.log(bad ? `\n${bad} FALLOS` : '\ntodo pasa')
process.exit(bad ? 1 : 0)

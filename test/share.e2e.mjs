/**
 * De punta a punta, con navegadores y el proxio de PRODUCCIÓN (hace falta red):
 *
 *   npm run build && npm run preview &     # http://127.0.0.1:8788/
 *   npm run test:e2e                       # o QRSHARE_BASE=https://qrshare.dotrino.com/
 *
 * El QR se lee de la imagen con jsQR, no se copia del DOM. Se comprueba: varias fotos a DOS
 * teléfonos con el mismo QR; el teléfono que escanea y le manda a la computadora; que llegan byte a
 * byte; que sin canal directo también llegan (por el proxio); que por el socket no viaja nada
 * legible, y que lo que entra en claro se descarta. «Compartir» va aparte: share-target.e2e.mjs.
 */
import { randomBytes } from 'node:crypto'
import { BASE, allIn, arrived, browser, check, end, makePhotos, open, same, scan, shot } from './harness.mjs'

// Fotos de verdad (para ver las miniaturas) y un archivo con bytes al azar, de varias piezas.
const photos = await makePhotos(5)
const video = { name: 'brindis <b>.mp4', mimeType: 'video/mp4', buffer: randomBytes(3 * 1024 * 1024 + 123) }
const batch = [...photos, video]

console.log('\n— una pantalla a dos teléfonos con el mismo QR —')
const host = await open('pantalla', BASE)
await host.waitForSelector('[data-testid="qr-give"]', { timeout: 30000 })
await shot(host, '1-inicio-pc')
await host.setInputFiles('#pick-photos', batch)
const getUrl = await scan(host, 'qr-get')
check('el enlace va en el #fragment', getUrl.includes('#2.') && !getUrl.includes('?'))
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
const v1 = await open('código de la versión anterior', BASE + '#1.' + Array(4).fill('A'.repeat(43)).join('.'))
check('un código de la versión anterior también', await v1.locator('[data-testid="stale-link"]').isVisible())

console.log('\n— nada legible por el socket —')
for (const [tag, page] of [['pantalla', host], ['teléfono A', a], ['teléfono B', b], ['computadora', pc], ['teléfono', phone]]) {
  const frames = await page.evaluate(() => window.__frames)
  const leaks = frames.filter((f) => /cena-\d|brindis|"type":"(hello|piece|welcome|got)"|JFIF/.test(f))
  check(`${tag}: ni nombres, ni fotos, ni saludo`, frames.length > 0 && !leaks.length, `${frames.length} tramas${leaks.length ? ' ' + leaks[0].slice(0, 160) : ''}`)
  check(`${tag}: nada que descartar hasta aquí`, await page.locator('.banner').count() === 0)
}
const stranger = await open('intruso', BASE)
await host.evaluate(() => { window.__got = []; const s = window.qrshareApp; const r = s.receive.bind(s); s.receive = (f, m, meta) => { window.__got.push(m); r(f, m, meta) } })
await stranger.evaluate((pub) => new Promise((resolve) => {
  const ws = new WebSocket('wss://proxy.dotrino.com')
  ws.onmessage = (e) => { if (JSON.parse(e.data).type === 'connected') { ws.send(JSON.stringify({ to_publickey: [pub], message: JSON.stringify({ type: 'hello', sid: 'x', publickey: 'x', encPub: 'x', token: 'x' }) })); setTimeout(resolve, 2500) } }
}), await host.evaluate(() => window.qrshareApp.keys.publickey))
check('lo que entra en claro se descarta', (await host.evaluate(() => window.__got.length)) === 0)

await end()

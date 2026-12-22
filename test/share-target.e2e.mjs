/**
 * «COMPARTIR» del sistema (share_target) y lo que manda la app de Android, con navegadores y el
 * proxio de producción. Se corre con las demás: `npm run test:e2e` (ver share.e2e.mjs).
 *
 *   SHARE_MB=300                                el tamaño del archivo grande
 *   node test/share-target.e2e.mjs big link     solo esas partes (files, link, big, android)
 */
import { chromium } from 'playwright'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BASE, allIn, arrived, check, contextOptions, end, makePhotos, open, openIn, same, scan, sha, shot } from './harness.mjs'

const BIG = Number(process.env.SHARE_MB || 300) * 1024 * 1024
const photos = await makePhotos(2)

/** Lo que hace el sistema: un POST de navegación a `share` con los campos del manifest. */
async function shareTo (page, { title = '', text = '', url = '', files = [], bytes = 0 }) {
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await Promise.all([page.waitForNavigation({ timeout: 90000 }), page.evaluate(async (s) => {
    const { share_target: target } = await (await fetch('./manifest.webmanifest')).json()
    const form = document.createElement('form')
    Object.assign(form, { action: target.action, method: target.method, enctype: target.enctype })
    for (const k of ['title', 'text', 'url']) { const i = document.createElement('textarea'); i.name = target.params[k]; i.value = s[k]; form.append(i) }
    const dt = new DataTransfer()
    for (const f of s.files) dt.items.add(new File([Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0))], f.name, { type: f.mimeType }))
    if (s.bytes) dt.items.add(new File([new Uint8Array(s.bytes).fill(7)], 'grande.bin', { type: 'application/octet-stream' }))
    const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.name = target.params.files[0].name; input.files = dt.files
    // Sin archivos no hay campo: un formulario mandaría uno vacío, y el sistema no lo hace.
    if (dt.files.length) form.append(input)
    document.body.append(form); form.submit()
  }, { title, text, url, bytes, files: files.map((f) => ({ name: f.name, mimeType: f.mimeType, b64: f.buffer.toString('base64') })) })])
}

async function severalFiles () {
  const odd = { name: 'datos.xyz', mimeType: '', buffer: randomBytes(700 * 1024) }
  const sharer = await open('compartir', BASE, { phone: true })
  await shareTo(sharer, { title: 'Galería', files: [...photos, odd] })
  const url = await scan(sharer, 'qr-get')
  check('queda lo compartido y nada más', await sharer.evaluate(() => window.qrshareApp.picked.map((x) => x.file.name).join()) === [...photos, odd].map((f) => f.name).join())
  check('la dirección ya no lleva el id, y lo guardado se borró', await sharer.evaluate(async () => !location.hash && !(await caches.has('qrshare-inbox'))))
  await shot(sharer, '6-compartir-tel')
  const c = await open('teléfono C', url, { phone: true })
  await allIn(c)
  check('a quien escanea le llegan los tres, byte a byte', same(await arrived(c), [...photos, odd]))
}

async function aLink () {
  const linker = await open('compartir un enlace', BASE, { phone: true })
  await shareTo(linker, { title: 'Un <b>artículo</b>', text: 'https://example.com/a?b=1', url: 'https://example.com/a?b=1' })
  const d = await open('teléfono D', await scan(linker, 'qr-get'), { phone: true })
  await allIn(d)
  await d.waitForSelector('[data-testid="text"]')
  const read = await d.locator('[data-testid="text"] p').textContent()
  check('un enlace se lee en pantalla, sin repetirlo y como texto', read === 'Un <b>artículo</b>\nhttps://example.com/a?b=1', JSON.stringify(read))
  check('y se abre con un botón', await d.locator('[data-testid="open-link"]').getAttribute('href') === 'https://example.com/a?b=1')
  await shot(d, '7-enlace-tel')
}

/** Con un perfil en el disco: el de incógnito guarda todo en memoria y su tope es otro. */
async function aBigFile () {
  const dir = mkdtempSync(path.join(tmpdir(), 'qrshare-profile-'))
  const ctx = await chromium.launchPersistentContext(dir, contextOptions({ phone: true }))
  try {
    ctx.on('serviceworker', (w) => w.on('console', (m) => console.log('   (service worker)', m.text().slice(0, 300))))
    const big = await openIn(ctx, 'compartir grande', BASE)
    await shareTo(big, { bytes: BIG })
    const size = await big.waitForFunction(() => window.qrshareApp.picked[0]?.file.size, null, { timeout: 60000 }).then((x) => x.jsonValue(), () => 0)
    check(`${BIG / 1024 ** 2} MB compartidos llegan a la pantalla de envío`, size === BIG)
  } finally { await ctx.close(); rmSync(dir, { recursive: true, force: true }) }
}

async function fromAndroid () {
  const page = await open('compartido perdido', BASE + '#share=failed')
  check('si no se pudo recoger, se dice', await page.locator('.banner').waitFor({ timeout: 10000 }).then(() => true, () => false))
  // Las piezas como las manda la app de Android: 32 KB, en base64, y aquí además en desorden.
  const file = randomBytes(9 * 1024 * 1024 + 77)
  const got = await page.evaluate(async (b64) => {
    const s = window.qrshareApp
    const all = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))
    const piece = 32 * 1024
    const p = { sid: 'n', gives: true, expected: 0, token: null }
    s.peers.set('n', p)
    s.say = async () => {}   // esta pareja no existe: no hay a quién acusarle
    const of = Math.ceil(all.length / piece)
    for (const i of [...[...Array(of).keys()].reverse(), 0]) {
      let bin = ''
      for (const x of all.subarray(i * piece, (i + 1) * piece)) bin += String.fromCharCode(x)
      s.onPiece(p, { id: 'f', i, of, piece, name: 'nativo.bin', size: all.length, mime: '', text: false, count: 1, data: btoa(bin) })
    }
    const dig = await crypto.subtle.digest('SHA-256', await s.incoming.get('n|f').file.arrayBuffer())
    return [...new Uint8Array(dig)].map((x) => x.toString(16).padStart(2, '0')).join('')
  }, file.toString('base64'))
  check('piezas de 32 KB en base64 y en desorden se arman byte a byte', got === sha(file))
}

const parts = { files: severalFiles, link: aLink, big: aBigFile, android: fromAndroid }
const only = process.argv.slice(2)
await Promise.all(Object.entries(parts).filter(([k]) => !only.length || only.includes(k)).map(([, run]) => run()))
await end()

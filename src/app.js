/**
 * QRShare — las pantallas. Son tres:
 *
 *   · inicio: enviar desde aquí, o recibir aquí lo que manda un teléfono que escanea
 *   · `#2.…`  escaneé para RECIBIR
 *   · `#R2.…` escaneé para MANDAR a la otra pantalla
 *
 * Lo que llega por «Compartir» entra por `#share=<id>` y abre directo el envío (`inbox.js`).
 *
 * El traspaso (conexión, sellado, piezas) está en `share.js`. Todo texto que viene de fuera —el
 * nombre de un archivo— se pone con `textContent`, nunca como HTML.
 */
import '@dotrino/theme/theme.css'
import './styles.css'
import '@dotrino/topbar'
import { qrSvg } from '@dotrino/qr/svg'
import { decodePairing, encodePairing } from './pairing.js'
import { Share } from './share.js'
import { shareId, takeShared } from './inbox.js'
import { t, errorText } from './i18n.js'

/** @typedef {import('./share.js').InItem} InItem */
/** @typedef {import('./share.js').OutItem} OutItem */

const app = /** @type {HTMLElement} */ (document.getElementById('app'))
const pairing = decodePairing(location.hash)
const shared = shareId(location.hash)
const stale = !pairing && !shared && (location.hash.length > 1 || new URLSearchParams(location.search).has('peer'))
const role = stale ? 'stale' : pairing ? pairing.mode : 'home'
/** Un teléfono o una tableta: ahí «guardar» abre la hoja del sistema, que las deja en Fotos. */
const touch = matchMedia('(pointer: coarse)').matches

/** @type {string | null} el último fallo que hay que enseñar */
let failure = null
let slow = false
/** Lo compartido se está leyendo: el envío sale en cuanto esté. */
let preparing = !!shared

/**
 * @param {string} tag @param {Record<string, any>} [props] @param {...(Node | string | null | false)} kids
 * @returns {HTMLElement}
 */
function h (tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'class') el.className = v
    else if (k.startsWith('data-')) el.setAttribute(k, String(v))
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : String(v))
  }
  for (const kid of kids) if (kid !== null && kid !== false) el.append(kid)
  return el
}

/** @param {number} bytes */
function sizeText (bytes) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(0) + ' KB'
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MB'
  return (bytes / 1024 ** 3).toFixed(2) + ' GB'
}

/** Una dirección por archivo, para no crear otra en cada repintado. @type {WeakMap<File, string>} */
const urls = new WeakMap()
/** @param {File} file */
function urlOf (file) {
  let u = urls.get(file)
  if (!u) { u = URL.createObjectURL(file); urls.set(file, u) }
  return u
}

/** La miniatura de un archivo: la foto, o su extensión. @param {File | null} file @param {string} name */
function thumb (file, name) {
  if (file && /^image\/(jpeg|png|webp|gif|avif)$/.test(file.type)) return h('img', { src: urlOf(file), alt: name, loading: 'lazy' })
  if (file && file.type.startsWith('video/')) return h('video', { src: urlOf(file) + '#t=0.1', preload: 'metadata', muted: true, playsinline: true })
  return h('span', { class: 'ext' }, (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] || '?').toUpperCase())
}

// ---------- elegir ----------

/** @param {string} label @param {string} id @param {string | null} accept @param {string} cls */
function picker (label, id, accept, cls) {
  const input = /** @type {HTMLInputElement} */ (h('input', { type: 'file', multiple: true, accept, id, hidden: true, onchange: () => {
    if (input.files?.length) share.pick(input.files)
    input.value = ''
  } }))
  return h('label', { class: 'btn ' + cls, tabindex: 0, 'data-testid': id, onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click() } } }, label, input)
}
const pickers = (/** @type {string} */ first) => h('div', { class: 'row' },
  picker(first, 'pick-photos', 'image/*,video/*', 'primary'), picker(t('files'), 'pick-files', null, 'quiet'))

// ---------- piezas de pantalla ----------

function pickedView () {
  if (!share.picked.length) return null
  const n = share.picked.length
  if (n === 1 && share.picked[0].text) return h('p', { class: 'dim', 'data-testid': 'picked' }, t('pickedText'))
  const size = sizeText(share.picked.reduce((s, x) => s + x.file.size, 0))
  const shown = share.picked.slice(0, 12)
  return h('div', { class: 'picked' },
    h('div', { class: 'thumbs small' }, ...shown.map(({ file }) => h('div', { class: 'thumb', title: file.name }, thumb(file, file.name))),
      n > shown.length && h('div', { class: 'thumb ext' }, '+' + (n - shown.length))),
    h('p', { class: 'dim', 'data-testid': 'picked' }, n === 1 ? t('pickedOne', { size }) : t('pickedMany', { n, size })))
}

/** @param {'get' | 'give'} mode */
function qrView (mode) {
  if (!share.keys || !share.ready) return h('div', { class: 'qr loading' }, t('connecting'))
  const url = `${location.origin}${location.pathname}#${encodePairing(share.keys, mode)}`
  const qr = h('div', { class: 'qr', 'data-testid': 'qr-' + mode, 'data-url': url })
  qr.innerHTML = qrSvg(url)
  return qr
}

async function sendLink () {
  if (!share.keys) return
  const url = `${location.origin}${location.pathname}#${encodePairing(share.keys, 'get')}`
  if (touch && navigator.share) {
    try { await navigator.share({ url }) } catch (e) { if (/** @type {Error} */ (e).name !== 'AbortError') throw e }
    return
  }
  await navigator.clipboard.writeText(url)
  linkNote = true; render()
  setTimeout(() => { linkNote = false; render() }, 2500)
}
let linkNote = false

/** @param {number} done @param {number} of */
const bar = (done, of) => h('div', { class: 'bar' }, h('i', { style: `width:${of ? Math.round(done / of * 100) : 0}%` }))

/** A quién se le manda y cómo va: lo acusado, no lo que salió. */
function outView () {
  const peers = [...share.peers.values()].filter((p) => !p.gives && p.out.length)
  if (!peers.length) return null
  return h('ul', { class: 'peers' }, ...peers.map((p) => {
    const done = p.out.filter((x) => x.state === 'done').length
    const failed = p.out.filter((x) => x.state === 'failed')
    const busy = p.out.some((x) => x.state === 'waiting' || x.state === 'sending')
    const text = busy ? t('sendingTo', { done, total: p.out.length }) : failed.length ? t('sentFail', { n: failed.length }) : t('sentAll')
    return h('li', { 'data-testid': 'peer', 'data-state': busy ? 'sending' : failed.length ? 'failed' : 'done' },
      h('div', { class: 'line' }, role === 'home' && h('b', {}, t('device', { n: p.n })), h('span', { class: busy ? 'dim' : failed.length ? 'bad' : 'good' }, text)),
      busy && bar(p.out.reduce((s, x) => s + x.got.size, 0), p.out.reduce((s, x) => s + x.of, 0)),
      ...failed.slice(0, 3).map((x) => h('p', { class: 'dim' }, `${x.file.name}: ${errorText(x.code || 'other')}`)),
      !busy && failed.length > 0 && h('button', { class: 'btn quiet', onclick: () => share.retry(p) }, t('retry')))
  }))
}

/** @param {File} file */
function download (file) {
  h('a', { href: urlOf(file), download: file.name }).click()
}
/** @param {File[]} files */
async function save (files) {
  if (touch && navigator.canShare?.({ files })) {
    try { await navigator.share({ files }) } catch (e) { if (/** @type {Error} */ (e).name !== 'AbortError') throw e }
    return
  }
  // Una detrás de otra: seguidas, el navegador se queda con la última.
  for (const f of files) { download(f); await new Promise((resolve) => setTimeout(resolve, 250)) }
}

/** @type {string | null} el texto recién copiado */
let copiedText = null
/** @param {string} id @param {string} text */
async function copyText (id, text) {
  await navigator.clipboard.writeText(text)
  copiedText = id; render()
  setTimeout(() => { copiedText = null; render() }, 2500)
}

/** Un texto que llegó: se lee aquí, se copia y, si trae un enlace, se abre. @param {InItem} item */
function textView (item) {
  const text = item.text
  if (text === null) return null
  const link = /https?:\/\/[^\s<>"]+/i.exec(text)?.[0]
  return h('div', { class: 'text', 'data-testid': 'text' },
    h('p', {}, text),
    h('div', { class: 'row' },
      !!link && h('a', { class: 'btn primary', href: link, target: '_blank', rel: 'noopener noreferrer', 'data-testid': 'open-link' }, t('openLink')),
      h('button', { class: 'btn quiet', onclick: () => copyText(item.id, text).catch((e) => onFail('other', e)) }, copiedText === item.id ? t('copied') : t('copy'))))
}

function inView () {
  const items = [...share.incoming.values()]
  if (!items.length) return null
  const files = items.filter((x) => !x.isText)
  const ready = /** @type {File[]} */ (files.map((x) => x.file).filter(Boolean))
  const done = items.filter((x) => x.file).length
  const total = Math.max(items.length, [...share.peers.values()].reduce((s, p) => s + p.expected, 0))
  const all = done === total
  const summary = total > 1 ? t('receivedMany', { n: total }) : files.length ? t('receivedOne') : t('receivedText')
  return h('div', { class: 'received', 'data-testid': 'received', 'data-ready': done },
    h('p', { class: all ? 'good big' : 'dim', 'data-testid': 'in-status', 'data-done': all }, all ? summary : t('receivingN', { done, total })),
    !all && bar(items.reduce((s, x) => s + (x.file ? 1 : x.got / x.of), 0), total),
    ...items.filter((x) => x.isText).map(textView),
    ready.length > 0 && h('button', { class: 'btn primary', 'data-testid': 'save-all', onclick: () => save(ready) }, ready.length === 1 ? t('save') : t('saveAll')),
    files.length > 0 && h('div', { class: 'thumbs' }, ...files.map((x) => {
      const f = x.file
      return h('button', { class: 'thumb' + (f ? '' : ' pending'), title: x.name, disabled: !f, onclick: () => f && save([f]) },
        thumb(f, x.name), h('small', {}, x.name))
    })),
    ready.length > 1 && h('p', { class: 'dim' }, t('saveHint')))
}

const again = () => h('a', { class: 'btn quiet', href: './', onclick: (/** @type {Event} */ e) => { e.preventDefault(); location.href = location.pathname; if (!location.hash) location.reload() } }, t('startOver'))

// ---------- pantallas ----------

function home () {
  if (preparing) return [h('section', { class: 'card' }, h('h2', {}, t('send')), h('p', { class: 'dim', 'data-testid': 'preparing' }, t('preparing')))]
  const picked = share.picked.length > 0
  const givers = [...share.peers.values()].some((p) => p.gives)
  const got = inView()
  return [
    !picked && !givers && h('p', { class: 'dim center' }, t('subtitle')),
    !givers && h('section', { class: 'card' },
      h('h2', {}, t('send')),
      !picked && h('p', { class: 'dim' }, t('sendHint')),
      pickedView(),
      picked && h('div', { class: 'center' }, h('b', {}, t('scan')), qrView('get'), h('p', { class: 'dim' }, t('scanHint')),
        h('button', { class: 'btn quiet', onclick: () => sendLink().catch((e) => onFail('other', e)) }, linkNote ? t('linkCopied') : t('link'))),
      outView(),
      pickers(picked ? t('more') : t('photos'))),
    !picked && h('section', { class: 'card' },
      h('h2', {}, t('receive')),
      got || (givers ? h('p', { class: 'good big', 'data-testid': 'phone-linked' }, t('phoneLinked')) : h('div', { class: 'center' }, h('p', { class: 'dim' }, t('receiveHint')), qrView('give')))),
    (picked || givers) && h('div', { class: 'center' }, again())
  ]
}

function give () {
  return [h('section', { class: 'card' },
    h('h2', {}, t('giveTitle')),
    h('p', { class: 'dim', 'data-testid': 'link-status', 'data-linked': share.linked }, share.linked ? t('giveHint') : slow ? t('noHost') : t('connecting')),
    pickedView(), outView(), pickers(share.picked.length ? t('more') : t('photos')))]
}

function get () {
  return [h('section', { class: 'card' },
    h('h2', {}, t('getTitle')),
    inView() || h('p', { class: 'dim', 'data-testid': 'link-status', 'data-linked': share.linked }, share.linked ? t('waiting') : slow ? t('noHost') : t('connecting')))]
}

const screens = { home, give, get, stale: () => [h('section', { class: 'card' }, h('p', { class: 'bad', 'data-testid': 'stale-link' }, t('stale')), again())] }

function paint () {
  document.title = t('title')
  const kids = /** @type {(Node | false | null)[]} */ (screens[role]()).filter((x) => !!x)
  app.replaceChildren(h('h1', {}, 'QRShare'), failure ? h('p', { class: 'bad banner', role: 'alert' }, failure) : '', .../** @type {Node[]} */ (kids))
}
let queued = false
/** Repinta una vez por cuadro, por muchas piezas que lleguen. */
function render () {
  if (queued) return
  queued = true
  requestAnimationFrame(() => { queued = false; paint() })
}

/** @param {string} code @param {unknown} error */
function onFail (code, error) {
  console.error('[qrshare]', code, error)
  failure = errorText(code)
  render()
}

/** @param {InItem} item */
function onReceived (item) {
  // En una computadora, un solo archivo se descarga sin tocar nada.
  const expected = [...share.peers.values()].reduce((s, p) => s + p.expected, 0)
  if (!touch && role === 'get' && expected === 1 && item.file) download(item.file)
}

const share = new Share({ onChange: render, onReceived, onFail })
window.qrshareApp = share

// Que no se apague la pantalla a mitad: en un teléfono eso corta el envío.
async function stayAwake () {
  if (document.visibilityState !== 'visible' || !navigator.wakeLock) return
  try { await navigator.wakeLock.request('screen') } catch (e) { console.log('[qrshare] no wake lock:', /** @type {Error} */ (e).message) }
}

if (role === 'home' || role === 'give') {
  addEventListener('dragover', (e) => e.preventDefault())
  addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files.length) share.pick(e.dataTransfer.files) })
  addEventListener('paste', (e) => { if (e.clipboardData?.files.length) share.pick(e.clipboardData.files) })
}
addEventListener('beforeunload', (e) => {
  const busy = [...share.peers.values()].some((p) => p.out.some((x) => x.state === 'sending' || x.state === 'waiting'))
  if (busy) e.preventDefault()
})
document.addEventListener('dotrino-lang', render)
document.addEventListener('visibilitychange', stayAwake)

/** Lo que mandó «Compartir»: se recoge y queda elegido. @param {string} id */
async function openShared (id) {
  // Se quita de la dirección: al recargar ya no hay nada que recoger con ese id.
  history.replaceState(null, '', location.pathname)
  try {
    const { files, text } = await takeShared(id)
    if (files.length) share.pick(files)
    if (text) share.pickText(text, t('textFile') + '.txt')
  } finally { preparing = false; render() }
}

paint()
if (shared) openShared(shared).catch((e) => onFail('share', e))
if (role !== 'stale') {
  stayAwake()
  if (role !== 'home') setTimeout(() => { if (!share.linked) { slow = true; render() } }, 15_000)
  share.start(pairing).catch((e) => onFail('connect', e))
}

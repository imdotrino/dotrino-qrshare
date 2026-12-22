/**
 * EL TRASPASO. Conecta con el proxio por el pilar (`@dotrino/proxy-client`), empareja por QR y pasa
 * archivos por el mejor camino que haya. Lo del camino (canal directo, el proxio si no hay) lo pone
 * el pilar: aquí no se negocia WebRTC. Antes la app llevaba el suyo y, sin canal directo —dos
 * teléfonos con datos, por ejemplo—, no pasaba nada.
 *
 * TODO VA SELLADO de punta a punta, y `requireSealed` tira lo que llegue en claro. El QR va en una
 * sola dirección, así que quien escanea dice en su primer mensaje sus propias llaves.
 *
 * UNO A VARIOS: cada aparato que escanea es una pareja con su `sid`, al azar y dicho solo por dentro
 * del sobre. Varios teléfonos pueden escanear el mismo QR y a cada uno le llega todo.
 *
 * EN PIEZAS CON ACUSE: un archivo sale en piezas y cada una se acusa. Así el progreso es el de verdad
 * (lo que el otro ya tiene) y una pieza perdida se manda otra vez. El tamaño de pieza lo dice quien
 * manda (`piece`): esta página, 512 KB; la app de Android, 32 KB por el canal directo.
 *
 * EL SOBRE ES EL DE LA IDENTIDAD (`identitySealing`) con la llave efímera de esta carga: es el que
 * habla `dotrino-native`, así que la app y la página se entienden, y dice quién selló.
 */
import {
  WebSocketProxyClient, makeEncKeypair, setSealingPrimitives, setKeypairStore, getPublicKeyJwk, signData, identitySealing, RELAY_MAX_BYTES
} from '@dotrino/proxy-client'
import * as contentCrypto from '@dotrino/identity/content'
import { base64ToBuf, keyIdentity } from '@dotrino/identity/e2e'
import { jwkString } from './pairing.js'

setSealingPrimitives(contentCrypto)

// LLAVE EFÍMERA, una por carga: un traspaso empareja por QR y se acaba. Guardarla haría de cada
// visita la misma identidad reconocible ante el proxio.
/** @type {object | null} */
let memoryKeypair = null
setKeypairStore({ get: async () => memoryKeypair, set: async (/** @type {any} */ pair) => { memoryKeypair = pair } })

export const APP = 'qrshare'
export const PIECE = 512 * 1024
/** Lo que se acepta: la pieza más chica y cuántas por archivo. */
const MIN_PIECE = 1024
const MAX_PIECES = 1 << 22
/** Lo recibido pasa a Blob en tramos de este tamaño: el navegador puede llevar un Blob al disco. */
const RUN_BYTES = 8 * 1024 * 1024
/** Un texto o un enlace se enseña en pantalla; más largo que esto va como un archivo cualquiera. */
const TEXT_MAX_BYTES = 64 * 1024
/** Piezas en camino sin acusar, por aparato. */
const WINDOW = 6
/** Sin noticias este rato, lo que falta se manda otra vez; a la quinta se da por perdido. */
const STALL_MS = 12_000
const STALLS = 5
const HELLO_EVERY_MS = 4000

/** @typedef {import('./pairing.js').Keys} Keys */
/** @typedef {'waiting' | 'sending' | 'done' | 'failed'} OutState */
/** @typedef {{ id: string, file: File, text: boolean }} Picked  `text`: un texto o enlace, para leerlo y no para guardarlo */
/** @typedef {{ id: string, file: File, text: boolean, state: OutState, got: Set<number>, of: number, code?: string }} OutItem */
/** @typedef {{ id: string, name: string, size: number, mime: string, of: number, piece: number, have: Uint8Array, pieces: Uint8Array[], runs: Blob[], runGot: number[], got: number, file: File | null, isText: boolean, text: string | null }} InItem */
/**
 * @typedef {Keys & { sid: string, n: number, token: string | null, gives: boolean, out: OutItem[], pumping: boolean, wake: (() => void) | null, expected: number }} Peer
 */

/** @type {(message: string, code: string) => Error & { code: string }} */
const fail = (message, code) => Object.assign(new Error(message), { code })
/** @param {unknown} e */
const codeOf = (e) => /** @type {{ code?: string } | null} */ (e)?.code || 'failed'
const randomId = () => crypto.randomUUID()
/** Los bytes de una pieza; `dotrino-native` los manda en base64. @param {unknown} v @returns {Uint8Array | null} */
const bytesOf = (v) => {
  if (v instanceof Uint8Array) return v
  if (typeof v !== 'string') return null
  try { return new Uint8Array(base64ToBuf(v)) } catch { return null }
}

export class Share {
  /**
   * @param {{ onChange: () => void, onReceived: (item: InItem) => void, onFail: (code: string, error: unknown) => void }} on
   */
  constructor (on) {
    this.on = on
    /** @type {WebSocketProxyClient | null} */
    this.client = null
    /** @type {Keys | null} mis llaves públicas */
    this.keys = null
    /** @type {Map<string, Peer>} */
    this.peers = new Map()
    /** @type {Picked[]} lo elegido para mandar */
    this.picked = []
    /** @type {Map<string, InItem>} lo que llega */
    this.incoming = new Map()
    /** @type {(Keys & { mode: 'get' | 'give', sid: string }) | null} a quién escaneé */
    this.host = null
    this.ready = false
  }

  /** @param {(Keys & { mode: 'get' | 'give' }) | null} pairing lo que traía el QR; null si soy quien lo muestra */
  async start (pairing) {
    const enc = await makeEncKeypair()
    const jwk = JSON.parse(await getPublicKeyJwk())
    this.keys = { publickey: jwkString(jwk.x, jwk.y), encPub: enc.encPub }
    if (pairing) this.host = { ...pairing, sid: randomId() }

    const client = this.client = new WebSocketProxyClient({
      url: 'wss://proxy.dotrino.com',
      app: APP,
      requireSealed: true,
      myEncPub: enc.encPub,
      // Con las dos: los nodos de Dotrino le escriben al transporte con el sobre del pilar.
      myEncPrivateKey: enc.privateKey,
      sealing: identitySealing(keyIdentity({ encPub: enc.encPub, privateKey: enc.privateKey }), { app: APP }),
      maxReconnectAttempts: Infinity
    })
    client.on('message', (/** @type {string} */ from, /** @type {any} */ payload, /** @type {any} */ meta) => {
      if (meta?.sealed !== true) return this.on.onFail('unsealed', fail(`unsealed message from ${from}`, 'unsealed'))
      this.receive(from, payload, meta)
    })
    client.on('error', (/** @type {any} */ e) => {
      if (e?.type === 'unsealed' || e?.type === 'undecipherable') this.on.onFail(e.type, e)
      else console.warn('[qrshare] transport:', e?.type, e?.code || '', e?.error || e?.reason || '')
    })
    // Al reconectar cambia el token: el otro lado tiene que saber el nuevo.
    client.on('reidentified', () => { if (this.host) this.greet(); else for (const p of this.peers.values()) this.welcome(p) })
    await client.connect()
    await client.identifyAs({ publickey: this.keys.publickey, sign: signData })
    this.ready = true
    if (this.host) this.greet()
    this.on.onChange()
  }

  /** ¿Ya hablé con quien muestra el QR? */
  get linked () { return this.host ? !!this.peers.get(this.host.sid)?.token : this.peers.size > 0 }

  /** Quien escanea se presenta hasta que le contestan. */
  greet () {
    const h = this.host
    if (!h || !this.client || !this.keys) return
    clearTimeout(this._greeting)
    const mine = { type: 'hello', sid: h.sid, ...this.keys, token: this.client.token, gives: h.mode === 'give' }
    this.client.sendSealed([h.publickey], mine, { peerEncPub: h.encPub, ephemeral: true, app: APP })
      .catch((e) => this.on.onFail(codeOf(e), e))
    this._greeting = setTimeout(() => { if (!this._welcomed) this.greet() }, HELLO_EVERY_MS)
  }

  /** @param {Peer} p */
  welcome (p) { this.say(p, { type: 'welcome', token: this.client?.token }).catch((e) => this.on.onFail(codeOf(e), e)) }

  /** @param {Peer} p @param {Record<string, unknown>} msg */
  async say (p, msg) {
    if (!this.client || !p.token) throw fail('the other device has no connection yet', 'not-ready')
    await this.client.sendSealedTo(p.token, { ...msg, sid: p.sid }, { peerPubkey: p.publickey, peerEncPub: p.encPub })
  }

  /** @param {string} from @param {any} m @param {{ senderEncPub?: string }} meta quién selló */
  receive (from, m, meta) {
    if (!m || typeof m !== 'object' || typeof m.sid !== 'string') return
    // Lo tiene que haber sellado la llave de quien dice ser.
    const claimed = m.type === 'hello' ? m.encPub : m.type === 'welcome' ? this.host?.encPub : this.peers.get(m.sid)?.encPub
    if (!claimed || meta.senderEncPub !== claimed) return
    if (m.type === 'hello' && !this.host) return this.onHello(m)
    if (m.type === 'welcome' && this.host && m.sid === this.host.sid && typeof m.token === 'string') return this.onWelcome(m)
    const p = this.peers.get(m.sid)
    if (!p) return
    if (m.type === 'piece') this.onPiece(p, m)
    else if (m.type === 'got') {
      const item = p.out.find((x) => x.id === m.id)
      if (!item || !Number.isInteger(m.i) || m.i < 0 || m.i >= item.of) return
      item.got.add(m.i)
      p.wake?.()
      this.on.onChange()
    }
  }

  /** @param {any} m */
  onHello (m) {
    if (typeof m.publickey !== 'string' || typeof m.encPub !== 'string' || typeof m.token !== 'string') return
    let p = this.peers.get(m.sid)
    if (p && p.publickey !== m.publickey) return
    if (!p) {
      p = { sid: m.sid, n: this.peers.size + 1, publickey: m.publickey, encPub: m.encPub, token: m.token, gives: m.gives === true, out: [], pumping: false, wake: null, expected: 0 }
      this.peers.set(m.sid, p)
    }
    p.token = m.token
    this.welcome(p)
    this.goDirect(p)
    this.queue(p)
    this.on.onChange()
  }

  /** @param {any} m */
  onWelcome (m) {
    const h = /** @type {NonNullable<Share['host']>} */ (this.host)
    this._welcomed = true
    clearTimeout(this._greeting)
    let p = this.peers.get(h.sid)
    if (!p) {
      p = { sid: h.sid, n: 1, publickey: h.publickey, encPub: h.encPub, token: m.token, gives: h.mode === 'get', out: [], pumping: false, wake: null, expected: 0 }
      this.peers.set(h.sid, p)
    }
    p.token = m.token
    this.queue(p)
    this.on.onChange()
  }

  /** Abre el canal directo ya: lo primero que salga va por él. Que no se pueda no es un fallo. @param {Peer} p */
  goDirect (p) {
    if (p.token) this.client?.connectWebRTC(p.token).catch(() => console.log('[qrshare] no direct channel: through the proxy'))
  }

  /** @param {Iterable<File>} files */
  pick (files) {
    for (const file of files) this.picked.push({ id: randomId(), file, text: false })
    this.offer()
  }

  /** Un texto o un enlace. @param {string} text @param {string} name su nombre, si va como archivo por largo */
  pickText (text, name) {
    const file = new File([text], name, { type: 'text/plain' })
    this.picked.push({ id: randomId(), file, text: file.size <= TEXT_MAX_BYTES })
    this.offer()
  }

  /** Lo elegido, a todos los que ya escanearon. */
  offer () {
    for (const p of this.peers.values()) this.queue(p)
    this.on.onChange()
  }

  /** Pone en la cola de `p` lo elegido que todavía no tenía, y la mueve. @param {Peer} p */
  queue (p) {
    if (p.gives) return
    for (const { id, file, text } of this.picked) {
      if (!p.out.some((x) => x.id === id)) p.out.push({ id, file, text, state: 'waiting', got: new Set(), of: Math.max(1, Math.ceil(file.size / PIECE)) })
    }
    this.pump(p)
  }

  /** Lo que no llegó, otra vez. @param {Peer} p */
  retry (p) {
    for (const x of p.out) if (x.state === 'failed') { x.state = 'waiting'; delete x.code }
    this.pump(p)
    this.on.onChange()
  }

  /** @param {Peer} p */
  async pump (p) {
    if (p.pumping) return
    p.pumping = true
    try {
      for (;;) {
        const item = p.out.find((x) => x.state === 'waiting')
        if (!item) return
        item.state = 'sending'
        this.on.onChange()
        try { await this.sendItem(p, item); item.state = 'done' } catch (e) {
          item.state = 'failed'
          item.code = codeOf(e)
          console.error('[qrshare] could not send a file:', item.code, e)
        }
        this.on.onChange()
      }
    } finally { p.pumping = false }
  }

  /** @param {Peer} p @param {OutItem} item */
  async sendItem (p, item) {
    const { file, of, got } = item
    // El tope es del camino, no de la app: el proxio lleva hasta RELAY_MAX_BYTES (lo dice el pilar);
    // por el canal directo no hay tope.
    if (file.size > RELAY_MAX_BYTES && p.token && !this.client?.isWebRTCOpen(p.token)) {
      try { await this.client?.connectWebRTC(p.token) } catch (_) { throw fail('too big without a direct channel', 'needs-direct') }
    }
    /** @type {Set<number>} */
    let sent = new Set(got)
    let stalls = 0
    while (got.size < of) {
      let next = 0
      while (next < of && sent.has(next)) next++
      if (next < of && sent.size - got.size < WINDOW) {
        sent.add(next)
        const data = new Uint8Array(await file.slice(next * PIECE, (next + 1) * PIECE).arrayBuffer())
        await this.say(p, { type: 'piece', id: item.id, i: next, of, piece: PIECE, name: file.name, size: file.size, mime: file.type, text: item.text, count: p.out.length, data })
        continue
      }
      const before = got.size
      await new Promise((resolve) => { const t = setTimeout(resolve, STALL_MS); p.wake = () => { clearTimeout(t); resolve(undefined) } })
      if (got.size > before) { stalls = 0; continue }
      if (++stalls >= STALLS) throw fail('the other device stopped answering', 'no-answer')
      sent = new Set(got)
    }
  }

  /** @param {Peer} p @param {any} m */
  onPiece (p, m) {
    if (!p.gives) return
    const { id, i, of, piece, name, size, mime } = m
    const data = bytesOf(m.data)
    if (typeof id !== 'string' || !data || !Number.isSafeInteger(size) || size < 0) return
    if (!Number.isInteger(piece) || piece < MIN_PIECE || piece > PIECE) return
    if (of !== Math.max(1, Math.ceil(size / piece)) || of > MAX_PIECES || !Number.isInteger(i) || i < 0 || i >= of) return
    if (data.length !== Math.min(piece, size - i * piece)) return
    const key = p.sid + '|' + id
    let item = this.incoming.get(key)
    if (!item) {
      const isText = m.text === true && size <= TEXT_MAX_BYTES
      item = { id: key, name: typeof name === 'string' && name ? name.slice(0, 200) : 'file', size, mime: typeof mime === 'string' ? mime : '', of, piece, have: new Uint8Array(of), pieces: [], runs: [], runGot: [], got: 0, file: null, isText, text: null }
      this.incoming.set(key, item)
    }
    if (item.of !== of || item.piece !== piece || item.size !== size) return
    p.expected = Math.max(p.expected, Number.isInteger(m.count) ? m.count : 0)
    if (!item.have[i]) {
      this.keep(item, i, data)
      if (item.got === of) this.finish(item)
      this.on.onChange()
    }
    this.say(p, { type: 'got', id, i }).catch((e) => console.warn('[qrshare] could not acknowledge a piece:', codeOf(e), e))
  }

  /** Guarda una pieza; un tramo completo pasa a Blob y sale de la memoria de la página. @param {InItem} item @param {number} i @param {Uint8Array} data */
  keep (item, i, data) {
    item.have[i] = 1
    item.got++
    item.pieces[i] = data
    const per = Math.ceil(RUN_BYTES / item.piece)
    const run = Math.floor(i / per)
    const from = run * per
    const to = Math.min(item.of, from + per)
    item.runGot[run] = (item.runGot[run] || 0) + 1
    if (item.runGot[run] < to - from) return
    item.runs[run] = new Blob(/** @type {BlobPart[]} */ (item.pieces.slice(from, to)))
    for (let k = from; k < to; k++) delete item.pieces[k]
  }

  /** @param {InItem} item */
  finish (item) {
    const file = item.file = new File(item.runs, item.name, { type: item.mime })
    item.runs = []
    if (!item.isText) return this.on.onReceived(item)
    file.text().then((text) => { item.text = text; this.on.onChange() }, (e) => this.on.onFail('other', e))
  }
}

// La app no tiene build: importa los pilares por jsDelivr, con la versión fijada en la URL.
// Aquí van los tipos de lo que usa de cada uno (la versión publicada de proxy-client 0.19
// no trae en su .d.ts el sellado, que sí existe en el código).

declare module 'https://cdn.jsdelivr.net/npm/@dotrino/proxy-client@0.19/+esm' {
  /** Lo que el pilar dice de un mensaje que entrega. */
  export interface MessageMeta { sealed?: boolean }
  /** Un fallo del transporte; `type` es el código estable. */
  export interface TransportError { type?: string, reason?: string }

  export class WebSocketProxyClient {
    constructor (opts: {
      url: string
      requireSealed?: boolean
      myEncPub?: string
      myEncPrivateKey?: CryptoKey
      enableWebRTC?: boolean
    })
    on (event: 'message', handler: (from: string, payload: unknown, meta: MessageMeta | undefined) => void): () => void
    on (event: 'error', handler: (error: TransportError) => void): () => void
    on (event: 'token', handler: (token: string) => void): () => void
    connect (): Promise<void>
    identifyAs (args: { publickey: string, sign: (data: unknown) => Promise<string> }): Promise<{ publickey: string, queued_delivered: number }>
    sendSealed (toPubkeys: string | string[], payload: unknown, opts?: { peerEncPub?: string, ephemeral?: boolean }): Promise<void>
  }
  /** Par de cifrado (ECDH P-256); `encPub` es la pública como JWK en texto. */
  export function makeEncKeypair (): Promise<{ privateKey: CryptoKey, publicKey: CryptoKey, encPub: string }>
  /** Inyecta la cripto del sellado (`@dotrino/identity/content`). */
  export function setSealingPrimitives (mod: object): void
  /** Dónde guarda el pilar su par de transporte. */
  export function setKeypairStore (store: { get: () => Promise<object | null>, set: (pair: object) => Promise<void> }): void
  /** La pública de transporte, como JWK en texto. */
  export function getPublicKeyJwk (): Promise<string>
  /** Firma `data` con la llave de transporte; devuelve la firma en base64. */
  export function signData (data: unknown): Promise<string>
}

declare module 'https://cdn.jsdelivr.net/npm/@dotrino/identity@0.89/content/+esm' {
  // Se pasa entero a setSealingPrimitives: la app no usa ninguna de sus funciones a mano.
  const content: Record<string, unknown>
  export = content
}

declare module 'https://cdn.jsdelivr.net/npm/@dotrino/qr@0.2/svg/+esm' {
  /** El QR de `text` como SVG en texto. */
  export function qrSvg (text: string, opts?: { ecc?: 'L' | 'M' | 'Q' | 'H', margin?: number }): string
}

// El asa de las pruebas de punta a punta (test/sealed-signaling.e2e.mjs).
interface Window { qrshareApp?: object }

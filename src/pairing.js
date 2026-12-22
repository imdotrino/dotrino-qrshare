/**
 * EL CÓDIGO DEL QR. Lleva las dos llaves públicas de quien lo muestra (la de firma, por donde se le
 * escribe, y la de cifrado, con la que se le sella) y qué va a hacer quien lo escanea:
 *
 *   `2.…`   recibe lo que manda esta pantalla
 *   `R2.…`  manda a esta pantalla (el teléfono le pasa las fotos a la computadora)
 *
 * El número sube cuando cambia lo que se hablan los dos lados: un código de otra versión se dice en
 * pantalla en vez de quedarse esperando. La app de Android arma este mismo código (`Pairing.kt`).
 *
 * Va en el `#fragment`, que no llega al servidor. Solo van `x` e `y` de cada llave: el resto del JWK
 * es constante y el QR se paga por byte.
 */

/** Una coordenada de P-256 en base64url: 32 bytes → 43 caracteres. */
const COORD = /^[A-Za-z0-9_-]{43}$/

/** @typedef {{ publickey: string, encPub: string }} Keys */
/** @typedef {'get' | 'give'} ScanMode  lo que hace quien escanea: recibir o mandar */

/** @type {Record<ScanMode, string>} */
const TAG = { get: '2', give: 'R2' }

/**
 * La forma canónica de una llave P-256, la MISMA en los dos lados: el proxio enruta comparando la
 * cadena tal cual, y `exportKey` añade campos y no promete el orden.
 * @param {string} x @param {string} y
 */
export const jwkString = (x, y) => JSON.stringify({ kty: 'EC', crv: 'P-256', x, y })

/** @param {Keys} keys @param {ScanMode} mode @returns {string} */
export function encodePairing ({ publickey, encPub }, mode) {
  const sign = JSON.parse(publickey)
  const enc = JSON.parse(encPub)
  return [TAG[mode], sign.x, sign.y, enc.x, enc.y].join('.')
}

/** @param {unknown} raw @returns {(Keys & { mode: ScanMode }) | null} */
export function decodePairing (raw) {
  const [tag, ...coords] = String(raw || '').replace(/^#/, '').split('.')
  const mode = tag === TAG.get ? 'get' : tag === TAG.give ? 'give' : null
  if (!mode || coords.length !== 4 || !coords.every((c) => COORD.test(c))) return null
  return { mode, publickey: jwkString(coords[0], coords[1]), encPub: jwkString(coords[2], coords[3]) }
}

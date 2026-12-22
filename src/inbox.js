/**
 * LO QUE LLEGA POR «COMPARTIR». El service worker (static/sw.js) recibe el POST del sistema, deja
 * los archivos en Cache Storage y abre `#share=<id>`; aquí se recogen y se borran. Los archivos
 * vuelven como Blob: el navegador los tiene en su almacén y la página los lee por trozos.
 */
const INBOX = 'qrshare-inbox'

/** @typedef {{ files: { name: string, type: string, lastModified: number }[], title: string, text: string, url: string }} Index */

/** El id de `#share=…`, o null. @param {string} hash */
export const shareId = (hash) => /^#share=([\w-]+)$/.exec(hash)?.[1] ?? null

/**
 * El texto que se manda, sin repetir: muchas apps ponen el enlace en `text` y en `url`. Con archivos
 * el título sobra: suele ser el nombre de la app o del archivo. La app de Android hace lo mismo
 * (`Intake.sharedText`).
 * @param {{ title: string, text: string, url: string }} shared @param {boolean} withFiles
 */
export function sharedText ({ title, text, url }, withFiles) {
  const lines = []
  if (title && !withFiles && !text.includes(title)) lines.push(title)
  if (text) lines.push(text)
  if (url && !text.includes(url)) lines.push(url)
  return lines.join('\n')
}

/** @param {string} id @returns {Promise<{ files: File[], text: string }>} */
export async function takeShared (id) {
  const box = await caches.open(INBOX)
  /** @param {string} path */
  const read = async (path) => {
    const res = await box.match(path)
    if (!res) throw new Error(`shared item not found: ${path}`)
    return res
  }
  /** @type {Index} */
  const index = await (await read(`./inbox/${id}`)).json()
  const files = []
  for (const [i, f] of index.files.entries()) {
    const blob = await (await read(`./inbox/${id}/${i}`)).blob()
    files.push(new File([blob], f.name, { type: f.type, lastModified: f.lastModified }))
  }
  await caches.delete(INBOX)
  return { files, text: sharedText(index, files.length > 0) }
}

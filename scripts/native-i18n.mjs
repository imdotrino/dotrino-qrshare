// Los textos de la app de Android salen de los de la PWA (src/i18n.js), que va delante
// (CONVENCIONES §16.1): una sola fuente. Aquí se dice cuáles usa, y los pocos que son solo suyos.
//
//   node scripts/native-i18n.mjs          escribe android/app/src/main/assets/i18n.json
//   node scripts/native-i18n.mjs --check  falla si el archivo no está al día
import { readFileSync, writeFileSync } from 'node:fs'
import { I18N } from '../src/i18n.js'

const TARGET = new URL('../android/app/src/main/assets/i18n.json', import.meta.url)

const SHARED = ['subtitle', 'send', 'sendHint', 'photos', 'files', 'more', 'startOver', 'pickedOne', 'pickedMany', 'pickedText', 'preparing',
  'textFile', 'scan', 'scanHint', 'link', 'device', 'sendingTo', 'sentAll', 'sentFail', 'retry', 'connecting', 'err_needs-direct', 'err_no-answer', 'err_other']

const NATIVE = {
  es: {
    offline: 'Sin conexión. Se vuelve a intentar solo.',
    err_read: 'no se pudo leer; compártelo otra vez',
    unreadOne: 'No se pudo abrir 1 archivo. Guárdalo en el teléfono y compártelo desde ahí.',
    unreadMany: 'No se pudieron abrir {n} archivos. Guárdalos en el teléfono y compártelos desde ahí.',
    nothing: 'La otra app no mandó nada que se pueda compartir.',
    busyTitle: 'Todavía se está enviando lo anterior',
    busyNew: 'Cortarlo y empezar otro',
    busyAdd: 'Agregar a ese envío'
  },
  en: {
    offline: 'No connection. It keeps trying by itself.',
    err_read: 'it could not be read; share it again',
    unreadOne: '1 file could not be opened. Save it on the phone and share it from there.',
    unreadMany: '{n} files could not be opened. Save them on the phone and share them from there.',
    nothing: 'The other app did not send anything that can be shared.',
    busyTitle: 'The previous one is still being sent',
    busyNew: 'Stop it and start another',
    busyAdd: 'Add to that one'
  }
}

/** @param {'es' | 'en'} lang */
const texts = (lang) => ({ ...Object.fromEntries(SHARED.map((k) => {
  const text = I18N[lang][k]
  if (typeof text !== 'string') throw new Error(`i18n: ${k} is not in src/i18n.js (${lang})`)
  return [k, text]
})), ...NATIVE[lang] })

const out = JSON.stringify({ es: texts('es'), en: texts('en') }, null, 1) + '\n'
if (process.argv.includes('--check')) {
  if (readFileSync(TARGET, 'utf8') !== out) { console.error('i18n.json is out of date: run node scripts/native-i18n.mjs'); process.exit(1) }
} else writeFileSync(TARGET, out)

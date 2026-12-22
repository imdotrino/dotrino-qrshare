import { RELAY_MAX_BYTES } from '@dotrino/proxy-client'
// Bilingüe es/en (CONVENCIONES §9). El idioma lo elige <dotrino-topbar>: persiste `dotrino.lang`,
// pone `document.documentElement.lang` y avisa con `dotrino-lang`. Aquí solo se lee.
export const I18N = {
  es: {
    title: 'QRShare — pasa fotos y archivos con un código QR',
    subtitle: 'Pasa fotos y archivos a otro aparato. Sin cuenta y sin instalar nada.',
    send: 'Enviar',
    sendHint: 'Elige las que quieras. Después el otro aparato escanea un código y le llegan todas.',
    receive: 'Recibir aquí',
    receiveHint: 'Escanea este código con el teléfono que tiene las fotos y elígelas ahí.',
    photos: 'Elegir fotos y videos',
    files: 'Otros archivos',
    more: 'Agregar más',
    startOver: 'Empezar de nuevo',
    pickedOne: '1 archivo listo ({size})',
    pickedMany: '{n} archivos listos ({size})',
    scan: 'Que lo escaneen con la cámara',
    scanHint: 'Pueden escanearlo varios teléfonos: a todos les llega lo mismo. No cierres esta pantalla.',
    link: 'Mandar el enlace',
    linkCopied: 'Enlace copiado',
    device: 'Aparato {n}',
    sendingTo: '{done} de {total}',
    sentAll: 'Listo: le llegó todo',
    sentFail: 'No llegaron {n}',
    retry: 'Intentar otra vez',
    giveTitle: 'Manda a la otra pantalla',
    giveHint: 'Elige las fotos y salen de una vez.',
    getTitle: 'Te están mandando archivos',
    connecting: 'Conectando…',
    noHost: 'La otra pantalla no contesta. Revisa que siga abierta.',
    waiting: 'Conectado. Esperando los archivos…',
    phoneLinked: 'Teléfono conectado. Elige las fotos en él.',
    receivingN: 'Recibiendo {done} de {total}…',
    receivedOne: 'Llegó 1 archivo',
    receivedMany: 'Llegaron los {n} archivos',
    preparing: 'Preparando lo que compartiste…',
    pickedText: 'Un texto listo',
    textFile: 'Texto',
    copy: 'Copiar',
    copied: 'Copiado',
    openLink: 'Abrir enlace',
    receivedText: 'Llegó un texto',
    save: 'Guardar',
    saveAll: 'Guardar todo',
    saveHint: 'También puedes tocar uno para guardar solo ese.',
    stale: 'Este enlace no sirve: es de una versión anterior o está incompleto. Pide que te muestren el código otra vez.',
    err_unsealed: 'Se descartó un mensaje sin cifrar',
    err_undecipherable: 'Llegó un mensaje que no es para este aparato',
    'err_needs-direct': 'es muy grande para el proxy (hasta {mb} MB) y los dos aparatos no se ven directo: conéctalos al mismo wifi',
    'err_no-answer': 'el otro aparato dejó de contestar',
    err_connect: 'No se pudo conectar. Revisa tu internet y recarga.',
    err_share: 'No se pudo abrir lo que compartiste. Puede ser muy grande para el navegador: elígelo aquí.',
    err_other: 'algo falló en el envío'
  },
  en: {
    title: 'QRShare — share photos and files with a QR code',
    subtitle: 'Move photos and files to another device. No account, nothing to install.',
    send: 'Send',
    sendHint: 'Pick as many as you like. Then the other device scans a code and gets them all.',
    receive: 'Receive here',
    receiveHint: 'Scan this code with the phone that has the photos and pick them there.',
    photos: 'Choose photos and videos',
    files: 'Other files',
    more: 'Add more',
    startOver: 'Start over',
    pickedOne: '1 file ready ({size})',
    pickedMany: '{n} files ready ({size})',
    scan: 'Have them scan it with the camera',
    scanHint: 'Several phones can scan it: they all get the same files. Keep this screen open.',
    link: 'Send the link',
    linkCopied: 'Link copied',
    device: 'Device {n}',
    sendingTo: '{done} of {total}',
    sentAll: 'Done: it got everything',
    sentFail: '{n} did not get there',
    retry: 'Try again',
    giveTitle: 'Send to the other screen',
    giveHint: 'Pick the photos and they go right away.',
    getTitle: 'Someone is sending you files',
    connecting: 'Connecting…',
    noHost: 'The other screen is not answering. Check that it is still open.',
    waiting: 'Connected. Waiting for the files…',
    phoneLinked: 'Phone connected. Pick the photos on it.',
    receivingN: 'Receiving {done} of {total}…',
    receivedOne: '1 file received',
    receivedMany: 'All {n} files received',
    preparing: 'Getting what you shared ready…',
    pickedText: 'A text is ready',
    textFile: 'Text',
    copy: 'Copy',
    copied: 'Copied',
    openLink: 'Open link',
    receivedText: 'A text arrived',
    save: 'Save',
    saveAll: 'Save all',
    saveHint: 'You can also tap one to save just that one.',
    stale: 'This link does not work: it is from an older version or incomplete. Ask them to show you the code again.',
    err_unsealed: 'An unencrypted message was discarded',
    err_undecipherable: 'A message arrived that is not for this device',
    'err_needs-direct': 'it is too big for the proxy (up to {mb} MB) and the two devices cannot reach each other directly: put them on the same Wi-Fi',
    'err_no-answer': 'the other device stopped answering',
    err_connect: 'Could not connect. Check your internet and reload.',
    err_share: 'Could not open what you shared. It may be too big for the browser: pick it here.',
    err_other: 'something failed while sending'
  }
}

/** @typedef {keyof typeof I18N.es} Key */

/** @returns {'es' | 'en'} */
export function lang () {
  const doc = (document.documentElement.lang || '').toLowerCase()
  if (doc === 'es' || doc === 'en') return doc
  return (navigator.language || 'es').toLowerCase().startsWith('en') ? 'en' : 'es'
}

/** @param {Key} key @param {Record<string, unknown>} [vars] @returns {string} */
export const t = (key, vars = {}) => I18N[lang()][key].replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''))

/** El texto de un fallo por su `code`. @param {string} code */
export const errorText = (code) => t(/** @type {Key} */ (Object.hasOwn(I18N.es, 'err_' + code) ? 'err_' + code : 'err_other'), { mb: Math.floor(RELAY_MAX_BYTES / 1024 ** 2) })

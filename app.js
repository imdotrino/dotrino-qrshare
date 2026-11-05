/**
 * QRShare — transferencia de archivos P2P.
 *
 * DOS COSAS QUE ANTES ESTABAN MAL, Y SON LA MISMA LÍNEA DE CÓDIGO:
 *
 *   1. El transporte era un WebSocket casero contra el proxio, o sea el protocolo
 *      copiado dentro de la app. Ahora es el pilar del ecosistema,
 *      `@dotrino/proxy-client` (CLAUDE.md, «usar SIEMPRE las herramientas del
 *      ecosistema»).
 *   2. La señalización viajaba EN CLARO. El proxio enruta pero no cifra, así que
 *      una oferta SDP —que lleva las direcciones IP del aparato y dice con quién se
 *      conecta— la leía quien opera el proxio. Ahora va sellada extremo a extremo
 *      (CONVENCIONES §4.1): `sendSealed()` para salir y `requireSealed: true` para
 *      no aceptar nada en claro de vuelta.
 *
 * DE DÓNDE SALE LA LLAVE DEL OTRO LADO. Sellar exige la llave de cifrado del
 * destinatario, y el pilar no la descubre solo: se la tiene que dar la app. Aquí no
 * hace falta inventar nada, porque la app YA tiene un momento de emparejamiento que
 * no pasa por el proxio — el QR. Quien lo muestra pone ahí sus dos llaves públicas
 * (la de firma, que es por dónde se le escribe, y la de cifrado, que es con qué se
 * le sella); quien lo escanea las lee de la pantalla del otro.
 *
 * Y AL REVÉS, que es donde esto se rompe: el QR va en UNA dirección, así que el que
 * lo muestra no conoce al que escanea. Por eso la PRIMERA respuesta del que escanea
 * —ya sellada, porque él sí puede— lleva sus propias llaves dentro. A partir de ahí
 * los dos lados sellan y los dos lados rechazan lo que no venga sellado, que es lo
 * único que sirve: sellar solo de salida se lo salta quien acepte texto en claro.
 */
import {
  WebSocketProxyClient,
  makeEncKeypair,
  setSealingPrimitives,
  setKeypairStore,
  getPublicKeyJwk,
  signData,
} from 'https://cdn.jsdelivr.net/npm/@dotrino/proxy-client@0.19/+esm';
import * as contentCrypto from 'https://cdn.jsdelivr.net/npm/@dotrino/identity@0.89/content/+esm';
import { qrSvg } from 'https://cdn.jsdelivr.net/npm/@dotrino/qr@0.2/svg/+esm';

// El sellado del pilar es `wrapForMember`/`openWrap` de `@dotrino/identity/content`,
// la misma cripto de los secretos sellados del vault. Se inyecta aquí, en vez de
// dejar que el pilar la importe solo a mitad de un envío: así la dependencia está a
// la vista, pinada, y si falta se sabe al arrancar y no al mandar la oferta.
setSealingPrimitives(contentCrypto);

// LLAVE DE TRANSPORTE EFÍMERA, una por carga de página. El pilar la guardaría en
// localStorage, que es lo correcto para una app con identidad estable; aquí no: un
// traspaso empareja una vez por QR y se acaba, y una llave persistente convertiría
// cada visita en la misma identidad reconocible ante el proxio sin que nadie lo
// pida. Sigue siendo la llave del pilar, no una propia: solo cambia dónde se guarda.
/** @type {object | null} */
let memoryKeypair = null;
setKeypairStore({
  get: async () => memoryKeypair,
  set: async (pair) => { memoryKeypair = pair; },
});

const PROXY_URL = 'wss://proxy.dotrino.com';

// ===== IDIOMA (CONVENCIONES §9: bilingüe es/en) =====
// El toggle vive en <dotrino-topbar>: persiste la elección en `dotrino.lang`, pone
// `document.documentElement.lang` y avisa con el evento `dotrino-lang`. Aquí solo
// se lee lo que él decidió y se traduce lo de la app. Mismo patrón que la landing
// de @dotrino/install (web/index.html).
const I18N = {
  es: {
    title: 'QRShare — envía archivos con un código QR',
    senderSubtitle: 'Envía un archivo a otro dispositivo escaneando un código QR',
    selectFile: 'Seleccionar archivo',
    colFile: 'Archivo',
    colSize: 'Tamaño',
    colStatus: 'Estado',
    colActions: 'Acciones',
    emptyTitle: 'No hay archivos seleccionados',
    emptyHint: 'Haz clic en «Seleccionar archivo» para comenzar',
    close: 'Cerrar',
    shareFile: 'Compartir archivo',
    fileLabel: 'Archivo:',
    urlLabel: 'Enlace:',
    progressLabel: 'Progreso de la transferencia:',
    copyUrl: 'Copiar enlace',
    share: 'Compartir',
    showQr: 'Ver QR',
    statusPending: 'Pendiente',
    statusTransferring: 'Transfiriendo {progress}%',
    statusSent: 'Enviado',
    statusCompleted: 'Completado',
    statusShared: 'Compartido',
    receiverSubtitle: 'Recepción de archivo',
    connecting: 'Conectando...',
    download: 'Descargar archivo',
    waitingFile: 'Esperando archivo...',
    receiving: 'Recibiendo...',
    transferError: 'Error en la transferencia',
    transferDone: '✓ Transferencia completada',
    staleLink: 'Este enlace no sirve para recibir un archivo: es de una versión anterior de la app o está incompleto. Pide al otro dispositivo que muestre el QR de nuevo.',
    startOver: 'Empezar de nuevo',
    errConnect: 'No se pudo conectar',
    errIdentify: 'No se pudo identificar',
    errUnsealed: 'Se descartó un mensaje sin sellar',
    errUndecipherable: 'Llegó un mensaje que no es para este dispositivo',
    errNotReady: 'Todavía no hay conexión',
    errCopy: 'No se pudo copiar el enlace',
    errNoPeerKeys: 'El otro dispositivo no envió sus llaves',
    errOffer: 'No se pudo enviar la oferta',
    errAnswer: 'Respuesta inválida',
    errCandidate: 'No se pudo enviar un candidato',
    errHello: 'No se pudo avisar al emisor',
    errReply: 'No se pudo responder a la oferta',
  },
  en: {
    title: 'QRShare — send files with a QR code',
    senderSubtitle: 'Send a file to another device by scanning a QR code',
    selectFile: 'Select file',
    colFile: 'File',
    colSize: 'Size',
    colStatus: 'Status',
    colActions: 'Actions',
    emptyTitle: 'No files selected',
    emptyHint: 'Click “Select file” to get started',
    close: 'Close',
    shareFile: 'Share file',
    fileLabel: 'File:',
    urlLabel: 'Link:',
    progressLabel: 'Transfer progress:',
    copyUrl: 'Copy link',
    share: 'Share',
    showQr: 'Show QR',
    statusPending: 'Pending',
    statusTransferring: 'Transferring {progress}%',
    statusSent: 'Sent',
    statusCompleted: 'Completed',
    statusShared: 'Shared',
    receiverSubtitle: 'Receiving a file',
    connecting: 'Connecting...',
    download: 'Download file',
    waitingFile: 'Waiting for the file...',
    receiving: 'Receiving...',
    transferError: 'Transfer error',
    transferDone: '✓ Transfer completed',
    staleLink: 'This link cannot receive a file: it comes from an older version of the app or it is incomplete. Ask the other device to show the QR again.',
    startOver: 'Start over',
    errConnect: 'Could not connect',
    errIdentify: 'Could not identify this device',
    errUnsealed: 'An unsealed message was discarded',
    errUndecipherable: 'A message arrived that is not for this device',
    errNotReady: 'Not connected yet',
    errCopy: 'Could not copy the link',
    errNoPeerKeys: 'The other device did not send its keys',
    errOffer: 'Could not send the offer',
    errAnswer: 'Invalid answer',
    errCandidate: 'Could not send a candidate',
    errHello: 'Could not notify the sender',
    errReply: 'Could not reply to the offer',
  },
};

/**
 * El idioma vigente: el que eligió el usuario en el topbar, o el del navegador.
 * @returns {'es' | 'en'}
 */
function currentLang () {
  const docLang = (document.documentElement.lang || '').toLowerCase();
  if (docLang === 'es' || docLang === 'en') return docLang;
  let saved = null;
  try { saved = localStorage.getItem('dotrino.lang'); } catch (_) {}
  if (saved === 'es' || saved === 'en') return saved;
  return (navigator.language || 'es').toLowerCase().startsWith('en') ? 'en' : 'es';
}

/** @typedef {keyof typeof I18N.es} I18nKey */

/**
 * ¿`key` es una clave de I18N? (Las claves de `data-i18n` llegan del HTML como texto.)
 * @param {unknown} key
 * @returns {key is I18nKey}
 */
function isI18nKey (key) {
  return typeof key === 'string' && Object.hasOwn(I18N.es, key);
}

/**
 * Traduce una clave, con `{nombre}` sustituido por `vars.nombre`.
 * @param {string | undefined} key
 * @param {Record<string, unknown>} [vars]
 * @returns {string}
 */
function t (key, vars = {}) {
  const dict = I18N[currentLang()] || I18N.es;
  const text = isI18nKey(key) ? dict[key] : undefined;
  if (text === undefined) throw errorWithCode(`missing i18n key: ${key}`, 'i18n-missing');
  return text.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
}

/**
 * Vuelve a pintar los textos estáticos marcados con `data-i18n*` (sin perder estado).
 * @param {ParentNode} [root]
 */
function applyI18n (root = document) {
  /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-i18n]')).forEach((el) => { el.textContent = t(el.dataset.i18n); });
  /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-i18n-aria]')).forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
  /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-i18n-title]')).forEach((el) => { el.setAttribute('title', t(el.dataset.i18nTitle)); });
  document.title = t('title');
}

/** Versión del código de emparejamiento que viaja en el QR. */
const PAIRING_VERSION = '1';

/** Una coordenada de P-256 en base64url: 32 bytes → 43 caracteres. */
const COORD = /^[A-Za-z0-9_-]{43}$/;

/**
 * Error con un `code` estable: el contrato es el code, nunca la frase (§8.1).
 * @param {string} message
 * @param {string} code
 * @returns {Error & { code: string }}
 */
function errorWithCode (message, code) {
  return Object.assign(new Error(message), { code });
}

/**
 * El elemento `id` de la pantalla pintada. Si falta es un fallo del render, y se dice con
 * su nombre en vez de con un TypeError sobre null.
 * @param {string} id
 * @returns {HTMLElement}
 */
function byId (id) {
  const el = document.getElementById(id);
  if (!el) throw errorWithCode(`missing element #${id}`, 'missing-element');
  return el;
}

/**
 * La forma canónica de una llave pública P-256, y la MISMA en los dos lados.
 *
 * El proxio enruta comparando la cadena del JWK tal cual, así que la que el emisor
 * anuncia en `identify` y la que el destinatario escribe en `to_publickey` tienen
 * que salir byte a byte iguales. Por eso se construyen aquí y no con lo que
 * devuelva `exportKey`, que añade campos y no promete el orden.
 * @param {string} x
 * @param {string} y
 * @returns {string}
 */
function jwkString (x, y) {
  return JSON.stringify({ kty: 'EC', crv: 'P-256', x, y });
}

/**
 * Lo que va en el QR: versión + las dos llaves, como coordenadas sueltas.
 *
 * Se mandan solo `x` e `y` porque el resto del JWK es constante y el QR se paga por
 * byte: así el código de emparejamiento ocupa 177 caracteres en vez de casi 300.
 * @param {PeerKeys} keys
 * @returns {string}
 */
function encodePairing ({ publickey, encPub }) {
  const sign = JSON.parse(publickey);
  const enc = JSON.parse(encPub);
  return [PAIRING_VERSION, sign.x, sign.y, enc.x, enc.y].join('.');
}

/**
 * Las dos llaves públicas de una punta, como JWK en texto.
 * @typedef {{ publickey: string, encPub: string }} PeerKeys
 */

/**
 * Lee el código de emparejamiento. Devuelve `null` si no es uno válido.
 * @param {unknown} raw
 * @returns {PeerKeys | null}
 */
function decodePairing (raw) {
  const parts = String(raw || '').replace(/^#/, '').split('.');
  if (parts.length !== 5 || parts[0] !== PAIRING_VERSION) return null;
  const [, signX, signY, encX, encY] = parts;
  if (![signX, signY, encX, encY].every((coord) => COORD.test(coord))) return null;
  return { publickey: jwkString(signX, signY), encPub: jwkString(encX, encY) };
}

/**
 * Un archivo elegido para enviar.
 * @typedef {object} FileInfo
 * @property {string} id
 * @property {File} file
 * @property {string} name
 * @property {number} size
 * @property {string} type
 * @property {boolean} shared
 * @property {number} progress
 * @property {'pending' | 'transferring' | 'sent' | 'completed' | 'shared'} status
 */

/**
 * La señalización que se cruzan las dos puntas, ya abierta por el pilar. Llega de fuera:
 * cada campo se comprueba antes de usarlo.
 * @typedef {object} Signal
 * @property {string} [type]
 * @property {unknown} [publickey]
 * @property {unknown} [encPub]
 * @property {RTCSessionDescriptionInit} [sdp]
 * @property {RTCIceCandidateInit} [candidate]
 */

class QRShareApp {
  constructor () {
    /** @type {WebSocketProxyClient | null} */
    this.client = null;
    /** @type {string | null} mi llave de firma (por dónde me escriben) */
    this.publickey = null;
    /** @type {string | null} mi llave de cifrado (con qué me sellan) */
    this.encPub = null;
    /** @type {CryptoKey | null} */
    this.encPrivateKey = null;
    /** @type {PeerKeys | null} las del otro lado */
    this.peer = null;
    /** @type {'sender' | 'receiver' | 'stale' | null} */
    this.role = null;
    /** @type {RTCPeerConnection | null} */
    this.pc = null;
    /** @type {RTCDataChannel | null} */
    this.dc = null;
    /** @type {Map<string, FileInfo>} */
    this.files = new Map();
    /** @type {ArrayBuffer[]} */
    this.receivedChunks = [];
    this.receivedBytes = 0;
    /** @type {number} */
    this.incomingSize = 0;
    /** @type {string | null} */
    this.currentFileId = null;
    /** @type {Promise<unknown> | null} */
    this._identified = null;

    /** @type {{ keyOrText: string, isError: boolean } | null} */
    this._status = null;

    // Asa para las pruebas de punta a punta (§5: las apps se prueban con Playwright).
    window.qrshareApp = this;

    document.addEventListener('dotrino-lang', () => this.onLangChange());

    this.init();
  }

  async init () {
    this.detectRole();
    this.renderUI();
    if (this.role === 'stale') return;
    try {
      await this.connect();
    } catch (error) {
      this.reportFailure(t('errConnect'), error);
    }
  }

  detectRole () {
    const pairing = decodePairing(window.location.hash);
    if (pairing) {
      this.peer = pairing;
      this.role = 'receiver';
      return;
    }
    // Un enlace que trae algo pero no es un emparejamiento válido NO se trata como
    // «soy el emisor»: eso sería atender en silencio a quien pedía otra cosa. Los
    // enlaces `?peer=<token>` de la versión anterior caen justo aquí.
    const hasStaleLink = window.location.hash.length > 1 ||
      new URLSearchParams(window.location.search).has('peer');
    this.role = hasStaleLink ? 'stale' : 'sender';
  }

  // ===== TRANSPORTE =====

  async connect () {
    const own = await makeEncKeypair();
    this.encPrivateKey = own.privateKey;
    this.encPub = own.encPub;

    const exported = JSON.parse(await getPublicKeyJwk());
    this.publickey = jwkString(exported.x, exported.y);

    const client = new WebSocketProxyClient({
      url: PROXY_URL,
      // Nada en claro, ni al enviar ni al recibir. Las dos direcciones, porque la
      // que falta es la que se salta el sellado entero (§4.1).
      requireSealed: true,
      myEncPrivateKey: this.encPrivateKey,
      // El canal de datos del archivo lo negocia esta app con su propio
      // RTCPeerConnection; el WebRTC del pilar solo sirve al envío por token, que
      // aquí no se usa. Encenderlo sería negociar dos veces para nada.
      enableWebRTC: false,
    });

    this.client = client;

    client.on('message', (from, payload, meta) => {
      this.onSignal(/** @type {Signal} */ (payload), meta, from);
    });
    client.on('error', (error) => this.onTransportError(error));
    // Una reconexión trae un token nuevo, y el proxio pierde a quién pertenecía el
    // anterior: hay que volver a identificarse o nadie puede escribirnos.
    client.on('token', () => {
      const identified = this.identifySelf();
      this._identified = identified;
      identified.catch((error) => this.reportFailure(t('errIdentify'), error));
    });

    await client.connect();
    await this._identified;

    if (this.role === 'sender') this.onSenderReady();
    else this.onReceiverReady();
  }

  identifySelf () {
    if (!this.client || !this.publickey) throw errorWithCode('identify before connect', 'not-ready');
    return this.client.identifyAs({ publickey: this.publickey, sign: signData });
  }

  /**
   * El enlace que se pinta en el QR: mis dos llaves, en el `#fragment`.
   *
   * Va en el fragmento y no en la query porque el fragmento NO llega al servidor
   * (CLAUDE.md, §SEO): lo que empareja a dos aparatos no tiene por qué pasar por
   * los registros de nadie.
   */
  pairingUrl () {
    if (!this.publickey || !this.encPub) {
      throw errorWithCode('pairing url requested before the transport was ready', 'not-ready');
    }
    const code = encodePairing({ publickey: this.publickey, encPub: this.encPub });
    return `${window.location.origin}${window.location.pathname}#${code}`;
  }

  /**
   * Mandar señalización al otro lado, SELLADA.
   *
   * Sin la llave de cifrado del destinatario no hay sobre que valga, y entonces esto
   * se para con `code: 'unsealed'` — no manda en claro «para que al menos funcione».
   * El code importa: «no tengo la llave del otro lado» se arregla emparejando y «se
   * cayó la red» esperando, y confundirlos cuesta la tarde (§4.1).
   */
  /** @param {object} payload */
  async sendSignal (payload) {
    if (!this.peer || !this.peer.publickey || !this.peer.encPub) {
      throw errorWithCode('sendSignal: no paired peer keys', 'unsealed');
    }
    if (!this.client) throw errorWithCode('sendSignal before connect', 'not-ready');
    // `ephemeral`: la señalización caduca. Entregar una oferta SDP mañana no es
    // tarde, es incorrecto — reinicia una negociación imposible.
    await this.client.sendSealed([this.peer.publickey], payload, {
      peerEncPub: this.peer.encPub,
      ephemeral: true,
    });
  }

  /**
   * Lo que llega. El sobre lo abre el PILAR, no la app: si abrieran los dos, el
   * primero que llega sin la llave lo descarta y el otro no ve nada nunca. Aquí solo
   * se comprueba que venía sellado.
   */
  /**
   * @param {Signal} payload
   * @param {{ sealed?: boolean } | undefined} meta
   * @param {string} from
   */
  onSignal (payload, meta, from) {
    if (!meta || meta.sealed !== true) {
      this.reportFailure(t('errUnsealed'), errorWithCode(
        `rejected an unsealed message from ${from}`, 'unsealed'));
      return;
    }
    if (this.role === 'sender') this.handleSenderMessage(payload);
    else this.handleReceiverMessage(payload);
  }

  /** @param {{ type?: string, reason?: string }} error */
  onTransportError (error) {
    const code = error && error.type;
    if (code === 'unsealed') {
      this.reportFailure(t('errUnsealed'), errorWithCode(
        `transport dropped a plaintext message (${error.reason})`, 'unsealed'));
      return;
    }
    if (code === 'undecipherable') {
      this.reportFailure(t('errUndecipherable'), errorWithCode(
        'sealed for somebody else, or tampered with', 'undecipherable'));
      return;
    }
    console.error('[qrshare] transport error:', error);
  }

  /**
   * Un fallo se ve y se dice: nada de seguir como si nada.
   * @param {string} text
   * @param {unknown} error
   */
  reportFailure (text, error) {
    const e = /** @type {{ code?: string, message?: string } | null | undefined} */ (error);
    const code = e && e.code ? ` [${e.code}]` : '';
    console.error('[qrshare] %s%s: %s', text, code, (e && e.message) || error);
    this.updateStatus(text + code, true);
    const banner = document.getElementById('appError');
    if (banner) {
      banner.textContent = text + code;
      banner.style.display = 'block';
    }
  }

  // ===== EMISOR =====

  onSenderReady () {
    // No se vuelve a renderizar: `renderUI()` ya pintó la pantalla antes de
    // conectar, y repintar aquí borraría un archivo elegido mientras tanto.
    console.log('[qrshare] sender ready');
  }

  renderSenderUI () {
    const app = byId('app');
    app.innerHTML = `
      <div class="sender-container">
        <h1>QRShare</h1>
        <p class="subtitle" data-i18n="senderSubtitle"></p>

        <div id="appError" class="error" style="display: none;"></div>

        <button id="selectBtn" class="btn btn-primary" data-testid="select-file" data-i18n="selectFile"></button>
        <input type="file" id="fileInput" />

        <table class="files-table" style="display: none;">
          <thead>
            <tr>
              <th data-i18n="colFile"></th>
              <th data-i18n="colSize"></th>
              <th data-i18n="colStatus"></th>
              <th data-i18n="colActions"></th>
            </tr>
          </thead>
          <tbody id="filesTableBody">
          </tbody>
        </table>

        <div class="empty-state" id="emptyState">
          <p data-i18n="emptyTitle"></p>
          <p data-i18n="emptyHint"></p>
        </div>
      </div>

      <div id="qrModal" class="modal">
        <div class="modal-content">
          <button class="modal-close" id="closeModal" data-i18n-aria="close" data-i18n-title="close">&times;</button>
          <h2 data-i18n="shareFile"></h2>
          <div id="qrContainer" data-testid="qr"></div>
          <div class="file-info-modal">
            <p><strong data-i18n="fileLabel"></strong> <span id="modalFileName"></span></p>
            <p><strong data-i18n="urlLabel"></strong> <span id="modalFileUrl" data-testid="pairing-url"></span></p>
          </div>
          <div id="transferProgress">
            <p style="font-weight: 600; margin-bottom: 12px;" data-i18n="progressLabel"></p>
            <div id="progressBar"><div id="progressFill"></div></div>
            <div id="progressText"></div>
          </div>
          <button id="copyUrlBtn" class="btn btn-secondary" style="width: 100%; margin-top: 16px;" data-i18n="copyUrl"></button>
        </div>
      </div>
    `;
    applyI18n(app);

    byId('selectBtn').addEventListener('click', () => this.selectFile());
    const fileInput = /** @type {HTMLInputElement} */ (byId('fileInput'));
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        this.addFile(file);
      }
    });
    byId('closeModal').addEventListener('click', () => this.closeModal());
    byId('copyUrlBtn').addEventListener('click', () => this.copyUrl());

    byId('qrModal').addEventListener('click', (e) => {
      if (/** @type {HTMLElement} */ (e.target).id === 'qrModal') this.closeModal();
    });
  }

  selectFile () {
    byId('fileInput').click();
  }

  /** @param {File} file */
  addFile (file) {
    const fileId = 'file_' + Date.now();
    this.files.set(fileId, {
      id: fileId,
      file: file,
      name: file.name,
      size: file.size,
      type: file.type,
      shared: false,
      progress: 0,
      status: 'pending'
    });

    this.updateFilesTable();
  }

  updateFilesTable () {
    const table = /** @type {HTMLElement | null} */ (document.querySelector('.files-table'));
    if (!table) throw errorWithCode('missing element .files-table', 'missing-element');
    const tbody = byId('filesTableBody');
    const emptyState = byId('emptyState');

    if (this.files.size === 0) {
      table.style.display = 'none';
      emptyState.style.display = 'block';
      return;
    }

    table.style.display = 'table';
    emptyState.style.display = 'none';
    tbody.innerHTML = '';

    this.files.forEach((fileInfo, fileId) => {
      const row = document.createElement('tr');
      let actionBtn = '';

      if (!fileInfo.shared) {
        actionBtn = `<button class="btn btn-primary share-btn" data-testid="share" data-file-id="${fileId}" style="padding: 6px 12px; font-size: 0.9em;">${t('share')}</button>`;
      } else {
        actionBtn = `<button class="btn btn-secondary show-qr-btn" data-testid="show-qr" data-file-id="${fileId}" style="padding: 6px 12px; font-size: 0.9em;">${t('showQr')}</button>`;
      }

      row.innerHTML = `
        <td class="file-name">${fileInfo.name}</td>
        <td class="file-size">${this.formatSize(fileInfo.size)}</td>
        <td><span class="file-status status-${fileInfo.status}" data-testid="file-status">${this.getStatusText(fileInfo.status, fileInfo.progress)}</span></td>
        <td>${actionBtn}</td>
      `;

      if (!fileInfo.shared) {
        row.querySelector('.share-btn')?.addEventListener('click', () => this.shareFile(fileId));
      } else {
        row.querySelector('.show-qr-btn')?.addEventListener('click', () => this.showQR(fileId));
      }

      tbody.appendChild(row);
    });
  }

  /**
   * @param {FileInfo['status']} status
   * @param {number} progress
   * @returns {string}
   */
  getStatusText (status, progress) {
    if (status === 'pending') return t('statusPending');
    if (status === 'transferring') return t('statusTransferring', { progress });
    if (status === 'sent') return t('statusSent');
    if (status === 'completed') return t('statusCompleted');
    return t('statusShared');
  }

  /** @param {string} fileId */
  shareFile (fileId) {
    const fileInfo = this.fileInfo(fileId);
    fileInfo.shared = true;
    fileInfo.status = 'shared';
    this.files.set(fileId, fileInfo);
    this.updateFilesTable();
    this.showQR(fileId);
  }

  /** @param {string} fileId */
  showQR (fileId) {
    const fileInfo = this.fileInfo(fileId);
    let url;
    try {
      url = this.pairingUrl();
    } catch (error) {
      this.reportFailure(t('errNotReady'), error);
      return;
    }

    byId('modalFileName').textContent = fileInfo.name;
    byId('modalFileUrl').textContent = url;

    // El QR del ecosistema (@dotrino/qr): se dibuja en el cliente, negro sobre blanco.
    const qrContainer = byId('qrContainer');
    qrContainer.innerHTML = qrSvg(url);
    qrContainer.firstElementChild?.setAttribute('width', '240');
    qrContainer.firstElementChild?.setAttribute('height', '240');

    byId('qrModal').classList.add('show');
    this.currentFileId = fileId;
  }

  closeModal () {
    byId('qrModal').classList.remove('show');
  }

  copyUrl () {
    const url = byId('modalFileUrl').textContent || '';
    navigator.clipboard.writeText(url).catch((error) => {
      this.reportFailure(t('errCopy'), error);
    });
  }

  /** @param {Signal} msg */
  handleSenderMessage (msg) {
    if (msg.type === 'hello') {
      // El QR va en una sola dirección: aquí es donde el emisor se entera de con
      // qué llave sellar la respuesta. Sin las dos, no hay conversación.
      if (typeof msg.publickey !== 'string' || typeof msg.encPub !== 'string') {
        this.reportFailure(t('errNoPeerKeys'), errorWithCode(
          'hello without pairing keys', 'unsealed'));
        return;
      }
      this.peer = { publickey: msg.publickey, encPub: msg.encPub };
      console.log('[qrshare] receiver paired');
      const fileId = this.currentFileId;
      if (!fileId) {
        this.reportFailure(t('errOffer'), errorWithCode('hello before a file was shared', 'no-file'));
        return;
      }
      this.createOffer(fileId).catch((error) => {
        this.reportFailure(t('errOffer'), error);
      });
    }
    else if (msg.type === 'answer') {
      console.log('[qrshare] answer received');
      if (!msg.sdp) {
        this.reportFailure(t('errAnswer'), errorWithCode('answer without sdp', 'bad-signal'));
        return;
      }
      if (this.pc) {
        this.pc.setRemoteDescription(new RTCSessionDescription(msg.sdp))
          .catch((error) => this.reportFailure(t('errAnswer'), error));
      }
    }
    else if (msg.type === 'ice') {
      this.addRemoteCandidate(msg.candidate);
    }
  }

  /** La conexión directa de las dos puntas: los mismos STUN y la misma salida de candidatos. */
  newPeerConnection () {
    const pc = new RTCPeerConnection({ iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ] });
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        this.sendSignal({ type: 'ice', candidate: e.candidate })
          .catch((error) => this.reportFailure(t('errCandidate'), error));
      }
    };
    return pc;
  }

  /** @param {RTCIceCandidateInit | undefined} candidate */
  addRemoteCandidate (candidate) {
    if (this.pc && candidate) {
      this.pc.addIceCandidate(new RTCIceCandidate(candidate))
        .catch(e => console.warn('[qrshare] ICE error:', e));
    }
  }

  /** @param {string} fileId */
  async createOffer (fileId) {
    const pc = this.newPeerConnection();
    this.pc = pc;
    const dc = pc.createDataChannel('fileTransfer', { ordered: true });
    this.dc = dc;

    dc.onopen = () => {
      console.log('[qrshare] data channel open');
      this.startSendingFile(fileId);
    };


    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this.sendSignal({ type: 'offer', sdp: pc.localDescription });
  }

  /**
   * El archivo `fileId`, que tiene que estar en la lista.
   * @param {string} fileId
   * @returns {FileInfo}
   */
  fileInfo (fileId) {
    const fileInfo = this.files.get(fileId);
    if (!fileInfo) throw errorWithCode(`unknown file ${fileId}`, 'unknown-file');
    return fileInfo;
  }

  /** @param {string} fileId */
  startSendingFile (fileId) {
    const fileInfo = this.fileInfo(fileId);
    const file = fileInfo.file;
    const CHUNK_SIZE = 64 * 1024;
    const dc = this.dc;
    if (!dc) throw errorWithCode('startSendingFile without a data channel', 'not-ready');

    // Metadatos del archivo
    dc.send(JSON.stringify({
      type: 'metadata',
      name: file.name,
      size: file.size,
      mimeType: file.type
    }));

    let offset = 0;

    const sendNextChunk = () => {
      if (offset >= file.size) {
        dc.send(JSON.stringify({ type: 'end' }));
        fileInfo.status = 'sent';
        this.files.set(fileId, fileInfo);
        this.updateFilesTable();
        return;
      }

      // Backpressure
      if (dc.bufferedAmount > CHUNK_SIZE * 8) {
        dc.onbufferedamountlow = () => {
          dc.onbufferedamountlow = null;
          sendNextChunk();
        };
        return;
      }

      const chunk = file.slice(offset, offset + CHUNK_SIZE);
      const reader = new FileReader();

      reader.onload = () => {
        // readAsArrayBuffer: el resultado es un ArrayBuffer.
        dc.send(/** @type {ArrayBuffer} */ (reader.result));
        offset += chunk.size;

        const progress = Math.round((offset / file.size) * 100);
        fileInfo.progress = progress;
        fileInfo.status = 'transferring';
        this.files.set(fileId, fileInfo);
        this.updateFilesTable();

        byId('transferProgress').style.display = 'block';
        byId('progressFill').style.width = progress + '%';
        byId('progressText').textContent = `${this.formatSize(offset)} / ${this.formatSize(file.size)} (${progress}%)`;

        setTimeout(sendNextChunk, 0);
      };

      reader.readAsArrayBuffer(chunk);
    };

    fileInfo.status = 'transferring';
    this.files.set(fileId, fileInfo);
    this.updateFilesTable();
    sendNextChunk();
  }

  // ===== RECEPTOR =====

  onReceiverReady () {
    console.log('[qrshare] receiver ready');
    this.notifySender().catch((error) => {
      this.reportFailure(t('errHello'), error);
    });
  }

  renderReceiverUI () {
    const app = byId('app');
    app.innerHTML = `
      <div class="receiver-container">
        <h1>QRShare</h1>
        <p class="subtitle" data-i18n="receiverSubtitle"></p>

        <div id="appError" class="error" style="display: none;"></div>

        <div id="fileInfoReceiver">
          <div class="receiver-file-name" id="receiverFileName" data-testid="received-name"></div>
          <div class="receiver-file-detail" id="receiverFileSize"></div>
        </div>

        <div id="receiverStatus" data-testid="receiver-status"></div>

        <div id="progressContainerReceiver">
          <div id="progressBar"><div id="progressFill"></div></div>
          <div id="progressText"></div>
        </div>

        <button id="downloadBtn" class="btn btn-primary" data-testid="download" data-i18n="download"></button>
      </div>
    `;
    applyI18n(app);
    this.updateStatus('connecting');
  }

  /** Un enlace de una versión anterior, o roto: se dice, no se atiende a medias. */
  renderStaleLinkUI () {
    const app = byId('app');
    app.innerHTML = `
      <div class="receiver-container">
        <h1>QRShare</h1>
        <div class="error" data-testid="stale-link" data-i18n="staleLink"></div>
        <p><a href="./" data-i18n="startOver"></a></p>
      </div>
    `;
    applyI18n(app);
  }

  /**
   * El primer mensaje del receptor, y el que cierra el círculo: va sellado con la
   * llave que venía en el QR, y lleva dentro las suyas para que el emisor pueda
   * contestar sellando también.
   */
  async notifySender () {
    await this.sendSignal({
      type: 'hello',
      publickey: this.publickey,
      encPub: this.encPub,
    });
    this.updateStatus('waitingFile');
  }

  /**
   * Estado del receptor. Recibe una CLAVE de I18N (o un texto ya traducido cuando
   * viene de `reportFailure`): se recuerda cuál fue para repintarla si cambia el idioma.
   */
  /**
   * @param {string} keyOrText
   * @param {boolean} [isError]
   */
  updateStatus (keyOrText, isError = false) {
    this._status = { keyOrText, isError };
    const statusEl = document.getElementById('receiverStatus');
    if (statusEl) {
      statusEl.textContent = isI18nKey(keyOrText) ? t(keyOrText) : keyOrText;
      statusEl.className = isError ? 'error' : '';
    }
  }

  /** Cambio de idioma desde el topbar: se traduce lo pintado sin tocar el estado. */
  onLangChange () {
    applyI18n();
    if (this.role === 'sender' && this.files.size) this.updateFilesTable();
    if (this._status) this.updateStatus(this._status.keyOrText, this._status.isError);
  }

  /** @param {Signal} msg */
  handleReceiverMessage (msg) {
    if (msg.type === 'offer') {
      console.log('[qrshare] offer received');
      if (!msg.sdp) {
        this.reportFailure(t('errReply'), errorWithCode('offer without sdp', 'bad-signal'));
        return;
      }
      this.createAnswer(msg.sdp).catch((error) => {
        this.reportFailure(t('errReply'), error);
      });
    }
    else if (msg.type === 'ice') {
      this.addRemoteCandidate(msg.candidate);
    }
  }

  /** @param {RTCSessionDescriptionInit} offer */
  async createAnswer (offer) {
    const pc = this.newPeerConnection();
    this.pc = pc;

    pc.ondatachannel = (e) => {
      this.dc = e.channel;
      this.setupReceiverDataChannel(e.channel);
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this.sendSignal({ type: 'answer', sdp: pc.localDescription });
  }

  /** @param {RTCDataChannel} dc */
  setupReceiverDataChannel (dc) {
    dc.onmessage = (e) => {
      if (typeof e.data === 'string') {
        const msg = JSON.parse(e.data);
        if (msg.type === 'metadata') {
          this.incomingSize = msg.size;
          byId('fileInfoReceiver').style.display = 'block';
          byId('receiverFileName').textContent = msg.name;
          byId('receiverFileSize').textContent = this.formatSize(msg.size);
          byId('progressContainerReceiver').style.display = 'block';
          this.updateStatus('receiving');
        }
        else if (msg.type === 'end') {
          this.completeTransfer();
        }
      } else {
        // Trozo binario
        this.receivedChunks.push(e.data);
        this.receivedBytes += e.data.byteLength;

        const fileSize = this.incomingSize || 0;
        if (fileSize > 0) {
          const progress = Math.round((this.receivedBytes / fileSize) * 100);
          byId('progressFill').style.width = progress + '%';
          byId('progressText').textContent =
            `${this.formatSize(this.receivedBytes)} / ${this.formatSize(fileSize)} (${progress}%)`;
        }
      }
    };

    dc.onerror = (e) => {
      console.error('[qrshare] data channel error:', e);
      this.updateStatus('transferError', true);
    };
  }

  completeTransfer () {
    const fileName = byId('receiverFileName').textContent || '';
    const blob = new Blob(this.receivedChunks);
    const url = URL.createObjectURL(blob);

    const downloadBtn = byId('downloadBtn');
    downloadBtn.style.display = 'inline-block';
    downloadBtn.onclick = () => {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
    };

    this.updateStatus('transferDone');
    byId('progressFill').style.width = '100%';
    downloadBtn.click();
  }

  // ===== UTILS =====

  /** @param {number} bytes @returns {string} */
  formatSize (bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  renderUI () {
    if (this.role === 'sender') this.renderSenderUI();
    else if (this.role === 'stale') this.renderStaleLinkUI();
    else this.renderReceiverUI();
  }
}

// `type="module"` ya difiere el script hasta que el DOM está armado, pero el evento
// puede haberse disparado ya si algo tardó: se comprueba en vez de suponerlo.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { new QRShareApp(); });
} else {
  new QRShareApp();
}

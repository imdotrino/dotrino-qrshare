# QRShare

> **Parte del ecosistema [Dotrino](https://dotrino.com).** Dotrino es un ecosistema de aplicaciones centradas en la privacidad de los datos: tu información es tuya, y las decisiones sobre ella también — qué compartes, con quién, cuándo y por qué. Sin anuncios, sin cookies, sin rastreo de datos, sin vender tu identidad a nadie.

Pasa fotos, videos y archivos de un aparato a otro con un QR (`qrshare.dotrino.com`). Sin cuenta y sin instalar nada.

- **Enviar:** eliges varias fotos y sale un QR. Lo pueden escanear varios teléfonos y a todos les llega todo; lo que agregas después sale solo.
- **Recibir aquí:** el teléfono escanea la computadora, elige las fotos y aparecen en la pantalla. Nadie se manda enlaces.
- **Guardar todo:** en un teléfono abre la hoja del sistema (de ahí a Fotos); en una computadora las descarga.

## Cómo funciona

| Archivo | Qué hace |
|---|---|
| `src/pairing.js` | El código del QR: `#1.…` (quien escanea recibe) o `#R1.…` (quien escanea manda), con las dos llaves públicas de quien lo muestra. Va en el `#fragment`: no llega al servidor |
| `src/share.js` | El traspaso: un aparato por `sid`, archivos en piezas de 512 KB con acuse, y lo que no se acusa se manda otra vez |
| `src/app.js` · `src/i18n.js` · `src/styles.css` | Las pantallas, en español e inglés |

El camino lo pone `@dotrino/proxy-client`: canal directo si lo hay y, si no, el proxio. **Por el canal directo no hay tope de tamaño**; el tope del proxio lo pone el pilar (`RELAY_MAX_BYTES`), no la app: un archivo que lo pasa necesita canal directo y, si no lo hay, se dice.

Todo va sellado de punta a punta (`requireSealed`): el proxio no ve ni nombres ni fotos, y lo que llega en claro se tira. La llave es nueva en cada carga de la página.

Los pilares van en el bundle, desde el espejo de la forja. Antes se cargaban de jsDelivr, que sirve lo de npmjs y se quedó sin versiones nuevas desde el 2026-12-10.

## Desarrollo

```bash
npm install
npm run dev
npm run build && npm run preview &   # http://127.0.0.1:8788/
npm run test:e2e                     # navegadores de verdad y el proxio de producción
```

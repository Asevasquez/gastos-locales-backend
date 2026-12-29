// Hilo aparte que hace el OCR (RapidOCR/PP-OCRv4 vía onnxruntime): así una foto lenta no frena a la API.
// Recibe { id, foto: Buffer } y responde { id, texto } o { id, error }. Una foto a la vez.
const { parentPort, workerData } = require('worker_threads');

const LADO_MAX = 1800; // px: más grande no mejora la lectura y demora más
let motor = null;

async function cargar() {
  if (motor) return motor;
  const [{ default: Ocr }, { default: sharp }] = await Promise.all([import('@gutenye/ocr-node'), import('sharp')]);
  const ocr = await Ocr.create({ onnxOptions: { intraOpNumThreads: workerData.hilos || 3 } });
  motor = { ocr, sharp };
  return motor;
}

// Bytes de la imagen -> trozos de texto separados por ' | ' (el formato que esperan las reglas)
async function leer(foto) {
  const { ocr, sharp } = await cargar();
  const { data, info } = await sharp(foto)
    .rotate() // endereza según la orientación EXIF de la cámara
    .resize(LADO_MAX, LADO_MAX, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .ensureAlpha(1)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const res = await ocr.detect({ data, width: info.width, height: info.height });
  return (res.texts || []).map((x) => x.text).join(' | ');
}

parentPort.on('message', async ({ id, foto }) => {
  try {
    parentPort.postMessage({ id, texto: await leer(Buffer.from(foto)) });
  } catch (e) {
    parentPort.postMessage({ id, error: e && e.message ? e.message : String(e) });
  }
});

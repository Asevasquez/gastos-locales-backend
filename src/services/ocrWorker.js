// Hilo aparte que hace el OCR (RapidOCR/PP-OCRv4 vía onnxruntime): así una foto lenta no frena a la API.
// Recibe { id, foto: Buffer } y responde { id, texto } o { id, error }. Una foto a la vez.
const { parentPort, workerData } = require('worker_threads');

const LADO_MAX = 1800; // px: más grande no mejora la lectura y demora más
let motor = null;

async function cargar() {
  if (motor) return motor;
  const [{ default: Ocr }, { default: sharp }] = await Promise.all([import('@gutenye/ocr-node'), import('sharp')]);
  // Sin el «arena» de memoria de onnxruntime: la lectura no es más lenta y el proceso usa ~40 % menos memoria (de ~1,8 GB a ~1,1 GB)
  const ocr = await Ocr.create({ onnxOptions: { intraOpNumThreads: workerData.hilos || 3, enableCpuMemArena: false, enableMemPattern: false } });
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
    // el motor nativo a veces lanza un número (un código) en vez de un Error: se explica con palabras
    const detalle = e && e.message ? e.message : `fallo del motor de OCR (código ${String(e)})`;
    parentPort.postMessage({ id, error: detalle });
  }
});

// Proceso periódico de «Revisar fotos»: busca boletas PENDIENTES sin lectura (o que cambiaron desde que se leyeron), le pide la lectura
// al lector de fotos (OCR + reglas, dentro de este mismo backend) y la guarda en LecturaFoto. No toca los gastos ni crea ni corrige nada: si se apaga, todo sigue como antes.
//
// Variables: PUBLIC_URL (las fotos están en el disco de este backend; sin ella ni FOTOS_HOSTS el proceso no corre),
//            FOTOS_HOSTS (otros dominios permitidos, opcional), OCR_HILOS (3),
//            LECTURA_FOTOS_MINUTOS (cada cuánto, 5), LECTURA_FOTOS_POR_RONDA (60), LECTURA_FOTOS_PARALELO (3).
const Gasto = require('../models/Gasto');
const LecturaFoto = require('../models/LecturaFoto');
const { agruparDocumentos } = require('../utils/revisionGastos');
const { datosDe, versionDe, huellaTexto } = require('../utils/revisionFotos');
const { crearLector } = require('../services/lectorFotos');
const { evaluar: aplicarReglas, VERSION_REGLAS } = require('../utils/reglasBoletas');

const MAX_ERRORES_SEGUIDOS = 5; // si fallan tantas seguidas algo anda mal en general (no en una boleta): se corta la vuelta para no marcar cientos con error
const ESPERA_TRAS_ERROR_MS = 30 * 60 * 1000; // una boleta que falló se reintenta pasados 30 minutos, para no trabar al resto

const documentoParaLector = (d) => ({ folio: d.folio, fecha: d.fecha, total: d.total });

async function leerUna({ lector, doc, lectura, ahora }) {
  const datos = datosDe(doc);
  const version = versionDe(datos);
  // Si solo cambió el folio, el total o la fecha, basta repetir las reglas con el texto guardado: no se vuelve a leer la foto.
  const mismasFotos = lectura && lectura.datos && JSON.stringify(lectura.datos.fotos) === JSON.stringify(datos.fotos);
  let respuesta;
  let texto;
  if (mismasFotos && lectura.texto != null && lectura.version) {
    respuesta = await lector.reglas(documentoParaLector(datos), lectura.texto);
    texto = lectura.texto;
  } else {
    respuesta = await lector.evaluar(documentoParaLector(datos), datos.fotos);
    texto = String(respuesta.texto || '');
  }
  const { texto: _texto, ...resultado } = respuesta;
  await LecturaFoto.findOneAndUpdate(
    { documentoId: String(doc.id) },
    { $set: { local: doc.local && doc.local._id ? doc.local._id : doc.local, version, datos, resultado, reglasV: VERSION_REGLAS, texto, huellaTexto: huellaTexto(texto), leidoEn: ahora, intentos: 0, ultimoError: null, ultimoIntento: ahora, actualizadoEn: ahora } },
    { upsert: true }
  );
}

// Si las reglas cambiaron desde que se guardó una lectura, se repiten con el texto guardado (solo cuentas: no se vuelve a leer ninguna foto).
async function recalcularReglas({ lote = 300 } = {}) {
  let total = 0;
  for (;;) {
    const viejas = await LecturaFoto.find({ version: { $ne: null }, reglasV: { $not: { $gte: VERSION_REGLAS } } }).limit(lote).lean();
    if (!viejas.length) return total;
    for (const l of viejas) {
      const { texto: _t, ...resultado } = aplicarReglas(documentoParaLector(l.datos || {}), l.texto || '');
      await LecturaFoto.updateOne({ _id: l._id }, { $set: { resultado, reglasV: VERSION_REGLAS } });
    }
    total += viejas.length;
  }
}

// Una vuelta. Devuelve { leidas, fallidas, pendientes } (pendientes = las que aún faltan después de esta vuelta).
async function procesarRonda({ lector, porRonda = 60, paralelo = 3, ahora = new Date() }) {
  await recalcularReglas();
  const lineas = await Gasto.find({ estado: 'PENDIENTE' }).select('documentoId local folio fecha monto fotosBoletaUrls fotoBoletaUrl createdAt').sort('createdAt').lean();
  const docs = agruparDocumentos(lineas);
  const lecturas = new Map();
  for (let i = 0; i < docs.length; i += 1000) {
    const ids = docs.slice(i, i + 1000).map((d) => String(d.id));
    for (const l of await LecturaFoto.find({ documentoId: { $in: ids } }).lean()) lecturas.set(l.documentoId, l);
  }
  const faltan = [];
  for (const d of docs) {
    const l = lecturas.get(String(d.id));
    const version = versionDe(datosDe(d));
    if (l && l.version === version) continue; // ya está leída tal como está
    if (l && l.ultimoError && l.ultimoIntento && ahora - new Date(l.ultimoIntento) < ESPERA_TRAS_ERROR_MS) continue; // falló hace poco
    faltan.push({ doc: d, lectura: l });
  }
  const hoy = faltan.slice(0, porRonda);
  let leidas = 0;
  let fallidas = 0;
  let siguiente = 0;
  let seguidas = 0;
  let cortada = false;
  const trabajador = async () => {
    while (siguiente < hoy.length && !cortada) {
      const { doc, lectura } = hoy[siguiente++];
      try {
        await leerUna({ lector, doc, lectura, ahora });
        leidas += 1;
        seguidas = 0;
      } catch (err) {
        fallidas += 1;
        seguidas += 1;
        if (seguidas >= MAX_ERRORES_SEGUIDOS && !cortada) {
          cortada = true;
          console.error(`Lectura de fotos: ${seguidas} errores seguidos, se corta la vuelta (se reintenta en la próxima). Último: ${err.message}`);
        }
        console.error(`Lectura de fotos: la boleta ${doc.id} no se pudo leer (${err.message})`);
        try {
          await LecturaFoto.findOneAndUpdate(
            { documentoId: String(doc.id) },
            { $set: { local: doc.local, ultimoError: String(err.message).slice(0, 300), ultimoIntento: ahora, actualizadoEn: ahora, ...(lectura ? {} : { version: null }) }, $inc: { intentos: 1 } },
            { upsert: true }
          );
        } catch (e) { console.error('Lectura de fotos: no se pudo registrar el error:', e.message); }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(paralelo, hoy.length) }, trabajador));
  return { leidas, fallidas, pendientes: faltan.length - leidas - fallidas };
}

const lecturaConfigurada = (env = process.env) => Boolean(String(env.PUBLIC_URL || '').trim() || String(env.FOTOS_HOSTS || '').trim());

// Deja el proceso corriendo cada tantos minutos. Sin PUBLIC_URL ni FOTOS_HOSTS no hace nada.
function iniciarLecturaFotos(env = process.env, { lector } = {}) {
  if (!lecturaConfigurada(env)) {
    console.log('Revisar fotos: sin PUBLIC_URL ni FOTOS_HOSTS, no se leen fotos (la pantalla muestra todo «sin leer»).');
    return null;
  }
  lector = lector || crearLector({ hosts: env.FOTOS_HOSTS, publicUrl: env.PUBLIC_URL, hilos: Number(env.OCR_HILOS) || 3 });
  const minutos = Math.max(1, Number(env.LECTURA_FOTOS_MINUTOS) || 5);
  const porRonda = Math.max(1, Number(env.LECTURA_FOTOS_POR_RONDA) || 60);
  const paralelo = Math.max(1, Number(env.LECTURA_FOTOS_PARALELO) || 3);
  let corriendo = false;
  const vuelta = async () => {
    if (corriendo) return; // una vuelta lenta no se solapa con la siguiente
    corriendo = true;
    try {
      const r = await procesarRonda({ lector, porRonda, paralelo });
      if (r.leidas || r.fallidas) console.log(`Lectura de fotos: ${r.leidas} leídas, ${r.fallidas} con error, ${r.pendientes} por leer`);
    } catch (err) {
      console.error('Lectura de fotos: la vuelta falló:', err.message);
    } finally {
      corriendo = false;
    }
  };
  setTimeout(vuelta, 15000).unref();
  return setInterval(vuelta, minutos * 60 * 1000).unref();
}

module.exports = { recalcularReglas, procesarRonda, iniciarLecturaFotos, lecturaConfigurada };

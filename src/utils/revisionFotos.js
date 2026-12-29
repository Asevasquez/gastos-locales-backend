// Reglas PURAS de «Revisar fotos»: la huella de una boleta (para saber si cambió desde que se leyó), cómo se juntan la lectura y
// los avisos de repetidos, y los grupos. La lectura de la foto y sus reglas las hace el lector de fotos (services/lectorFotos.js, utils/reglasBoletas.js).
const crypto = require('crypto');

// Los motivos de rechazo que sugieren las reglas (los mismos, en el mismo orden).
const MOTIVOS = Object.values(require('./reglasBoletas').MOTIVO);
const MOTIVO_REPETIDO = 'Boleta repetida';
const GRUPOS = ['lista', 'problema', 'mano', 'ver', 'sin_leer'];
const MIN_FOLIO_REPETIDO = 4; // dígitos del folio (sin ceros a la izquierda) para dar por repetida una boleta
const MIN_TEXTO_REPETIDO = 80; // caracteres leídos para dar por repetida «la misma foto»

const digitos = (x) => String(x == null ? '' : x).replace(/\D/g, '');
const fechaISO = (f) => (f ? new Date(f).toISOString().slice(0, 10) : '');
const sha = (t) => crypto.createHash('sha1').update(t).digest('hex');

// Lo que se compara con las fotos. `doc` = una boleta de agruparDocumentos().
function datosDe(doc) {
  return { folio: doc.folio ? String(doc.folio) : '', total: Math.round(doc.total || 0), fecha: fechaISO(doc.fecha), fotos: [...(doc.fotosBoletaUrls || [])] };
}

// Huella de esos datos: si cambia, la lectura guardada ya no corresponde a lo que ve la persona.
function versionDe(datos) {
  return sha(JSON.stringify([datos.folio, datos.total, datos.fecha, datos.fotos]));
}

// Huella del texto leído (sin tildes ni mayúsculas); null si es demasiado corto para comparar.
function huellaTexto(texto) {
  const plano = String(texto || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  return plano.length >= MIN_TEXTO_REPETIDO ? sha(plano) : null;
}

function claveFolio(doc) {
  const f = digitos(doc.folio).replace(/^0+/, '');
  return f.length >= MIN_FOLIO_REPETIDO ? `${doc.localId}|${f}|${Math.round(doc.total)}` : null;
}

// Marca como «con problema» las boletas que repiten el folio y el total de otra pendiente o ya aprobada del mismo local, o la misma foto.
//   docs:  boletas de la cola (modificadas aquí): { id, localId, numero, folio, total, huella, grupo, problemas, motivo }
//   otros: el resto de las boletas pendientes o aprobadas con esos folios: { id, localId, numero, folio, total, estado }
function marcarRepetidos(docs, otros = []) {
  const porFolio = new Map();
  const agregar = (clave, id, nombre) => { if (!porFolio.has(clave)) porFolio.set(clave, []); porFolio.get(clave).push({ id, nombre }); };
  for (const d of docs) { const k = claveFolio(d); if (k) agregar(k, d.id, `${d.numero} (pendiente)`); }
  for (const o of otros) { const k = claveFolio(o); if (k) agregar(k, o.id, `${o.numero} (${o.estado === 'APROBADO' ? 'ya aprobada' : 'pendiente'})`); }
  const porHuella = new Map();
  for (const d of docs) if (d.huella) { const k = `${d.localId}|${d.huella}`; if (!porHuella.has(k)) porHuella.set(k, []); porHuella.get(k).push({ id: d.id, nombre: String(d.numero) }); }

  for (const d of docs) {
    if (d.grupo === 'sin_leer') continue; // sin lectura no hay grupo que corregir; el aviso aparece cuando se lea
    const k = claveFolio(d);
    const iguales = k ? porFolio.get(k).filter((x) => x.id !== d.id).map((x) => x.nombre) : [];
    const fotos = d.huella ? (porHuella.get(`${d.localId}|${d.huella}`) || []).filter((x) => x.id !== d.id).map((x) => x.nombre) : [];
    if (iguales.length > 0) {
      d.repetidoCon = iguales;
      d.problemas = [`Mismo folio y monto que la n° ${iguales.join(', ')}`, ...d.problemas];
      d.motivo = MOTIVO_REPETIDO;
      d.grupo = 'problema';
    } else if (fotos.length > 0) {
      d.problemas = [...d.problemas, `Usa la misma foto que la n° ${fotos.join(', ')}`];
      if (d.grupo === 'lista') d.grupo = 'problema';
    }
  }
  return docs;
}

// Posibles folios (con hasta 4 ceros a la izquierda) con que otra boleta puede estar guardada, para buscarlas en la base.
function variantesFolio(folio) {
  const f = digitos(folio).replace(/^0+/, '');
  if (f.length < MIN_FOLIO_REPETIDO) return [];
  return ['', '0', '00', '000', '0000'].map((c) => c + f);
}

module.exports = { MOTIVOS, MOTIVO_REPETIDO, GRUPOS, datosDe, versionDe, huellaTexto, marcarRepetidos, variantesFolio, digitos, fechaISO };

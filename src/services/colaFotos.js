// Arma la cola de «Revisar fotos»: las boletas PENDIENTES que le tocan a quien revisa (no las que subió él), cada una con su lectura
// y el grupo en que cae. La lectura (LecturaFoto) la deja el proceso periódico; si falta o ya no corresponde a lo que hay hoy en la
// boleta, queda «sin_leer». Los repetidos se calculan aquí, porque cambian cuando entra otro gasto.
const Gasto = require('../models/Gasto');
const LecturaFoto = require('../models/LecturaFoto');
const { poblar } = require('./decisionGastos');
const { agruparDocumentos } = require('../utils/revisionGastos');
const { datosDe, versionDe, marcarRepetidos, variantesFolio } = require('../utils/revisionFotos');

const idDe = (v) => (v == null ? null : v._id !== undefined ? v._id : v);

// Campos de la lectura que se muestran (lo que devuelve el lector de fotos).
const CAMPOS_LECTURA = ['tipo', 'monto_ok', 'folio_ok', 'fecha_ok', 'fecha_leida', 'totales_leidos', 'contacto', 'suma_ok', 'madrugada'];

async function cargarCola({ usuario, filtroLocal, conTexto = false }) {
  const filtro = { estado: 'PENDIENTE', usuario: { $ne: usuario._id } }; // lo propio no lo revisa uno mismo
  if (filtroLocal !== null && filtroLocal !== undefined) filtro.local = filtroLocal;
  const lineas = await poblar(Gasto.find(filtro).sort('createdAt')).lean();
  const boletas = agruparDocumentos(lineas);

  const lecturas = new Map();
  for (let i = 0; i < boletas.length; i += 1000) {
    const ids = boletas.slice(i, i + 1000).map((b) => String(b.id));
    for (const l of await LecturaFoto.find({ documentoId: { $in: ids } }).lean()) lecturas.set(l.documentoId, l);
  }

  const docs = boletas.map((b) => {
    const datos = datosDe(b);
    const version = versionDe(datos);
    const l = lecturas.get(String(b.id));
    const vigente = l && l.version === version && l.resultado;
    const r = vigente ? l.resultado : null;
    return {
      id: String(b.id),
      version,
      localId: String(idDe(b.local)),
      local: (b.local && b.local.nombre) || '',
      n_documento: b.numeroDocumento,
      fecha: datos.fecha,
      folio: datos.folio,
      total: datos.total,
      medio: b.medioPago || '',
      fotos: datos.fotos,
      subido_por: (b.subidoPor && b.subidoPor.nombre) || '',
      subido: b.subidoEn ? new Date(b.subidoEn).toISOString() : '',
      veces_rechazado: b.vecesRechazado || 0,
      rechazo_anterior: (b.rechazoAnterior && b.rechazoAnterior.motivo) || '',
      lineas: b.lineas.map((x) => ({ producto: x.productoNombre, motivo: x.motivo || '', cuenta: x.cuentaContable, cantidad: x.cantidad, monto: x.monto })),
      leidoEn: vigente ? l.leidoEn : null,
      grupo: r ? (r.grupo === 'lista' && (r.problemas || []).length ? 'problema' : r.grupo) : 'sin_leer', // «lista» con un aviso rojo nunca se muestra como lista
      problemas: r ? [...(r.problemas || [])] : [],
      motivo: r ? r.motivo || '' : '',
      ...(r ? Object.fromEntries(CAMPOS_LECTURA.map((c) => [c, r[c]])) : {}),
      ...(conTexto && vigente ? { texto: l.texto || '' } : {}),
      // solo para marcar repetidos
      numero: b.numeroDocumento,
      huella: vigente ? l.huellaTexto || null : null
    };
  });

  // Otras boletas (pendientes o aprobadas) con el mismo folio: no están en la cola, pero cuentan como repetidas.
  const folios = [...new Set(docs.flatMap((d) => variantesFolio(d.folio)))];
  let otros = [];
  if (folios.length > 0) {
    const enCola = new Set(docs.map((d) => d.id));
    const filtroOtros = { folio: { $in: folios }, estado: { $in: ['PENDIENTE', 'APROBADO'] } };
    if (filtroLocal !== null && filtroLocal !== undefined) filtroOtros.local = filtroLocal;
    const lineasOtros = await Gasto.find(filtroOtros).select('documentoId numeroDocumento local folio monto estado').lean();
    otros = agruparDocumentos(lineasOtros)
      .filter((o) => !enCola.has(String(o.id)))
      .map((o) => ({ id: String(o.id), localId: String(idDe(o.local)), numero: o.numeroDocumento, folio: o.folio, total: Math.round(o.total), estado: o.estado }));
  }
  marcarRepetidos(docs, otros);

  // Lo interno no sale en la respuesta
  return docs.map(({ numero, huella, ...resto }) => resto);
}

module.exports = { cargarCola };

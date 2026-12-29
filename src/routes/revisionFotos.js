// «Revisar fotos»: una ventana aparte donde cada boleta pendiente aparece con la lectura de su foto comparada con lo ingresado
// (monto, fecha, folio, tipo de documento, contacto). Quien revisa siempre decide: nada se aprueba ni se rechaza solo.
// No cambia «Por revisar» ni las rutas de revisión actuales; aprobar y rechazar usan la misma función interna.
//
//   GET  /api/gastos/revision-fotos/resumen                    pendientes por local y por grupo (lista, problema, mano, ver, sin_leer)
//   GET  /api/gastos/revision-fotos?locales=..&grupo=..&pagina=  las boletas de un grupo, con su lectura
//   POST /api/gastos/revision-fotos/decidir                    { decision, motivo?, documentos: [{ id, version }] }
//        La `version` es la que vio la persona: si la boleta cambió después, no se decide y vuelve en `omitidos`.
//   Para deshacer se usa POST /api/gastos/revision/reabrir (la ruta de siempre).
const router = require('express').Router();
const auth = require('../middleware/auth');
const { resolverFiltroLocal } = require('../utils/filtroLocal');
const { puedeRevisar, agruparDocumentos, MOTIVO_RECHAZO_MIN, MOTIVO_MAX, MAX_DOCUMENTOS_POR_ACCION } = require('../utils/revisionGastos');
const { datosDe, versionDe, MOTIVOS, GRUPOS } = require('../utils/revisionFotos');
const { cargarLineas, decidirDocumentos } = require('../services/decisionGastos');
const { cargarCola } = require('../services/colaFotos');

const LIMITE_POR_DEFECTO = 300;
const LIMITE_MAXIMO = 500;

function soloRevisores(req, res, next) {
  if (!puedeRevisar(req.usuario)) return res.status(403).json({ error: 'No tienes permiso para revisar gastos' });
  next();
}

const ordenar = (a, b) => a.local.localeCompare(b.local) || a.fecha.localeCompare(b.fecha) || (a.n_documento || 0) - (b.n_documento || 0);
const sumar = (L) => L.reduce((a, x) => a + (x.total || 0), 0);

router.get('/revision-fotos/resumen', auth, soloRevisores, async (req, res) => {
  try {
    const filtroLocal = resolverFiltroLocal(req.usuario, {});
    const docs = await cargarCola({ usuario: req.usuario, filtroLocal });
    const porLocal = new Map();
    for (const d of docs) {
      if (!porLocal.has(d.localId)) porLocal.set(d.localId, { id: d.localId, nombre: d.local, pendientes: 0, monto: 0, porGrupo: Object.fromEntries(GRUPOS.map((g) => [g, 0])) });
      const l = porLocal.get(d.localId);
      l.pendientes += 1; l.monto += d.total; l.porGrupo[d.grupo] += 1;
    }
    const lecturas = docs.map((d) => d.leidoEn).filter(Boolean).map((f) => new Date(f).getTime());
    res.json({
      locales: [...porLocal.values()].sort((a, b) => b.pendientes - a.pendientes),
      total: { pendientes: docs.length, monto: sumar(docs), porGrupo: Object.fromEntries(GRUPOS.map((g) => [g, docs.filter((d) => d.grupo === g).length])) },
      ultimaLectura: lecturas.length ? new Date(Math.max(...lecturas)).toISOString() : null,
      lecturaActiva: require('../jobs/lecturaFotos').lecturaConfigurada()
    });
  } catch (err) {
    console.error('Error en el resumen de revisar fotos:', err);
    res.status(500).json({ error: 'No se pudo cargar el resumen' });
  }
});

router.get('/revision-fotos', auth, soloRevisores, async (req, res) => {
  try {
    const { locales, local, grupo } = req.query;
    if (grupo && !GRUPOS.includes(String(grupo))) return res.status(400).json({ error: 'Grupo no válido' });
    const filtroLocal = resolverFiltroLocal(req.usuario, { local: local ? String(local) : undefined, locales: locales ? String(locales) : undefined });
    const limite = Math.min(LIMITE_MAXIMO, Math.max(1, Number(req.query.limite) || LIMITE_POR_DEFECTO));
    const pagina = Math.max(0, Number(req.query.pagina) || 0);
    const todos = (await cargarCola({ usuario: req.usuario, filtroLocal, conTexto: true })).filter((d) => !grupo || d.grupo === grupo).sort(ordenar);
    res.json({ documentos: todos.slice(pagina * limite, (pagina + 1) * limite), total: todos.length, monto: sumar(todos), pagina, limite, motivos: MOTIVOS });
  } catch (err) {
    console.error('Error al listar boletas para revisar fotos:', err);
    res.status(500).json({ error: 'No se pudieron cargar las boletas' });
  }
});

router.post('/revision-fotos/decidir', auth, soloRevisores, async (req, res) => {
  try {
    const { decision, motivo, documentos } = req.body || {};
    if (decision !== 'APROBAR' && decision !== 'RECHAZAR') return res.status(400).json({ error: 'La decisión debe ser APROBAR o RECHAZAR' });
    const motivoLimpio = String(motivo || '').trim();
    if (decision === 'RECHAZAR' && motivoLimpio.length < MOTIVO_RECHAZO_MIN) {
      return res.status(400).json({ error: `Debes indicar el motivo del rechazo (mínimo ${MOTIVO_RECHAZO_MIN} caracteres), para que quien subió la boleta sepa qué corregir` });
    }
    if (motivoLimpio.length > MOTIVO_MAX) return res.status(400).json({ error: `El motivo es demasiado largo (máximo ${MOTIVO_MAX} caracteres)` });
    if (!Array.isArray(documentos) || documentos.length === 0) return res.status(400).json({ error: 'Indica al menos una boleta' });
    if (documentos.length > MAX_DOCUMENTOS_POR_ACCION) return res.status(400).json({ error: `Se pueden procesar hasta ${MAX_DOCUMENTOS_POR_ACCION} boletas a la vez` });

    const versiones = new Map();
    for (const d of documentos) if (d && d.id != null) versiones.set(String(d.id), String(d.version || ''));
    const verificar = (lineas, id) => {
      const actual = versionDe(datosDe(agruparDocumentos(lineas)[0]));
      return versiones.get(String(id)) === actual ? null : 'El gasto cambió mientras lo revisabas: ábrelo de nuevo para ver lo que hay ahora';
    };
    const r = await decidirDocumentos({ usuario: req.usuario, ids: [...versiones.keys()], decision, motivo: motivoLimpio, verificar });
    res.json({ decision, ...r });
  } catch (err) {
    console.error('Error al decidir desde revisar fotos:', err);
    res.status(500).json({ error: 'No se pudo completar la revisión' });
  }
});

module.exports = router;

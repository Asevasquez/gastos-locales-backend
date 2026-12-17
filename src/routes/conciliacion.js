// Conciliación del presupuesto (Excel) con los gastos de la web.
//
// El analista carga el Excel del presupuesto desde el dashboard (el navegador lee la hoja GASTOS y envía las filas); el cruce se hace aquí.
// `POST /lote` es el envío del panel Python anterior: ya no se usa, queda solo por compatibilidad.
//
//   POST /api/conciliacion/cruzar          { mes, localId, filas }  (más /relacionar, /relacionar/varios, /relacionar/quitar, /noaplica)   ANALISTA, MASTER
//   POST /api/conciliacion/lote            (heredado, sin uso) cruce ya hecho por el panel Python                              ANALISTA, MASTER
//   GET  /api/conciliacion/resumen?mes=    una fila por local con sus totales                                ANALISTA, MASTER
//   GET  /api/conciliacion/local/:id?mes=  el detalle de un local (las tres listas)                          ANALISTA, MASTER
//   POST /api/conciliacion/limpiar         borra los datos del presupuesto (de un local o de todos los suyos)   ANALISTA, MASTER
//
// Cada usuario trabaja solo con los locales que tiene asignados (MASTER, con todos). Las reglas están en utils/conciliacion.js.
const router = require('express').Router();
const Gasto = require('../models/Gasto');
const Local = require('../models/Local');
const Conciliacion = require('../models/Conciliacion');
const Ajuste = require('../models/AjusteConciliacion');
const auth = require('../middleware/auth');
const checkRol = require('../middleware/checkRol');
const { tieneAccesoLocal } = require('../utils/gastosComunes');
const { hoyEnZona } = require('../utils/periodos');
const { fotosDe } = require('../utils/fotosBoleta');
const { cruzar, firma, cuentaClave } = require('../utils/cruce');
const {
  MES_RE, fechaDeCierre, mesCerrado, validarLote, validarPresupuesto, evaluarFilas, resumirLocal, marcasPorGasto, estaVencido, aObjectIds, idStr
} = require('../utils/conciliacion');

const CAMPOS_GASTO = 'monto estado motivoRechazo vecesRechazado productoNombre cuentaContable fecha numeroDocumento folio documentoId local fotosBoletaUrls fotoBoletaUrl';

// Gastos de la web por id, como Map(idString -> gasto).
async function cargarGastos(ids) {
  const unicos = [...new Set(ids.map(String))];
  if (unicos.length === 0) return new Map();
  const gastos = await Gasto.find({ _id: { $in: aObjectIds(unicos) } }).select(CAMPOS_GASTO).lean();
  return new Map(gastos.map((g) => [idStr(g._id), g]));
}

// Una fila guardada siempre trae sus listas (en la base pueden faltar si estaban vacías).
const normalizarFila = (f) => ({ ...f, gastoIds: f.gastoIds || [], sugerencias: f.sugerencias || [] });

const idsDeDoc = (doc) => [...doc.filas.flatMap((f) => [...(f.gastoIds || []), ...(f.sugerencias || [])]), ...(doc.webSinPresupuesto || [])];
const idsRelacionados = (doc) => doc.filas.flatMap((f) => f.gastoIds || []);

function mesDe(query) {
  const mes = String(query.mes || '');
  if (!mes) return { mes: hoyEnZona().slice(0, 7) };
  return MES_RE.test(mes) ? { mes } : { error: 'El mes debe tener el formato AAAA-MM' };
}

const cierreDe = (mes) => ({ fecha: fechaDeCierre(mes), cerrado: mesCerrado(mes, hoyEnZona()) });

// Locales que el usuario puede ver, con nombre y marca.
async function localesDelUsuario(usuario) {
  const todos = await Local.find({ activo: { $ne: false } }).select('nombre marca codigoExterno').lean();
  return todos.filter((l) => tieneAccesoLocal(usuario, l._id));
}

// Línea de la web lista para mostrar.
const lineaWeb = (g) => ({
  gastoId: idStr(g._id), documentoId: g.documentoId || null, numeroDocumento: g.numeroDocumento == null ? null : g.numeroDocumento, folio: g.folio || null,
  fecha: g.fecha, productoNombre: g.productoNombre, cuentaContable: g.cuentaContable, monto: g.monto, estado: g.estado || 'PENDIENTE',
  motivoRechazo: g.estado === 'RECHAZADO' ? g.motivoRechazo || null : null, vecesRechazado: g.vecesRechazado || 0, fotos: fotosDe(g)
});

// Guarda el cruce de un local: quita las marcas anteriores de los gastos, escribe las nuevas y reemplaza el documento.
// `extra` = campos opcionales del documento (presupuesto, huerfanas, separados). Devuelve las filas evaluadas y el resumen.
async function guardarCruce({ local, mes, filas, webSinPresupuesto, existente, usuarioId, porId, extra = {} }) {
  const ahora = new Date();
  const evaluadas = evaluarFilas(filas, porId);
  const marcas = marcasPorGasto(evaluadas, webSinPresupuesto, ahora);
  if (existente) {
    const antes = [...idsRelacionados(existente), ...(existente.webSinPresupuesto || [])];
    if (antes.length > 0) await Gasto.updateMany({ _id: { $in: antes } }, { $unset: { conciliacion: 1 } }, { timestamps: false });
  }
  if (marcas.size > 0) {
    await Gasto.bulkWrite([...marcas.entries()].map(([id, marca]) => ({ updateOne: { filter: { _id: id }, update: { $set: { conciliacion: marca } } } })), { timestamps: false });
  }
  // Los campos opcionales que no vienen se borran: un envío del panel no debe heredar el presupuesto de uno hecho en la web.
  const set = { filas, webSinPresupuesto, actualizadoEn: ahora, actualizadoPor: usuarioId };
  const unset = {};
  for (const k of ['presupuesto', 'huerfanas', 'separados', 'repetidos', 'sospechosos']) { if (extra[k] !== undefined) set[k] = extra[k]; else unset[k] = 1; }
  await Conciliacion.findOneAndUpdate({ local, mes }, { $set: set, $unset: unset }, { upsert: true, new: true, setDefaultsOnInsert: true });
  const resumen = resumirLocal(evaluadas, webSinPresupuesto.map((id) => porId.get(String(id))));
  return { evaluadas, resumen, ahora };
}

// ---------- Recibir el cruce del panel ----------
router.post('/lote', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const v = validarLote(req.body);
    if (v.error) return res.status(400).json({ error: v.error });

    const hoy = hoyEnZona();
    const locales = await Local.find({ codigoExterno: { $in: v.locales.map((l) => l.codigoExterno) } }).select('nombre codigoExterno').lean();
    const porCodigo = new Map(locales.map((l) => [String(l.codigoExterno), l]));
    const resultados = [];

    for (const envio of v.locales) {
      const local = porCodigo.get(envio.codigoExterno);
      if (!local) { resultados.push({ codigoExterno: envio.codigoExterno, estado: 'LOCAL_DESCONOCIDO' }); continue; }
      if (!tieneAccesoLocal(req.usuario, local._id)) { resultados.push({ codigoExterno: envio.codigoExterno, local: local.nombre, estado: 'SIN_ACCESO' }); continue; }

      const existente = await Conciliacion.findOne({ local: local._id, mes: v.mes }).lean();
      // Un mes cerrado queda congelado: no se sobrescribe (salvo que un MASTER lo fuerce). Si nunca se había enviado, se acepta una vez.
      if (existente && mesCerrado(v.mes, hoy) && !(req.usuario.rol === 'MASTER' && v.forzar)) {
        resultados.push({ codigoExterno: envio.codigoExterno, local: local.nombre, estado: 'MES_CERRADO' });
        continue;
      }

      // Solo se aceptan gastos que pertenezcan a ese local: un id de otro local se descarta.
      const pedidos = [...envio.filas.flatMap((f) => [...f.gastoIds, ...f.sugerencias]), ...envio.webSinPresupuesto];
      const gastos = await Gasto.find({ _id: { $in: aObjectIds([...new Set(pedidos)]) }, local: local._id }).select(CAMPOS_GASTO).lean();
      const porId = new Map(gastos.map((g) => [idStr(g._id), g]));
      const existe = (id) => porId.has(String(id));
      const ignorados = new Set(pedidos.filter((id) => !existe(id))).size;

      const filas = envio.filas.map((f) => ({ ...f, gastoIds: f.gastoIds.filter(existe), sugerencias: f.sugerencias.filter(existe) }));
      const webSinPresupuesto = envio.webSinPresupuesto.filter(existe);
      const { resumen } = await guardarCruce({ local: local._id, mes: v.mes, filas, webSinPresupuesto, existente, usuarioId: req.usuario._id, porId });
      resultados.push({
        codigoExterno: envio.codigoExterno, local: local.nombre, estado: 'OK', filas: filas.length, relacionadas: resumen.requiereN - resumen.sinBoletaN,
        sinBoleta: resumen.sinBoletaN, webSinPresupuesto: resumen.soloWebN, ignorados
      });
    }
    res.json({ mes: v.mes, resultados });
  } catch (err) {
    console.error('Error al guardar la conciliación:', err);
    res.status(500).json({ error: 'No se pudo guardar la conciliación' });
  }
});

// ---------- Cruce hecho en la web ----------
// El analista elige el local, abre el Excel del presupuesto en su navegador y el dashboard envía las filas de la hoja GASTOS.
// Aquí se hace el cruce (utils/cruce.js), se guarda y se recalcula tras cada relación manual. El servidor nunca lee el Excel.
const MAX_IDS_RELACION = 30;
const MAX_FILAS_RELACION = 10;
const MAX_PARES = 200;
const esIdValido = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);

const aWeb = (g) => ({
  id: idStr(g._id), fecha: new Date(g.fecha).toISOString().slice(0, 10), producto: g.productoNombre, monto: g.monto, estado: g.estado || 'PENDIENTE',
  cuenta: g.cuentaContable, documento: g.documentoId || null, folio: g.folio || null, numeroDocumento: g.numeroDocumento == null ? null : g.numeroDocumento
});

// Corre el cruce con las decisiones guardadas del analista y guarda el resultado.
async function recalcular({ local, mes, presupuesto, existente, usuarioId }) {
  const gastos = await Gasto.find({ local: local._id, mes }).select(CAMPOS_GASTO).lean();
  const ajustes = await Ajuste.find({ local: local._id, $or: [{ mes }, { tipo: 'noAplicaCuenta' }] }).lean();
  const manuales = ajustes.filter((a) => a.tipo === 'relacion' || a.tipo === 'separar').map((a) => ({
    tipo: a.tipo, fila: a.fila, fecha: a.fecha, monto: a.monto, detalle: a.detalle, otras: a.otras || [], gastoIds: (a.gastoIds || []).map(String)
  }));
  const noAplica = {
    cuentas: ajustes.filter((a) => a.tipo === 'noAplicaCuenta').map((a) => a.cuenta),
    filas: ajustes.filter((a) => a.tipo === 'noAplicaGasto').map((a) => ({ fila: a.fila, fecha: a.fecha, monto: a.monto, detalle: a.detalle }))
  };
  const r = cruzar({ filas: presupuesto, web: gastos.map(aWeb), mes, manuales, noAplica });
  const porId = new Map(gastos.map((g) => [idStr(g._id), g]));
  const guardado = await guardarCruce({
    local: local._id, mes, filas: r.filas, webSinPresupuesto: r.webSinPresupuesto, existente, usuarioId, porId,
    extra: { presupuesto, huerfanas: r.huerfanas, separados: r.separados, repetidos: r.repetidos, sospechosos: r.sospechosos }
  });
  return { ...guardado, huerfanas: r.huerfanas.length, separados: r.separados.length };
}

const aRespuesta = (mes, local, g) => ({
  ok: true, mes, local: { _id: local._id, nombre: local.nombre }, resumen: g.resumen, huerfanas: g.huerfanas, separados: g.separados
});

// Contexto de las operaciones sobre un local ya cargado: valida mes y acceso, exige el presupuesto cargado y respeta el cierre.
// Si algo falla, responde el error y devuelve null.
async function contexto(req, res) {
  const mes = String((req.body && req.body.mes) || '');
  if (!MES_RE.test(mes)) { res.status(400).json({ error: 'El mes debe tener el formato AAAA-MM' }); return null; }
  const locales = await localesDelUsuario(req.usuario);
  const local = locales.find((l) => String(l._id) === String(req.body.localId));
  if (!local) { res.status(404).json({ error: 'Local no encontrado o sin acceso' }); return null; }
  if (mesCerrado(mes, hoyEnZona()) && req.usuario.rol !== 'MASTER') {
    res.status(409).json({ error: `El mes ${mes} ya está cerrado (cerró el ${fechaDeCierre(mes)})`, codigo: 'MES_CERRADO' });
    return null;
  }
  const doc = await Conciliacion.findOne({ local: local._id, mes }).lean();
  if (!doc || !Array.isArray(doc.presupuesto)) {
    res.status(409).json({ error: 'Primero carga el presupuesto de este local y mes', codigo: 'SIN_PRESUPUESTO' });
    return null;
  }
  return { mes, local, doc };
}

const ordenar = (arr) => [...new Set(arr.map(String))];
const filasDe = (r) => [r.fila, ...(r.otras || []).map((o) => o.fila)];

// ¿Una decisión guardada se reemplaza con la nueva? Una relación de esas filas o líneas, o el «desasociar» de esas filas.
function choca(r, filas, ids) {
  const mismasFilas = filasDe(r).some((f) => filas.includes(f));
  const mismasLineas = (r.gastoIds || []).some((i) => ids.includes(String(i)));
  return r.tipo === 'separar' ? mismasFilas : mismasFilas || mismasLineas;
}

async function borrarAjustes(local, mes, tipos, filtro) {
  const todos = await Ajuste.find({ local: local._id, mes, tipo: { $in: tipos } }).lean();
  const ids = todos.filter(filtro).map((a) => a._id);
  if (ids.length > 0) await Ajuste.deleteMany({ _id: { $in: ids } });
  return ids.length;
}

// POST /cruzar: carga el presupuesto (filas de la hoja GASTOS) de un local y hace el cruce.
router.post('/cruzar', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const v = validarPresupuesto(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const locales = await localesDelUsuario(req.usuario);
    const local = locales.find((l) => String(l._id) === String(req.body.localId) || (req.body.codigoExterno && String(l.codigoExterno) === String(req.body.codigoExterno)));
    if (!local) return res.status(404).json({ error: 'Local no encontrado o sin acceso' });

    const existente = await Conciliacion.findOne({ local: local._id, mes: v.mes }).lean();
    if (existente && mesCerrado(v.mes, hoyEnZona()) && !(req.usuario.rol === 'MASTER' && v.forzar)) {
      return res.status(409).json({ error: `El mes ${v.mes} ya está cerrado (cerró el ${fechaDeCierre(v.mes)})`, codigo: 'MES_CERRADO' });
    }
    const g = await recalcular({ local, mes: v.mes, presupuesto: v.filas, existente, usuarioId: req.usuario._id });
    res.json({ ...aRespuesta(v.mes, local, g), filas: v.filas.length });
  } catch (err) {
    console.error('Error al cruzar el presupuesto:', err);
    res.status(500).json({ error: 'No se pudo hacer el cruce del presupuesto' });
  }
});

// POST /relacionar: { mes, localId, filas: [n…], gastoIds: [id…] } relaciona a mano filas del presupuesto con líneas de la web.
// Varias filas = una sola boleta (p. ej. colación y uber subidos juntos).
router.post('/relacionar', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const ctx = await contexto(req, res);
    if (!ctx) return;
    const { mes, local, doc } = ctx;
    const filas = [...new Set((Array.isArray(req.body.filas) ? req.body.filas : [req.body.fila]).filter(Number.isInteger))];
    const ids = ordenar(Array.isArray(req.body.gastoIds) ? req.body.gastoIds.filter(esIdValido) : []);
    if (filas.length === 0 || ids.length === 0) return res.status(400).json({ error: 'Elige un gasto del presupuesto y al menos una línea de la web.' });
    if (filas.length > MAX_FILAS_RELACION || ids.length > MAX_IDS_RELACION) return res.status(400).json({ error: 'Demasiadas filas o líneas en una misma relación.' });
    const enWeb = await Gasto.find({ _id: { $in: aObjectIds(ids) }, local: local._id, mes }).select('_id').lean();
    if (enWeb.length !== ids.length) return res.status(409).json({ error: 'Esas líneas ya no están en la web de este local y mes: actualiza.' });
    const porFila = new Map(doc.presupuesto.map((f) => [f.fila, f]));
    const falta = filas.find((n) => !porFila.has(n));
    if (falta) return res.status(409).json({ error: `La fila ${falta} ya no está en el presupuesto cargado: vuelve a cargarlo.` });

    await borrarAjustes(local, mes, ['relacion', 'separar'], (a) => choca(a, filas, ids));
    const [primera, ...otras] = filas.map((n) => firma({ ...porFila.get(n) }));
    await Ajuste.create({ local: local._id, mes, tipo: 'relacion', ...primera, otras, gastoIds: aObjectIds(ids), origen: null, creadoPor: req.usuario._id });
    const g = await recalcular({ local, mes, presupuesto: doc.presupuesto, existente: doc, usuarioId: req.usuario._id });
    res.json(aRespuesta(mes, local, g));
  } catch (err) {
    console.error('Error al relacionar a mano:', err);
    res.status(500).json({ error: 'No se pudo guardar la relación' });
  }
});

// POST /relacionar/varios: { mes, localId, pares: [{ fila, gastoIds: [id…] }] } acepta varias sugerencias de una vez.
router.post('/relacionar/varios', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const ctx = await contexto(req, res);
    if (!ctx) return;
    const { mes, local, doc } = ctx;
    const pares = Array.isArray(req.body.pares) ? req.body.pares.slice(0, MAX_PARES) : [];
    if (pares.length === 0) return res.status(400).json({ error: 'No hay pares para relacionar.' });
    const pedidos = ordenar(pares.flatMap((p) => (Array.isArray(p && p.gastoIds) ? p.gastoIds.filter(esIdValido) : [])));
    const enWeb = new Set((await Gasto.find({ _id: { $in: aObjectIds(pedidos) }, local: local._id, mes }).select('_id').lean()).map((x) => idStr(x._id)));
    const porFila = new Map(doc.presupuesto.map((f) => [f.fila, f]));
    const usados = new Set();
    const noSePudo = [];
    let hechos = 0;
    for (const par of pares) {
      const fila = par && par.fila;
      const ids = ordenar(Array.isArray(par && par.gastoIds) ? par.gastoIds.filter(esIdValido) : []);
      if (!porFila.has(fila) || ids.length === 0 || ids.length > MAX_IDS_RELACION || !ids.every((i) => enWeb.has(i)) || ids.some((i) => usados.has(i))) { noSePudo.push(fila); continue; }
      ids.forEach((i) => usados.add(i));
      await borrarAjustes(local, mes, ['relacion', 'separar'], (a) => choca(a, [fila], ids));
      await Ajuste.create({ local: local._id, mes, tipo: 'relacion', ...firma({ ...porFila.get(fila) }), otras: [], gastoIds: aObjectIds(ids), origen: 'sugerencia', creadoPor: req.usuario._id });
      hechos += 1;
    }
    const g = await recalcular({ local, mes, presupuesto: doc.presupuesto, existente: doc, usuarioId: req.usuario._id });
    res.json({ ...aRespuesta(mes, local, g), hechos, noSePudo });
  } catch (err) {
    console.error('Error al relacionar varias:', err);
    res.status(500).json({ error: 'No se pudieron guardar las relaciones' });
  }
});

// POST /relacionar/quitar: { mes, localId, fila, gastoIds?, separar?, deshacerSeparar? }
//   quita la relación de esa fila; con `separar` (y las líneas) además impide que el cruce automático vuelva a juntarlas;
//   con `deshacerSeparar` solo permite de nuevo el cruce automático.
router.post('/relacionar/quitar', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const ctx = await contexto(req, res);
    if (!ctx) return;
    const { mes, local, doc } = ctx;
    const fila = req.body.fila;
    if (!Number.isInteger(fila)) return res.status(400).json({ error: 'Falta la fila.' });
    let quitadas;
    if (req.body.deshacerSeparar) {
      quitadas = await borrarAjustes(local, mes, ['separar'], (a) => a.fila === fila);
    } else {
      quitadas = await borrarAjustes(local, mes, ['relacion'], (a) => filasDe(a).includes(fila));
      const ids = ordenar(Array.isArray(req.body.gastoIds) ? req.body.gastoIds.filter(esIdValido) : []);
      if (req.body.separar && ids.length > 0) {
        const f = doc.presupuesto.find((x) => x.fila === fila);
        if (!f) return res.status(409).json({ error: `La fila ${fila} ya no está en el presupuesto cargado: vuelve a cargarlo.` });
        await borrarAjustes(local, mes, ['separar'], (a) => a.fila === fila);
        await Ajuste.create({ local: local._id, mes, tipo: 'separar', ...firma({ ...f }), otras: [], gastoIds: aObjectIds(ids), creadoPor: req.usuario._id });
      }
    }
    const g = await recalcular({ local, mes, presupuesto: doc.presupuesto, existente: doc, usuarioId: req.usuario._id });
    res.json({ ...aRespuesta(mes, local, g), quitadas });
  } catch (err) {
    console.error('Error al quitar la relación:', err);
    res.status(500).json({ error: 'No se pudo quitar la relación' });
  }
});

// POST /noaplica: { mes, localId, tipo: 'gasto'|'cuenta', fila? | cuenta?, quitar? }
//   «no aplica» = no necesita boleta. Un gasto vale solo ese mes; una cuenta vale para todos los meses del local.
router.post('/noaplica', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const ctx = await contexto(req, res);
    if (!ctx) return;
    const { mes, local, doc } = ctx;
    const { tipo, quitar } = req.body;
    if (tipo === 'gasto') {
      const f = doc.presupuesto.find((x) => x.fila === req.body.fila);
      if (!f) return res.status(409).json({ error: `La fila ${req.body.fila} ya no está en el presupuesto cargado: vuelve a cargarlo.` });
      await borrarAjustes(local, mes, ['noAplicaGasto'], (a) => a.fila === f.fila);
      if (!quitar) {
        await borrarAjustes(local, mes, ['relacion', 'separar'], (a) => filasDe(a).includes(f.fila)); // ya no necesita boleta: se suelta lo que tenía
        await Ajuste.create({ local: local._id, mes, tipo: 'noAplicaGasto', ...firma({ ...f }), creadoPor: req.usuario._id });
      }
    } else if (tipo === 'cuenta') {
      const cuenta = String(req.body.cuenta || '').trim().slice(0, 80);
      if (!cuenta) return res.status(400).json({ error: 'Falta la cuenta.' });
      const antes = await Ajuste.find({ local: local._id, tipo: 'noAplicaCuenta' }).lean();
      const iguales = antes.filter((a) => cuentaClave(a.cuenta) === cuentaClave(cuenta)).map((a) => a._id);
      if (iguales.length > 0) await Ajuste.deleteMany({ _id: { $in: iguales } });
      if (!quitar) await Ajuste.create({ local: local._id, mes: null, tipo: 'noAplicaCuenta', cuenta, creadoPor: req.usuario._id });
    } else {
      return res.status(400).json({ error: 'El tipo debe ser gasto o cuenta.' });
    }
    const g = await recalcular({ local, mes, presupuesto: doc.presupuesto, existente: doc, usuarioId: req.usuario._id });
    res.json(aRespuesta(mes, local, g));
  } catch (err) {
    console.error('Error al marcar «no aplica»:', err);
    res.status(500).json({ error: 'No se pudo guardar la marca «no aplica»' });
  }
});

// ---------- Resumen por local ----------
router.get('/resumen', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const m = mesDe(req.query);
    if (m.error) return res.status(400).json({ error: m.error });
    const locales = await localesDelUsuario(req.usuario);
    const docs = locales.length > 0 ? await Conciliacion.find({ mes: m.mes, local: { $in: locales.map((l) => l._id) } }).lean() : [];
    const porLocal = new Map(docs.map((d) => [String(d.local), d]));
    const porId = await cargarGastos(docs.flatMap((d) => [...idsRelacionados(d), ...(d.webSinPresupuesto || [])]));
    const ahora = new Date();

    const filas = locales.map((l) => {
      const doc = porLocal.get(String(l._id));
      const base = { localId: l._id, nombre: l.nombre, marca: l.marca, codigoExterno: l.codigoExterno || null };
      if (!doc) return { ...base, sinDatos: true, actualizadoEn: null, vencido: true, resumen: null };
      const evaluadas = evaluarFilas(doc.filas.map(normalizarFila), porId);
      const soloWeb = (doc.webSinPresupuesto || []).map((id) => porId.get(String(id))).filter(Boolean);
      return { ...base, sinDatos: false, actualizadoEn: doc.actualizadoEn, vencido: estaVencido(doc.actualizadoEn, ahora), resumen: resumirLocal(evaluadas, soloWeb) };
    });
    const conDatos = filas.filter((f) => f.resumen);
    const sumar = (k) => conDatos.reduce((a, f) => a + (f.resumen[k] || 0), 0);
    const totales = {
      locales: filas.length, conDatos: conDatos.length, requiere: sumar('requiere'), requiereN: sumar('requiereN'), enWeb: sumar('enWeb'),
      aprobado: sumar('aprobado'), pendiente: sumar('pendiente'), porCorregir: sumar('porCorregir'), porCorregirN: sumar('porCorregirN'),
      sinBoleta: sumar('sinBoleta'), sinBoletaN: sumar('sinBoletaN'), soloWeb: sumar('soloWeb'), soloWebN: sumar('soloWebN')
    };
    totales.cobertura = totales.requiere > 0 ? totales.enWeb / totales.requiere : null;
    res.json({ mes: m.mes, cierre: cierreDe(m.mes), locales: filas, totales });
  } catch (err) {
    console.error('Error en el resumen de conciliación:', err);
    res.status(500).json({ error: 'No se pudo cargar la conciliación' });
  }
});

// ---------- Detalle de un local ----------
router.get('/local/:id', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const m = mesDe(req.query);
    if (m.error) return res.status(400).json({ error: m.error });
    const locales = await localesDelUsuario(req.usuario);
    const local = locales.find((l) => String(l._id) === String(req.params.id));
    if (!local) return res.status(404).json({ error: 'Local no encontrado o sin acceso' });

    const doc = await Conciliacion.findOne({ local: local._id, mes: m.mes }).lean();
    const cabecera = { local: { _id: local._id, nombre: local.nombre, marca: local.marca }, mes: m.mes, cierre: cierreDe(m.mes) };
    if (!doc) return res.json({ ...cabecera, sinDatos: true, tienePresupuesto: false, actualizadoEn: null, vencido: true, resumen: null, sinWeb: [], soloWeb: [], relacionados: [], noAplica: [], huerfanas: [], separados: [], noAplicaCuentas: [], alertas: { sospechosos: [], repetidosWeb: [], repetidosPpto: [] } });

    const porId = await cargarGastos([...idsDeDoc(doc), ...(doc.separados || []).flatMap((x) => x.gastoIds || []), ...(doc.sospechosos || []), ...(doc.repetidos || []).flatMap((x) => x.ids || [])]);
    const cuentasNA = (await Ajuste.find({ local: local._id, tipo: 'noAplicaCuenta' }).lean()).map((a) => a.cuenta).sort();
    const filasDoc = doc.filas.map(normalizarFila);
    const evaluadas = evaluarFilas(filasDoc, porId).map((e, i) => ({ ...e, sugerencias: filasDoc[i].sugerencias }));
    const soloWebLineas = (doc.webSinPresupuesto || []).map((id) => porId.get(String(id))).filter(Boolean);
    // El RATIO sale de las filas del presupuesto guardadas (así también aparece en cruces cargados antes).
    const ratioDeFila = new Map((Array.isArray(doc.presupuesto) ? doc.presupuesto : []).map((p) => [p.fila, String(p.ratio || '')]));
    const aFila = (e) => ({
      fila: e.fila, fecha: e.fecha, detalle: e.detalle, cuenta: e.cuenta, ratio: ratioDeFila.get(e.fila) || '', monto: e.monto, tipoCruce: e.tipoCruce, estado: e.estado, estadoWeb: e.estadoWeb, grupo: e.grupo || null,
      motivoRechazo: e.motivoRechazo, montoWeb: e.montoWeb, diferencia: e.diferencia, lineas: e.lineas.map(lineaWeb)
    });
    const orden = (a, b) => String(a.fecha).localeCompare(String(b.fecha)) || a.fila - b.fila;

    res.json({
      ...cabecera, sinDatos: false, tienePresupuesto: Array.isArray(doc.presupuesto), huerfanas: doc.huerfanas || [], noAplicaCuentas: cuentasNA,
      alertas: {
        sospechosos: (doc.sospechosos || []).map((id) => porId.get(String(id))).filter(Boolean).map(lineaWeb),
        repetidosWeb: (doc.repetidos || []).filter((x) => x.tipo === 'web').map((x) => x.ids.map((id) => porId.get(String(id))).filter(Boolean).map(lineaWeb)).filter((l) => l.length > 1),
        repetidosPpto: (doc.repetidos || []).filter((x) => x.tipo === 'ppto').map((x) => x.filas.map((n) => evaluadas.find((e) => e.fila === n)).filter(Boolean).map((e) => ({ fila: e.fila, fecha: e.fecha, detalle: e.detalle, cuenta: e.cuenta, monto: e.monto })))
      },
      // Con ?planilla=1: todas las filas del presupuesto cargado (con monto), tal como vienen del Excel, para la planilla de resultado.
      ...(req.query.planilla === '1' && Array.isArray(doc.presupuesto) ? { planilla: doc.presupuesto.filter((p) => p.monto > 0).sort((a, b) => a.fila - b.fila) } : {}),
      separados: (doc.separados || []).map((x) => ({ ...x, web: (x.gastoIds || []).map((id) => porId.get(String(id))).filter(Boolean).map(lineaWeb) })),
      actualizadoEn: doc.actualizadoEn, vencido: estaVencido(doc.actualizadoEn), resumen: resumirLocal(evaluadas, soloWebLineas),
      sinWeb: evaluadas.filter((e) => e.estado === 'SIN_BOLETA').sort(orden).map((e) => ({
        ...aFila(e), sugerencias: e.sugerencias.map((id) => porId.get(String(id))).filter(Boolean).map((g) => ({ ...lineaWeb(g), diferencia: Math.round(e.monto - g.monto) }))
      })),
      soloWeb: soloWebLineas.map(lineaWeb).sort(orden),
      relacionados: evaluadas.filter((e) => e.estado === 'CALZA' || e.estado === 'DIFERENCIA').sort(orden).map(aFila),
      noAplica: evaluadas.filter((e) => e.estado === 'NO_APLICA').sort(orden).map((e) => ({ fila: e.fila, fecha: e.fecha, detalle: e.detalle, cuenta: e.cuenta, ratio: ratioDeFila.get(e.fila) || '', monto: e.monto, por: e.noAplica }))
    });
  } catch (err) {
    console.error('Error en el detalle de conciliación:', err);
    res.status(500).json({ error: 'No se pudo cargar el detalle del local' });
  }
});

// POST /limpiar: { mes, localId?, incluirDecisiones? } borra los datos del presupuesto cargado (las filas del Excel, el cruce, las alertas
// y las marcas que dejó en los gastos de la web) de un local o, sin `localId`, de todos los locales del usuario en ese mes.
// Con `incluirDecisiones` también borra las relaciones a mano, los «desasociar» y los «no aplica» de un gasto de ese mes
// (los «no aplica» de una cuenta completa son una configuración del local y no se tocan). Los gastos de la web no se tocan nunca.
router.post('/limpiar', auth, checkRol('ANALISTA', 'MASTER'), async (req, res) => {
  try {
    const mes = String((req.body && req.body.mes) || '');
    if (!MES_RE.test(mes)) return res.status(400).json({ error: 'El mes debe tener el formato AAAA-MM' });
    if (mesCerrado(mes, hoyEnZona()) && req.usuario.rol !== 'MASTER') {
      return res.status(409).json({ error: `El mes ${mes} ya está cerrado (cerró el ${fechaDeCierre(mes)})`, codigo: 'MES_CERRADO' });
    }
    const locales = await localesDelUsuario(req.usuario);
    const elegidos = req.body.localId ? locales.filter((l) => String(l._id) === String(req.body.localId)) : locales;
    if (elegidos.length === 0) return res.status(404).json({ error: 'Local no encontrado o sin acceso' });

    const docs = await Conciliacion.find({ mes, local: { $in: elegidos.map((l) => l._id) } }).lean();
    const marcados = docs.flatMap((d) => [...idsRelacionados(d), ...(d.webSinPresupuesto || [])]);
    if (marcados.length > 0) await Gasto.updateMany({ _id: { $in: marcados } }, { $unset: { conciliacion: 1 } }, { timestamps: false });
    if (docs.length > 0) await Conciliacion.deleteMany({ _id: { $in: docs.map((d) => d._id) } });

    let decisiones = 0;
    if (req.body.incluirDecisiones === true) {
      for (const l of elegidos) decisiones += await borrarAjustes(l, mes, ['relacion', 'separar', 'noAplicaGasto'], () => true);
    }
    res.json({ ok: true, mes, locales: docs.length, decisiones });
  } catch (err) {
    console.error('Error al borrar los datos del presupuesto:', err);
    res.status(500).json({ error: 'No se pudieron borrar los datos del presupuesto' });
  }
});

module.exports = router;

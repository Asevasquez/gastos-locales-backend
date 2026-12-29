// Lógica interna de la revisión de gastos que comparten «Por revisar» (routes/revisionGastos.js) y «Revisar fotos»
// (routes/revisionFotos.js): cargar los productos de una boleta, dejar constancia en el historial y aprobar o rechazar boletas.
const mongoose = require('mongoose');
const Gasto = require('../models/Gasto');
const HistorialGasto = require('../models/HistorialGasto');
const { construirEvento } = require('../utils/historialGastos');
const { evaluarRevision, camposDecision } = require('../utils/revisionGastos');

const POBLAR = [['local', 'nombre marca'], ['usuario', 'nombre rol'], ['revisadoPor', 'nombre']];
const poblar = (consulta) => POBLAR.reduce((q, [campo, campos]) => q.populate(campo, campos), consulta);

// Productos (gastos) de una boleta. Un gasto antiguo sin documentoId es una boleta de un solo producto.
async function cargarLineas(id) {
  const clave = String(id);
  let lineas = await poblar(Gasto.find({ documentoId: clave })).lean();
  if (lineas.length === 0 && mongoose.isValidObjectId(clave)) {
    const g = await poblar(Gasto.findById(clave)).lean();
    if (g && !g.documentoId) lineas = [g];
  }
  return lineas;
}

// Deja constancia en el historial. Si falla, la acción ya está hecha: se avisa en el registro del servidor.
async function registrar(eventos) {
  try {
    for (const evento of eventos) await HistorialGasto.create(evento);
  } catch (err) {
    console.error('No se pudo registrar en el historial:', err.message);
  }
}

const evento = (accion, linea, usuario, extra = {}) =>
  construirEvento({ accion, gasto: linea, subidoPor: linea.usuario, realizadoPor: usuario, localNombre: linea.local && linea.local.nombre, ...extra });

// Aprueba o rechaza boletas completas. `verificar(lineas, id)` es opcional: si devuelve un texto, esa boleta no se decide y se informa
// en `omitidos` (lo usa «Revisar fotos» para no decidir una boleta que cambió después de que la persona la vio).
// Devuelve { documentos, gastos, hechos: [id…], omitidos: [{ id, error }] }.
async function decidirDocumentos({ usuario, ids, decision, motivo, verificar }) {
  const ahora = new Date();
  const omitidos = [];
  const hechos = [];
  let documentos = 0;
  let gastos = 0;
  for (const id of ids) {
    const lineas = await cargarLineas(id);
    if (lineas.length === 0) { omitidos.push({ id, error: 'La boleta no existe' }); continue; }
    const eval1 = evaluarRevision(usuario, lineas);
    if (!eval1.permitido) { omitidos.push({ id, error: eval1.error }); continue; }
    const problema = verificar ? verificar(lineas, id) : null;
    if (problema) { omitidos.push({ id, error: problema }); continue; }

    // La condición `estado: PENDIENTE` evita que dos personas decidan la misma boleta a la vez: gana la primera.
    const idsGastos = eval1.pendientes.map((l) => l._id);
    await Gasto.updateMany({ _id: { $in: idsGastos }, estado: 'PENDIENTE' }, camposDecision(decision, usuario, motivo, ahora));
    const aplicadas = await Gasto.find({ _id: { $in: idsGastos }, revisadoPor: usuario._id, revisadoEn: ahora }).select('_id').lean();
    if (aplicadas.length === 0) { omitidos.push({ id, error: 'Otra persona revisó esta boleta antes que tú' }); continue; }

    documentos += 1;
    gastos += aplicadas.length;
    hechos.push(id);
    const aplicadasIds = new Set(aplicadas.map((g) => String(g._id)));
    const accion = decision === 'APROBAR' ? 'APROBADO' : 'RECHAZADO';
    await registrar(
      eval1.pendientes.filter((l) => aplicadasIds.has(String(l._id))).map((l) =>
        evento(accion, { ...l, estado: accion }, usuario, { motivoRevision: decision === 'RECHAZAR' ? motivo : null })
      )
    );
  }
  return { documentos, gastos, hechos, omitidos };
}

module.exports = { POBLAR, poblar, cargarLineas, registrar, evento, decidirDocumentos };

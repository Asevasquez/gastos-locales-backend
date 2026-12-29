// Base de datos en memoria (sin MongoDB) para probar las rutas de revisión y corrección de gastos.
// Entiende lo justo que usan las rutas: igualdad, $in, $nin, $ne, $exists, $lt, $or, populate, sort, limit, lean,
// updateOne/updateMany con $set e $inc, create con índice único (usuario, claveUnica) y deleteOne.
const mongoose = require('mongoose');

const igualValor = (a, b) => {
  if (a instanceof Date || b instanceof Date) return new Date(a).getTime() === new Date(b).getTime();
  return String(a) === String(b);
};
const esOperador = (c) => c && typeof c === 'object' && !(c instanceof Date) && !(c instanceof mongoose.Types.ObjectId) && !Array.isArray(c);

function coincideCampo(doc, campo, cond) {
  const v = doc[campo];
  if (esOperador(cond)) {
    return Object.entries(cond).every(([op, x]) => {
      if (op === '$in') return x.some((y) => v != null && igualValor(v, y));
      if (op === '$nin') return !x.some((y) => v != null && igualValor(v, y));
      if (op === '$ne') return x == null ? v != null : v == null || !igualValor(v, x);
      if (op === '$exists') return (v !== undefined) === x;
      if (op === '$lt') return v != null && new Date(v) < new Date(x);
      if (op === '$gte') return v != null && new Date(v) >= new Date(x);
      if (op === '$lte') return v != null && new Date(v) <= new Date(x);
      throw new Error(`operador no soportado en la simulación: ${op}`);
    });
  }
  if (cond == null) return v == null;
  return v != null && igualValor(v, cond);
}
const coincide = (doc, filtro) => Object.entries(filtro).every(([k, c]) => (k === '$or' ? c.some((f) => coincide(doc, f)) : coincideCampo(doc, k, c)));
const copiar = (d) => ({ ...d, fotosBoletaUrls: d.fotosBoletaUrls ? [...d.fotosBoletaUrls] : [] });

function crearBase({ usuarios = [], locales = [], productos = [] } = {}) {
  const estado = { gastos: [], eventos: [], fallarHistorial: false, antesDeActualizarMuchos: null, consultas: [], contador: 0 };

  const poblar = (doc, campos) => {
    const salida = { ...doc };
    for (const campo of campos) {
      if (campo === 'local') { const l = locales.find((x) => igualValor(x._id, doc.local)); salida.local = l ? { _id: l._id, nombre: l.nombre, marca: l.marca } : doc.local; }
      if (campo === 'usuario') { const u = usuarios.find((x) => igualValor(x._id, doc.usuario)); salida.usuario = u ? { _id: u._id, nombre: u.nombre, rol: u.rol } : doc.usuario; }
      if (campo === 'revisadoPor') { const u = doc.revisadoPor ? usuarios.find((x) => igualValor(x._id, doc.revisadoPor)) : null; salida.revisadoPor = u ? { _id: u._id, nombre: u.nombre } : null; }
    }
    return salida;
  };
  const orden = (docs, criterio) => {
    const desc = criterio.startsWith('-');
    const campo = criterio.replace(/^-/, '');
    return [...docs].sort((a, b) => (new Date(a[campo]) - new Date(b[campo])) * (desc ? -1 : 1));
  };

  function cadena(obtener, { uno = false } = {}) {
    const q = { campos: [], lean: false, orden: null, limite: null };
    const c = {
      populate(campo) { q.campos.push(campo); return c; },
      select() { return c; },
      lean() { q.lean = true; return c; },
      sort(o) { q.orden = o; return c; },
      limit(n) { q.limite = n; return c; },
      then(ok, err) {
        return Promise.resolve().then(() => {
          let docs = obtener();
          if (q.orden) docs = orden(docs, q.orden);
          if (q.limite) docs = docs.slice(0, q.limite);
          const dar = (d) => (q.campos.length ? poblar(q.lean ? copiar(d) : d, q.campos) : q.lean ? copiar(d) : d);
          return uno ? (docs[0] ? dar(docs[0]) : null) : docs.map(dar);
        }).then(ok, err);
      }
    };
    return c;
  }

  // MongoDB (vía Mongoose) convierte la fecha recibida como texto ("2026-11-20") en fecha al guardar.
  const convertir = (k, v) => (k === 'fecha' && typeof v === 'string' ? new Date(v) : v);
  const aplicar = (doc, update) => {
    for (const [k, v] of Object.entries(update.$set || {})) doc[k] = convertir(k, v);
    for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
    for (const k of Object.keys(update.$unset || {})) delete doc[k];
  };

  const Gasto = {
    find: (filtro = {}) => { estado.consultas.push({ tipo: 'find', filtro }); return cadena(() => estado.gastos.filter((g) => coincide(g, filtro))); },
    findOne: (filtro = {}) => cadena(() => estado.gastos.filter((g) => coincide(g, filtro)), { uno: true }),
    findById: (id) => cadena(() => estado.gastos.filter((g) => igualValor(g._id, id)), { uno: true }),
    updateMany: async (filtro, update) => {
      if (estado.antesDeActualizarMuchos) { const gancho = estado.antesDeActualizarMuchos; estado.antesDeActualizarMuchos = null; await gancho(); }
      const afectados = estado.gastos.filter((g) => coincide(g, filtro));
      afectados.forEach((g) => aplicar(g, update));
      return { modifiedCount: afectados.length };
    },
    updateOne: async (filtro, update) => {
      const g = estado.gastos.find((x) => coincide(x, filtro));
      if (g) aplicar(g, update);
      return { modifiedCount: g ? 1 : 0 };
    },
    create: async (datos) => {
      if (typeof datos.claveUnica === 'string' && estado.gastos.some((g) => igualValor(g.usuario, datos.usuario) && g.claveUnica === datos.claveUnica)) {
        const e = new Error('E11000 duplicate key'); e.code = 11000; throw e;
      }
      estado.contador += 1;
      const doc = {
        estado: 'PENDIENTE', vecesRechazado: 0, revisadoPor: null, revisadoEn: null, motivoRechazo: null, reenviadoEn: null,
        rechazoAnterior: { motivo: null, por: null, en: null }, ultimaEdicion: null, folio: null, folioClave: null, documentoId: null, numeroDocumento: null,
        fotosBoletaUrls: [], ...datos, fecha: convertir('fecha', datos.fecha), _id: datos._id || new mongoose.Types.ObjectId(), createdAt: datos.createdAt || new Date(Date.now() + estado.contador)
      };
      Object.defineProperty(doc, 'toObject', { value: () => copiar(doc), enumerable: false });
      Object.defineProperty(doc, 'save', { value: async () => doc, enumerable: false });
      estado.gastos.push(doc);
      return doc;
    },
    // Solo updateOne con $set (lo que usa la conciliación).
    bulkWrite: async (ops) => {
      let modifiedCount = 0;
      for (const op of ops) {
        const { filter, update } = op.updateOne;
        const g = estado.gastos.find((x) => coincide(x, filter));
        if (g) { aplicar(g, update); modifiedCount += 1; }
      }
      return { modifiedCount };
    },
    deleteOne: async (filtro) => {
      const i = estado.gastos.findIndex((g) => coincide(g, filtro));
      if (i >= 0) estado.gastos.splice(i, 1);
      return { deletedCount: i >= 0 ? 1 : 0 };
    },
    aggregate: async (pipeline) => { estado.consultas.push({ tipo: 'aggregate', pipeline }); return []; },
    distinct: async (campo, filtro) => { estado.consultas.push({ tipo: 'distinct', campo, filtro }); return []; }
  };
  const HistorialGasto = {
    create: async (ev) => { if (estado.fallarHistorial) throw new Error('falla simulada del historial'); estado.eventos.push(ev); return ev; },
    find: (filtro = {}) => { estado.consultas.push({ tipo: 'historial', filtro }); return cadena(() => estado.eventos.filter((e) => coincide(e, filtro))); }
  };
  const ProductoCatalogo = { distinct: async (campo) => [...new Set(productos.filter((p) => p.activo !== false).map((p) => p[campo]))], find: async (f) => productos.filter((p) => f._id.$in.map(String).includes(String(p._id))), findById: async (id) => productos.find((p) => igualValor(p._id, id)) || null };

  return { Gasto, HistorialGasto, ProductoCatalogo, estado, usuarios, locales, productos, coincide };
}

// Hace que require() entregue estos dobles en lugar de los modelos reales.
function inyectar(ruta, exports) {
  const p = require.resolve(ruta);
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
}

module.exports = { crearBase, inyectar, igualValor };

// API de prueba con las rutas REALES de conciliación, revisión y gastos, sobre una base de datos en memoria.
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');
const { crearBase, inyectar, igualValor } = require('./_fakeGastos');
const { crearFakesCorrelativo } = require('./_fakes');

process.env.CIERRE_DIA = '5'; // estas pruebas ejercitan el cierre; los meses se eligen lejos de hoy para no depender del calendario
const SRC = path.join(__dirname, '..', 'src');
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const L1 = OID('a'); const L2 = OID('b'); const L3 = OID('9');
const U = {
  ana: { _id: OID('1'), rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [L1] },
  cris: { _id: OID('3'), rol: 'ADMINISTRADOR', nombre: 'Cris Admin', localesAsignados: [L2] },
  carla: { _id: OID('4'), rol: 'ANALISTA', nombre: 'Carla Analista', localesAsignados: [L1] },
  dani: { _id: OID('5'), rol: 'ANALISTA', nombre: 'Dani Analista', localesAsignados: [L2] },
  gero: { _id: OID('6'), rol: 'GERENCIA', nombre: 'Gero Gerencia', localesAsignados: [L1, L2] },
  seba: { _id: OID('7'), rol: 'MASTER', nombre: 'Seba Master', localesAsignados: [] }
};
const LOCALES = [
  { _id: L1, nombre: 'KAMI · Providencia', marca: 'KAMI_SUSHI', codigoExterno: '101' },
  { _id: L2, nombre: 'Latin Pizza · Ñuñoa', marca: 'LATIN_PIZZA', codigoExterno: '102' },
  { _id: L3, nombre: 'KAMI · Sin datos', marca: 'KAMI_SUSHI', codigoExterno: '103' }
];

const cadena = (obtener, uno) => {
  const c = { select: () => c, lean: () => c, then: (ok, err) => Promise.resolve().then(() => { const r = obtener(); return uno ? r[0] || null : r; }).then(ok, err) };
  return c;
};
const coincide = (d, f) => Object.entries(f).every(([k, c]) => (c && c.$in ? c.$in.some((x) => igualValor(d[k], x)) : c && c.$ne !== undefined ? !igualValor(d[k], c.$ne) : igualValor(d[k], c)));

function crearApp() {
  const base = crearBase({ usuarios: Object.values(U), locales: LOCALES, productos: [] });
  const fakes = crearFakesCorrelativo();
  const docs = []; // colección Conciliacion
  const Conciliacion = {
    find: (f = {}) => cadena(() => docs.filter((d) => coincide(d, f))),
    findOne: (f = {}) => cadena(() => docs.filter((d) => coincide(d, f)), true),
    deleteMany: async (f) => { const ids = f._id.$in.map(String); for (let i = docs.length - 1; i >= 0; i -= 1) if (ids.includes(String(docs[i]._id))) docs.splice(i, 1); },
    findOneAndUpdate: async (f, upd) => {
      let d = docs.find((x) => coincide(x, f));
      if (!d) { d = { _id: new mongoose.Types.ObjectId(), ...f }; docs.push(d); }
      Object.assign(d, upd.$set);
      for (const k of Object.keys(upd.$unset || {})) delete d[k];
      return d;
    }
  };
  const ajustes = []; // colección AjusteConciliacion
  const cumple = (d, f) => Object.entries(f).every(([k, c]) => (k === '$or' ? c.some((o) => cumple(d, o)) : coincide(d, { [k]: c })));
  const Ajuste = {
    find: (f = {}) => cadena(() => ajustes.filter((d) => cumple(d, f))),
    create: async (d) => { const x = { _id: new mongoose.Types.ObjectId(), ...JSON.parse(JSON.stringify(d)), gastoIds: (d.gastoIds || []).map(String) }; ajustes.push(x); return x; },
    deleteMany: async (f) => { const ids = f._id.$in.map(String); for (let i = ajustes.length - 1; i >= 0; i -= 1) if (ids.includes(String(ajustes[i]._id))) ajustes.splice(i, 1); }
  };
  inyectar(path.join(SRC, 'models/Gasto.js'), base.Gasto);
  inyectar(path.join(SRC, 'models/HistorialGasto.js'), base.HistorialGasto);
  inyectar(path.join(SRC, 'models/ProductoCatalogo.js'), base.ProductoCatalogo);
  inyectar(path.join(SRC, 'models/Contador.js'), fakes.Contador);
  inyectar(path.join(SRC, 'models/DocumentoGasto.js'), fakes.DocumentoGasto);
  inyectar(path.join(SRC, 'models/Conciliacion.js'), Conciliacion);
  inyectar(path.join(SRC, 'models/AjusteConciliacion.js'), Ajuste);
  inyectar(path.join(SRC, 'models/Local.js'), {
    find: (f = {}) => cadena(() => LOCALES.filter((l) => {
      if (f.codigoExterno && f.codigoExterno.$in) return f.codigoExterno.$in.includes(l.codigoExterno);
      return true;
    })),
    findById: () => cadena(() => [{ nombre: 'KAMI · Providencia' }], true)
  });
  inyectar(path.join(SRC, 'middleware/auth.js'), (req, res, next) => { req.usuario = U[req.headers['x-user']]; next(); });

  const app = express();
  app.use(express.json());
  app.use('/api/conciliacion', require(path.join(SRC, 'routes/conciliacion.js')));
  app.use('/api/gastos', require(path.join(SRC, 'routes/revisionGastos.js')));
  app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Error interno del servidor' }); });
  return { app, base, docs, ajustes };
}

async function iniciar() {
  const uploads = path.join(__dirname, '..', 'uploads');
  const existia = fs.existsSync(uploads);
  const ctx = crearApp();
  const servidor = ctx.app.listen(0);
  const url = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = async (metodo, ruta, { usuario, cuerpo } = {}) => {
    const r = await fetch(url + ruta, { method: metodo, headers: { 'content-type': 'application/json', 'x-user': usuario }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    return { status: r.status, cuerpo: await r.json() };
  };
  // Un gasto (una línea de web) directamente en la base.
  let n = 0;
  const gasto = async ({ local = L1, usuario = 'ana', producto = 'Verduras', cuenta = 'compras', monto = 1000, estado = 'PENDIENTE', mes = '2026-11', fecha = '2026-11-20', extra = {} } = {}) => {
    n += 1;
    return ctx.base.Gasto.create({
      local, usuario: U[usuario]._id, productoNombre: producto, categoria: 'gasto_de_producción', cuentaContable: cuenta, cantidad: 1, unidadMedida: 'UN', monto,
      medioPago: 'EFECTIVO', fecha: new Date(`${fecha}T00:00:00Z`), mes, motivo: 'm', fotoBoletaUrl: 'https://x/1.jpg', fotosBoletaUrls: ['https://x/1.jpg'],
      claveUnica: `g-${n}`, folio: String(1000 + n), folioClave: String(1000 + n), documentoId: `doc-${n}`, numeroDocumento: 500 + n, estado, ...extra
    });
  };
  return { ...ctx, pedir, gasto, cerrar: () => { servidor.close(); if (!existia) fs.rmSync(uploads, { recursive: true, force: true }); }, U, L1, L2, L3 };
}

module.exports = { iniciar, U, L1, L2, L3, OID };

// Arma una API de prueba con las rutas REALES de revisión y de gastos, sobre una base de datos en memoria.
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');
const { crearBase, inyectar } = require('./_fakeGastos');
const { crearFakesCorrelativo } = require('./_fakes');
const { crearLecturas } = require('./_fakeLecturas');
const { validarFolio } = require('../src/utils/folio');

// El cierre del mes (día 5 del mes siguiente) depende de la fecha de hoy: estas pruebas usan gastos de 2026-11 y no deben cambiar con el calendario.
if (process.env.CIERRE_DIA === undefined) process.env.CIERRE_DIA = '0';

const SRC = path.join(__dirname, '..', 'src');
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const L1 = OID('a'); const L2 = OID('b');
const U = {
  ana: { _id: OID('1'), rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [L1] },
  beto: { _id: OID('2'), rol: 'ADMINISTRADOR', nombre: 'Beto Admin', localesAsignados: [L1] },
  cris: { _id: OID('3'), rol: 'ADMINISTRADOR', nombre: 'Cris Admin', localesAsignados: [L2] },
  carla: { _id: OID('4'), rol: 'ANALISTA', nombre: 'Carla Analista', localesAsignados: [L1] },
  dani: { _id: OID('5'), rol: 'ANALISTA', nombre: 'Dani Analista', localesAsignados: [L2] },
  gero: { _id: OID('6'), rol: 'GERENCIA', nombre: 'Gero Gerencia', localesAsignados: [L1, L2] },
  seba: { _id: OID('7'), rol: 'MASTER', nombre: 'Seba Master', localesAsignados: [] }
};
const LOCALES = [{ _id: L1, nombre: 'KAMI · Providencia', marca: 'KAMI_SUSHI' }, { _id: L2, nombre: 'Latin Pizza · Ñuñoa', marca: 'LATIN_PIZZA' }];
const P = { arroz: OID('c'), gas: OID('d'), viejo: OID('e') };
const PRODUCTOS = [
  { _id: P.arroz, item: 'Arroz', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: P.gas, item: 'Gas', ratio: 'gastos_de_administración_y_ventas', cuentaContable: 'gas', activo: true },
  { _id: P.viejo, item: 'Producto retirado', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: false }
];

function crearApp() {
  const base = crearBase({ usuarios: Object.values(U), locales: LOCALES, productos: PRODUCTOS });
  const fakes = crearFakesCorrelativo();
  inyectar(path.join(SRC, 'models/Gasto.js'), base.Gasto);
  inyectar(path.join(SRC, 'models/HistorialGasto.js'), base.HistorialGasto);
  inyectar(path.join(SRC, 'models/ProductoCatalogo.js'), base.ProductoCatalogo);
  const lecturas = crearLecturas();
  inyectar(path.join(SRC, 'models/LecturaFoto.js'), lecturas.LecturaFoto);
  inyectar(path.join(SRC, 'models/Contador.js'), fakes.Contador);
  inyectar(path.join(SRC, 'models/DocumentoGasto.js'), fakes.DocumentoGasto);
  inyectar(path.join(SRC, 'models/Local.js'), {
    findById: () => ({ select() { return this; }, lean: () => Promise.resolve({ nombre: 'KAMI · Providencia' }) }),
    find: () => ({ select() { return this; }, lean() { return this; }, then: (ok) => Promise.resolve([]).then(ok) })
  });
  inyectar(path.join(SRC, 'middleware/auth.js'), (req, res, next) => { req.usuario = U[req.headers['x-user']]; next(); });

  const app = express();
  app.use(express.json());
  app.use('/api/catalogo', require(path.join(SRC, 'routes/catalogo.js')));
  app.use('/api/gastos/estadisticas', require(path.join(SRC, 'routes/estadisticas.js')));
  app.use('/api/dashboard', require(path.join(SRC, 'routes/dashboard.js')));
  app.use('/api/gastos', require(path.join(SRC, 'routes/revisionFotos.js'))); // mismo orden que en server.js
  app.use('/api/gastos', require(path.join(SRC, 'routes/revisionGastos.js')));
  app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));
  app.use('/api/historial-gastos', require(path.join(SRC, 'routes/historialGastos.js')));
  app.use((err, req, res, next) => res.status(500).json({ error: 'Error interno del servidor' }));
  return { app, base, fakes, lecturas };
}

// Llamadas HTTP reales contra la API de prueba.
async function iniciar() {
  const uploads = path.join(__dirname, '..', 'uploads');
  const existia = fs.existsSync(uploads); // la ruta de fotos crea esta carpeta al cargarse: si no existía, se borra al terminar
  const ctx = crearApp();
  const servidor = ctx.app.listen(0);
  const url = `http://127.0.0.1:${servidor.address().port}`;
  const pedir = async (metodo, ruta, { usuario, cuerpo } = {}) => {
    const r = await fetch(url + ruta, { method: metodo, headers: { 'content-type': 'application/json', 'x-user': usuario }, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    return { status: r.status, cuerpo: await r.json() };
  };
  // Crea una boleta (un gasto por producto) directamente en la base.
  let n = 0;
  const boleta = async ({ usuario = 'ana', local = L1, documentoId, productos = [['arroz', 1000], ['gas', 2500]], folio = '123456', estado = 'PENDIENTE', numero, createdAt, fotos = ['https://x/1.jpg'], extra = {} } = {}) => {
    n += 1;
    const doc = documentoId === null ? null : documentoId || `doc-${n}`;
    const creados = [];
    for (let i = 0; i < productos.length; i += 1) {
      const [clave, monto] = productos[i];
      const p = PRODUCTOS.find((x) => x._id.equals(P[clave]));
      creados.push(await ctx.base.Gasto.create({
        local, usuario: U[usuario]._id, productoNombre: p.item, productoCatalogoId: p._id, categoria: p.ratio, cuentaContable: p.cuentaContable,
        cantidad: 1, unidadMedida: 'UN', monto, medioPago: 'EFECTIVO', fecha: new Date('2026-11-20T00:00:00Z'), mes: '2026-11', motivo: `Motivo ${i + 1}`,
        fotoBoletaUrl: fotos[0], fotosBoletaUrls: fotos, claveUnica: doc ? `${doc}:${i}` : `solo-${n}`, folio, folioClave: validarFolio(folio).clave, documentoId: doc, // la clave se normaliza igual que en producción
        numeroDocumento: numero === undefined ? 100 + n : numero, estado, ...(createdAt ? { createdAt: new Date(createdAt.getTime() + i) } : {}), ...extra
      }));
    }
    return { id: doc || String(creados[0]._id), documentoId: doc, gastos: creados };
  };
  return { ...ctx, pedir, boleta, cerrar: () => { servidor.close(); if (!existia) fs.rmSync(uploads, { recursive: true, force: true }); }, U, L1, L2, P };
}

module.exports = { iniciar, U, L1, L2, P, OID };

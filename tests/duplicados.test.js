const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const uploadsExistia = fs.existsSync(UPLOADS);
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, ADMIN1, ADMIN2, ITEM] = ['a', '1', '2', 'f'].map(OID);
const USUARIOS = {
  ana: { _id: ADMIN1, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_A] },
  beto: { _id: ADMIN2, rol: 'ADMINISTRADOR', nombre: 'Beto Admin', localesAsignados: [LOCAL_A] }
};

// ---------- modelos simulados (el índice único de MongoDB se simula con un error 11000) ----------
let gastosDB; let eventosDB; let itemActivo;
const tick = () => new Promise((r) => setImmediate(r)); // cede el turno: permite que dos envíos "compitan"
const igual = (a, b) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : String(a) === String(b));
const coincide = (g, f) => Object.entries(f).every(([k, v]) => (k === 'createdAt' ? g.createdAt >= v.$gte : igual(g[k], v)));
const GastoFake = {
  findOne: async (filtro) => { await tick(); return [...gastosDB.values()].find((g) => coincide(g, filtro)) || null; },
  create: async (datos) => {
    await tick();
    if (datos.claveUnica && [...gastosDB.values()].some((g) => String(g.usuario) === String(datos.usuario) && g.claveUnica === datos.claveUnica)) {
      const e = new Error('E11000 duplicate key error'); e.code = 11000; throw e;
    }
    // como hace Mongoose: el texto "2026-10-16" se guarda como fecha (medianoche UTC)
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...datos, fecha: new Date(datos.fecha) };
    gastosDB.set(String(doc._id), doc);
    return doc;
  }
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
inyectar('models/Gasto.js', GastoFake);
const fakesCorrelativo = require('./_fakes').crearFakesCorrelativo();
inyectar('models/Contador.js', fakesCorrelativo.Contador);
inyectar('models/DocumentoGasto.js', fakesCorrelativo.DocumentoGasto);
inyectar('models/HistorialGasto.js', { create: async (ev) => { eventosDB.push(ev); return ev; } });
inyectar('models/Local.js', { findById: () => ({ select() { return this; }, lean: () => Promise.resolve({ nombre: 'KAMI · Providencia' }) }) });
inyectar('models/ProductoCatalogo.js', { findById: async () => ({ _id: ITEM, item: 'Bebidas', ratio: 'gasto_de_producción_indirecto', cuentaContable: 'bebidas', activo: itemActivo }) });
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });

const app = express();
app.use(express.json());
app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));

const cuerpo = (o = {}) => ({ local: String(LOCAL_A), productoCatalogoId: String(ITEM), cantidad: 1, unidadMedida: 'UN', monto: 13460, medioPago: 'EFECTIVO',
  fecha: '2026-10-16', fotoBoletaUrl: 'http://x/f.jpg', motivo: 'Te y endulzante', ...o });

let pruebas = 0;
const t = async (nombre, fn) => { gastosDB = new Map(); eventosDB = []; itemActivo = true; await fn(); pruebas += 1; console.log('  ✓', nombre); };

(async () => {
  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/gastos`;
  const enviar = async (usuario, datos) => { const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': usuario }, body: JSON.stringify(datos) }); return { status: r.status, cuerpo: await r.json() }; };

  console.log('Con clave única (apps nuevas)');
  await t('el mismo envío repetido devuelve el mismo gasto: no se crea otro ni otro registro de historial', async () => {
    const a = await enviar('ana', cuerpo({ claveUnica: 'k-1' }));
    const b = await enviar('ana', cuerpo({ claveUnica: 'k-1' }));
    assert.equal(a.status, 201); assert.equal(b.status, 200);
    assert.equal(a.cuerpo._id, b.cuerpo._id);
    assert.equal(gastosDB.size, 1); assert.equal(eventosDB.length, 1);
  });
  await t('5 envíos SIMULTÁNEOS con la misma clave (doble toque / reintentos a la vez) crean un solo gasto', async () => {
    const resp = await Promise.all([1, 2, 3, 4, 5].map(() => enviar('ana', cuerpo({ claveUnica: 'k-race' }))));
    assert.equal(gastosDB.size, 1, 'solo un gasto en la base');
    assert.equal(eventosDB.length, 1, 'solo un registro de historial');
    assert.ok(resp.every((r) => r.status === 200 || r.status === 201), JSON.stringify(resp.map((r) => r.status)));
    assert.equal(resp.filter((r) => r.status === 201).length, 1, 'exactamente uno se creó');
    assert.equal(new Set(resp.map((r) => r.cuerpo._id)).size, 1, 'todos reciben el mismo gasto');
  });
  await t('la clave es por usuario: dos usuarios con la misma clave crean cada uno su gasto', async () => {
    assert.equal((await enviar('ana', cuerpo({ claveUnica: 'k-1' }))).status, 201);
    assert.equal((await enviar('beto', cuerpo({ claveUnica: 'k-1' }))).status, 201);
    assert.equal(gastosDB.size, 2);
  });
  await t('claves distintas con el mismo contenido sí crean gastos distintos (compras idénticas deliberadas)', async () => {
    assert.equal((await enviar('ana', cuerpo({ claveUnica: 'k-1' }))).status, 201);
    assert.equal((await enviar('ana', cuerpo({ claveUnica: 'k-2' }))).status, 201);
    assert.equal(gastosDB.size, 2);
  });
  await t('un reintento devuelve el gasto ya creado aunque el ítem del catálogo se haya desactivado después', async () => {
    const a = await enviar('ana', cuerpo({ claveUnica: 'k-1' }));
    itemActivo = false;
    const b = await enviar('ana', cuerpo({ claveUnica: 'k-1' }));
    assert.equal(b.status, 200); assert.equal(b.cuerpo._id, a.cuerpo._id);
  });

  console.log('Sin clave (apps antiguas)');
  await t('un gasto idéntico enviado dos veces seguidas se rechaza con 409 y un mensaje claro', async () => {
    assert.equal((await enviar('ana', cuerpo())).status, 201);
    const b = await enviar('ana', cuerpo());
    assert.equal(b.status, 409); assert.match(b.cuerpo.error, /gasto idéntico/); assert.match(b.cuerpo.error, /15 minutos/);
    assert.equal(gastosDB.size, 1); assert.equal(eventosDB.length, 1);
  });
  await t('el rechazo no afecta a compras distintas: otro monto, otra fecha o un motivo distinto sí se crean', async () => {
    assert.equal((await enviar('ana', cuerpo())).status, 201);
    assert.equal((await enviar('ana', cuerpo({ monto: 13461 }))).status, 201);
    assert.equal((await enviar('ana', cuerpo({ fecha: '2026-10-15' }))).status, 201);
    assert.equal((await enviar('ana', cuerpo({ motivo: 'Otra compra distinta' }))).status, 201);
    assert.equal((await enviar('beto', cuerpo())).status, 201, 'otro usuario no se ve afectado');
    assert.equal(gastosDB.size, 5);
  });
  await t('pasada la ventana de 15 minutos, el mismo contenido se acepta', async () => {
    assert.equal((await enviar('ana', cuerpo())).status, 201);
    for (const g of gastosDB.values()) g.createdAt = new Date(Date.now() - 20 * 60000);
    assert.equal((await enviar('ana', cuerpo())).status, 201);
    assert.equal(gastosDB.size, 2);
  });
  await t('una clave que no es texto se ignora (cuenta como app antigua)', async () => {
    assert.equal((await enviar('ana', cuerpo({ claveUnica: 123 }))).status, 201);
    assert.equal((await enviar('ana', cuerpo({ claveUnica: 123 }))).status, 409);
  });

  servidor.close();
  if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true });
  console.log(`\n${pruebas} pruebas anti-duplicados OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');
const { crearFakesCorrelativo } = require('./_fakes');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const uploadsExistia = fs.existsSync(UPLOADS);
const { normalizarFotos, fotosDe, MAX_FOTOS } = require(path.join(SRC, 'utils/fotosBoleta.js'));
const { calcularControl } = require(path.join(SRC, 'utils/dashboardCalculos.js'));
const { rangosPeriodo } = require(path.join(SRC, 'utils/periodos.js'));

const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, ANA, P_ARROZ, P_GAS] = ['a', '1', 'c', 'e'].map(OID);
const USUARIOS = { ana: { _id: ANA, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_A] } };
const CATALOGO = [{ _id: P_ARROZ, item: 'Arroz', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true }, { _id: P_GAS, item: 'Gas', ratio: 'gastos_de_administración_y_ventas', cuentaContable: 'gas', activo: true }];

// ---------- modelos simulados ----------
let gastosDB; let eventosDB; const fakes = crearFakesCorrelativo();
const coincide = (g, f) => Object.entries(f).every(([k, v]) => { if (k === 'claveUnica' && v && v.$in) return v.$in.includes(g.claveUnica); if (v && v.$ne !== undefined) return g[k] !== v.$ne; return String(g[k]) === String(v); });
const cadena = (resolver) => { const c = { select() { return c; }, lean() { return c; }, populate() { return c; }, sort() { return c; }, then: (ok, err) => Promise.resolve(resolver()).then(ok, err) }; return c; };
const GastoFake = {
  find: (f) => cadena(() => gastosDB.filter((g) => coincide(g, f))), findOne: (f) => cadena(() => gastosDB.find((g) => coincide(g, f)) || null),
  create: async (datos) => { const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...datos }; gastosDB.push(doc); return doc; }, updateMany: async () => ({})
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
inyectar('models/Gasto.js', GastoFake);
inyectar('models/HistorialGasto.js', { create: async (ev) => { eventosDB.push(ev); return ev; } });
inyectar('models/Contador.js', fakes.Contador); inyectar('models/DocumentoGasto.js', fakes.DocumentoGasto);
inyectar('models/Local.js', { findById: () => ({ select() { return this; }, lean: () => Promise.resolve({ nombre: 'KAMI · Providencia' }) }) });
inyectar('models/ProductoCatalogo.js', { find: async (f) => CATALOGO.filter((p) => f._id.$in.map(String).includes(String(p._id))), findById: async (id) => CATALOGO.find((p) => String(p._id) === String(id)) || null });
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });
const app = express(); app.use(express.json()); app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));

let pruebas = 0;
const t = async (nombre, fn) => { gastosDB = []; eventosDB = []; fakes.estado.valor = 0; fakes.estado.documentos.length = 0; await fn(); pruebas += 1; console.log('  ✓', nombre); };
const U = (n) => `https://api.test/uploads/boletas/${n}.jpg`;

(async () => {
  console.log('Lectura de las fotos de un envío');
  await t('la foto única de las apps antiguas sigue valiendo', () => assert.deepEqual(normalizarFotos({ fotoBoletaUrl: U(1) }), { fotos: [U(1)] }));
  await t('una lista de 1 a 3 fotos vale y conserva el orden; se recortan los espacios', () => {
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [U(1)] }).fotos, [U(1)]);
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [U(3), ` ${U(1)} `, U(2)] }).fotos, [U(3), U(1), U(2)]); assert.equal(MAX_FOTOS, 3);
  });
  await t('si vienen la lista y la foto única, manda la lista; con la lista vacía se usa la foto única', () => {
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [U(2), U(3)], fotoBoletaUrl: U(1) }).fotos, [U(2), U(3)]);
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [], fotoBoletaUrl: U(1) }).fotos, [U(1)]);
  });
  await t('las fotos repetidas se cuentan una sola vez', () => {
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [U(1), U(1), U(2)] }).fotos, [U(1), U(2)]);
    assert.deepEqual(normalizarFotos({ fotosBoletaUrls: [U(1), U(2), U(3), U(3), U(1)] }).fotos, [U(1), U(2), U(3)], '5 enviadas pero solo 3 distintas');
  });
  await t('más de 3 fotos distintas se rechaza', () => {
    assert.equal(normalizarFotos({ fotosBoletaUrls: [U(1), U(2), U(3), U(4)] }).error, 'Una boleta puede tener hasta 3 fotos');
  });
  await t('sin ninguna foto se rechaza con un mensaje claro', () => {
    for (const entrada of [{}, { fotosBoletaUrls: [] }, { fotosBoletaUrls: null, fotoBoletaUrl: '' }, undefined]) assert.equal(normalizarFotos(entrada).error, 'Adjunta al menos una foto de la boleta o factura');
  });
  await t('direcciones inválidas se rechazan: otros esquemas (javascript:, data:, ftp:), relativas, vacías, no texto o demasiado largas', () => {
    for (const mala of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'ftp://x/y.jpg', '/uploads/boletas/1.jpg', '   ', 42, null, { url: 'x' }, `https://x/${'a'.repeat(500)}`]) assert.equal(normalizarFotos({ fotosBoletaUrls: [U(1), mala] }).error, 'Una de las fotos de la boleta no es válida', String(mala).slice(0, 30));
    assert.equal(normalizarFotos({ fotosBoletaUrls: 'no-es-lista' }).error, 'Las fotos de la boleta deben enviarse como una lista');
  });
  await t('fotosDe: lista nueva, foto única de un gasto antiguo, o nada', () => {
    assert.deepEqual(fotosDe({ fotosBoletaUrls: [U(1), U(2)], fotoBoletaUrl: U(1) }), [U(1), U(2)]);
    assert.deepEqual(fotosDe({ fotoBoletaUrl: U(9) }), [U(9)]); assert.deepEqual(fotosDe({ fotosBoletaUrls: [], fotoBoletaUrl: U(9) }), [U(9)]);
    assert.deepEqual(fotosDe({}), []); assert.deepEqual(fotosDe(null), []);
  });

  const servidor = app.listen(0); const base = `http://127.0.0.1:${servidor.address().port}/api/gastos`;
  const enviar = async (cuerpo, ruta = '/documento') => { const r = await fetch(base + ruta, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': 'ana' }, body: JSON.stringify(cuerpo) }); return { status: r.status, cuerpo: await r.json() }; };
  const doc = (extra = {}) => ({ claveDocumento: 'doc-1', local: String(LOCAL_A), folio: '123456', fecha: '2026-10-29', medioPago: 'EFECTIVO',
    items: [{ productoCatalogoId: String(P_ARROZ), cantidad: 5, unidadMedida: 'KG', monto: 12500, motivo: 'a' }, { productoCatalogoId: String(P_GAS), cantidad: 1, unidadMedida: 'UN', monto: 25000, motivo: 'b' }], ...extra });

  console.log('Guardar una boleta con varias fotos');
  await t('3 fotos: TODOS los productos guardan la lista completa y la primera foto como foto principal', async () => {
    const { status } = await enviar(doc({ fotosBoletaUrls: [U(1), U(2), U(3)] }));
    assert.equal(status, 201); assert.equal(gastosDB.length, 2);
    assert.ok(gastosDB.every((g) => g.fotoBoletaUrl === U(1) && JSON.stringify(g.fotosBoletaUrls) === JSON.stringify([U(1), U(2), U(3)])));
  });
  await t('el historial guarda todas las fotos en la copia de cada producto (para no perderlas si se elimina)', async () => {
    await enviar(doc({ fotosBoletaUrls: [U(1), U(2)] })); assert.equal(eventosDB.length, 2); assert.ok(eventosDB.every((e) => JSON.stringify(e.gasto.fotosBoletaUrls) === JSON.stringify([U(1), U(2)]) && e.gasto.fotoBoletaUrl === U(1)));
  });
  await t('4 fotos: se rechaza, no se crea nada y no se gasta un número correlativo', async () => {
    const { status, cuerpo } = await enviar(doc({ fotosBoletaUrls: [U(1), U(2), U(3), U(4)] }));
    assert.equal(status, 400); assert.equal(cuerpo.error, 'Una boleta puede tener hasta 3 fotos'); assert.equal(gastosDB.length, 0); assert.equal(fakes.estado.valor, 0);
  });
  await t('una dirección peligrosa (javascript:) se rechaza y no se guarda nada', async () => {
    const { status } = await enviar(doc({ fotosBoletaUrls: [U(1), 'javascript:alert(1)'] })); assert.equal(status, 400); assert.equal(gastosDB.length, 0);
  });
  await t('las apps antiguas (una sola foto en "fotoBoletaUrl") siguen funcionando: queda como lista de una foto', async () => {
    const { status } = await enviar(doc({ fotoBoletaUrl: U(7) })); assert.equal(status, 201);
    assert.ok(gastosDB.every((g) => g.fotoBoletaUrl === U(7) && JSON.stringify(g.fotosBoletaUrls) === JSON.stringify([U(7)])));
  });
  await t('el envío antiguo de UN producto (POST /api/gastos) también deja la lista', async () => {
    const { status } = await enviar({ claveUnica: 'viejo-1', local: String(LOCAL_A), productoCatalogoId: String(P_ARROZ), cantidad: 1, unidadMedida: 'UN', monto: 100, medioPago: 'EFECTIVO', fecha: '2026-10-29', fotoBoletaUrl: U(5), motivo: 'Motivo' }, '');
    assert.equal(status, 201); assert.deepEqual(gastosDB[0].fotosBoletaUrls, [U(5)]);
  });
  await t('reenviar el mismo documento no duplica ni cambia las fotos ya guardadas', async () => {
    await enviar(doc({ fotosBoletaUrls: [U(1), U(2)] })); const otra = await enviar(doc({ fotosBoletaUrls: [U(1), U(2)] }));
    assert.equal(otra.status, 200); assert.equal(gastosDB.length, 2);
  });

  console.log('Alertas del dashboard');
  await t('un monto atípico trae todas las fotos de su boleta (y las de un gasto antiguo, como lista de una)', async () => {
    const periodo = rangosPeriodo({ mes: '2026-10' }, '2026-10-29');
    const locales = [{ _id: 'A', nombre: 'KAMI · Providencia', marca: 'KAMI_SUSHI', activo: true }];
    const g = (id, fotos, extra = {}) => ({ _id: id, local: 'A', fecha: new Date('2026-10-20'), monto: 100000, medioPago: 'EFECTIVO', categoria: 'c', cuentaContable: 'x', productoNombre: 'Aceites', productoCatalogoId: 'i1', cantidad: 1, unidadMedida: 'UN', motivo: 'Motivo largo de prueba', ...fotos, ...extra });
    const r = calcularControl({ gastos: [g('n', { fotoBoletaUrl: U(1), fotosBoletaUrls: [U(1), U(2), U(3)] }), g('v', { fotoBoletaUrl: U(9) }, { fecha: new Date('2026-10-21') })], locales, periodo, hoyISO: '2026-10-29', promediosItem: { i1: { promedio: 10000, n: 9 } } });
    const porId = Object.fromEntries(r.atipicos.map((a) => [a.gastoId, a])); assert.deepEqual(porId.n.fotosBoletaUrls, [U(1), U(2), U(3)]); assert.deepEqual(porId.v.fotosBoletaUrls, [U(9)]); assert.equal(porId.v.fotoBoletaUrl, U(9));
  });

  servidor.close(); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true });
  console.log(`\n${pruebas} pruebas de fotos por boleta OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

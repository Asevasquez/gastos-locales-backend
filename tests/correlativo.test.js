const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');
const { crearFakesCorrelativo } = require('./_fakes');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const uploadsExistia = fs.existsSync(UPLOADS);
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, ANA, BETO, P_ARROZ, P_ACEITE, P_GAS] = ['a', '1', '2', 'c', 'd', 'e'].map(OID);
const USUARIOS = { ana: { _id: ANA, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_A] }, beto: { _id: BETO, rol: 'ADMINISTRADOR', nombre: 'Beto Admin', localesAsignados: [LOCAL_A] } };
const CATALOGO = [
  { _id: P_ARROZ, item: 'Arroz', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: P_ACEITE, item: 'Aceites', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: P_GAS, item: 'Gas', ratio: 'gastos_de_administración_y_ventas', cuentaContable: 'gas', activo: true }
];

// ---------- simulación de Gasto / Historial (lo justo para las rutas y la numeración de lo existente) ----------
let gastosDB; let eventosDB; let fakes;
const esNulo = (v) => v === null || v === undefined;
const coincide = (g, f) => Object.entries(f).every(([k, v]) => {
  if (k === '_id' && v && v.$in) return v.$in.map(String).includes(String(g._id));
  if (k === 'claveUnica' && v && v.$in) return v.$in.includes(g.claveUnica);
  if (k === 'numeroDocumento') { if (v === null) return esNulo(g.numeroDocumento); if (v && v.$ne === null) return !esNulo(g.numeroDocumento); }
  if (v && v.$ne !== undefined) return g[k] !== v.$ne;
  return String(g[k]) === String(v);
});
function cadena(resolver) {
  let orden = null;
  const c = { select() { return c; }, lean() { return c; }, populate() { return c; }, sort(s) { orden = s; return c; },
    then: (ok, err) => Promise.resolve(resolver(orden)).then(ok, err) };
  return c;
}
const GastoFake = {
  find: (f) => cadena(() => gastosDB.filter((g) => coincide(g, f))),
  findOne: (f) => cadena((orden) => { let r = gastosDB.filter((g) => coincide(g, f)); if (orden && orden.numeroDocumento === -1) r = [...r].sort((a, b) => b.numeroDocumento - a.numeroDocumento); return r[0] || null; }),
  create: async (datos) => {
    if (datos.claveUnica && gastosDB.some((g) => String(g.usuario) === String(datos.usuario) && g.claveUnica === datos.claveUnica)) { const e = new Error('E11000'); e.code = 11000; throw e; }
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...datos }; gastosDB.push(doc); return doc;
  },
  updateMany: async (f, update) => { gastosDB.filter((g) => coincide(g, f)).forEach((g) => Object.assign(g, update.$set)); },
  bulkWrite: async (ops) => { for (const op of ops) gastosDB.filter((g) => coincide(g, op.updateMany.filter)).forEach((g) => Object.assign(g, op.updateMany.update.$set)); }
};
const HistorialFake = {
  create: async (ev) => { eventosDB.push(ev); return ev; },
  bulkWrite: async (ops) => { for (const op of ops) eventosDB.filter((e) => op.updateMany.filter.gastoId.$in.map(String).includes(String(e.gastoId))).forEach((e) => { e.gasto = { ...e.gasto, numeroDocumento: op.updateMany.update.$set['gasto.numeroDocumento'] }; }); }
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
fakes = crearFakesCorrelativo();
inyectar('models/Gasto.js', GastoFake);
inyectar('models/HistorialGasto.js', HistorialFake);
inyectar('models/Contador.js', { findOneAndUpdate: (...a) => fakes.Contador.findOneAndUpdate(...a), updateOne: (...a) => fakes.Contador.updateOne(...a) });
inyectar('models/DocumentoGasto.js', { findOne: (...a) => fakes.DocumentoGasto.findOne(...a), findOneAndUpdate: (...a) => fakes.DocumentoGasto.findOneAndUpdate(...a) });
inyectar('models/Local.js', { findById: () => ({ select() { return this; }, lean: () => Promise.resolve({ nombre: 'KAMI · Providencia' }) }) });
inyectar('models/ProductoCatalogo.js', { find: async (f) => CATALOGO.filter((p) => f._id.$in.map(String).includes(String(p._id))), findById: async (id) => CATALOGO.find((p) => String(p._id) === String(id)) || null });
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });

const { numerarGastosExistentes } = require(path.join(SRC, 'utils/correlativo.js'));
const app = express();
app.use(express.json());
app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));

let pruebas = 0;
const t = async (nombre, fn) => { gastosDB = []; eventosDB = []; fakes.estado.valor = 0; fakes.estado.documentos.length = 0; fakes.estado.antesDeUpsert = null; await fn(); pruebas += 1; console.log('  ✓', nombre); };
const doc = (extra = {}) => ({ claveDocumento: 'doc-1', local: String(LOCAL_A), folio: '123456', fecha: '2026-10-22', medioPago: 'EFECTIVO', fotoBoletaUrl: 'http://x/f.jpg',
  items: [{ productoCatalogoId: String(P_ARROZ), cantidad: 5, unidadMedida: 'KG', monto: 12500, motivo: 'a' }, { productoCatalogoId: String(P_ACEITE), cantidad: 2, unidadMedida: 'LT', monto: 8000, motivo: 'b' }, { productoCatalogoId: String(P_GAS), cantidad: 1, unidadMedida: 'UN', monto: 25000, motivo: 'c' }], ...extra });
const sueltoLegacy = (clave) => ({ claveUnica: clave, local: String(LOCAL_A), productoCatalogoId: String(P_ARROZ), cantidad: 1, unidadMedida: 'UN', monto: 100, medioPago: 'EFECTIVO', fecha: '2026-10-22', fotoBoletaUrl: 'http://x/f.jpg', motivo: 'Motivo' });
const numerosDe = (documentoId) => [...new Set(gastosDB.filter((g) => g.documentoId === documentoId).map((g) => g.numeroDocumento))];

(async () => {
  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/gastos`;
  const enviar = async (cuerpo, usuario = 'ana', ruta = '/documento') => { const r = await fetch(base + ruta, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': usuario }, body: JSON.stringify(cuerpo) }); return { status: r.status, cuerpo: await r.json() }; };

  console.log('Un número por boleta, compartido por sus productos');
  await t('una boleta con 3 productos: los 3 comparten el mismo número, que además llega en la respuesta', async () => {
    const { status, cuerpo } = await enviar(doc());
    assert.equal(status, 201); assert.deepEqual(numerosDe('doc-1'), [1]); assert.equal(cuerpo.numeroDocumento, 1); assert.equal(gastosDB.length, 3);
  });
  await t('las boletas siguientes reciben 2, 3… (una sola secuencia, siempre creciente, aunque sean de distinta persona)', async () => {
    await enviar(doc({ claveDocumento: 'a', folio: '1' })); await enviar(doc({ claveDocumento: 'b', folio: '2' }), 'beto'); await enviar(doc({ claveDocumento: 'c', folio: '3' }));
    assert.deepEqual([numerosDe('a'), numerosDe('b'), numerosDe('c')], [[1], [2], [3]]);
  });
  await t('un gasto de un solo producto (apps antiguas) también es un documento y recibe su propio número', async () => {
    await enviar(doc({ claveDocumento: 'a' })); const r = await enviar(sueltoLegacy('viejo-1'), 'ana', '');
    assert.equal(r.status, 201); assert.equal(r.cuerpo.numeroDocumento, 2); assert.equal(gastosDB.find((g) => g.claveUnica === 'viejo-1').numeroDocumento, 2);
  });
  await t('el historial guarda el número en la copia del gasto (sirve para identificar también los eliminados)', async () => {
    await enviar(doc()); assert.equal(eventosDB.length, 3); assert.ok(eventosDB.every((e) => e.accion === 'CREADO' && e.gasto.numeroDocumento === 1));
  });

  console.log('Reintentos y envíos simultáneos');
  await t('reenviar el MISMO documento devuelve el mismo número y NO consume otro', async () => {
    const a = await enviar(doc()); const b = await enviar(doc());
    assert.equal(a.cuerpo.numeroDocumento, 1); assert.equal(b.cuerpo.numeroDocumento, 1); assert.equal(b.status, 200);
    const siguiente = await enviar(doc({ claveDocumento: 'otro', folio: '999' })); assert.equal(siguiente.cuerpo.numeroDocumento, 2, 'el reintento no dejó un salto');
  });
  await t('si el servidor cayó a la mitad (2 de 3 productos), el producto que falta recibe el MISMO número', async () => {
    await enviar(doc({ items: doc().items.slice(0, 2) })); const r = await enviar(doc());
    assert.equal(gastosDB.length, 3); assert.deepEqual(numerosDe('doc-1'), [1]); assert.equal(r.cuerpo.numeroDocumento, 1);
  });
  await t('DOS ENVÍOS SIMULTÁNEOS del mismo documento: todos los productos terminan con UN solo número', async () => {
    const [a, b] = await Promise.all([enviar(doc()), enviar(doc())]);
    assert.equal(gastosDB.length, 3); assert.equal(numerosDe('doc-1').length, 1, `números encontrados: ${numerosDe('doc-1')}`);
    assert.equal(a.cuerpo.numeroDocumento, b.cuerpo.numeroDocumento); assert.equal(fakes.estado.documentos.length, 1, 'un solo registro del documento');
  });
  await t('carrera forzada: otro envío gana el número justo mientras éste lo pide → ambos usan el del ganador', async () => {
    fakes.estado.antesDeUpsert = async () => { fakes.estado.documentos.push({ usuario: ANA, claveDocumento: 'doc-1', numero: 77 }); };
    const r = await enviar(doc()); assert.equal(r.cuerpo.numeroDocumento, 77); assert.deepEqual(numerosDe('doc-1'), [77]);
  });
  await t('productos guardados ANTES del correlativo: al reintentar, todos quedan con el mismo número', async () => {
    gastosDB.push({ _id: new mongoose.Types.ObjectId(), usuario: ANA, documentoId: 'doc-1', claveUnica: 'doc-1:0', numeroDocumento: null, createdAt: new Date() });
    const r = await enviar(doc()); assert.equal(gastosDB.length, 3); assert.deepEqual(numerosDe('doc-1'), [r.cuerpo.numeroDocumento]);
  });
  await t('un documento rechazado (folio mal puesto) no consume número', async () => {
    assert.equal((await enviar(doc({ folio: '' }))).status, 400); const r = await enviar(doc()); assert.equal(r.cuerpo.numeroDocumento, 1);
  });

  console.log('Numerar los gastos que ya existían');
  const antiguo = (id, usuario, documentoId, creado) => ({ _id: OID(id), usuario, documentoId, createdAt: new Date(creado), numeroDocumento: undefined });
  const sembrarAntiguos = () => {
    gastosDB.push(
      antiguo('1', ANA, undefined, '2026-10-01T10:00:00Z'),               // suelto
      antiguo('2', ANA, 'D1', '2026-10-03T10:00:00Z'), antiguo('3', ANA, 'D1', '2026-10-03T10:01:00Z'),  // boleta de 2 productos
      antiguo('4', ANA, undefined, '2026-10-02T10:00:00Z'),               // suelto
      antiguo('5', BETO, 'D2', '2026-09-30T10:00:00Z'), antiguo('6', BETO, 'D2', '2026-10-05T10:00:00Z') // boleta de 2 (la más antigua)
    );
    eventosDB.push(...gastosDB.map((g) => ({ accion: 'CREADO', gastoId: g._id, gasto: { productoNombre: 'x' } })));
  };
  const numeroDe = (id) => gastosDB.find((g) => String(g._id) === String(OID(id))).numeroDocumento;

  await t('del más antiguo al más nuevo; los productos de una misma boleta comparten número y cada gasto suelto tiene el suyo', async () => {
    sembrarAntiguos();
    const r = await numerarGastosExistentes();
    assert.deepEqual(r, { numerados: 6, documentos: 4 });
    assert.deepEqual([numeroDe('5'), numeroDe('6')], [1, 1], 'la boleta más antigua (30 sep) es el 1');
    assert.equal(numeroDe('1'), 2); assert.equal(numeroDe('4'), 3); assert.deepEqual([numeroDe('2'), numeroDe('3')], [4, 4]);
  });
  await t('la misma clave de documento en dos personas distintas son documentos distintos', async () => {
    gastosDB.push(antiguo('1', ANA, 'IGUAL', '2026-10-01T10:00:00Z'), antiguo('2', BETO, 'IGUAL', '2026-10-02T10:00:00Z'));
    const r = await numerarGastosExistentes(); assert.equal(r.documentos, 2); assert.notEqual(numeroDe('1'), numeroDe('2'));
  });
  await t('el historial (también de gastos ya eliminados) recibe el número en su copia', async () => {
    sembrarAntiguos(); await numerarGastosExistentes();
    const evento = eventosDB.find((e) => String(e.gastoId) === String(OID('2'))); assert.equal(evento.gasto.numeroDocumento, 4); assert.equal(evento.gasto.productoNombre, 'x', 'lo demás de la copia no se pierde');
  });
  await t('correrlo otra vez no cambia nada, y los documentos nuevos continúan la secuencia', async () => {
    sembrarAntiguos(); await numerarGastosExistentes();
    assert.deepEqual(await numerarGastosExistentes(), { numerados: 0, documentos: 0 });
    const nuevo = await enviar(doc({ claveDocumento: 'nuevo', folio: '5' })); assert.equal(nuevo.cuerpo.numeroDocumento, 5);
    assert.deepEqual([numeroDe('1'), numeroDe('4')], [2, 3], 'los números ya asignados no se mueven');
  });
  await t('si ya había números asignados y el contador se perdió, continúa DESPUÉS del mayor (nunca repite)', async () => {
    gastosDB.push({ _id: OID('9'), usuario: ANA, numeroDocumento: 7, createdAt: new Date('2026-09-01') }, antiguo('1', ANA, undefined, '2026-10-01T10:00:00Z'));
    fakes.estado.valor = 0; // contador vacío
    await numerarGastosExistentes(); assert.equal(numeroDe('1'), 8); assert.equal(numeroDe('9'), 7);
  });
  await t('sin nada pendiente no hace nada', async () => { assert.deepEqual(await numerarGastosExistentes(), { numerados: 0, documentos: 0 }); assert.equal(fakes.estado.valor, 0); });

  servidor.close();
  if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true });
  console.log(`\n${pruebas} pruebas de correlativo OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

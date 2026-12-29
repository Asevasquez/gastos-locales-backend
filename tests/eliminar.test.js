const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const uploadsExistia = fs.existsSync(UPLOADS); // el módulo de rutas crea esta carpeta al cargarse; si no existía, se limpia al final

const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, LOCAL_B, ADMIN1, ADMIN2, MASTER, ANALISTA, ITEM] = ['a', 'b', '1', '2', '9', '8', 'f'].map(OID);
const USUARIOS = {
  master: { _id: MASTER, rol: 'MASTER', nombre: 'Sebastián', localesAsignados: [] },
  ana: { _id: ADMIN1, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_A] },
  beto: { _id: ADMIN2, rol: 'ADMINISTRADOR', nombre: 'Beto Admin', localesAsignados: [LOCAL_A] },
  carla: { _id: ANALISTA, rol: 'ANALISTA', nombre: 'Carla Analista', localesAsignados: [LOCAL_A] },
  'ana-sin-local': { _id: ADMIN1, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_B] }
};
const LOCALES = { [LOCAL_A]: 'KAMI · Providencia', [LOCAL_B]: 'Latin Pizza · Ñuñoa' };

// ---------- modelos simulados ----------
let gastosDB; let eventosDB; let orden; let fallaHistorial;
const gastoSembrado = (o) => ({ productoNombre: 'Arroz', productoCatalogoId: ITEM, categoria: 'gasto_de_producción', cuentaContable: 'compras',
  cantidad: 5, unidadMedida: 'KG', monto: 12500, medioPago: 'EFECTIVO', fecha: new Date('2026-10-14'), mes: '2026-10', motivo: 'Se acabó el arroz', createdAt: new Date(), ...o });
function reiniciar() {
  orden = []; fallaHistorial = false; eventosDB = [];
  gastosDB = new Map([
    ['g1', gastoSembrado({ _id: OID('c'), local: LOCAL_A, usuario: ADMIN1, fotoBoletaUrl: 'http://x/uploads/boletas/test-foto-historial.jpg' })],
    ['g2', gastoSembrado({ _id: OID('d'), local: LOCAL_A, usuario: ADMIN2, fotoBoletaUrl: 'http://x/f2.jpg' })],
    ['g3', gastoSembrado({ _id: OID('e'), local: LOCAL_A, usuario: ADMIN1, fotoBoletaUrl: 'http://x/f3.jpg', createdAt: new Date('2020-01-15T12:00:00Z'), fecha: new Date('2020-01-15'), mes: '2020-01' })]
  ].map(([k, v]) => [String(v._id), v]));
}
const poblar = (doc) => doc && ({ ...doc, local: { _id: doc.local, nombre: LOCALES[doc.local] },
  usuario: Object.values(USUARIOS).filter((u) => String(u._id) === String(doc.usuario)).map((u) => ({ _id: u._id, nombre: u.nombre, rol: u.rol }))[0] });
const GastoFake = {
  create: async (datos) => { const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...datos }; gastosDB.set(String(doc._id), doc); return doc; },
  findById: (id) => { const c = { populate() { return c; }, then: (ok, err) => Promise.resolve(poblar(gastosDB.get(String(id)) || null)).then(ok, err) }; return c; },
  deleteOne: async ({ _id }) => { orden.push('gasto-borrado'); gastosDB.delete(String(_id)); },
  // la ruta de subir consulta si ya existe uno igual (anti-duplicados); aquí nunca hay uno previo
  findOne: async () => null
};
const ids = (f) => (f.$in ? f.$in.map(String) : [String(f)]);
const HistorialFake = {
  create: async (ev) => { if (fallaHistorial) throw new Error('falla simulada del historial'); orden.push('historial-escrito'); eventosDB.push(ev); return ev; },
  find: (f) => {
    let r = eventosDB.filter((e) => (!f.accion || f.accion.$in.includes(e.accion)) && (!f.local || ids(f.local).includes(String(e.local))) &&
      (!f.fechaEvento || ((!f.fechaEvento.$gte || e.fechaEvento >= f.fechaEvento.$gte) && (!f.fechaEvento.$lte || e.fechaEvento <= f.fechaEvento.$lte))) &&
      (!f['gasto.medioPago'] || f['gasto.medioPago'].$in.includes(e.gasto.medioPago)));
    r = [...r];
    const c = { sort(s) { const dir = s.fechaEvento; r.sort((a, b) => (a.fechaEvento - b.fechaEvento) * dir); return c; }, limit(n) { r = r.slice(0, n); return c; }, lean() { return Promise.resolve(r); } };
    return c;
  }
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
inyectar('models/Gasto.js', GastoFake);
const fakesCorrelativo = require('./_fakes').crearFakesCorrelativo();
inyectar('models/Contador.js', fakesCorrelativo.Contador);
inyectar('models/DocumentoGasto.js', fakesCorrelativo.DocumentoGasto);
inyectar('models/HistorialGasto.js', HistorialFake);
inyectar('models/Local.js', { findById: (id) => ({ select() { return this; }, lean: () => Promise.resolve(LOCALES[id] ? { nombre: LOCALES[id] } : null) }) });
inyectar('models/ProductoCatalogo.js', { findById: async () => ({ _id: ITEM, item: 'Arroz', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true }) });
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });

const app = express();
app.use(express.json());
app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));
app.use('/api/historial-gastos', require(path.join(SRC, 'routes/historialGastos.js')));

let pruebas = 0;
const t = async (nombre, fn) => { reiniciar(); await fn(); pruebas += 1; console.log('  ✓', nombre); };

(async () => {
  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const pedir = async (metodo, ruta, usuario, cuerpo) => {
    const r = await fetch(base + ruta, { method: metodo, headers: { 'content-type': 'application/json', 'x-user': usuario }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
    return { status: r.status, cuerpo: await r.json() };
  };
  const eliminar = (id, usuario, motivo) => pedir('DELETE', `/gastos/${id}`, usuario, motivo === undefined ? undefined : { motivo });
  const g1 = String(OID('c')), g2 = String(OID('d')), g3 = String(OID('e'));

  console.log('Eliminar gastos');
  await t('MASTER elimina un gasto: queda en el historial con copia completa, quién lo hizo y el motivo', async () => {
    const { status, cuerpo } = await eliminar(g1, 'master', 'Gasto duplicado');
    assert.equal(status, 200); assert.equal(cuerpo.ok, true);
    assert.equal(gastosDB.has(g1), false);
    assert.equal(eventosDB.length, 1);
    const e = eventosDB[0];
    assert.equal(e.accion, 'ELIMINADO'); assert.equal(e.motivoEliminacion, 'Gasto duplicado'); assert.equal(e.localNombre, 'KAMI · Providencia');
    assert.deepEqual([e.realizadoPor.nombre, e.realizadoPor.rol], ['Sebastián', 'MASTER']);
    assert.deepEqual([e.gasto.productoNombre, e.gasto.monto, e.gasto.subidoPor.nombre, e.gasto.motivo], ['Arroz', 12500, 'Ana Admin', 'Se acabó el arroz']);
  });
  await t('el historial se escribe ANTES de eliminar el gasto', async () => {
    await eliminar(g1, 'master', 'Gasto duplicado');
    assert.deepEqual(orden, ['historial-escrito', 'gasto-borrado']);
  });
  await t('si el historial falla, el gasto NO se elimina (error 500)', async () => {
    fallaHistorial = true;
    const { status } = await eliminar(g1, 'master', 'Gasto duplicado');
    assert.equal(status, 500); assert.equal(gastosDB.has(g1), true); assert.equal(eventosDB.length, 0);
  });
  await t('la foto de la boleta se conserva en disco al eliminar (el historial la sigue mostrando)', async () => {
    const carpeta = path.join(UPLOADS, 'boletas');
    const foto = path.join(carpeta, 'test-foto-historial.jpg');
    fs.mkdirSync(carpeta, { recursive: true }); fs.writeFileSync(foto, 'x');
    await eliminar(g1, 'master', 'Gasto duplicado');
    assert.equal(fs.existsSync(foto), true);
    fs.unlinkSync(foto);
  });
  await t('el motivo es obligatorio (mínimo 3 caracteres): sin motivo o muy corto → 400 y no pasa nada', async () => {
    for (const motivo of [undefined, '', '   ', 'ab']) {
      const { status, cuerpo } = await eliminar(g1, 'master', motivo);
      assert.equal(status, 400); assert.match(cuerpo.error, /motivo/);
    }
    assert.equal(gastosDB.has(g1), true); assert.equal(eventosDB.length, 0);
  });
  await t('ADMINISTRADOR elimina su propio gasto subido este mes', async () => {
    const { status } = await eliminar(g1, 'ana', 'Me equivoqué de monto');
    assert.equal(status, 200); assert.equal(gastosDB.has(g1), false);
    assert.deepEqual([eventosDB[0].realizadoPor.nombre, eventosDB[0].realizadoPor.rol], ['Ana Admin', 'ADMINISTRADOR']);
  });
  await t('ADMINISTRADOR no puede eliminar el gasto de otro administrador (403)', async () => {
    const { status, cuerpo } = await eliminar(g2, 'ana', 'Quiero borrarlo');
    assert.equal(status, 403); assert.match(cuerpo.error, /que tú subiste/); assert.equal(gastosDB.has(g2), true); assert.equal(eventosDB.length, 0);
  });
  await t('ADMINISTRADOR no puede eliminar un gasto subido en un mes anterior (403)', async () => {
    const { status, cuerpo } = await eliminar(g3, 'ana', 'Quiero borrarlo');
    assert.equal(status, 403); assert.match(cuerpo.error, /durante el mes/); assert.equal(gastosDB.has(g3), true);
  });
  await t('MASTER sí puede eliminar un gasto antiguo', async () => {
    assert.equal((await eliminar(g3, 'master', 'Corrección contable')).status, 200);
  });
  await t('ADMINISTRADOR que ya no tiene asignado el local no puede eliminar (403)', async () => {
    assert.equal((await eliminar(g1, 'ana-sin-local', 'Quiero borrarlo')).status, 403);
  });
  await t('ANALISTA no puede eliminar (403)', async () => {
    assert.equal((await eliminar(g1, 'carla', 'Quiero borrarlo')).status, 403); assert.equal(gastosDB.has(g1), true);
  });
  await t('gasto inexistente o id mal formado → 404', async () => {
    assert.equal((await eliminar(String(OID('7')), 'master', 'Motivo válido')).status, 404);
    assert.equal((await eliminar('no-es-un-id', 'master', 'Motivo válido')).status, 404);
  });

  console.log('Subir gastos');
  const nuevoGasto = { local: String(LOCAL_A), productoCatalogoId: String(ITEM), cantidad: 5, unidadMedida: 'KG', monto: 12500, medioPago: 'EFECTIVO', fecha: '2026-10-14', fotoBoletaUrl: 'http://x/f.jpg', motivo: 'Se acabó el arroz' };
  await t('al subir un gasto queda registrado en el historial (quién, cuándo, qué)', async () => {
    const { status, cuerpo } = await pedir('POST', '/gastos', 'ana', nuevoGasto);
    assert.equal(status, 201);
    assert.equal(eventosDB.length, 1);
    const e = eventosDB[0];
    assert.equal(e.accion, 'CREADO'); assert.equal(String(e.gastoId), String(cuerpo._id)); assert.equal(e.localNombre, 'KAMI · Providencia');
    assert.deepEqual([e.realizadoPor.nombre, e.realizadoPor.rol], ['Ana Admin', 'ADMINISTRADOR']);
    assert.deepEqual([e.gasto.productoNombre, e.gasto.monto, e.gasto.cantidad, e.gasto.motivo], ['Arroz', 12500, 5, 'Se acabó el arroz']);
    assert.ok(e.fechaEvento instanceof Date);
  });
  await t('si el historial falla al subir, el gasto igual se guarda (201)', async () => {
    fallaHistorial = true;
    const { status, cuerpo } = await pedir('POST', '/gastos', 'ana', nuevoGasto);
    assert.equal(status, 201); assert.equal(gastosDB.has(String(cuerpo._id)), true);
  });

  console.log('Consultar el historial');
  const ev = (accion, local, dia, medioPago = 'EFECTIVO', nombre = 'X') => ({ accion, local, localNombre: LOCALES[local], fechaEvento: new Date(`2026-10-${dia}T15:00:00Z`),
    realizadoPor: { nombre, rol: 'MASTER' }, gasto: { productoNombre: nombre, monto: 1000, medioPago } });
  const sembrarEventos = () => { eventosDB = [ev('CREADO', LOCAL_A, '01', 'EFECTIVO', 'a1'), ev('ELIMINADO', LOCAL_A, '05', 'TRANSFERENCIA', 'a2'), ev('CREADO', LOCAL_B, '10', 'EFECTIVO', 'b1'), ev('ELIMINADO', LOCAL_B, '12', 'EFECTIVO', 'b2')]; };
  const nombres = (cuerpo) => cuerpo.map((e) => e.realizadoPor.nombre);
  await t('MASTER ve todo, lo más reciente primero', async () => {
    sembrarEventos();
    const { status, cuerpo } = await pedir('GET', '/historial-gastos', 'master');
    assert.equal(status, 200); assert.deepEqual(nombres(cuerpo), ['b2', 'b1', 'a2', 'a1']);
  });
  await t('ADMINISTRADOR solo ve los eventos de sus locales; pedir otro local no devuelve nada', async () => {
    sembrarEventos();
    assert.deepEqual(nombres((await pedir('GET', '/historial-gastos', 'ana')).cuerpo), ['a2', 'a1']);
    assert.deepEqual((await pedir('GET', `/historial-gastos?local=${LOCAL_B}`, 'ana')).cuerpo, []);
  });
  await t('filtros: acción, rango de fechas y medio de pago', async () => {
    sembrarEventos();
    assert.deepEqual(nombres((await pedir('GET', '/historial-gastos?accion=ELIMINADO', 'master')).cuerpo), ['b2', 'a2']);
    assert.deepEqual(nombres((await pedir('GET', '/historial-gastos?desde=2026-10-04T00:00:00.000Z&hasta=2026-10-11T23:59:59.999Z', 'master')).cuerpo), ['b1', 'a2']);
    assert.deepEqual(nombres((await pedir('GET', '/historial-gastos?medioPago=TRANSFERENCIA', 'master')).cuerpo), ['a2']);
  });
  await t('fechas inválidas se ignoran y el límite recorta el resultado', async () => {
    sembrarEventos();
    assert.equal((await pedir('GET', '/historial-gastos?desde=basura', 'master')).cuerpo.length, 4);
    assert.equal((await pedir('GET', '/historial-gastos?limite=2', 'master')).cuerpo.length, 2);
  });

  servidor.close();
  if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true });
  console.log(`\n${pruebas} pruebas de eliminación e historial OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

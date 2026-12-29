const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');

const SRC = path.join(__dirname, '..', 'src');
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, LOCAL_B, ADMIN1, ADMIN2, MASTER, G1, G2, G3, ITEM] = ['a', 'b', '1', '2', '9', 'c', 'd', 'e', 'f'].map(OID);

// Modelos simulados (para probar el relleno inicial sin MongoDB)
const gastosDB = [];
const eventosDB = [];
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const cadena = (docs) => ({ select() { return this; }, lean() { return Promise.resolve(docs); } });
inyectar('models/Gasto.js', { find: () => cadena(gastosDB) });
inyectar('models/Local.js', { find: () => cadena([{ _id: LOCAL_A, nombre: 'KAMI · Providencia' }, { _id: LOCAL_B, nombre: 'Latin Pizza · Ñuñoa' }]) });
inyectar('models/Usuario.js', { find: () => cadena([{ _id: ADMIN1, nombre: 'Ana Admin', rol: 'ADMINISTRADOR' }, { _id: ADMIN2, nombre: 'Beto Admin', rol: 'ADMINISTRADOR' }]) });
inyectar('models/HistorialGasto.js', {
  estimatedDocumentCount: async () => eventosDB.length,
  find: () => cadena(eventosDB.filter((e) => e.accion === 'CREADO')),
  insertMany: async (arr) => { eventosDB.push(...arr); }
});

const { construirEvento, evaluarEliminacion } = require(path.join(SRC, 'utils/historialGastos.js'));
const rellenarHistorial = require(path.join(SRC, 'utils/rellenarHistorial.js'));

let pruebas = 0;
const t = async (nombre, fn) => { await fn(); pruebas += 1; console.log('  ✓', nombre); };

const ahora = new Date();
const gastoBase = (o = {}) => ({
  _id: G1, local: { _id: LOCAL_A, nombre: 'KAMI · Providencia' }, usuario: { _id: ADMIN1, nombre: 'Ana Admin', rol: 'ADMINISTRADOR' },
  productoNombre: 'Arroz', productoCatalogoId: ITEM, categoria: 'gasto_de_producción', cuentaContable: 'compras',
  cantidad: 5, unidadMedida: 'KG', monto: 12500, medioPago: 'EFECTIVO', fecha: new Date('2026-10-14'), mes: '2026-10',
  motivo: 'Se acabó el arroz', fotoBoletaUrl: 'https://x/uploads/boletas/1.jpg', createdAt: ahora, ...o
});
const usuario = (rol, id, locales) => ({ _id: id, rol, nombre: rol, localesAsignados: locales });

(async () => {
  console.log('Permisos para eliminar');
  await t('MASTER puede eliminar cualquier gasto, aunque sea antiguo', () => {
    assert.equal(evaluarEliminacion(usuario('MASTER', MASTER, []), gastoBase({ createdAt: new Date('2020-01-15T12:00:00Z') })).permitido, true);
  });
  await t('ADMINISTRADOR puede eliminar su propio gasto subido este mes', () => {
    assert.equal(evaluarEliminacion(usuario('ADMINISTRADOR', ADMIN1, [LOCAL_A]), gastoBase()).permitido, true);
  });
  await t('ADMINISTRADOR no puede eliminar el gasto de otro administrador', () => {
    const r = evaluarEliminacion(usuario('ADMINISTRADOR', ADMIN2, [LOCAL_A]), gastoBase());
    assert.equal(r.permitido, false); assert.match(r.error, /que tú subiste/);
  });
  await t('ADMINISTRADOR no puede eliminar un gasto subido en un mes anterior', () => {
    const r = evaluarEliminacion(usuario('ADMINISTRADOR', ADMIN1, [LOCAL_A]), gastoBase({ createdAt: new Date('2020-01-15T12:00:00Z') }));
    assert.equal(r.permitido, false); assert.match(r.error, /durante el mes en que se subieron/);
  });
  await t('"el mes en que se subió" se mide en hora de Chile, no en UTC', () => {
    // Chile está en UTC-3 en esas fechas: 02:00 UTC del 1 de nov = 23:00 del 31 de oct (sigue siendo octubre)
    const subido = new Date('2026-11-01T02:00:00Z');
    const admin = usuario('ADMINISTRADOR', ADMIN1, [LOCAL_A]);
    // 02:30 UTC = 23:30 del 31 de oct en Chile -> aún es el mes en que se subió, aunque en UTC ya sea noviembre
    assert.equal(evaluarEliminacion(admin, gastoBase({ createdAt: subido }), new Date('2026-11-01T02:30:00Z')).permitido, true);
    // 03:30 UTC = 00:30 del 1 de nov en Chile -> ya cambió el mes
    assert.equal(evaluarEliminacion(admin, gastoBase({ createdAt: subido }), new Date('2026-11-01T03:30:00Z')).permitido, false);
  });
  await t('ADMINISTRADOR sin acceso actual al local del gasto no puede eliminarlo', () => {
    const r = evaluarEliminacion(usuario('ADMINISTRADOR', ADMIN1, [LOCAL_B]), gastoBase());
    assert.equal(r.permitido, false); assert.match(r.error, /acceso al local/);
  });
  await t('ANALISTA no puede eliminar', () => {
    assert.equal(evaluarEliminacion(usuario('ANALISTA', ADMIN1, [LOCAL_A]), gastoBase()).permitido, false);
  });
  await t('funciona con gastos sin "popular" (ids sueltos) y con ids como texto', () => {
    const g = gastoBase({ local: LOCAL_A, usuario: ADMIN1 });
    assert.equal(evaluarEliminacion({ ...usuario('ADMINISTRADOR', ADMIN1, [String(LOCAL_A)]), _id: String(ADMIN1) }, g).permitido, true);
  });

  console.log('Armado del evento del historial');
  await t('ELIMINADO guarda copia completa del gasto, quién lo subió, quién lo eliminó y el motivo', () => {
    const quien = { _id: MASTER, nombre: 'Sebastián', rol: 'MASTER' };
    const e = construirEvento({ accion: 'ELIMINADO', gasto: gastoBase(), subidoPor: gastoBase().usuario, realizadoPor: quien, motivoEliminacion: 'Duplicado' });
    assert.equal(e.accion, 'ELIMINADO'); assert.equal(String(e.gastoId), String(G1)); assert.equal(String(e.local), String(LOCAL_A));
    assert.equal(e.localNombre, 'KAMI · Providencia'); assert.equal(e.motivoEliminacion, 'Duplicado');
    assert.deepEqual([e.realizadoPor.nombre, e.realizadoPor.rol], ['Sebastián', 'MASTER']);
    assert.deepEqual([e.gasto.productoNombre, e.gasto.monto, e.gasto.cantidad, e.gasto.unidadMedida, e.gasto.medioPago, e.gasto.motivo],
      ['Arroz', 12500, 5, 'KG', 'EFECTIVO', 'Se acabó el arroz']);
    assert.equal(e.gasto.fotoBoletaUrl, 'https://x/uploads/boletas/1.jpg');
    assert.equal(e.gasto.subidoPor.nombre, 'Ana Admin'); assert.equal(e.gasto.subidoEn, ahora);
  });
  await t('CREADO no lleva motivo de eliminación', () => {
    const e = construirEvento({ accion: 'CREADO', gasto: gastoBase(), subidoPor: gastoBase().usuario, realizadoPor: gastoBase().usuario, motivoEliminacion: 'ignorado' });
    assert.equal(e.motivoEliminacion, null);
  });

  console.log('Relleno inicial del historial');
  gastosDB.push(
    { _id: G1, local: LOCAL_A, usuario: ADMIN1, productoNombre: 'Arroz', monto: 1000, fecha: new Date('2026-09-10'), createdAt: new Date('2026-09-10T15:00:00Z'), fotoBoletaUrl: 'u1' },
    { _id: G2, local: LOCAL_B, usuario: ADMIN2, productoNombre: 'Aceites', monto: 2000, fecha: new Date('2026-10-02'), createdAt: new Date('2026-10-02T15:00:00Z'), fotoBoletaUrl: 'u2' }
  );
  await t('con el historial vacío crea el evento "CREADO" de cada gasto, con la fecha en que se subió', async () => {
    const r = await rellenarHistorial({ soloSiVacio: true });
    assert.deepEqual(r, { omitido: false, creados: 2 });
    const e1 = eventosDB.find((e) => String(e.gastoId) === String(G1));
    assert.equal(e1.accion, 'CREADO'); assert.equal(e1.localNombre, 'KAMI · Providencia');
    assert.equal(e1.realizadoPor.nombre, 'Ana Admin'); assert.equal(e1.gasto.subidoPor.nombre, 'Ana Admin');
    assert.equal(e1.fechaEvento.toISOString(), '2026-09-10T15:00:00.000Z');
  });
  await t('si ya hay historial, al iniciar el servidor no hace nada', async () => {
    const r = await rellenarHistorial({ soloSiVacio: true });
    assert.deepEqual(r, { omitido: true, creados: 0 });
    assert.equal(eventosDB.length, 2);
  });
  await t('el script de reparación agrega solo los que faltan y nunca duplica', async () => {
    gastosDB.push({ _id: G3, local: LOCAL_A, usuario: ADMIN1, productoNombre: 'Gas', monto: 3000, fecha: new Date('2026-10-05'), createdAt: new Date('2026-10-05T15:00:00Z'), fotoBoletaUrl: 'u3' });
    assert.deepEqual(await rellenarHistorial({ soloSiVacio: false }), { omitido: false, creados: 1 });
    assert.deepEqual(await rellenarHistorial({ soloSiVacio: false }), { omitido: false, creados: 0 });
    assert.equal(eventosDB.length, 3);
  });

  console.log(`\n${pruebas} pruebas del historial OK`);
})().catch((e) => { console.error('FALLÓ:', e); process.exit(1); });

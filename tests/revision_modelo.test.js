// Modelos REALES (sin base de datos): campos de revisión, rol GERENCIA y nuevos eventos del historial.
const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');
const M = (n) => require(path.join(__dirname, '..', 'src', 'models', `${n}.js`));
const id = () => new mongoose.Types.ObjectId();
let n = 0; const t = (nombre, fn) => { fn(); n += 1; console.log('  ✓', nombre); };
const gastoBase = () => ({ local: id(), usuario: id(), productoNombre: 'Arroz', productoCatalogoId: id(), categoria: 'c', cuentaContable: 'x', cantidad: 1, unidadMedida: 'UN', monto: 100, medioPago: 'EFECTIVO', fecha: new Date(), mes: '2026-11', fotoBoletaUrl: 'https://x/1.jpg', motivo: 'm' });

console.log('Modelos');
t('un gasto nuevo queda PENDIENTE, sin revisor ni rechazos', () => {
  const g = new (M('Gasto'))(gastoBase()); assert.equal(g.validateSync(), undefined);
  assert.deepEqual([g.estado, g.revisadoPor, g.revisadoEn, g.motivoRechazo, g.vecesRechazado, g.reenviadoEn, g.ultimaEdicion], ['PENDIENTE', null, null, null, 0, null, null]); assert.equal(g.rechazoAnterior.motivo, null);
});
t('solo existen los estados PENDIENTE, APROBADO y RECHAZADO', () => {
  for (const e of ['PENDIENTE', 'APROBADO', 'RECHAZADO']) assert.equal(new (M('Gasto'))({ ...gastoBase(), estado: e }).validateSync(), undefined, e);
  assert.ok(new (M('Gasto'))({ ...gastoBase(), estado: 'EN_REVISION' }).validateSync().errors.estado);
});
t('existe el rol GERENCIA (y no cualquier otro)', () => {
  const u = (rol) => new (M('Usuario'))({ nombre: 'X', email: 'x@y.cl', passwordHash: 'h', rol });
  for (const rol of ['MASTER', 'ADMINISTRADOR', 'ANALISTA', 'GERENCIA']) assert.equal(u(rol).validateSync(), undefined, rol);
  assert.ok(u('JEFE').validateSync().errors.rol);
});
t('el historial acepta los eventos de revisión y guarda el motivo', () => {
  const ev = (accion) => new (M('HistorialGasto'))({ accion, gastoId: id(), local: id(), motivoRevision: 'Foto ilegible', gasto: { productoNombre: 'Arroz' } });
  for (const a of ['CREADO', 'ELIMINADO', 'APROBADO', 'RECHAZADO', 'EDITADO', 'REABIERTO']) assert.equal(ev(a).validateSync(), undefined, a);
  assert.ok(ev('OTRO').validateSync().errors.accion); assert.equal(ev('RECHAZADO').motivoRevision, 'Foto ilegible');
});
t('un gasto con ítem escrito (sin producto de catálogo) es válido y guarda su clave de ítem', () => {
  const sin = gastoBase(); delete sin.productoCatalogoId; const g = new (M('Gasto'))({ ...sin, claveItem: 't:compras|cebollin' });
  assert.equal(g.validateSync(), undefined); assert.equal(g.productoCatalogoId, null); assert.equal(g.claveItem, 't:compras|cebollin');
  assert.equal(new (M('Gasto'))(gastoBase()).claveItem, null, 'los gastos antiguos no la tienen');
  const sinNombre = gastoBase(); delete sinNombre.productoNombre; assert.ok(new (M('Gasto'))(sinNombre).validateSync().errors.productoNombre, 'el nombre del ítem sigue siendo obligatorio');
});
console.log(`\n${n} pruebas de los modelos de revisión OK`);

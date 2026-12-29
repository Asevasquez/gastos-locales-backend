// Prueba el modelo REAL de Gasto (sin base de datos): la lista de fotos admite hasta 3.
const assert = require('node:assert/strict');
const path = require('path');
const Gasto = require(path.join(__dirname, '..', 'src', 'models', 'Gasto.js'));
const mongoose = require('mongoose');
const id = () => new mongoose.Types.ObjectId();
const base = () => ({ local: id(), usuario: id(), productoNombre: 'Arroz', productoCatalogoId: id(), categoria: 'c', cuentaContable: 'x', cantidad: 1, unidadMedida: 'UN', monto: 100,
  medioPago: 'EFECTIVO', fecha: new Date(), mes: '2026-10', fotoBoletaUrl: 'https://x/1.jpg', motivo: 'm' });
let n = 0; const t = (nombre, fn) => { fn(); n += 1; console.log('  ✓', nombre); };
console.log('Modelo Gasto: lista de fotos');
t('un gasto antiguo (sin lista) sigue siendo válido y la lista queda vacía', () => { const g = new Gasto(base()); assert.equal(g.validateSync(), undefined); assert.deepEqual([...g.fotosBoletaUrls], []); });
t('hasta 3 fotos es válido', () => { for (const k of [1, 2, 3]) assert.equal(new Gasto({ ...base(), fotosBoletaUrls: Array.from({ length: k }, (_, i) => `https://x/${i}.jpg`) }).validateSync(), undefined); });
t('4 fotos NO es válido (mensaje claro)', () => { const e = new Gasto({ ...base(), fotosBoletaUrls: ['a', 'b', 'c', 'd'].map((x) => `https://x/${x}.jpg`) }).validateSync(); assert.ok(e); assert.match(e.message, /hasta 3 fotos/); });
t('la foto principal sigue siendo obligatoria', () => { const b = base(); delete b.fotoBoletaUrl; assert.ok(new Gasto(b).validateSync().errors.fotoBoletaUrl); });
console.log(`\n${n} pruebas del modelo OK`);

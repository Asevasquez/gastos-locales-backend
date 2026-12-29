// Estado inicial de los gastos que ya existían al activar la revisión.
const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');
const { crearBase, inyectar } = require('./_fakeGastos');

const SRC = path.join(__dirname, '..', 'src');
const base = crearBase();
inyectar(path.join(SRC, 'models/Gasto.js'), base.Gasto);
const { asignarEstadoInicial } = require(path.join(SRC, 'utils/estadoInicial.js'));

let pruebas = 0;
const t = async (nombre, fn) => { base.estado.gastos.length = 0; delete process.env.REVISION_DESDE; await fn(); pruebas += 1; console.log('  ✓', nombre); };
// gastos "de antes": no tienen campo estado
const antiguo = (id, createdAt, extra = {}) => base.estado.gastos.push({ _id: new mongoose.Types.ObjectId(), nombre: id, ...(createdAt === undefined ? {} : { createdAt: new Date(createdAt) }), ...extra });
const estadoDe = (nombre) => base.estado.gastos.find((g) => g.nombre === nombre).estado;

(async () => {
  console.log('Gastos que ya existían');
  await t('con inicio en noviembre: lo anterior queda aprobado y lo de noviembre queda pendiente', async () => {
    antiguo('septiembre', '2026-09-15T12:00:00Z'); antiguo('octubre', '2026-10-31T20:00:00Z'); antiguo('noviembre', '2026-11-05T12:00:00Z'); antiguo('hoy', '2026-11-23T12:00:00Z');
    const r = await asignarEstadoInicial({ revisionDesde: '2026-11' });
    assert.deepEqual(r, { mes: '2026-11', aprobados: 2, pendientes: 2 }); assert.deepEqual(['septiembre', 'octubre', 'noviembre', 'hoy'].map(estadoDe), ['APROBADO', 'APROBADO', 'PENDIENTE', 'PENDIENTE']);
  });
  await t('la medianoche de Chile marca el cambio de mes (lo subido el último día en la noche sigue siendo del mes anterior)', async () => {
    antiguo('ultimaNoche', '2026-11-01T02:30:00Z'); antiguo('primeraHora', '2026-11-01T05:30:00Z');
    await asignarEstadoInicial({ revisionDesde: '2026-11' }); assert.equal(estadoDe('ultimaNoche'), 'APROBADO', '31-oct 23:30 en Chile'); assert.equal(estadoDe('primeraHora'), 'PENDIENTE', '1-nov 01:30 en Chile');
  });
  await t('lo que ya tiene estado no se toca (aprobado, pendiente o rechazado)', async () => {
    antiguo('a', '2026-08-01T12:00:00Z', { estado: 'RECHAZADO', motivoRechazo: 'x' }); antiguo('b', '2026-11-10T12:00:00Z', { estado: 'APROBADO' }); antiguo('c', '2026-11-10T12:00:00Z');
    const r = await asignarEstadoInicial({ revisionDesde: '2026-11' }); assert.deepEqual([r.aprobados, r.pendientes], [0, 1]); assert.deepEqual(['a', 'b', 'c'].map(estadoDe), ['RECHAZADO', 'APROBADO', 'PENDIENTE']);
  });
  await t('es seguro repetirlo: la segunda vez no cambia nada', async () => {
    antiguo('x', '2026-09-01T12:00:00Z'); antiguo('y', '2026-11-12T12:00:00Z'); await asignarEstadoInicial({ revisionDesde: '2026-11' });
    assert.deepEqual(await asignarEstadoInicial({ revisionDesde: '2026-11' }), { mes: '2026-11', aprobados: 0, pendientes: 0 });
  });
  await t('un gasto sin fecha de creación (muy antiguo) queda aprobado', async () => { antiguo('sinFecha', undefined); await asignarEstadoInicial({ revisionDesde: '2026-11' }); assert.equal(estadoDe('sinFecha'), 'APROBADO'); });

  console.log('Mes de inicio');
  await t('REVISION_DESDE en un mes futuro deja TODO lo existente como aprobado', async () => {
    antiguo('p', '2026-11-20T12:00:00Z'); process.env.REVISION_DESDE = '2026-12'; const r = await asignarEstadoInicial(); assert.deepEqual(r, { mes: '2026-12', aprobados: 1, pendientes: 0 }); assert.equal(estadoDe('p'), 'APROBADO');
  });
  await t('sin indicar nada, el inicio es el mes en curso (hora de Chile)', async () => {
    const { hoyEnZona } = require(path.join(SRC, 'utils/periodos.js')); const r = await asignarEstadoInicial(); assert.equal(r.mes, hoyEnZona().slice(0, 7));
  });
  await t('un mes mal escrito se rechaza con un mensaje claro, sin tocar nada', async () => {
    antiguo('q', '2026-09-01T12:00:00Z');
    for (const malo of ['2026-13', '26-11', 'noviembre', '2026-1', '2026/11']) await assert.rejects(() => asignarEstadoInicial({ revisionDesde: malo }), /formato AAAA-MM/, malo);
    assert.equal(estadoDe('q'), undefined);
  });

  console.log(`\n${pruebas} pruebas del estado inicial OK`);
})().catch((e) => { console.error('FALLÓ:', e.message ? e.message.slice(0, 700) : e); process.exit(1); });

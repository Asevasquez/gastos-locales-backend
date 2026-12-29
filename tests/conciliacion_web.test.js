// Cruce hecho en la web: cargar el presupuesto (filas de la hoja GASTOS), relacionar a mano, desasociar y «no aplica».
const assert = require('node:assert/strict');
const { iniciar } = require('./_appConciliacion');
const { hoyEnZona } = require('../src/utils/periodos');

let pruebas = 0;
let T;
const MES = hoyEnZona().slice(0, 7);
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.docs.length = 0; T.ajustes.length = 0;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};
const id = (g) => String(g._id);
const ppto = (fila, dia, monto, extra = {}) => ({ fila, fecha: `${MES}-${String(dia).padStart(2, '0')}`, item: 'MES', proveedor: `gasto ${fila}`, monto, ratio: 'gastos_de_administración_y_ventas', cuenta: 'compras', medio: 'EFECTIVO', folio: '', correlativo: '', ...extra });
const PLANTILLA = { fila: 70, fecha: '*', item: '', proveedor: 'COLACION', monto: 0, ratio: '', cuenta: '', medio: '', folio: '', correlativo: '' };
const mf = (mes, ...fs) => ({ mes, localId: String(T.L1), filas: [PLANTILLA, ...fs] });

(async () => {
  T = await iniciar();
  const { pedir } = T;
  const mesFecha = (d) => `${MES}-${String(d).padStart(2, '0')}`;
  const gasto = (o = {}) => T.gasto({ mes: MES, fecha: mesFecha(o.dia || 5), ...o });
  const cargar = (usuario, cuerpo) => pedir('POST', '/api/conciliacion/cruzar', { usuario, cuerpo });
  const post = (ruta, usuario, cuerpo) => pedir('POST', `/api/conciliacion/${ruta}`, { usuario, cuerpo });
  const detalle = async (usuario = 'carla') => (await pedir('GET', `/api/conciliacion/local/${T.L1}?mes=${MES}`, { usuario })).cuerpo;
  const base = (extra = {}) => ({ mes: MES, localId: String(T.L1), ...extra });

  console.log('Cargar el presupuesto');
  await t('hace el cruce con los gastos de la web del local y mes, y deja el resumen listo', async () => {
    const a = await gasto({ monto: 1000, estado: 'APROBADO', dia: 5 }); const b = await gasto({ monto: 500, dia: 6 }); const otroLocal = await gasto({ local: T.L2, usuario: 'cris', monto: 1000, dia: 5 });
    const r = await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 20, 9000)));
    assert.equal(r.status, 200); assert.equal(r.cuerpo.ok, true); assert.equal(r.cuerpo.filas, 3);
    assert.deepEqual([r.cuerpo.resumen.requiereN, r.cuerpo.resumen.sinBoletaN, r.cuerpo.resumen.soloWebN, r.cuerpo.resumen.aprobado], [2, 1, 1, 1000]);
    const d = await detalle(); assert.equal(d.tienePresupuesto, true);
    assert.deepEqual(d.relacionados.map((x) => [x.fila, x.estado, x.tipoCruce]), [[71, 'CALZA', 'boleta']]); assert.deepEqual(d.soloWeb.map((x) => x.gastoId), [id(b)]);
    assert.equal(T.base.estado.gastos.find((x) => x._id === otroLocal._id).conciliacion, undefined, 'un gasto de otro local no se toca');
    assert.equal(T.base.estado.gastos.find((x) => x._id === a._id).conciliacion.estado, 'CALZA');
  });
  await t('el correlativo escrito en la columna N relaciona aunque monto y fecha no coincidan', async () => {
    const a = await gasto({ monto: 4321, dia: 25, extra: { numeroDocumento: 7982 } });
    await cargar('carla', mf(MES, ppto(71, 5, 1000, { correlativo: '7982' })));
    const d = await detalle(); assert.deepEqual(d.relacionados.map((x) => [x.fila, x.tipoCruce, x.estado, x.diferencia]), [[71, 'correlativo', 'DIFERENCIA', -3321]]); assert.equal(d.relacionados[0].lineas[0].gastoId, id(a));
  });
  await t('cargar de nuevo reemplaza el presupuesto sin duplicar el documento', async () => {
    await gasto({ monto: 1000 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000))); await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 9, 300)));
    assert.equal(T.docs.length, 1); assert.equal(T.docs[0].presupuesto.length, 3);
  });
  await t('validaciones: mes mal escrito, sin filas, fila repetida; local ajeno 404; administrador 403', async () => {
    assert.equal((await cargar('carla', { ...mf('noviembre', ppto(71, 5, 1)) })).status, 400);
    assert.equal((await cargar('carla', { mes: MES, localId: String(T.L1), filas: [] })).status, 400);
    assert.equal((await cargar('carla', mf(MES, ppto(71, 5, 1), ppto(71, 6, 2)))).status, 400);
    const otroMes = MES === '2026-11' ? '2026-10' : '2026-11';
    const mala = await cargar('carla', mf(otroMes, ppto(71, 5, 1000))); assert.equal(mala.status, 400); assert.match(mala.cuerpo.error, new RegExp(`son de ${MES}, no de ${otroMes}`));
    assert.equal(T.docs.length, 0, 'con el mes equivocado no se guarda nada');
    assert.equal((await cargar('dani', mf(MES, ppto(71, 5, 1)))).status, 404);
    assert.equal((await cargar('ana', mf(MES, ppto(71, 5, 1)))).status, 403);
    assert.equal((await cargar('seba', { mes: MES, codigoExterno: '102', filas: [PLANTILLA, ppto(71, 5, 1000)] })).status, 200);
  });
  await t('un mes cerrado no se vuelve a cargar (solo un MASTER con forzar)', async () => {
    const cuerpo = { mes: '2025-01', localId: String(T.L1), filas: [PLANTILLA, { ...ppto(71, 5, 1000), fecha: '2025-01-05' }] };
    assert.equal((await cargar('carla', cuerpo)).status, 200);
    const r = await cargar('carla', cuerpo); assert.equal(r.status, 409); assert.equal(r.cuerpo.codigo, 'MES_CERRADO');
    assert.equal((await cargar('seba', { ...cuerpo, forzar: true })).status, 200);
  });

  console.log('Relacionar a mano');
  await t('relaciona una fila sin boleta con una línea de la web; el estado y el resumen se actualizan al tiro', async () => {
    const w = await gasto({ monto: 1250, estado: 'PENDIENTE', dia: 25, producto: 'Bolsas' });
    await cargar('carla', mf(MES, ppto(71, 5, 2000)));
    assert.equal((await detalle()).sinWeb.length, 1);
    const r = await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] })); assert.equal(r.status, 200);
    assert.deepEqual([r.cuerpo.resumen.sinBoletaN, r.cuerpo.resumen.soloWebN, r.cuerpo.resumen.conDiferenciaN, r.cuerpo.resumen.pendiente], [0, 0, 1, 2000]);
    const d = await detalle(); assert.deepEqual(d.relacionados.map((x) => [x.fila, x.tipoCruce, x.diferencia]), [[71, 'manual', 750]]);
    assert.equal(T.base.estado.gastos[0].conciliacion.estado, 'DIFERENCIA');
  });
  await t('la relación a mano sobrevive a una nueva carga del presupuesto', async () => {
    const w = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 2000))); await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] }));
    await cargar('carla', mf(MES, ppto(71, 5, 2000), ppto(72, 6, 40)));
    assert.deepEqual((await detalle()).relacionados.map((x) => [x.fila, x.tipoCruce]), [[71, 'manual']]);
  });
  await t('varias filas a una sola boleta se comparan juntas', async () => {
    const w = await gasto({ monto: 1000, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 600), ppto(72, 5, 400)));
    await post('relacionar', 'carla', base({ filas: [71, 72], gastoIds: [id(w)] }));
    const d = await detalle(); assert.deepEqual(d.relacionados.map((x) => [x.fila, x.estado, x.diferencia]).sort((p, q) => p[0] - q[0]), [[71, 'CALZA', 0], [72, 'CALZA', 0]]);
  });
  await t('relacionar de nuevo una línea la mueve de fila (no queda en dos filas a la vez)', async () => {
    const w = await gasto({ monto: 1000, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 3000), ppto(72, 6, 4000)));
    await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] })); await post('relacionar', 'carla', base({ filas: [72], gastoIds: [id(w)] }));
    assert.deepEqual((await detalle()).relacionados.map((x) => x.fila), [72]); assert.equal(T.ajustes.filter((a) => a.tipo === 'relacion').length, 1);
  });
  await t('errores: sin presupuesto cargado, fila o línea inexistente, línea de otro local, datos vacíos', async () => {
    const w = await gasto({ monto: 1000, dia: 25 }); const ajena = await gasto({ local: T.L2, usuario: 'cris', monto: 1000, dia: 25 });
    const sin = await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] })); assert.equal(sin.status, 409); assert.equal(sin.cuerpo.codigo, 'SIN_PRESUPUESTO');
    await cargar('carla', mf(MES, ppto(71, 5, 2000)));
    assert.equal((await post('relacionar', 'carla', base({ filas: [99], gastoIds: [id(w)] }))).status, 409);
    assert.equal((await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(ajena)] }))).status, 409);
    assert.equal((await post('relacionar', 'carla', base({ filas: [71], gastoIds: ['xyz'] }))).status, 400);
    assert.equal((await post('relacionar', 'carla', base({ filas: [], gastoIds: [id(w)] }))).status, 400);
    assert.equal(T.ajustes.length, 0);
  });
  await t('permisos: solo analista o master, y solo en sus locales; el administrador no puede', async () => {
    const w = await gasto({ monto: 1000, dia: 25 }); await cargar('carla', mf(MES, ppto(71, 5, 2000)));
    assert.equal((await post('relacionar', 'ana', base({ filas: [71], gastoIds: [id(w)] }))).status, 403);
    assert.equal((await post('relacionar', 'gero', base({ filas: [71], gastoIds: [id(w)] }))).status, 403);
    assert.equal((await post('relacionar', 'dani', base({ filas: [71], gastoIds: [id(w)] }))).status, 404);
    assert.equal((await post('relacionar', 'seba', base({ filas: [71], gastoIds: [id(w)] }))).status, 200);
  });
  await t('con el mes cerrado solo un MASTER puede relacionar', async () => {
    const f = { ...ppto(71, 5, 1000), fecha: '2025-01-05' };
    const w = await T.gasto({ mes: '2025-01', fecha: '2025-01-20', monto: 1000 });
    await cargar('carla', { mes: '2025-01', localId: String(T.L1), filas: [PLANTILLA, f] });
    const cuerpo = { mes: '2025-01', localId: String(T.L1), filas: [71], gastoIds: [id(w)] };
    const r = await post('relacionar', 'carla', cuerpo); assert.equal(r.status, 409); assert.equal(r.cuerpo.codigo, 'MES_CERRADO');
    assert.equal((await post('relacionar', 'seba', cuerpo)).status, 200);
  });

  console.log('Borrar los datos del presupuesto');
  const limpiar = (usuario, cuerpo) => post('limpiar', usuario, cuerpo);
  await t('borra el presupuesto cargado de un local y las marcas de los gastos, sin tocar los gastos de la web ni las decisiones', async () => {
    const a = await gasto({ monto: 1000, dia: 5 }); const b = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 6, 2000)));
    await post('relacionar', 'carla', base({ filas: [72], gastoIds: [id(b)] }));
    assert.equal(T.docs.length, 1); assert.ok(T.base.estado.gastos.every((x) => x.conciliacion));
    const r = await limpiar('carla', base()); assert.equal(r.status, 200); assert.deepEqual([r.cuerpo.locales, r.cuerpo.decisiones], [1, 0]);
    assert.equal(T.docs.length, 0); assert.equal(T.base.estado.gastos.length, 2, 'los gastos de la web siguen');
    assert.ok(T.base.estado.gastos.every((x) => x.conciliacion === undefined), 'sin marcas');
    const d = await detalle(); assert.deepEqual([d.sinDatos, d.tienePresupuesto, d.sinWeb.length], [true, false, 0]);
    assert.equal(T.ajustes.filter((x) => x.tipo === 'relacion').length, 1, 'la relación a mano se conserva');
    await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 6, 2000)));
    assert.deepEqual((await detalle()).relacionados.map((x) => [x.fila, x.tipoCruce]).sort(), [[71, 'boleta'], [72, 'manual']], 'al volver a cargar, la relación guardada se aplica');
    assert.equal(id(a) !== undefined, true);
  });
  await t('con incluirDecisiones también borra relaciones a mano, desasociados y «no aplica» del mes, pero no los «no aplica» de cuenta', async () => {
    const w = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 2000), ppto(72, 6, 300, { cuenta: 'colación_personal' })));
    await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] })); await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 72 }));
    await post('noaplica', 'carla', base({ tipo: 'cuenta', cuenta: 'colación_personal' }));
    const r = await limpiar('carla', base({ incluirDecisiones: true })); assert.equal(r.cuerpo.decisiones, 1 + 1);
    assert.deepEqual(T.ajustes.map((x) => x.tipo), ['noAplicaCuenta']);
  });
  await t('sin localId borra el mes de todos los locales del usuario y solo los suyos', async () => {
    await cargar('carla', mf(MES, ppto(71, 5, 1000)));
    await cargar('seba', { mes: MES, localId: String(T.L2), filas: [PLANTILLA, ppto(71, 5, 1000)] });
    assert.equal(T.docs.length, 2);
    const r = await limpiar('carla', { mes: MES }); assert.equal(r.status, 200); assert.equal(r.cuerpo.locales, 1); assert.equal(T.docs.length, 1, 'el local de otro analista sigue');
    assert.equal((await limpiar('seba', { mes: MES })).cuerpo.locales, 1); assert.equal(T.docs.length, 0);
  });
  await t('permisos y errores: administrador y gerencia 403; local ajeno 404; mes mal escrito 400; mes cerrado solo MASTER', async () => {
    await cargar('carla', mf(MES, ppto(71, 5, 1000)));
    for (const u of ['ana', 'gero']) assert.equal((await limpiar(u, base())).status, 403);
    assert.equal((await limpiar('dani', base())).status, 404); assert.equal((await limpiar('carla', { mes: 'x' })).status, 400); assert.equal(T.docs.length, 1);
    const cerrado = { mes: '2025-01', localId: String(T.L1), filas: [PLANTILLA, { ...ppto(71, 5, 1000), fecha: '2025-01-05' }] };
    await cargar('carla', cerrado);
    const r = await limpiar('carla', { mes: '2025-01', localId: String(T.L1) }); assert.equal(r.status, 409); assert.equal(r.cuerpo.codigo, 'MES_CERRADO');
    assert.equal((await limpiar('seba', { mes: '2025-01', localId: String(T.L1) })).status, 200);
  });

  await t('el detalle trae el RATIO de cada fila del presupuesto (relacionadas, sin boleta y no aplica), para la planilla de resultado', async () => {
    await gasto({ monto: 1000, dia: 5 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000, { ratio: 'GASTO DE PRODUCCION' }), ppto(72, 6, 2000, { ratio: 'GASTO DE PRODUCCION INDIRECTO' }), ppto(73, 7, 300, { cuenta: 'colación_personal' })));
    await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 73 }));
    const d = await detalle();
    assert.equal(d.relacionados[0].ratio, 'GASTO DE PRODUCCION'); assert.equal(d.sinWeb[0].ratio, 'GASTO DE PRODUCCION INDIRECTO'); assert.equal(d.noAplica[0].ratio, 'gastos_de_administración_y_ventas');
  });

  await t('con ?planilla=1 el detalle trae todas las filas del Excel cargado (también las remuneraciones), con ESTATUS, ESTE MES y MES', async () => {
    await gasto({ monto: 1000, dia: 5 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 6, 4000000, { ratio: 'remuneraciones', cuenta: 'sueldos', estatus: 'PAGADO', esteMes: 'SI', mes: 'noviembre' })));
    assert.equal((await detalle()).planilla, undefined, 'sin el parámetro no viaja');
    const p = (await pedir('GET', `/api/conciliacion/local/${T.L1}?mes=${MES}&planilla=1`, { usuario: 'carla' })).cuerpo.planilla;
    assert.deepEqual(p.map((x) => x.fila), [71, 72]);
    assert.deepEqual([p[1].ratio, p[1].estatus, p[1].esteMes, p[1].mes, p[1].cuenta], ['remuneraciones', 'PAGADO', 'SI', 'noviembre', 'sueldos']);
  });

  console.log('Alertas');
  await t('el detalle avisa montos sospechosos y repetidos, con las líneas de la web y las filas del presupuesto', async () => {
    const chico = await gasto({ monto: 50, dia: 6, producto: 'Sal' });
    const r1 = await gasto({ monto: 700, dia: 7, producto: 'Bolsas', extra: { folio: 'ABC' } }); const r2 = await gasto({ monto: 700, dia: 8, producto: 'Bolsas', extra: { folio: 'ABC' } });
    await cargar('carla', mf(MES, ppto(71, 5, 3000, { proveedor: 'ASEO' }), ppto(72, 5, 3000, { proveedor: 'aseo' })));
    const a = (await detalle()).alertas;
    assert.deepEqual(a.sospechosos.map((x) => x.gastoId), [id(chico)]);
    assert.deepEqual(a.repetidosWeb.map((l) => l.map((x) => x.gastoId).sort()), [[id(r1), id(r2)].sort()]);
    assert.deepEqual(a.repetidosPpto.map((l) => l.map((x) => x.fila)), [[71, 72]]);
  });

  console.log('Aceptar sugerencias');
  await t('relaciona varias sugerencias de una vez e informa las que no se pudieron', async () => {
    const a = await gasto({ monto: 1100, dia: 25 }); const b = await gasto({ monto: 480, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000), ppto(72, 6, 500), ppto(73, 7, 9000)));
    const sug = (await detalle()).sinWeb.find((x) => x.fila === 71).sugerencias.map((x) => x.gastoId); assert.deepEqual(sug, [id(a)]);
    const r = await post('relacionar/varios', 'carla', base({ pares: [{ fila: 71, gastoIds: [id(a)] }, { fila: 72, gastoIds: [id(b)] }, { fila: 73, gastoIds: [id(a)] }, { fila: 99, gastoIds: [id(b)] }] }));
    assert.equal(r.status, 200); assert.equal(r.cuerpo.hechos, 2); assert.deepEqual(r.cuerpo.noSePudo, [73, 99]);
    assert.deepEqual((await detalle()).relacionados.map((x) => x.fila), [71, 72]); assert.ok(T.ajustes.every((x) => x.origen === 'sugerencia'));
  });

  console.log('Quitar y desasociar');
  await t('quita una relación a mano: la fila vuelve a «sin boleta» y la línea a «solo en la web»', async () => {
    const w = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 2000))); await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] }));
    const r = await post('relacionar/quitar', 'carla', base({ fila: 71 })); assert.equal(r.status, 200); assert.equal(r.cuerpo.quitadas, 1);
    const d = await detalle(); assert.deepEqual([d.sinWeb.length, d.soloWeb.length, d.relacionados.length], [1, 1, 0]);
    assert.equal(T.base.estado.gastos[0].conciliacion.estado, 'NO_ESTA');
  });
  await t('desasociar un cruce automático: no vuelve a juntarse solo, y se puede deshacer', async () => {
    const w = await gasto({ monto: 1000, dia: 5 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000)));
    assert.equal((await detalle()).relacionados.length, 1);
    const r = await post('relacionar/quitar', 'carla', base({ fila: 71, gastoIds: [id(w)], separar: true })); assert.equal(r.cuerpo.separados, 1);
    let d = await detalle(); assert.deepEqual([d.relacionados.length, d.sinWeb.length, d.separados.length, d.separados[0].web[0].gastoId], [0, 1, 1, id(w)]);
    await cargar('carla', mf(MES, ppto(71, 5, 1000))); assert.equal((await detalle()).relacionados.length, 0, 'sigue separado tras volver a cargar');
    await post('relacionar/quitar', 'carla', base({ fila: 71, deshacerSeparar: true }));
    d = await detalle(); assert.deepEqual([d.relacionados.length, d.separados.length], [1, 0]);
  });
  await t('relacionar a mano una fila desasociada quita el «desasociar»', async () => {
    const w = await gasto({ monto: 1000, dia: 5 });
    await cargar('carla', mf(MES, ppto(71, 5, 1000))); await post('relacionar/quitar', 'carla', base({ fila: 71, gastoIds: [id(w)], separar: true }));
    await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] }));
    const d = await detalle(); assert.deepEqual([d.relacionados.length, d.separados.length], [1, 0]);
  });
  await t('si el administrador borra la boleta de la web, la relación queda como huérfana y la fila vuelve a «sin boleta»', async () => {
    const w = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 2000))); await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] }));
    T.base.estado.gastos.length = 0;
    await cargar('carla', mf(MES, ppto(71, 5, 2000)));
    const d = await detalle(); assert.deepEqual([d.sinWeb.length, d.huerfanas.length], [1, 1]); assert.match(d.huerfanas[0].motivo, /líneas de la web ya no están/);
  });

  console.log('«No aplica»');
  await t('un gasto marcado «no aplica» sale de «sin boleta»; se puede quitar la marca', async () => {
    await cargar('carla', mf(MES, ppto(71, 5, 2000), ppto(72, 6, 300)));
    const r = await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 71 })); assert.equal(r.status, 200); assert.equal(r.cuerpo.resumen.noAplicaN, 1);
    let d = await detalle(); assert.deepEqual([d.noAplica.map((x) => [x.fila, x.por]), d.sinWeb.map((x) => x.fila)], [[[71, 'gasto']], [72]]);
    await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 71, quitar: true })); d = await detalle(); assert.deepEqual([d.noAplica.length, d.sinWeb.length], [0, 2]);
  });
  await t('marcar una cuenta completa vale para todos los meses del local', async () => {
    await cargar('carla', mf(MES, ppto(71, 5, 2000, { cuenta: 'colación_personal' }), ppto(72, 6, 300, { cuenta: 'compras' })));
    await post('noaplica', 'carla', base({ tipo: 'cuenta', cuenta: 'colación_personal' }));
    let d = await detalle(); assert.deepEqual([d.noAplica.map((x) => x.fila), d.noAplicaCuentas], [[71], ['colación_personal']]);
    // otro mes del mismo local: la cuenta sigue sin necesitar boleta
    const otroMes = MES === '2026-11' ? '2026-10' : '2026-11';
    await cargar('seba', { mes: otroMes, localId: String(T.L1), forzar: true, filas: [PLANTILLA, { ...ppto(71, 5, 2000, { cuenta: 'colación_personal' }), fecha: `${otroMes}-05` }] });
    const d2 = (await pedir('GET', `/api/conciliacion/local/${T.L1}?mes=${otroMes}`, { usuario: 'seba' })).cuerpo; assert.deepEqual(d2.noAplica.map((x) => x.fila), [71]);
    await post('noaplica', 'carla', base({ tipo: 'cuenta', cuenta: 'Colación Personal', quitar: true })); d = await detalle(); assert.deepEqual([d.noAplica.length, d.noAplicaCuentas.length], [0, 0]);
  });
  await t('marcar «no aplica» suelta la relación que tenía la fila; datos inválidos dan error', async () => {
    const w = await gasto({ monto: 1250, dia: 25 });
    await cargar('carla', mf(MES, ppto(71, 5, 2000))); await post('relacionar', 'carla', base({ filas: [71], gastoIds: [id(w)] }));
    await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 71 }));
    const d = await detalle(); assert.deepEqual([d.relacionados.length, d.soloWeb.length, d.huerfanas.length], [0, 1, 0]);
    assert.equal((await post('noaplica', 'carla', base({ tipo: 'otra' }))).status, 400); assert.equal((await post('noaplica', 'carla', base({ tipo: 'cuenta', cuenta: '  ' }))).status, 400);
    assert.equal((await post('noaplica', 'carla', base({ tipo: 'gasto', fila: 999 }))).status, 409);
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas OK`);
})().catch((e) => { console.error(e); if (T) T.cerrar(); process.exit(1); });

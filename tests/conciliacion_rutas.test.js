// Rutas de la conciliación con el presupuesto, sobre una base en memoria: envío del panel, resumen, detalle, pendientes del
// administrador, chip en la pantalla de Revisión y cierre del mes.
const assert = require('node:assert/strict');
const { iniciar } = require('./_appConciliacion');
const { hoyEnZona } = require('../src/utils/periodos');

let pruebas = 0;
let T;
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.docs.length = 0;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};
const MES = hoyEnZona().slice(0, 7); // mes en curso: nunca está cerrado
const CERRADO = '2025-01';
const id = (g) => String(g._id);
const marca = (g) => T.base.estado.gastos.find((x) => x._id === g._id).conciliacion;

(async () => {
  T = await iniciar();
  const { pedir, gasto, L1, L2, L3 } = T;

  // Escenario base del local 101: fila 10 calza (aprobado), fila 11 con diferencia (pendiente), fila 12 sin boleta (con una sugerencia),
  // fila 13 «no aplica», y una línea de la web que no está en el presupuesto.
  const escenario = async () => {
    const a = await gasto({ monto: 1000, estado: 'APROBADO', producto: 'Verduras' });
    const b = await gasto({ monto: 800, estado: 'PENDIENTE', producto: 'Aseo', cuenta: 'aseo' });
    const c = await gasto({ monto: 200, estado: 'PENDIENTE', producto: 'Bolsas' });
    const filas = [
      { fila: 10, fecha: '2026-11-05', detalle: 'Verduras', cuenta: 'compras', monto: 1000, tipoCruce: 'boleta', gastoIds: [id(a)] },
      { fila: 11, fecha: '2026-11-06', detalle: 'Aseo', cuenta: 'aseo', monto: 1000, tipoCruce: 'aprox', gastoIds: [id(b)] },
      { fila: 12, fecha: '2026-11-07', detalle: 'Bolsas grandes', cuenta: 'compras', monto: 500, sugerencias: [id(c)] },
      { fila: 13, fecha: '2026-11-08', detalle: 'Colación', cuenta: 'colación_personal', monto: 300, noAplica: 'gasto' }
    ];
    return { a, b, c, cuerpo: { mes: MES, locales: [{ codigoExterno: '101', filas, webSinPresupuesto: [id(c)] }] } };
  };
  const enviar = (usuario, cuerpo) => pedir('POST', '/api/conciliacion/lote', { usuario, cuerpo });

  console.log('Quién puede enviar el cruce');
  await t('solo ANALISTA y MASTER envían; administrador y gerencia no', async () => {
    const { cuerpo } = await escenario();
    assert.equal((await enviar('ana', cuerpo)).status, 403); assert.equal((await enviar('gero', cuerpo)).status, 403);
    assert.equal((await enviar('carla', cuerpo)).status, 200); assert.equal((await enviar('seba', cuerpo)).status, 200);
  });
  await t('un envío mal formado se rechaza con 400 y no guarda nada', async () => {
    const { a } = await escenario();
    const r = await enviar('carla', { mes: 'noviembre', locales: [] }); assert.equal(r.status, 400); assert.match(r.cuerpo.error, /AAAA-MM/);
    const r2 = await enviar('carla', { mes: MES, locales: [{ codigoExterno: '101', filas: [{ fila: 1, monto: 'mucho', gastoIds: [id(a)] }] }] }); assert.equal(r2.status, 400);
    assert.equal(T.docs.length, 0); assert.equal(marca(a), undefined);
  });

  console.log('Guardar el cruce');
  await t('guarda el cruce del local, marca cada gasto de la web y responde un resumen por local', async () => {
    const { a, b, c, cuerpo } = await escenario();
    const r = await enviar('carla', cuerpo); assert.equal(r.status, 200); assert.equal(r.cuerpo.mes, MES);
    assert.deepEqual(r.cuerpo.resultados, [{ codigoExterno: '101', local: 'KAMI · Providencia', estado: 'OK', filas: 4, relacionadas: 2, sinBoleta: 1, webSinPresupuesto: 1, ignorados: 0 }]);
    assert.equal(T.docs.length, 1); assert.equal(T.docs[0].filas.length, 4);
    assert.deepEqual([marca(a).estado, marca(a).fila, marca(a).diferencia, marca(a).tipoCruce], ['CALZA', 10, 0, 'boleta']);
    assert.deepEqual([marca(b).estado, marca(b).fila, marca(b).montoPpto, marca(b).diferencia], ['DIFERENCIA', 11, 1000, 200]);
    assert.deepEqual([marca(c).estado, marca(c).fila], ['NO_ESTA', null]); assert.ok(marca(a).actualizadoEn instanceof Date);
    assert.equal(String(T.docs[0].actualizadoPor), String(T.U.carla._id));
  });
  await t('enviar de nuevo reemplaza el cruce: no duplica el documento y quita las marcas de relaciones que ya no existen', async () => {
    const { a, b, c, cuerpo } = await escenario();
    await enviar('carla', cuerpo);
    // ahora la fila 11 ya no está relacionada con b, y c quedó relacionada con la fila 12
    cuerpo.locales[0].filas[1].gastoIds = []; cuerpo.locales[0].filas[2].gastoIds = [id(c)]; cuerpo.locales[0].filas[2].monto = 200; cuerpo.locales[0].webSinPresupuesto = [id(b)];
    const r = await enviar('carla', cuerpo); assert.equal(r.status, 200);
    assert.equal(T.docs.length, 1);
    assert.equal(marca(a).estado, 'CALZA'); assert.deepEqual([marca(c).estado, marca(c).fila, marca(c).diferencia], ['CALZA', 12, 0]); assert.equal(marca(b).estado, 'NO_ESTA');
  });
  await t('si una relación desaparece del todo, el gasto pierde su marca', async () => {
    const { a, cuerpo } = await escenario(); await enviar('carla', cuerpo);
    cuerpo.locales[0].filas = []; cuerpo.locales[0].webSinPresupuesto = [];
    await enviar('carla', cuerpo); assert.equal(marca(a), undefined);
  });
  await t('un analista solo envía los locales que tiene asignados; el resto se informa sin mezclar ni fallar', async () => {
    const { cuerpo } = await escenario();
    cuerpo.locales.push({ codigoExterno: '102', filas: [] }, { codigoExterno: '999', filas: [] });
    const r = await enviar('carla', cuerpo); assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.resultados.map((x) => [x.codigoExterno, x.estado]), [['101', 'OK'], ['102', 'SIN_ACCESO'], ['999', 'LOCAL_DESCONOCIDO']]);
    assert.equal(T.docs.length, 1);
    const otra = await enviar('dani', { mes: MES, locales: [{ codigoExterno: '101', filas: [] }] }); assert.equal(otra.cuerpo.resultados[0].estado, 'SIN_ACCESO');
  });
  await t('el MASTER envía cualquier local', async () => {
    const { cuerpo } = await escenario(); cuerpo.locales.push({ codigoExterno: '102', filas: [] });
    const r = await enviar('seba', cuerpo); assert.deepEqual(r.cuerpo.resultados.map((x) => x.estado), ['OK', 'OK']); assert.equal(T.docs.length, 2);
  });
  await t('un id de gasto de OTRO local se descarta: no se relaciona ni se marca', async () => {
    const ajeno = await gasto({ local: L2, usuario: 'cris', monto: 1000 });
    const r = await enviar('carla', { mes: MES, locales: [{ codigoExterno: '101', filas: [{ fila: 1, monto: 1000, gastoIds: [id(ajeno)] }], webSinPresupuesto: [id(ajeno)] }] });
    assert.equal(r.cuerpo.resultados[0].ignorados, 1); assert.equal(r.cuerpo.resultados[0].relacionadas, 0); assert.equal(r.cuerpo.resultados[0].sinBoleta, 1);
    assert.equal(marca(ajeno), undefined); assert.deepEqual(T.docs[0].filas[0].gastoIds, []);
  });

  await t('dos filas del presupuesto con la misma boleta se comparan juntas y la marca lleva el total', async () => {
    const g = await gasto({ monto: 900, estado: 'PENDIENTE' });
    const r = await enviar('carla', { mes: MES, locales: [{ codigoExterno: '101', filas: [
      { fila: 20, fecha: '2026-11-05T00:00:00', monto: 600, gastoIds: [id(g)], tipoCruce: 'manual' }, { fila: 21, monto: 400, gastoIds: [id(g)], tipoCruce: 'manual' }] }] });
    assert.equal(r.status, 200); assert.deepEqual([marca(g).fila, marca(g).montoPpto, marca(g).diferencia, marca(g).estado], [20, 1000, 100, 'DIFERENCIA']);
    const d = (await pedir('GET', `/api/conciliacion/local/${L1}?mes=${MES}`, { usuario: 'carla' })).cuerpo;
    assert.deepEqual(d.relacionados.map((x) => [x.fila, x.estado, x.diferencia, x.grupo]).sort((p, q) => p[0] - q[0]), [[20, 'DIFERENCIA', 100, [20, 21]], [21, 'CALZA', 0, [20, 21]]]);
  });

  console.log('Cierre del mes (día 5 del mes siguiente)');
  await t('un mes cerrado se acepta la primera vez, pero después queda congelado', async () => {
    const { a } = await escenario();
    const cuerpo = { mes: CERRADO, locales: [{ codigoExterno: '101', filas: [{ fila: 1, monto: 1000, gastoIds: [id(a)] }] }] };
    assert.equal((await enviar('carla', cuerpo)).cuerpo.resultados[0].estado, 'OK');
    cuerpo.locales[0].filas = [];
    assert.equal((await enviar('carla', cuerpo)).cuerpo.resultados[0].estado, 'MES_CERRADO');
    assert.equal(T.docs[0].filas.length, 1, 'el cruce guardado no cambió'); assert.equal(marca(a).fila, 1);
  });
  await t('solo un MASTER puede sobrescribir un mes cerrado, y debe pedirlo con forzar', async () => {
    const { a } = await escenario();
    const cuerpo = { mes: CERRADO, locales: [{ codigoExterno: '101', filas: [{ fila: 1, monto: 1000, gastoIds: [id(a)] }] }] };
    await enviar('carla', cuerpo); cuerpo.locales[0].filas = [];
    assert.equal((await enviar('seba', cuerpo)).cuerpo.resultados[0].estado, 'MES_CERRADO');
    assert.equal((await enviar('carla', { ...cuerpo, forzar: true })).cuerpo.resultados[0].estado, 'MES_CERRADO');
    assert.equal((await enviar('seba', { ...cuerpo, forzar: true })).cuerpo.resultados[0].estado, 'OK'); assert.equal(T.docs[0].filas.length, 0);
  });
  await t('un administrador ya no puede corregir una boleta rechazada de un mes cerrado', async () => {
    const g = await gasto({ mes: CERRADO, fecha: '2025-01-10', estado: 'RECHAZADO', extra: { motivoRechazo: 'Falta la boleta', revisadoPor: T.U.carla._id, revisadoEn: new Date('2025-01-12T00:00:00Z'), vecesRechazado: 1 } });
    const r = await pedir('PUT', `/api/gastos/documento/${g.documentoId}`, { usuario: 'ana', cuerpo: { claveEdicion: 'e1', items: [] } });
    assert.equal(r.status, 403); assert.match(r.cuerpo.error, /2025-01 ya está cerrado \(cerró el 2025-02-05\)/);
    assert.equal(T.base.estado.gastos[0].estado, 'RECHAZADO');
  });

  console.log('Resumen por local');
  await t('muestra los totales de cada local y los tres niveles (aprobado, pendiente, por corregir)', async () => {
    const { cuerpo } = await escenario(); await enviar('carla', cuerpo);
    const r = await pedir('GET', `/api/conciliacion/resumen?mes=${MES}`, { usuario: 'carla' }); assert.equal(r.status, 200);
    assert.equal(r.cuerpo.locales.length, 1); const l1 = r.cuerpo.locales[0]; assert.equal(l1.nombre, 'KAMI · Providencia'); assert.equal(l1.sinDatos, false); assert.equal(l1.vencido, false);
    const s = l1.resumen;
    assert.deepEqual([s.requiere, s.requiereN, s.enWeb, s.enWebN], [2500, 3, 2000, 2]);
    assert.deepEqual([s.aprobado, s.pendiente, s.porCorregir, s.sinBoleta, s.sinBoletaN], [1000, 1000, 0, 500, 1]);
    assert.deepEqual([s.conDiferenciaN, s.soloWeb, s.soloWebN, s.noAplicaN], [1, 200, 1, 1]); assert.ok(Math.abs(s.cobertura - 0.8) < 1e-9);
    assert.deepEqual([r.cuerpo.totales.requiere, r.cuerpo.totales.aprobado, r.cuerpo.totales.sinBoletaN, r.cuerpo.totales.conDatos], [2500, 1000, 1, 1]);
    assert.equal(r.cuerpo.cierre.cerrado, false); assert.match(r.cuerpo.cierre.fecha, /^\d{4}-\d{2}-05$/);
  });
  await t('los estados son los de AHORA: al rechazar una boleta, su monto pasa a «por corregir» sin volver a enviar el cruce', async () => {
    const { b, cuerpo } = await escenario(); await enviar('carla', cuerpo);
    const rev = await pedir('POST', '/api/gastos/revision', { usuario: 'carla', cuerpo: { decision: 'RECHAZAR', documentos: [b.documentoId], motivo: 'Falta la boleta' } }); assert.equal(rev.status, 200);
    const s = (await pedir('GET', `/api/conciliacion/resumen?mes=${MES}`, { usuario: 'carla' })).cuerpo.locales[0].resumen;
    assert.deepEqual([s.pendiente, s.porCorregir, s.porCorregirN, s.aprobado], [0, 1000, 1, 1000]); assert.equal(s.aprobado + s.pendiente + s.porCorregir, s.enWeb);
  });
  await t('el analista ve solo sus locales (el MASTER, todos); un local sin cruce aparece «sin datos»; administrador y gerencia no entran', async () => {
    const { cuerpo } = await escenario(); await enviar('carla', cuerpo);
    const nombres = async (u) => (await pedir('GET', `/api/conciliacion/resumen?mes=${MES}`, { usuario: u })).cuerpo.locales.map((l) => [l.nombre, l.sinDatos]);
    assert.deepEqual(await nombres('carla'), [['KAMI · Providencia', false]]);
    assert.deepEqual(await nombres('dani'), [['Latin Pizza · Ñuñoa', true]]);
    assert.deepEqual((await nombres('seba')).map((x) => x[1]), [false, true, true]);
    for (const u of ['ana', 'gero']) assert.equal((await pedir('GET', '/api/conciliacion/resumen', { usuario: u })).status, 403, `${u} no ve el módulo`);
    for (const u of ['ana', 'gero']) assert.equal((await pedir('GET', `/api/conciliacion/local/${L1}?mes=${MES}`, { usuario: u })).status, 403);
    assert.equal((await pedir('GET', '/api/conciliacion/resumen?mes=hoy', { usuario: 'carla' })).status, 400);
  });
  await t('un cruce de hace más de 36 horas se marca como vencido', async () => {
    const { cuerpo } = await escenario(); await enviar('carla', cuerpo);
    T.docs[0].actualizadoEn = new Date(Date.now() - 40 * 3600000);
    assert.equal((await pedir('GET', `/api/conciliacion/resumen?mes=${MES}`, { usuario: 'carla' })).cuerpo.locales[0].vencido, true);
  });

  console.log('Detalle de un local');
  await t('entrega las tres listas con su detalle: sin boleta (con sugerencias), solo en la web y relacionados con su estado', async () => {
    const { b, c, cuerpo } = await escenario(); await enviar('carla', cuerpo);
    const r = await pedir('GET', `/api/conciliacion/local/${L1}?mes=${MES}`, { usuario: 'carla' }); assert.equal(r.status, 200); const d = r.cuerpo;
    assert.equal(d.sinDatos, false); assert.equal(d.local.nombre, 'KAMI · Providencia'); assert.equal(d.resumen.sinBoletaN, 1);
    assert.deepEqual(d.sinWeb.map((x) => [x.fila, x.monto]), [[12, 500]]);
    assert.deepEqual(d.sinWeb[0].sugerencias.map((x) => [x.gastoId, x.monto, x.diferencia]), [[id(c), 200, 300]]);
    assert.deepEqual(d.soloWeb.map((x) => [x.gastoId, x.productoNombre, x.monto]), [[id(c), 'Bolsas', 200]]);
    assert.deepEqual(d.relacionados.map((x) => [x.fila, x.estado, x.estadoWeb, x.diferencia, x.montoWeb]), [[10, 'CALZA', 'APROBADO', 0, 1000], [11, 'DIFERENCIA', 'PENDIENTE', 200, 800]]);
    assert.equal(d.relacionados[1].lineas[0].gastoId, id(b)); assert.equal(d.relacionados[1].lineas[0].numeroDocumento, b.numeroDocumento); assert.deepEqual(d.relacionados[1].lineas[0].fotos, ['https://x/1.jpg']);
    assert.deepEqual(d.noAplica.map((x) => [x.fila, x.por]), [[13, 'gasto']]);
  });
  await t('un rechazado trae su motivo y cuántas veces se rechazó', async () => {
    const r1 = await gasto({ monto: 1000, estado: 'RECHAZADO', extra: { motivoRechazo: 'Montos no coinciden', vecesRechazado: 2, revisadoPor: T.U.carla._id } });
    const cuerpo = { mes: MES, locales: [{ codigoExterno: '101', filas: [{ fila: 10, monto: 1000, gastoIds: [id(r1)] }] }] };
    await enviar('carla', cuerpo);
    const d = (await pedir('GET', `/api/conciliacion/local/${L1}?mes=${MES}`, { usuario: 'carla' })).cuerpo;
    const l10 = d.relacionados[0]; assert.deepEqual([l10.estadoWeb, l10.motivoRechazo, l10.lineas[0].vecesRechazado, l10.lineas[0].motivoRechazo], ['RECHAZADO', 'Montos no coinciden', 2, 'Montos no coinciden']);
  });
  await t('sin acceso al local: 404; un local sin cruce: «sin datos»; mes mal escrito: 400', async () => {
    assert.equal((await pedir('GET', `/api/conciliacion/local/${L1}`, { usuario: 'dani' })).status, 404);
    const sin = (await pedir('GET', `/api/conciliacion/local/${L3}?mes=${MES}`, { usuario: 'seba' })).cuerpo;
    assert.deepEqual([sin.sinDatos, sin.vencido, sin.resumen, sin.sinWeb, sin.relacionados], [true, true, null, [], []]);
    assert.equal((await pedir('GET', `/api/conciliacion/local/${L1}?mes=2026-99`, { usuario: 'carla' })).status, 400);
    assert.equal((await pedir('GET', `/api/conciliacion/local/${L1}`, { usuario: 'ana' })).status, 403);
  });

  console.log('Chip y filtro en la pantalla de Revisión');
  await t('cada boleta de la cola trae su resultado del cruce con el presupuesto', async () => {
    const { a, b, c, cuerpo } = await escenario(); const d = await gasto({ monto: 50, producto: 'Sin cruzar' });
    await enviar('carla', cuerpo);
    const r = await pedir('GET', '/api/gastos/revision/documentos?estado=PENDIENTE,APROBADO,RECHAZADO', { usuario: 'carla' }); assert.equal(r.status, 200);
    const por = Object.fromEntries(r.cuerpo.map((x) => [x.id, x.conciliacion]));
    assert.deepEqual([por[a.documentoId].estado, por[a.documentoId].filas], ['CALZA', [10]]);
    assert.deepEqual([por[b.documentoId].estado, por[b.documentoId].diferencia, por[b.documentoId].filas], ['DIFERENCIA', 200, [11]]);
    assert.equal(por[c.documentoId].estado, 'NO_ESTA'); assert.deepEqual([por[d.documentoId].estado, por[d.documentoId].filas], ['SIN_CRUZAR', []]);
  });
  await t('solo el analista y el MASTER ven el cruce en la cola de Revisión: administrador y gerencia no lo reciben ni pueden filtrar por él', async () => {
    const { a, cuerpo } = await escenario(); await enviar('carla', cuerpo);
    const q = '/api/gastos/revision/documentos?estado=PENDIENTE,APROBADO&conciliacion=CALZA';
    const gero = (await pedir('GET', q, { usuario: 'gero' })).cuerpo; assert.ok(gero.length > 1, 'el filtro se ignora'); assert.ok(gero.every((x) => x.conciliacion === undefined));
    const ana = (await pedir('GET', q, { usuario: 'ana' })).cuerpo; assert.ok(ana.every((x) => x.conciliacion === undefined));
    const carla = (await pedir('GET', q, { usuario: 'carla' })).cuerpo; assert.deepEqual(carla.map((x) => x.id), [a.documentoId]);
    assert.equal((await pedir('GET', q, { usuario: 'seba' })).cuerpo[0].conciliacion.estado, 'CALZA');
  });
  await t('?conciliacion= filtra la cola: «con diferencia» (DIFERENCIA y NO_ESTA), sin cruzar, o un solo resultado', async () => {
    const { a, b, c, cuerpo } = await escenario(); const d = await gasto({ monto: 50 });
    await enviar('carla', cuerpo);
    const ids = async (q) => (await pedir('GET', `/api/gastos/revision/documentos?estado=PENDIENTE,APROBADO&conciliacion=${q}`, { usuario: 'carla' })).cuerpo.map((x) => x.id).sort();
    assert.deepEqual(await ids('DIFERENCIA,NO_ESTA'), [b.documentoId, c.documentoId].sort());
    assert.deepEqual(await ids('CALZA'), [a.documentoId]); assert.deepEqual(await ids('SIN_CRUZAR'), [d.documentoId]);
    assert.equal((await ids('')).length, 4, 'sin filtro vienen todas'); assert.equal((await ids('inventado')).length, 4, 'un valor desconocido se ignora');
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas OK`);
})().catch((e) => { console.error(e); if (T) T.cerrar(); process.exit(1); });

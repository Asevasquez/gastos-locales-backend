// Reglas puras de la conciliación con el presupuesto (utils/conciliacion.js) y el cierre del mes al corregir.
const assert = require('node:assert/strict');
const C = require('../src/utils/conciliacion');
const { evaluarCorreccion, agruparDocumentos } = require('../src/utils/revisionGastos');

let pruebas = 0;
const t = (nombre, fn) => { fn(); pruebas += 1; console.log('  ✓', nombre); };
const ID = (c) => c.repeat(24);
const g = (id, monto, estado = 'PENDIENTE', extra = {}) => ({ _id: ID(id), monto, estado, ...extra });
const mapa = (...gs) => new Map(gs.map((x) => [String(x._id), x]));
const fila = (extra = {}) => ({ fila: 10, fecha: '2026-11-05', detalle: 'Verduras', cuenta: 'compras', monto: 1000, tipoCruce: null, gastoIds: [], noAplica: null, sugerencias: [], ...extra });

console.log('Cierre del mes');
process.env.CIERRE_DIA = '5';
t('noviembre se cierra el 5 de diciembre: ese día aún se trabaja y desde el 6 queda cerrado', () => {
  assert.equal(C.fechaDeCierre('2026-11'), '2026-12-05');
  assert.equal(C.mesCerrado('2026-11', '2026-12-04'), false);
  assert.equal(C.mesCerrado('2026-11', '2026-12-05'), false);
  assert.equal(C.mesCerrado('2026-11', '2026-12-06'), true);
  assert.equal(C.mesCerrado('2026-12', '2026-12-30'), false);
});
t('diciembre se cierra el 5 de enero del año siguiente', () => {
  assert.equal(C.fechaDeCierre('2026-12'), '2027-01-05');
  assert.equal(C.mesCerrado('2026-12', '2027-01-05'), false);
  assert.equal(C.mesCerrado('2026-12', '2027-01-06'), true);
});
t('CIERRE_DIA cambia el día y 0 desactiva el cierre; un valor absurdo vuelve al 5', () => {
  process.env.CIERRE_DIA = '10'; assert.equal(C.fechaDeCierre('2026-11'), '2026-12-10');
  process.env.CIERRE_DIA = '0'; assert.equal(C.fechaDeCierre('2026-11'), null); assert.equal(C.mesCerrado('2020-01', '2030-01-01'), false);
  process.env.CIERRE_DIA = '99'; assert.equal(C.fechaDeCierre('2026-11'), '2026-12-05');
  process.env.CIERRE_DIA = '5';
});

console.log('Validar el envío del panel');
const lote = (locales, extra = {}) => ({ mes: '2026-11', locales, ...extra });
const local = (extra = {}) => ({ codigoExterno: '101', filas: [fila()], webSinPresupuesto: [], ...extra });
t('un envío correcto se acepta y se limpia (textos recortados, ids en minúscula y sin repetir)', () => {
  const r = C.validarLote(lote([local({ filas: [fila({ detalle: '  Verduras  ', gastoIds: [ID('A'), ID('a')] })] })]));
  assert.equal(r.error, undefined); assert.equal(r.mes, '2026-11'); assert.equal(r.forzar, false);
  assert.deepEqual(r.locales[0].filas[0].gastoIds, [ID('a')]); assert.equal(r.locales[0].filas[0].detalle, 'Verduras');
});
t('rechaza lo mal formado con un mensaje que dice dónde está el problema', () => {
  assert.match(C.validarLote(null).error, /cuerpo/);
  assert.match(C.validarLote({ mes: '2026-13', locales: [local()] }).error, /AAAA-MM/);
  assert.match(C.validarLote({ mes: '2026-11', locales: [] }).error, /al menos un local/);
  assert.match(C.validarLote(lote([{ filas: [] }])).error, /codigoExterno/);
  assert.match(C.validarLote(lote([local(), local()])).error, /repetido/);
  assert.match(C.validarLote(lote([local({ filas: 'x' })])).error, /filas/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ fila: 0 })] })])).error, /número de fila/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ monto: -5 })] })])).error, /monto/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ monto: '100' })] })])).error, /monto/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ gastoIds: ['xyz'] })] })])).error, /relacionados/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ tipoCruce: 'magia' })] })])).error, /tipoCruce/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ noAplica: 'siempre' })] })])).error, /noAplica/);
  assert.match(C.validarLote(lote([local({ filas: [fila({ gastoIds: [ID('a')], noAplica: 'gasto' })] })])).error, /no aplica/);
  assert.match(C.validarLote(lote([local({ filas: [fila(), fila()] })])).error, /repetida/);
  assert.match(C.validarLote(lote([local({ webSinPresupuesto: ['no'] })])).error, /webSinPresupuesto/);
});
t('la fecha es informativa: una hora pegada se recorta y un formato raro queda vacío, sin rechazar el envío', () => {
  const f = (fecha) => C.validarLote(lote([local({ filas: [fila({ fecha })] })])).locales[0].filas[0].fecha;
  assert.equal(f('2026-11-05T00:00:00'), '2026-11-05'); assert.equal(f('2026-11-05 00:00:00'), '2026-11-05');
  assert.equal(f('05/11/2026'), ''); assert.equal(f('*'), ''); assert.equal(f(null), '');
});
t('un gasto de la web relacionado con una fila no puede figurar también como «sin presupuesto»', () => {
  const r = C.validarLote(lote([local({ filas: [fila({ gastoIds: [ID('a')] })], webSinPresupuesto: [ID('a'), ID('b')] })]));
  assert.deepEqual(r.locales[0].webSinPresupuesto, [ID('b')]);
});
t('los límites de tamaño protegen al servidor', () => {
  const muchas = Array.from({ length: C.MAX_FILAS_POR_LOCAL }, (_, i) => fila({ fila: i + 1 }));
  assert.match(C.validarLote(lote([local({ filas: [...muchas, fila({ fila: 99999 })] })])).error, /demasiadas filas/);
  const muchosLocales = Array.from({ length: C.MAX_LOCALES_POR_LOTE + 1 }, (_, i) => local({ codigoExterno: String(i) }));
  assert.match(C.validarLote(lote(muchosLocales)).error, /hasta 60 locales/); assert.equal(C.MAX_LOCALES_POR_LOTE, 60);
  assert.match(C.validarLote(lote([local({ filas: [fila({ gastoIds: Array.from({ length: C.MAX_IDS_POR_FILA + 1 }, (_, i) => String(i).padStart(24, '0')) })] })])).error, /relacionados/);
});

console.log('Evaluar una fila del presupuesto');
t('sin gastos de la web relacionados: SIN_BOLETA y la diferencia es el monto completo', () => {
  const e = C.evaluarFila(fila({ monto: 5000 }), mapa());
  assert.deepEqual([e.estado, e.diferencia, e.montoWeb, e.estadoWeb], ['SIN_BOLETA', 5000, null, null]);
});
t('«no aplica» no se exige y no tiene diferencia', () => {
  const e = C.evaluarFila(fila({ noAplica: 'cuenta' }), mapa());
  assert.deepEqual([e.estado, e.noAplica, e.diferencia], ['NO_APLICA', 'cuenta', null]);
});
t('mismo monto (o ±$1): CALZA; otro monto: DIFERENCIA con signo (presupuesto − web)', () => {
  assert.equal(C.evaluarFila(fila({ gastoIds: [ID('a')] }), mapa(g('a', 1000))).estado, 'CALZA');
  const casiIgual = C.evaluarFila(fila({ gastoIds: [ID('a')] }), mapa(g('a', 999)));
  assert.deepEqual([casiIgual.estado, casiIgual.diferencia], ['CALZA', 1]);
  const menos = C.evaluarFila(fila({ gastoIds: [ID('a')] }), mapa(g('a', 700)));
  assert.deepEqual([menos.estado, menos.diferencia, menos.montoWeb], ['DIFERENCIA', 300, 700]);
  const mas = C.evaluarFila(fila({ gastoIds: [ID('a')] }), mapa(g('a', 1500)));
  assert.deepEqual([mas.estado, mas.diferencia], ['DIFERENCIA', -500]);
});
t('una fila contra varias líneas suma sus montos y toma el peor estado (rechazado < pendiente < aprobado)', () => {
  const e = C.evaluarFila(fila({ monto: 3000, gastoIds: [ID('a'), ID('b'), ID('c')], tipoCruce: 'suma' }),
    mapa(g('a', 1000, 'APROBADO'), g('b', 1000, 'RECHAZADO', { motivoRechazo: 'Falta la boleta' }), g('c', 1000, 'PENDIENTE')));
  assert.deepEqual([e.estado, e.montoWeb, e.estadoWeb, e.motivoRechazo, e.lineas.length], ['CALZA', 3000, 'RECHAZADO', 'Falta la boleta', 3]);
});
t('un gasto sin estado cuenta como pendiente; un id que ya no existe se ignora', () => {
  const e = C.evaluarFila(fila({ gastoIds: [ID('a'), ID('f')] }), mapa({ _id: ID('a'), monto: 1000 }));
  assert.deepEqual([e.estadoWeb, e.lineas.length], ['PENDIENTE', 1]);
});

console.log('Varias filas del presupuesto en una misma boleta');
t('dos filas que comparten la boleta se comparan juntas: la diferencia del grupo va en la primera y la otra queda en 0', () => {
  const filas = [fila({ fila: 20, monto: 600, gastoIds: [ID('a')], tipoCruce: 'manual' }), fila({ fila: 21, monto: 400, gastoIds: [ID('a')], tipoCruce: 'manual' })];
  const calza = C.evaluarFilas(filas, mapa(g('a', 1000, 'APROBADO')));
  assert.deepEqual(calza.map((e) => [e.estado, e.diferencia, e.montoWeb]), [['CALZA', 0, 600], ['CALZA', 0, 400]]); assert.deepEqual(calza[0].grupo, [20, 21]);
  const dif = C.evaluarFilas(filas, mapa(g('a', 900, 'APROBADO')));
  assert.deepEqual(dif.map((e) => [e.estado, e.diferencia, e.montoWeb]), [['DIFERENCIA', 100, 500], ['CALZA', 0, 400]]);
  const r = C.resumirLocal(dif, []); assert.deepEqual([r.requiereN, r.requiere, r.conDiferenciaN, r.aprobado], [2, 1000, 1, 1000]);
});
t('la marca del gasto de un grupo la lleva la primera fila, con el total del grupo', () => {
  const filas = [fila({ fila: 21, monto: 400, gastoIds: [ID('a')] }), fila({ fila: 20, monto: 600, gastoIds: [ID('a')] })]; // en cualquier orden
  const m = C.marcasPorGasto(C.evaluarFilas(filas, mapa(g('a', 900))), [], new Date());
  assert.deepEqual([m.get(ID('a')).fila, m.get(ID('a')).montoPpto, m.get(ID('a')).diferencia, m.get(ID('a')).estado], [20, 1000, 100, 'DIFERENCIA']); assert.equal(m.size, 1);
});
t('filas con boletas distintas, o sin boleta, no forman grupo', () => {
  const ev = C.evaluarFilas([fila({ fila: 1, gastoIds: [ID('a')] }), fila({ fila: 2, gastoIds: [ID('b')] }), fila({ fila: 3 }), fila({ fila: 4 })], mapa(g('a', 1000), g('b', 1000)));
  assert.ok(ev.every((e) => !e.grupo));
});

console.log('Totales de un local (tres niveles)');
t('aprobado, pendiente y por corregir salen del estado actual; el no aplica no cuenta como exigido', () => {
  const ev = [
    C.evaluarFila(fila({ fila: 1, monto: 1000, gastoIds: [ID('a')] }), mapa(g('a', 1000, 'APROBADO'))),
    C.evaluarFila(fila({ fila: 2, monto: 2000, gastoIds: [ID('b')] }), mapa(g('b', 1500, 'PENDIENTE'))),
    C.evaluarFila(fila({ fila: 3, monto: 4000, gastoIds: [ID('c')] }), mapa(g('c', 4000, 'RECHAZADO'))),
    C.evaluarFila(fila({ fila: 4, monto: 8000 }), mapa()),
    C.evaluarFila(fila({ fila: 5, monto: 500, noAplica: 'gasto' }), mapa())
  ];
  const r = C.resumirLocal(ev, [g('d', 300)]);
  assert.deepEqual([r.requiere, r.requiereN, r.enWeb, r.enWebN], [15000, 4, 7000, 3]);
  assert.deepEqual([r.aprobado, r.pendiente, r.porCorregir, r.sinBoleta], [1000, 2000, 4000, 8000]);
  assert.deepEqual([r.aprobadoN, r.pendienteN, r.porCorregirN, r.sinBoletaN, r.conDiferenciaN, r.noAplicaN], [1, 1, 1, 1, 1, 1]);
  assert.deepEqual([r.soloWeb, r.soloWebN], [300, 1]); assert.ok(Math.abs(r.cobertura - 7000 / 15000) < 1e-9);
  assert.equal(r.aprobado + r.pendiente + r.porCorregir, r.enWeb, 'los tres niveles suman lo que está en la web');
});
t('un local sin gastos exigidos no tiene cobertura (evita dividir por cero)', () => {
  assert.equal(C.resumirLocal([], []).cobertura, null);
});

console.log('Marca de cada gasto de la web (para el chip de Revisión)');
t('los gastos relacionados llevan CALZA o DIFERENCIA con su fila; los que no están en el presupuesto, NO_ESTA', () => {
  const ahora = new Date('2026-12-04T15:00:00Z');
  const ev = [C.evaluarFila(fila({ fila: 7, monto: 1000, gastoIds: [ID('a')], tipoCruce: 'boleta' }), mapa(g('a', 1000))), C.evaluarFila(fila({ fila: 8, monto: 900, gastoIds: [ID('b')] }), mapa(g('b', 800)))];
  const m = C.marcasPorGasto(ev, [ID('c')], ahora);
  assert.deepEqual(m.get(ID('a')), { estado: 'CALZA', fila: 7, montoPpto: 1000, diferencia: 0, tipoCruce: 'boleta', actualizadoEn: ahora });
  assert.deepEqual([m.get(ID('b')).estado, m.get(ID('b')).diferencia], ['DIFERENCIA', 100]);
  assert.deepEqual([m.get(ID('c')).estado, m.get(ID('c')).fila], ['NO_ESTA', null]); assert.equal(m.size, 3);
});
t('las filas sin boleta o «no aplica» no marcan ningún gasto', () => {
  assert.equal(C.marcasPorGasto([C.evaluarFila(fila(), mapa()), C.evaluarFila(fila({ fila: 2, noAplica: 'gasto' }), mapa())], [], new Date()).size, 0);
});

console.log('Estado de una boleta completa');
const l = (conciliacion) => ({ conciliacion });
const m1 = (estado, fila, diferencia, en = '2026-12-04T10:00:00Z') => ({ estado, fila, diferencia, actualizadoEn: new Date(en) });
t('sin ninguna marca: SIN_CRUZAR', () => {
  assert.deepEqual(C.conciliacionDeDocumento([l(undefined), l({})]), { estado: 'SIN_CRUZAR', diferencia: 0, filas: [], actualizadoEn: null });
});
t('prioridad DIFERENCIA > NO_ESTA > CALZA', () => {
  assert.equal(C.conciliacionDeDocumento([l(m1('CALZA', 1, 0)), l(m1('NO_ESTA', null, null))]).estado, 'NO_ESTA');
  assert.equal(C.conciliacionDeDocumento([l(m1('CALZA', 1, 0)), l(m1('DIFERENCIA', 2, 50)), l(m1('NO_ESTA', null, null))]).estado, 'DIFERENCIA');
  assert.equal(C.conciliacionDeDocumento([l(m1('CALZA', 1, 0))]).estado, 'CALZA');
});
t('varias líneas de la misma fila cuentan su diferencia una sola vez; trae las filas ordenadas y la última actualización', () => {
  const r = C.conciliacionDeDocumento([l(m1('DIFERENCIA', 9, 300, '2026-12-04T10:00:00Z')), l(m1('DIFERENCIA', 9, 300, '2026-12-04T12:00:00Z')), l(m1('DIFERENCIA', 3, -50))]);
  assert.deepEqual([r.diferencia, r.filas], [250, [3, 9]]); assert.equal(r.actualizadoEn.toISOString(), '2026-12-04T12:00:00.000Z');
});
t('agruparDocumentos incluye la conciliación de cada boleta', () => {
  const lineas = [{ _id: 'x1', documentoId: 'd1', monto: 100, estado: 'PENDIENTE', conciliacion: m1('CALZA', 4, 0), lineas: [] }, { _id: 'x2', documentoId: 'd1', monto: 200, estado: 'PENDIENTE' }];
  const [doc] = agruparDocumentos(lineas);
  assert.deepEqual([doc.conciliacion.estado, doc.conciliacion.filas], ['CALZA', [4]]);
});

console.log('Cuándo un cruce está vencido');
t('más de 36 horas sin envío (o nunca) está vencido', () => {
  const ahora = new Date('2026-12-04T12:00:00Z');
  assert.equal(C.estaVencido(new Date('2026-12-03T12:00:00Z'), ahora), false);
  assert.equal(C.estaVencido(new Date('2026-12-02T23:00:00Z'), ahora), true);
  assert.equal(C.estaVencido(null, ahora), true);
});

console.log('Corregir una boleta con el mes cerrado');
const admin = { _id: ID('1'), rol: 'ADMINISTRADOR', localesAsignados: [ID('a')] };
const master = { _id: ID('7'), rol: 'MASTER', localesAsignados: [] };
const rechazada = [{ local: ID('a'), usuario: ID('1'), estado: 'RECHAZADO', mes: '2026-11' }];
t('el administrador corrige hasta el 5 de diciembre; desde el 6 ya no, con un mensaje claro', () => {
  assert.equal(evaluarCorreccion(admin, rechazada, 'k', '2026-12-05').permitido, true);
  const r = evaluarCorreccion(admin, rechazada, 'k', '2026-12-06');
  assert.equal(r.permitido, false); assert.match(r.error, /2026-11 ya está cerrado \(cerró el 2026-12-05\)/);
});
t('el MASTER sí puede corregir un mes cerrado, y sin fecha de hoy no se aplica el cierre', () => {
  assert.equal(evaluarCorreccion(master, rechazada, 'k', '2027-03-01').permitido, true);
  assert.equal(evaluarCorreccion(admin, rechazada, 'k').permitido, true);
});
t('reintentar una corrección que ya se había guardado no falla aunque el mes se haya cerrado entretanto', () => {
  const aplicada = [{ ...rechazada[0], estado: 'PENDIENTE', ultimaEdicion: 'k1' }];
  assert.deepEqual(evaluarCorreccion(admin, aplicada, 'k1', '2027-03-01'), { permitido: true, yaAplicada: true });
});

console.log(`\n${pruebas} pruebas OK`);

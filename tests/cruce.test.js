// El cruce automático (utils/cruce.js) y la lectura de la hoja GASTOS (utils/presupuestoExcel.js), sin base de datos.
const assert = require('node:assert/strict');
const C = require('../src/utils/cruce');
const X = require('../src/utils/presupuestoExcel');

let pruebas = 0;
const t = (nombre, fn) => { fn(); pruebas += 1; console.log('  ✓', nombre); };
const ADM = 'GASTOS DE ADMINISTRACION Y VENTAS';
const g = (fila, fecha, monto, extra = {}) => ({ fila, fecha, item: 'NOVIEMBRE', proveedor: `gasto ${fila}`, monto, ratio: 'gastos_de_administración_y_ventas', cuenta: 'aseo', medio: 'EFECTIVO', folio: '', correlativo: '', ...extra });
const MARCA = g(70, '*', 0, { monto: 0 }); // última fila de la plantilla: el administrador empieza en la 71
const w = (id, fecha, monto, extra = {}) => ({ id, fecha, producto: `web ${id}`, monto, estado: 'PENDIENTE', cuenta: 'aseo', documento: `d-${id}`, folio: null, numeroDocumento: null, ...extra });
const cruce = (filas, web, extra = {}) => C.cruzar({ filas: [MARCA, ...filas], web, mes: '2026-11', ...extra });
const fila = (r, n) => r.filas.find((f) => f.fila === n);

console.log('Qué filas deben estar en la web');
t('solo las del administrador (después de la plantilla) con ratio de producción o administración', () => {
  const r = C.cruzar({ filas: [g(13, '*', 5000), g(69, '*', 100), g(71, '2026-11-02', 1000), g(72, '2026-11-02', 900, { ratio: 'remuneraciones' }), g(73, '2026-11-03', 0)], web: [], mes: '2026-11' });
  assert.equal(r.desde, 70); assert.deepEqual(r.filas.map((f) => f.fila), [71]);
});
t('sin marca «*» el administrador parte en la fila 13; ratios con tildes o guiones bajos se reconocen', () => {
  const r = C.cruzar({ filas: [g(13, '2026-11-02', 1000, { ratio: 'gasto_de_producción' }), g(14, '2026-11-02', 800, { ratio: 'gasto_de_producción_indirecto' })], web: [], mes: '2026-11' });
  assert.deepEqual(r.filas.map((f) => f.fila), [13, 14]);
});
t('una fecha de otro mes se ignora', () => assert.equal(cruce([g(71, '2026-10-30', 1000)], []).filas.length, 0));

console.log('Cruce automático');
t('mismo monto y fecha cercana: boleta; con varias opciones gana la misma cuenta y la fecha más cercana', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-07', 1000, { cuenta: 'otra' }), w('b', '2026-11-08', 1000), w('c', '2026-11-06', 1000, { cuenta: 'aseo' })]);
  assert.deepEqual([fila(r, 71).tipoCruce, fila(r, 71).gastoIds], ['boleta', ['c']]); assert.deepEqual(r.webSinPresupuesto.sort(), ['a', 'b']);
});
t('±$1 calza; la fecha admite hasta 2 días antes o después', () => {
  assert.equal(fila(cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 1001)]), 71).tipoCruce, 'boleta');
  for (const d of ['2026-11-03', '2026-11-07']) assert.equal(fila(cruce([g(71, '2026-11-05', 1000)], [w('a', d, 1000)]), 71).tipoCruce, 'boleta', d);
  for (const d of ['2026-11-02', '2026-11-08']) assert.equal(fila(cruce([g(71, '2026-11-05', 1000)], [w('a', d, 1000, { cuenta: 'otra' })]), 71).tipoCruce, null, `${d} con otra cuenta`);
});
t('tres reglas (monto, cuenta, fecha): con las 3 es «boleta»; con 2 es «parcial» para revisar; con solo el monto no se relaciona', () => {
  const unico = (web) => fila(cruce([g(71, '2026-11-05', 1000)], web), 71);
  assert.equal(unico([w('a', '2026-11-06', 1000)]).tipoCruce, 'boleta');
  assert.equal(unico([w('a', '2026-11-06', 1000, { cuenta: 'otra' })]).tipoCruce, 'parcial'); // monto + fecha
  assert.equal(unico([w('a', '2026-11-10', 1000)]).tipoCruce, 'parcial'); // monto + cuenta, fecha fuera de ±2 pero dentro de una semana
  assert.equal(unico([w('a', '2026-11-15', 1000)]).tipoCruce, null); // monto + cuenta, pero a 10 días
  assert.equal(unico([w('a', '2026-11-15', 1000, { cuenta: 'otra' })]).tipoCruce, null); // solo el monto
  assert.equal(unico([w('a', '2026-11-05', 1300)]).tipoCruce, null); // sin monto no hay pareja
});
t('gana la línea que cumple más reglas, aunque otra llegue antes en la lista', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 1000, { cuenta: 'otra' }), w('b', '2026-11-06', 1000), w('c', '2026-11-05', 1000, { cuenta: 'otra' })]);
  assert.deepEqual(fila(r, 71).gastoIds, ['b']); assert.equal(fila(r, 71).tipoCruce, 'boleta');
});
t('a igual puntaje gana la fecha más cercana', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-07', 1000), w('b', '2026-11-06', 1000), w('c', '2026-11-04', 1000)]);
  assert.deepEqual(fila(r, 71).gastoIds.length, 1); assert.ok(['b', 'c'].includes(fila(r, 71).gastoIds[0]));
});
t('una pareja perfecta no se la lleva otro gasto parecido que viene antes (colación todos los días)', () => {
  // gastos del 1 y del 2, pero en la web solo está la boleta del 2: debe quedar con el gasto del 2, no con el del 1
  const r = cruce([g(71, '2026-11-01', 15000), g(72, '2026-11-02', 15000)], [w('a', '2026-11-02', 15000)]);
  assert.deepEqual([fila(r, 71).tipoCruce, fila(r, 72).tipoCruce, fila(r, 72).gastoIds], [null, 'boleta', ['a']]);
  // y con dos boletas (1 y 3) cada gasto toma la suya
  const r2 = cruce([g(71, '2026-11-02', 15000), g(72, '2026-11-03', 15000)], [w('a', '2026-11-03', 15000), w('b', '2026-11-02', 15000)]);
  assert.deepEqual([fila(r2, 71).gastoIds, fila(r2, 72).gastoIds], [['b'], ['a']]);
});
t('una pareja de 3 reglas le gana a una de 2 incluso entre gastos distintos', () => {
  const r = cruce([g(71, '2026-11-05', 1000, { cuenta: 'otra' }), g(72, '2026-11-05', 1000)], [w('a', '2026-11-05', 1000)]);
  assert.deepEqual([fila(r, 72).gastoIds, fila(r, 71).tipoCruce], [['a'], null]);
});
t('cada línea de la web se usa una sola vez', () => {
  const r = cruce([g(71, '2026-11-05', 1000), g(72, '2026-11-05', 1000)], [w('a', '2026-11-05', 1000)]);
  assert.equal(r.filas.filter((f) => f.tipoCruce).length, 1);
});
t('un gasto contra la suma de varias líneas de la misma boleta', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 600, { documento: 'D1', cuenta: 'x' }), w('b', '2026-11-05', 400, { documento: 'D1', cuenta: 'y' })]);
  assert.deepEqual([fila(r, 71).tipoCruce, fila(r, 71).gastoIds.sort()], ['suma', ['a', 'b']]);
});
t('una línea de monto parecido (hasta 2%, o $500 sin pasar el 10%) del mismo día: aprox', () => {
  assert.equal(fila(cruce([g(71, '2026-11-05', 10000)], [w('a', '2026-11-05', 10150)]), 71).tipoCruce, 'aprox');
  assert.equal(fila(cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 1090)]), 71).tipoCruce, 'aprox');
  assert.equal(fila(cruce([g(71, '2026-11-05', 10000)], [w('a', '2026-11-05', 10900)]), 71).tipoCruce, null);
});
t('lo que queda sin relacionar recibe sugerencias de monto parecido, sin pasarse de 3', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-20', 1200), w('b', '2026-11-21', 900), w('c', '2026-11-22', 1100), w('d', '2026-11-23', 1250), w('e', '2026-11-24', 5000)]);
  assert.equal(fila(r, 71).tipoCruce, null); assert.equal(fila(r, 71).sugerencias.length, 3); assert.ok(!fila(r, 71).sugerencias.includes('e'));
});

console.log('Correlativo escrito en el Excel (columna N)');
t('se relaciona por el N° de documento aunque el monto y la fecha no coincidan', () => {
  const r = cruce([g(71, '2026-11-05', 1000, { correlativo: '7982' })], [w('a', '2026-11-25', 4321, { numeroDocumento: 7982 })]);
  assert.deepEqual([fila(r, 71).tipoCruce, fila(r, 71).gastoIds], ['correlativo', ['a']]);
});
t('varios correlativos en una celda («3033, 3035») relacionan varias líneas', () => {
  const r = cruce([g(71, '2026-11-05', 1000, { correlativo: '3033, 3035' })], [w('a', '2026-11-05', 600, { numeroDocumento: 3033 }), w('b', '2026-11-05', 400, { numeroDocumento: 3035 })]);
  assert.deepEqual(fila(r, 71).gastoIds.sort(), ['a', 'b']);
});
t('«OK», «NO ESTA APP» y celdas vacías no son correlativos; un número que no existe en la web no relaciona nada', () => {
  for (const c of ['OK', 'ok', 'NO ESTA APP', 'NO ESTA EN APP', '']) assert.deepEqual(C.correlativosDe(c), []);
  assert.deepEqual(C.correlativosDe(7982), [7982]); assert.deepEqual(C.correlativosDe('3033 / 3035'), [3033, 3035]); assert.deepEqual(C.correlativosDe('3033 y 3035'), [3033, 3035]);
  assert.equal(fila(cruce([g(71, '2026-11-05', 1000, { correlativo: '9999' })], [w('a', '2026-11-05', 50, { numeroDocumento: 1 })]), 71).tipoCruce, null);
});
t('dos filas con el mismo correlativo (colación y uber en una boleta) quedan con las mismas líneas', () => {
  const r = cruce([g(71, '2026-11-05', 600, { correlativo: '7982' }), g(72, '2026-11-05', 400, { correlativo: '7982' })], [w('a', '2026-11-05', 1000, { numeroDocumento: 7982 })]);
  assert.deepEqual([fila(r, 71).gastoIds, fila(r, 72).gastoIds], [['a'], ['a']]);
});
t('el correlativo manda sobre el cruce por monto: no le quita su línea a otro gasto', () => {
  const r = cruce([g(71, '2026-11-05', 1000), g(72, '2026-11-05', 1000, { correlativo: '55' })], [w('a', '2026-11-05', 1000, { numeroDocumento: 55 }), w('b', '2026-11-05', 1000, { numeroDocumento: 56 })]);
  assert.deepEqual([fila(r, 72).gastoIds, fila(r, 71).gastoIds], [['a'], ['b']]);
});

console.log('Decisiones del analista');
const firmaDe = (x) => ({ fila: x.fila, fecha: x.fecha, monto: x.monto, detalle: x.proveedor });
t('una relación a mano manda sobre el cruce automático y reserva sus líneas', () => {
  const r = cruce([g(71, '2026-11-05', 1000), g(72, '2026-11-05', 2000)], [w('a', '2026-11-05', 1000)], { manuales: [{ tipo: 'relacion', ...firmaDe(g(72, '2026-11-05', 2000)), otras: [], gastoIds: ['a'] }] });
  assert.deepEqual([fila(r, 72).tipoCruce, fila(r, 72).gastoIds, fila(r, 71).tipoCruce], ['manual', ['a'], null]);
});
t('varias filas a una misma boleta: todas quedan con las mismas líneas', () => {
  const [a, b] = [g(71, '2026-11-05', 600), g(72, '2026-11-05', 400)];
  const r = cruce([a, b], [w('x', '2026-11-20', 1000)], { manuales: [{ tipo: 'relacion', ...firmaDe(a), otras: [firmaDe(b)], gastoIds: ['x'] }] });
  assert.deepEqual([fila(r, 71).gastoIds, fila(r, 72).gastoIds], [['x'], ['x']]);
});
t('si la fila se movió en el Excel, la relación la sigue por fecha, monto y detalle', () => {
  const vieja = firmaDe(g(71, '2026-11-05', 1000)); // estaba en la 71; ahora está en la 75
  const r = cruce([{ ...g(75, '2026-11-05', 1000), proveedor: 'gasto 71' }], [w('x', '2026-11-20', 1000)], { manuales: [{ tipo: 'relacion', ...vieja, otras: [], gastoIds: ['x'] }] });
  assert.deepEqual([fila(r, 75).tipoCruce, fila(r, 75).gastoIds], ['manual', ['x']]);
});
t('una relación cuya fila ya no existe, o cuyas líneas ya no están, se informa como huérfana y no rompe el cruce', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 1000)], { manuales: [
    { tipo: 'relacion', fila: 99, fecha: '2026-11-09', monto: 5, detalle: 'borrado', otras: [], gastoIds: ['a'] },
    { tipo: 'relacion', ...firmaDe(g(71, '2026-11-05', 1000)), otras: [], gastoIds: ['no-existe'] }] });
  assert.equal(r.huerfanas.length, 2); assert.match(r.huerfanas[0].motivo, /ya no está en GASTOS/); assert.match(r.huerfanas[1].motivo, /líneas de la web ya no están/); assert.equal(fila(r, 71).tipoCruce, 'boleta');
});
t('«desasociar»: el cruce automático ya no junta esa fila (ni se la sugiere) con esas líneas', () => {
  const r = cruce([g(71, '2026-11-05', 1000)], [w('a', '2026-11-05', 1000), w('b', '2026-11-05', 1000)], { manuales: [{ tipo: 'separar', ...firmaDe(g(71, '2026-11-05', 1000)), otras: [], gastoIds: ['a', 'b'] }] });
  assert.equal(fila(r, 71).tipoCruce, null); assert.deepEqual(fila(r, 71).sugerencias, []); assert.equal(r.separados.length, 1);
});
t('«no aplica» por gasto o por cuenta: la fila sale del cruce y no consume líneas de la web', () => {
  const web = [w('a', '2026-11-05', 1000)];
  const porGasto = cruce([g(71, '2026-11-05', 1000)], web, { noAplica: { cuentas: [], filas: [firmaDe(g(71, '2026-11-05', 1000))] } });
  assert.deepEqual([fila(porGasto, 71).noAplica, fila(porGasto, 71).gastoIds, porGasto.webSinPresupuesto], ['gasto', [], ['a']]);
  const porCuenta = cruce([g(71, '2026-11-05', 1000, { cuenta: 'colación_personal' })], web, { noAplica: { cuentas: ['Colación Personal '], filas: [] } });
  assert.equal(fila(porCuenta, 71).noAplica, 'cuenta');
});

console.log('Alertas');
t('montos menores a $100 en la web se avisan como sospechosos (probablemente cargados en miles)', () => {
  const r = cruce([], [w('a', '2026-11-05', 50), w('b', '2026-11-05', 100), w('c', '2026-11-05', 0)]);
  assert.deepEqual(r.sospechosos, ['a']);
});
t('la misma boleta subida dos veces a la web: repetido por folio y monto, o por día, monto y producto', () => {
  const r = cruce([], [w('a', '2026-11-05', 1000, { folio: 'F1' }), w('b', '2026-11-06', 1000, { folio: 'F1' }), w('c', '2026-11-07', 700, { producto: 'Sal' }), w('d', '2026-11-07', 700, { producto: 'sal ' }), w('e', '2026-11-07', 700, { producto: 'otro' })]);
  assert.deepEqual(r.repetidos.filter((x) => x.tipo === 'web').map((x) => x.ids), [['a', 'b'], ['c', 'd']]);
});
t('el mismo gasto anotado dos veces en GASTOS (misma fecha, monto y detalle) se avisa', () => {
  const r = cruce([{ ...g(71, '2026-11-05', 1000), proveedor: 'ASEO' }, { ...g(72, '2026-11-05', 1000), proveedor: 'aseo' }, g(73, '2026-11-05', 1000)], []);
  assert.deepEqual(r.repetidos.filter((x) => x.tipo === 'ppto'), [{ tipo: 'ppto', filas: [71, 72] }]);
});

console.log('Lectura de la hoja GASTOS');
t('lee desde la fila 13, con el encabezado en la 12, y deja las filas con fecha o con «*»', () => {
  const celdas = (o) => { const r = []; for (const [i, v] of Object.entries(o)) r[Number(i)] = v; return r; };
  const hoja = [
    celdas({ 1: 'FECHA', 4: 'MONTO TOTAL' }),
    celdas({ 1: '*', 3: 'ROYALTY', 4: 1634023.8, 8: 'gastos_de_administración_y_ventas', 9: 'royalty' }),
    celdas({}),
    celdas({ 1: new Date(Date.UTC(2026, 10, 1)), 2: 'NOVIEMBRE', 3: 'UBER PERSONAL', 4: 5200, 5: 'PAGADO', 6: 'SI', 10: 'noviembre', 8: 'gastos_de_administración_y_ventas', 9: 'uber', 11: 'EFECTIVO', 12: '0030', 13: 7982 }),
    celdas({ 1: new Date(Date.UTC(2026, 10, 2)), 3: 'PLANTILLA SIN MONTO' }),
    celdas({ 1: new Date(Date.UTC(2026, 10, 3)), 3: 'COLACION', 4: '15.000', 13: 'OK' })
  ];
  const r = X.leerGastos(hoja);
  assert.deepEqual(r.map((x) => x.fila), [13, 15, 17]);
  assert.deepEqual([r[1].fecha, r[1].proveedor, r[1].monto, r[1].cuenta, r[1].medio, r[1].folio, r[1].correlativo], ['2026-11-01', 'UBER PERSONAL', 5200, 'uber', 'EFECTIVO', '0030', '7982']);
  assert.deepEqual([r[2].monto, r[2].correlativo], [15000, 'OK']);
  assert.deepEqual([r[1].item, r[1].estatus, r[1].esteMes, r[1].mes], ['NOVIEMBRE', 'PAGADO', 'SI', 'noviembre'], 'ITEM, ESTATUS, ESTE MES y MES salen del archivo');
});

t('la fecha de Excel como número de serie se convierte sin correrse de día', () => {
  const hoja = [[], [null, 46327.0, null, 'A', 1000], [null, 46327.75, null, 'B', 500]];
  assert.deepEqual(X.leerGastos(hoja).map((x) => x.fecha), ['2026-11-01', '2026-11-01']);
});

console.log(`\n${pruebas} pruebas OK`);

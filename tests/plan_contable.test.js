// Categoría + cuenta contable (del plan) + ítem escrito, en lugar de un producto del catálogo.
const assert = require('node:assert/strict');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src');
const PC = require(path.join(SRC, 'utils/planContable.js'));
const CL = require(path.join(SRC, 'utils/clasificacion.js'));
const { validarDocumento } = require(path.join(SRC, 'utils/documentoGasto.js'));
const { calcularControl } = require(path.join(SRC, 'utils/dashboardCalculos.js'));
const { rangosPeriodo } = require(path.join(SRC, 'utils/periodos.js'));
const { iniciar, P } = require('./_appRevision');

let pruebas = 0;
let T;
const t = async (nombre, fn) => { if (T) { T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.fakes.estado.valor = 0; T.fakes.estado.documentos.length = 0; } await fn(); pruebas += 1; console.log('  ✓', nombre); };

(async () => {
  console.log('Plan contable');
  await t('son 5 categorías, con las cuentas de la planilla, tal como están escritas (tildes, guiones bajos y mayúsculas)', () => {
    assert.deepEqual(PC.categorias(), ['gasto_de_producción', 'gasto_de_producción_indirecto', 'gastos_de_administración_y_ventas', 'remuneraciones', 'gastos_de_emprendedor']);
    assert.deepEqual(PC.PLAN_CONTABLE.map((c) => c.cuentas.length), [2, 5, 34, 13, 4]);
    assert.deepEqual(PC.cuentasDe('gasto_de_producción'), ['compras', 'compras_kamver']); assert.deepEqual(PC.cuentasDe('gastos_de_emprendedor'), ['Emprendedor', 'Pasivos Admin', 'Previred Admin', 'Otros']);
    for (const [cat, cuenta] of [['gasto_de_producción_indirecto', 'bidón'], ['gastos_de_administración_y_ventas', 'máquinas_y_equipos'], ['gastos_de_administración_y_ventas', 'teléfonos'], ['gastos_de_administración_y_ventas', 'trámites'], ['remuneraciones', 'part time'], ['remuneraciones', 'garzon']]) assert.ok(PC.cuentasDe(cat).includes(cuenta), cuenta);
  });
  await t('ninguna cuenta se repite dentro de una categoría, y no hay cuentas ni categorías vacías ni con espacios sobrantes', () => {
    for (const c of PC.PLAN_CONTABLE) { assert.equal(new Set(c.cuentas).size, c.cuentas.length, c.categoria); assert.ok(c.cuentas.length > 0); assert.ok(c.cuentas.every((x) => x === x.trim() && x.length > 0)); assert.equal(c.categoria, c.categoria.trim()); }
  });
  await t('validar la clasificación: la cuenta debe existir y pertenecer a la categoría (se distingue mayúsculas y tildes)', () => {
    assert.equal(PC.validarClasificacion('gasto_de_producción', 'compras'), null); assert.equal(PC.validarClasificacion('gastos_de_emprendedor', 'Pasivos Admin'), null); assert.equal(PC.validarClasificacion('remuneraciones', 'part time'), null);
    assert.equal(PC.validarClasificacion('', 'compras'), 'selecciona la categoría'); assert.equal(PC.validarClasificacion(undefined, undefined), 'selecciona la categoría'); assert.equal(PC.validarClasificacion('gasto_de_producción', ''), 'selecciona la cuenta contable');
    assert.equal(PC.validarClasificacion('inventada', 'compras'), 'la categoría no es válida'); assert.equal(PC.validarClasificacion('gasto_de_producción', 'gas'), 'la cuenta contable no corresponde a la categoría', 'gas es de administración y ventas');
    assert.equal(PC.validarClasificacion('gasto_de_producción', 'Compras'), 'la cuenta contable no corresponde a la categoría'); assert.equal(PC.validarClasificacion('gastos_de_emprendedor', 'pasivos admin'), 'la cuenta contable no corresponde a la categoría'); assert.equal(PC.validarClasificacion('gastos_de_administración_y_ventas', 'telefonos'), 'la cuenta contable no corresponde a la categoría');
    for (const c of PC.PLAN_CONTABLE) for (const cuenta of c.cuentas) assert.equal(PC.validarClasificacion(c.categoria, cuenta), null, `${c.categoria} / ${cuenta}`);
  });

  console.log('Ítem escrito');
  await t('el mismo ítem escrito de formas distintas se reconoce igual (sin tildes, mayúsculas ni espacios de más); otra cuenta es otro grupo', () => {
    assert.equal(CL.normalizarTexto('  Cebollín   CHINO '), 'cebollin chino'); assert.equal(CL.normalizarTexto('Arriendo, noviembre!'), 'arriendo noviembre'); assert.equal(CL.normalizarTexto(null), '');
    const clave = (cuentaContable, productoNombre) => CL.claveItemDe({ cuentaContable, productoNombre });
    assert.equal(clave('compras', 'Cebollín'), clave('compras', ' cebollin ')); assert.notEqual(clave('compras', 'Cebollín'), clave('compras_kamver', 'Cebollín')); assert.notEqual(clave('compras', 'Cebollín'), clave('compras', 'Ciboulette'));
    assert.equal(CL.claveItemDe({ productoCatalogoId: 'abc123', cuentaContable: 'compras', productoNombre: 'X' }), 'abc123', 'con producto de catálogo, la clave es el producto (como siempre)');
  });
  const base = { claveDocumento: 'k1', local: 'L1', folio: '123', fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'] };
  const linea = (extra = {}) => ({ categoria: 'gasto_de_producción', cuentaContable: 'compras', item: 'Cebollín', cantidad: 2, unidadMedida: 'KG', monto: 5543, motivo: 'Reposición', ...extra });
  await t('el documento exige categoría, cuenta e ítem escrito (de 2 a 120 caracteres); el ítem se limpia', () => {
    const v = (item) => validarDocumento({ ...base, items: [item] });
    assert.equal(v(linea()).error, undefined); assert.deepEqual([v(linea({ item: '  Cebollín   chino ' })).datos.items[0].item], ['Cebollín chino']);
    assert.equal(v(linea({ categoria: '' })).error, 'Producto 1: selecciona la categoría'); assert.equal(v(linea({ cuentaContable: undefined })).error, 'Producto 1: selecciona la cuenta contable');
    assert.match(v(linea({ item: '' })).error, /Producto 1: escribe qué se compró o a qué corresponde/); assert.match(v(linea({ item: 'a' })).error, /escribe qué se compró/); assert.match(v(linea({ item: '   ' })).error, /escribe qué se compró/); assert.equal(v(linea({ item: 'ab' })).error, undefined);
    assert.equal(v(linea({ item: 'x'.repeat(120) })).error, undefined); assert.match(v(linea({ item: 'x'.repeat(121) })).error, /demasiado largo \(máximo 120 caracteres\)/); assert.match(v(linea({ item: 42 })).error, /escribe qué se compró/);
    assert.equal(v({ productoCatalogoId: 'abc', cantidad: 1, unidadMedida: 'UN', monto: 100, motivo: 'm' }).error, undefined, 'el formato antiguo sigue valiendo');
  });

  T = await iniciar();
  const { pedir } = T;
  const crear = (items, extra = {}) => pedir('POST', '/api/gastos/documento', { usuario: 'ana', cuerpo: { claveDocumento: 'doc-1', local: String(T.L1), folio: '123456', fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'], items, ...extra } });
  const guardados = () => T.base.estado.gastos;

  console.log('Guardar una boleta');
  await t('con categoría, cuenta e ítem escrito: se guardan tal cual, sin producto de catálogo, con su clave de ítem y pendiente de revisión', async () => {
    const r = await crear([linea()]); assert.equal(r.status, 201); const g = guardados()[0];
    assert.deepEqual([g.productoNombre, g.categoria, g.cuentaContable, g.productoCatalogoId, g.monto, g.estado], ['Cebollín', 'gasto_de_producción', 'compras', null, 5543, 'PENDIENTE']); assert.equal(g.claveItem, 't:compras|cebollin'); assert.equal(r.cuerpo.gastos.length, 1);
  });
  await t('una boleta puede mezclar categorías y cuentas; cada producto queda con la suya', async () => {
    const r = await crear([linea(), linea({ categoria: 'gastos_de_administración_y_ventas', cuentaContable: 'arriendo', item: 'Arriendo de noviembre', monto: 900000 }), linea({ categoria: 'remuneraciones', cuentaContable: 'part time', item: 'Reemplazo fin de semana', monto: 40000 }), linea({ categoria: 'gastos_de_emprendedor', cuentaContable: 'Otros', item: 'Varios', monto: 1000 })]);
    assert.equal(r.status, 201); assert.deepEqual(guardados().map((g) => [g.categoria, g.cuentaContable, g.productoNombre]), [['gasto_de_producción', 'compras', 'Cebollín'], ['gastos_de_administración_y_ventas', 'arriendo', 'Arriendo de noviembre'], ['remuneraciones', 'part time', 'Reemplazo fin de semana'], ['gastos_de_emprendedor', 'Otros', 'Varios']]);
    assert.equal(new Set(guardados().map((g) => g.numeroDocumento)).size, 1, 'un solo número para toda la boleta');
  });
  await t('una cuenta que no es de esa categoría, una categoría inventada o una cuenta con otra escritura se rechazan y NO se guarda nada ni se gasta un número', async () => {
    for (const [mal, texto] of [[{ cuentaContable: 'gas' }, /Producto 2: la cuenta contable no corresponde a la categoría/], [{ categoria: 'inventada' }, /Producto 2: la categoría no es válida/], [{ cuentaContable: 'Compras' }, /Producto 2: la cuenta contable no corresponde/]]) {
      const r = await crear([linea(), linea(mal)]); assert.equal(r.status, 400); assert.match(r.cuerpo.error, texto); assert.equal(guardados().length, 0, 'ni siquiera el producto válido'); assert.equal(T.fakes.estado.valor, 0);
    }
  });
  await t('falta la categoría, la cuenta o el ítem: se explica cuál, producto por producto', async () => {
    assert.equal((await crear([linea({ categoria: undefined })])).cuerpo.error, 'Producto 1: selecciona la categoría'); assert.equal((await crear([linea(), linea({ cuentaContable: '' })])).cuerpo.error, 'Producto 2: selecciona la cuenta contable'); assert.match((await crear([linea({ item: ' ' })])).cuerpo.error, /Producto 1: escribe qué se compró/);
  });
  await t('el formato antiguo (producto del catálogo) sigue funcionando, solo y mezclado con el nuevo', async () => {
    const antiguo = { productoCatalogoId: String(P.arroz), cantidad: 1, unidadMedida: 'UN', monto: 1000, motivo: 'm' };
    assert.equal((await crear([antiguo])).status, 201); let g = guardados()[0]; assert.deepEqual([g.productoNombre, g.categoria, g.cuentaContable, String(g.productoCatalogoId), g.claveItem], ['Arroz', 'gasto_de_producción', 'compras', String(P.arroz), String(P.arroz)]);
    T.base.estado.gastos.length = 0; assert.equal((await crear([antiguo, linea()], { claveDocumento: 'doc-2' })).status, 201); assert.deepEqual(guardados().map((x) => x.productoNombre), ['Arroz', 'Cebollín']);
    T.base.estado.gastos.length = 0; assert.match((await crear([{ ...antiguo, productoCatalogoId: String(P.viejo) }], { claveDocumento: 'doc-3' })).cuerpo.error, /el ítem no existe o ya no está activo/);
  });
  await t('reenviar la misma boleta no duplica nada (misma clave)', async () => {
    await crear([linea(), linea({ item: 'Otro' })]); const r = await crear([linea(), linea({ item: 'Otro' })]); assert.equal(r.status, 200); assert.equal(guardados().length, 2);
  });

  console.log('Corregir una boleta');
  const rechazada = async (productos, extra) => T.boleta({ estado: 'RECHAZADO', numero: 152, productos, extra: { motivoRechazo: 'Montos no coinciden', revisadoPor: T.U.carla._id, revisadoEn: new Date(), vecesRechazado: 1, ...(extra || {}) } });
  const corregir = (b, items) => pedir('PUT', `/api/gastos/documento/${b.id}`, { usuario: 'ana', cuerpo: { claveEdicion: 'e1', folio: '123456', fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'], items } });
  const igual = (g, extra = {}) => ({ gastoId: String(g._id), categoria: g.categoria, cuentaContable: g.cuentaContable, item: g.productoNombre, cantidad: 1, unidadMedida: 'UN', monto: g.monto, motivo: 'm', ...extra });
  await t('una línea con producto de catálogo que sigue igual conserva su vínculo y su clave; las nuevas van con ítem escrito', async () => {
    const b = await rechazada([['arroz', 1000], ['gas', 2500]]); const r = await corregir(b, [igual(b.gastos[0]), igual(b.gastos[1]), linea({ item: 'Aceite' })]); assert.equal(r.status, 200);
    const [a, gas, nuevo] = ['Arroz', 'Gas', 'Aceite'].map((n) => guardados().find((g) => g.productoNombre === n)); assert.equal(String(a.productoCatalogoId), String(P.arroz)); assert.equal(a.claveItem, String(P.arroz)); assert.equal(String(gas.productoCatalogoId), String(P.gas));
    assert.deepEqual([nuevo.productoCatalogoId, nuevo.claveItem, nuevo.categoria, nuevo.cuentaContable], [null, 't:compras|aceite', 'gasto_de_producción', 'compras']);
  });
  await t('cambiar categoría, cuenta o ítem de una línea antigua la pasa a ítem escrito (sin catálogo) con su clave nueva', async () => {
    const b = await rechazada([['arroz', 1000]]); await corregir(b, [igual(b.gastos[0], { item: 'Arroz grano largo' })]); let g = guardados()[0]; assert.deepEqual([g.productoNombre, g.productoCatalogoId, g.claveItem], ['Arroz grano largo', null, 't:compras|arroz grano largo']);
    T.base.estado.gastos.length = 0; const c = await rechazada([['arroz', 1000]]); await corregir(c, [igual(c.gastos[0], { categoria: 'gasto_de_producción_indirecto', cuentaContable: 'aseo', item: 'Arroz' })]); g = guardados()[0]; assert.deepEqual([g.categoria, g.cuentaContable, g.productoCatalogoId], ['gasto_de_producción_indirecto', 'aseo', null]);
  });
  await t('una línea antigua cuya cuenta ya no está en el plan se acepta si no se tocó; si se cambia, debe ser una cuenta válida', async () => {
    const b = await rechazada([['arroz', 1000], ['gas', 2500]], { categoria: 'cat_vieja', cuentaContable: 'cuenta_vieja' });
    assert.equal((await corregir(b, [igual(b.gastos[0]), igual(b.gastos[1], { monto: 2600 })])).status, 200, 'sin tocar su clasificación'); assert.equal(guardados()[0].cuentaContable, 'cuenta_vieja');
    // si en cambio se toca su clasificación, ya debe ser válida
    T.base.estado.gastos.length = 0; const c = await rechazada([['arroz', 1000]], { categoria: 'cat_vieja', cuentaContable: 'cuenta_vieja' });
    const malo = await corregir(c, [igual(c.gastos[0], { cuentaContable: 'otra_vieja' })]); assert.equal(malo.status, 400); assert.match(malo.cuerpo.error, /Producto 1: la categoría no es válida/); assert.equal(guardados()[0].cuentaContable, 'cuenta_vieja', 'no cambió nada');
    const bien = await corregir(c, [igual(c.gastos[0], { categoria: 'gasto_de_producción', cuentaContable: 'compras' })]); assert.equal(bien.status, 200); assert.equal(guardados()[0].cuentaContable, 'compras');
  });
  await t('al corregir, una cuenta que no corresponde a la categoría se rechaza y no cambia nada', async () => {
    const b = await rechazada([['arroz', 1000]]); const r = await corregir(b, [igual(b.gastos[0], { cuentaContable: 'gas' })]); assert.equal(r.status, 400); assert.match(r.cuerpo.error, /Producto 1: la cuenta contable no corresponde a la categoría/);
    assert.ok(guardados().every((g) => g.estado === 'RECHAZADO' && g.cuentaContable === 'compras'));
  });

  console.log('Alertas del dashboard');
  const periodo = rangosPeriodo({ mes: '2026-11' }, '2026-11-29'); const locales = [{ _id: 'A', nombre: 'KAMI A', marca: 'KAMI_SUSHI', activo: true }, { _id: 'B', nombre: 'KAMI B', marca: 'KAMI_SUSHI', activo: true }];
  const gasto = (id, local, monto, extra = {}) => ({ _id: id, local, fecha: new Date('2026-11-20'), monto, medioPago: 'EFECTIVO', categoria: 'gasto_de_producción', cuentaContable: 'compras', productoNombre: 'Cebollín', claveItem: 't:compras|cebollin', cantidad: 10, unidadMedida: 'KG', motivo: 'Motivo largo de prueba', ...extra });
  await t('el monto atípico se detecta también con ítems escritos (agrupados por cuenta + nombre normalizado)', () => {
    const r = calcularControl({ gastos: [gasto('g1', 'A', 100000)], locales, periodo, hoyISO: '2026-11-29', promediosItem: { 't:compras|cebollin': { promedio: 10000, n: 9 } } });
    assert.equal(r.atipicos.length, 1); assert.deepEqual([r.atipicos[0].item, r.atipicos[0].veces], ['Cebollín', 10]);
    assert.equal(calcularControl({ gastos: [gasto('g1', 'A', 100000)], locales, periodo, hoyISO: '2026-11-29', promediosItem: { 't:compras|otra cosa': { promedio: 10000, n: 9 } } }).atipicos.length, 0, 'otro ítem no cuenta');
  });
  await t('los gastos antiguos (sin clave de ítem) se siguen agrupando por su producto de catálogo', () => {
    const viejo = gasto('g1', 'A', 100000, { claveItem: undefined, productoCatalogoId: 'id-aceite', productoNombre: 'Aceites' });
    const r = calcularControl({ gastos: [viejo], locales, periodo, hoyISO: '2026-11-29', promediosItem: { 'id-aceite': { promedio: 10000, n: 9 } } }); assert.equal(r.atipicos.length, 1);
  });
  await t('el precio por unidad se compara entre locales aunque el ítem se haya escrito distinto ("Cebollín" / "cebollin ")', () => {
    const r = calcularControl({ gastos: [gasto('g1', 'A', 10000), gasto('g2', 'B', 30000, { productoNombre: ' cebollin ', claveItem: 't:compras|cebollin' })], locales, periodo, hoyISO: '2026-11-29' });
    assert.equal(r.precios.length, 1); assert.deepEqual([r.precios[0].minimo.precio, r.precios[0].maximo.precio, r.precios[0].localesComparados], [1000, 3000, 2]);
  });

  console.log('API del plan contable');
  await t('GET /api/catalogo/plan-contable entrega el plan a cualquier rol; categorías y cuentas incluyen siempre las del plan', async () => {
    for (const u of ['ana', 'carla', 'gero', 'seba']) { const r = await pedir('GET', '/api/catalogo/plan-contable', { usuario: u }); assert.equal(r.status, 200, u); assert.deepEqual(r.cuerpo, PC.PLAN_CONTABLE); }
    const cats = (await pedir('GET', '/api/catalogo/categorias', { usuario: 'ana' })).cuerpo; for (const c of PC.categorias()) assert.ok(cats.includes(c), c);
    const cuentas = (await pedir('GET', '/api/catalogo/cuentas-contables', { usuario: 'ana' })).cuerpo; for (const c of PC.PLAN_CONTABLE.flatMap((x) => x.cuentas)) assert.ok(cuentas.includes(c), c);
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas del plan contable y el ítem escrito OK`);
})().catch((e) => { console.error('FALLÓ:', e.message ? e.message.slice(0, 900) : e); process.exit(1); });

const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const uploadsExistia = fs.existsSync(UPLOADS);
const { normalizarFolio, validarFolio } = require(path.join(SRC, 'utils/folio.js'));

const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [LOCAL_A, LOCAL_B, ANA, BETO, ANALISTA, P_ARROZ, P_ACEITE, P_GAS, P_VIEJO] = ['a', 'b', '1', '2', '8', 'c', 'd', 'e', 'f'].map(OID);
const LOCALES = { [LOCAL_A]: 'KAMI · Providencia', [LOCAL_B]: 'Latin Pizza · Ñuñoa' };
const USUARIOS = {
  ana: { _id: ANA, rol: 'ADMINISTRADOR', nombre: 'Ana Admin', localesAsignados: [LOCAL_A] },
  beto: { _id: BETO, rol: 'ADMINISTRADOR', nombre: 'Beto Admin', localesAsignados: [LOCAL_A, LOCAL_B] },
  carla: { _id: ANALISTA, rol: 'ANALISTA', nombre: 'Carla Analista', localesAsignados: [LOCAL_A] }
};
const CATALOGO = [
  { _id: P_ARROZ, item: 'Arroz', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: P_ACEITE, item: 'Aceites', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: P_GAS, item: 'Gas', ratio: 'gastos_de_administración_y_ventas', cuentaContable: 'gas', activo: true },
  { _id: P_VIEJO, item: 'Descontinuado', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: false }
];

// ---------- modelos simulados ----------
let gastosDB; let eventosDB; let fallaHistorial; let ocultarEnPrimeraBusqueda;
const coincide = (g, f) => Object.entries(f).every(([k, v]) => {
  if (k === 'claveUnica' && v && v.$in) return v.$in.includes(g.claveUnica);
  if (v && v.$ne !== undefined) return g[k] !== v.$ne;
  return String(g[k]) === String(v);
});
const GastoFake = {
  find: async (f) => { if (ocultarEnPrimeraBusqueda) { ocultarEnPrimeraBusqueda = false; return []; } return gastosDB.filter((g) => coincide(g, f)); },
  findOne: (f) => {
    const r = gastosDB.find((g) => coincide(g, f)) || null;
    const poblado = r && { ...r, usuario: Object.values(USUARIOS).filter((u) => String(u._id) === String(r.usuario)).map((u) => ({ _id: u._id, nombre: u.nombre }))[0] || r.usuario };
    const c = { populate() { return c; }, then: (ok, err) => Promise.resolve(poblado).then(ok, err) };
    return c;
  },
  create: async (datos) => {
    if (datos.claveUnica && gastosDB.some((g) => String(g.usuario) === String(datos.usuario) && g.claveUnica === datos.claveUnica)) { const e = new Error('E11000 duplicate key'); e.code = 11000; throw e; }
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...datos };
    gastosDB.push(doc); return doc;
  }
};
GastoFake.updateMany = async () => ({});
const HistorialFake = { create: async (ev) => { if (fallaHistorial) throw new Error('falla simulada'); eventosDB.push(ev); return ev; } };
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
inyectar('models/Gasto.js', GastoFake);
const fakesCorrelativo = require('./_fakes').crearFakesCorrelativo();
inyectar('models/Contador.js', fakesCorrelativo.Contador);
inyectar('models/DocumentoGasto.js', fakesCorrelativo.DocumentoGasto);
inyectar('models/HistorialGasto.js', HistorialFake);
inyectar('models/Local.js', { findById: (id) => ({ select() { return this; }, lean: () => Promise.resolve(LOCALES[id] ? { nombre: LOCALES[id] } : null) }) });
inyectar('models/ProductoCatalogo.js', {
  find: async (f) => CATALOGO.filter((p) => f._id.$in.map(String).includes(String(p._id))),
  findById: async (id) => CATALOGO.find((p) => String(p._id) === String(id)) || null
});
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });

const app = express();
app.use(express.json());
app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));

let pruebas = 0;
const t = async (nombre, fn) => { gastosDB = []; eventosDB = []; fallaHistorial = false; ocultarEnPrimeraBusqueda = false; await fn(); pruebas += 1; console.log('  ✓', nombre); };

const doc = (extra = {}) => ({
  claveDocumento: 'doc-1', local: String(LOCAL_A), folio: '123456', fecha: '2026-10-16', medioPago: 'EFECTIVO', fotoBoletaUrl: 'http://x/foto.jpg',
  items: [
    { productoCatalogoId: String(P_ARROZ), cantidad: 5, unidadMedida: 'KG', monto: 12500, motivo: 'Se acabó el arroz' },
    { productoCatalogoId: String(P_ACEITE), cantidad: 2, unidadMedida: 'LT', monto: 8000, motivo: 'Reposición de aceite' },
    { productoCatalogoId: String(P_GAS), cantidad: 1, unidadMedida: 'UN', monto: 25000, motivo: 'Balón de gas' }
  ], ...extra
});

(async () => {
  console.log('Folio');
  await t('normalizar: "N° 001234", "Nº 1234", "Nro 1234", "Folio: 1234" y "1.234" son el mismo folio; los folios con letras se conservan', () => {
    for (const v of ['N° 001234', 'Nº 1234', 'Nro 1234', 'Nro. 1234', 'Folio: 1234', 'FOLIO 1234', '001234', '1.234', ' 1234 ']) assert.equal(normalizarFolio(v), '1234', v);
    assert.equal(normalizarFolio('F-00045'), 'F00045'); assert.equal(normalizarFolio('A1234'), 'A1234'); assert.equal(normalizarFolio('NA123'), 'NA123');
    assert.equal(normalizarFolio('000'), '0');
  });
  await t('validar: obligatorio, hasta 30 caracteres y no puede ser solo ceros', () => {
    assert.equal(validarFolio('').ok, false); assert.equal(validarFolio('   ').ok, false); assert.equal(validarFolio(null).ok, false);
    assert.equal(validarFolio('0').ok, false); assert.equal(validarFolio('0000').ok, false); assert.equal(validarFolio('---').ok, false);
    assert.equal(validarFolio('1'.repeat(31)).ok, false); assert.equal(validarFolio('1'.repeat(30)).ok, true);
    const ok = validarFolio('  N°   12345  '); assert.deepEqual([ok.ok, ok.folio, ok.clave], [true, 'N° 12345', '12345']);
  });

  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/gastos`;
  const enviar = async (cuerpo, usuario = 'ana', ruta = '/documento') => {
    const r = await fetch(base + ruta, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': usuario }, body: JSON.stringify(cuerpo) });
    return { status: r.status, cuerpo: await r.json() };
  };

  console.log('Crear un documento con varios productos');
  await t('3 productos en una boleta: se crean 3 gastos con su categoría y cuenta, el mismo folio, foto y documento', async () => {
    const { status, cuerpo } = await enviar(doc());
    assert.equal(status, 201); assert.equal(gastosDB.length, 3);
    assert.deepEqual(gastosDB.map((g) => [g.productoNombre, g.categoria, g.cuentaContable, g.monto]),
      [['Arroz', 'gasto_de_producción', 'compras', 12500], ['Aceites', 'gasto_de_producción', 'compras', 8000], ['Gas', 'gastos_de_administración_y_ventas', 'gas', 25000]]);
    assert.ok(gastosDB.every((g) => g.folio === '123456' && g.folioClave === '123456' && g.documentoId === 'doc-1' && g.fotoBoletaUrl === 'http://x/foto.jpg' && g.mes === '2026-10' && g.medioPago === 'EFECTIVO'));
    assert.deepEqual(gastosDB.map((g) => g.claveUnica), ['doc-1:0', 'doc-1:1', 'doc-1:2']);
    assert.equal(cuerpo.total, 45500); assert.equal(cuerpo.gastos.length, 3); assert.equal(cuerpo.folio, '123456');
  });
  await t('cada producto deja su registro en el historial, con el folio', async () => {
    await enviar(doc());
    assert.equal(eventosDB.length, 3);
    assert.ok(eventosDB.every((e) => e.accion === 'CREADO' && e.gasto.folio === '123456' && e.gasto.documentoId === 'doc-1' && e.localNombre === 'KAMI · Providencia' && e.realizadoPor.nombre === 'Ana Admin'));
  });
  await t('un documento de un solo producto también funciona', async () => {
    const { status } = await enviar(doc({ items: [doc().items[0]] }));
    assert.equal(status, 201); assert.equal(gastosDB.length, 1);
  });
  await t('si falla el historial, los gastos se guardan igual (201)', async () => {
    fallaHistorial = true;
    assert.equal((await enviar(doc())).status, 201); assert.equal(gastosDB.length, 3);
  });

  console.log('Validaciones');
  await t('el folio es obligatorio: falta, vacío, solo espacios o solo ceros → 400 y no se crea nada', async () => {
    for (const folio of [undefined, '', '   ', '000']) {
      const { status, cuerpo } = await enviar(doc({ folio }));
      assert.equal(status, 400); assert.match(cuerpo.error, /folio/i);
    }
    assert.equal(gastosDB.length, 0);
  });
  await t('productos: vacío, de más (31), monto o cantidad inválidos, unidad inválida o sin motivo → 400 con el número del producto', async () => {
    const base0 = doc().items[0];
    const casos = [
      [{ items: [] }, /al menos un producto/], [{ items: Array.from({ length: 31 }, () => base0) }, /hasta 30 productos/],
      [{ items: [base0, { ...base0, monto: 0 }] }, /Producto 2: ingresa un monto válido/], [{ items: [{ ...base0, cantidad: -1 }] }, /Producto 1: ingresa una cantidad válida/],
      [{ items: [{ ...base0, unidadMedida: 'CAJA' }] }, /Producto 1: unidad de medida inválida/], [{ items: [base0, base0, { ...base0, motivo: '   ' }] }, /Producto 3: ingresa el motivo/],
      [{ items: [{ ...base0, productoCatalogoId: undefined }] }, /Producto 1: selecciona la categoría/]
    ];
    for (const [extra, mensaje] of casos) { const { status, cuerpo } = await enviar(doc(extra)); assert.equal(status, 400); assert.match(cuerpo.error, mensaje); }
    assert.equal(gastosDB.length, 0);
  });
  await t('faltan datos del documento (foto, fecha inválida, medio de pago inválido, sin clave) → 400', async () => {
    for (const extra of [{ fotoBoletaUrl: undefined }, { fecha: 'mañana' }, { medioPago: 'CHEQUE' }, { claveDocumento: undefined }]) assert.equal((await enviar(doc(extra))).status, 400);
    assert.equal(gastosDB.length, 0);
  });
  await t('un producto inactivo o inexistente rechaza TODO el documento (no se crea ninguna línea)', async () => {
    const items = [...doc().items, { productoCatalogoId: String(P_VIEJO), cantidad: 1, unidadMedida: 'UN', monto: 100, motivo: 'x y z' }];
    const { status, cuerpo } = await enviar(doc({ items })); assert.equal(status, 400); assert.match(cuerpo.error, /Producto 4/); assert.equal(gastosDB.length, 0);
    assert.equal((await enviar(doc({ items: [{ ...doc().items[0], productoCatalogoId: String(OID('7')) }] }))).status, 400);
  });
  await t('permisos: sin acceso al local → 403; analista → 403', async () => {
    assert.equal((await enviar(doc({ local: String(LOCAL_B) }), 'ana')).status, 403);
    assert.equal((await enviar(doc(), 'carla')).status, 403); assert.equal(gastosDB.length, 0);
  });

  console.log('Sin duplicados');
  await t('reenviar el MISMO documento (doble toque, reintento) devuelve lo ya creado y no duplica', async () => {
    const primero = await enviar(doc());
    const segundo = await enviar(doc());
    assert.equal(primero.status, 201); assert.equal(segundo.status, 200);
    assert.equal(gastosDB.length, 3); assert.equal(eventosDB.length, 3);
    assert.deepEqual(segundo.cuerpo.gastos.map((g) => g._id), primero.cuerpo.gastos.map((g) => g._id));
  });
  await t('si el servidor cayó a la mitad (2 de 3 productos creados), el reintento crea solo el que falta', async () => {
    await enviar(doc({ items: doc().items.slice(0, 2) })); // quedan 2 líneas: doc-1:0 y doc-1:1
    const { status, cuerpo } = await enviar(doc());       // el reintento trae los 3
    assert.equal(status, 201); assert.equal(gastosDB.length, 3); assert.equal(cuerpo.gastos.length, 3); assert.equal(cuerpo.total, 45500);
    assert.deepEqual(gastosDB.map((g) => g.claveUnica).sort(), ['doc-1:0', 'doc-1:1', 'doc-1:2']);
  });
  await t('dos envíos simultáneos del mismo producto: el índice único evita la doble creación', async () => {
    await enviar(doc({ items: [doc().items[0]] })); // ya existe doc-1:0
    ocultarEnPrimeraBusqueda = true;                 // el segundo envío "no la ve" en la búsqueda inicial (carrera)
    const { status, cuerpo } = await enviar(doc({ items: [doc().items[0]] }));
    assert.equal(gastosDB.length, 1, 'sigue habiendo un solo gasto'); assert.equal(cuerpo.gastos.length, 1); assert.ok([200, 201].includes(status));
  });

  console.log('Folio repetido');
  await t('otro documento del mismo local con el mismo folio → 409 con detalle y no se crea nada', async () => {
    await enviar(doc({ claveDocumento: 'doc-A' }), 'beto');
    const antes = gastosDB.length;
    const { status, cuerpo } = await enviar(doc({ claveDocumento: 'doc-B' }), 'ana');
    assert.equal(status, 409); assert.equal(cuerpo.codigo, 'FOLIO_REPETIDO'); assert.match(cuerpo.error, /folio 123456/); assert.match(cuerpo.error, /Beto Admin/);
    assert.equal(cuerpo.existente.ingresadoPor, 'Beto Admin'); assert.equal(gastosDB.length, antes);
  });
  await t('el folio se compara normalizado: "001234", "1234" y " 1.234 " chocan entre sí', async () => {
    await enviar(doc({ claveDocumento: 'doc-A', folio: '001234' }));
    assert.equal((await enviar(doc({ claveDocumento: 'doc-B', folio: '1234' }))).status, 409);
    assert.equal((await enviar(doc({ claveDocumento: 'doc-C', folio: ' 1.234 ' }))).status, 409);
    assert.equal((await enviar(doc({ claveDocumento: 'doc-D', folio: '1235' }))).status, 201, 'un folio distinto no choca');
  });
  await t('confirmando que es otro documento, se registra igual', async () => {
    await enviar(doc({ claveDocumento: 'doc-A' }));
    const { status } = await enviar(doc({ claveDocumento: 'doc-B', confirmarFolioRepetido: true }));
    assert.equal(status, 201); assert.equal(gastosDB.length, 6);
  });
  await t('el mismo folio en OTRO local no es repetido', async () => {
    await enviar(doc({ claveDocumento: 'doc-A' }), 'ana');
    assert.equal((await enviar(doc({ claveDocumento: 'doc-B', local: String(LOCAL_B) }), 'beto')).status, 201);
  });
  await t('reintentar el mismo documento no se confunde con un folio repetido', async () => {
    await enviar(doc({ claveDocumento: 'doc-A' }));
    assert.equal((await enviar(doc({ claveDocumento: 'doc-A' }))).status, 200);
  });

  console.log('Envío antiguo (un producto)');
  await t('POST /api/gastos sigue funcionando sin folio, para las apps que aún no se actualizan', async () => {
    const { status, cuerpo } = await enviar({ claveUnica: 'viejo-1', local: String(LOCAL_A), productoCatalogoId: String(P_ARROZ), cantidad: 5, unidadMedida: 'KG', monto: 12500,
      medioPago: 'EFECTIVO', fecha: '2026-10-16', fotoBoletaUrl: 'http://x/f.jpg', motivo: 'Se acabó' }, 'ana', '');
    assert.equal(status, 201); assert.equal(gastosDB.length, 1); assert.equal(cuerpo.folio || null, null);
  });

  servidor.close();
  if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true });
  console.log(`\n${pruebas} pruebas de documentos con varios productos OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

const assert = require('node:assert/strict');
const path = require('path');
const mongoose = require('mongoose');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'secreto-de-prueba';
const SRC = path.join(__dirname, '..', 'src');
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const [ANA, DESACTIVADA, LOCAL_A, LOCAL_B] = ['1', '2', 'a', 'b'].map(OID);

// ---------- modelos simulados ----------
const usuariosDB = {
  [ANA]: { _id: ANA, nombre: 'Ana Admin', email: 'ana@x.cl', rol: 'ADMINISTRADOR', activo: true, localesAsignados: [LOCAL_A, LOCAL_B] },
  [DESACTIVADA]: { _id: DESACTIVADA, nombre: 'Dani', email: 'd@x.cl', rol: 'ADMINISTRADOR', activo: false, localesAsignados: [] }
};
const LOCALES = { [LOCAL_A]: { _id: LOCAL_A, nombre: 'KAMI · Providencia', marca: 'KAMI_SUSHI' }, [LOCAL_B]: { _id: LOCAL_B, nombre: 'Latin Pizza · Ñuñoa', marca: 'LATIN_PIZZA' } };
const UsuarioFake = {
  findById: (id) => {
    const base = usuariosDB[id] || null;
    let pobla = false;
    const c = { select() { return c; }, populate() { pobla = true; return c; },
      then: (ok, err) => Promise.resolve(base && { ...base, localesAsignados: pobla ? base.localesAsignados.map((l) => LOCALES[l]) : base.localesAsignados }).then(ok, err) };
    return c;
  }
};
const CATALOGO = [
  { _id: OID('c'), item: 'Zanahoria', detalle: '', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: OID('d'), item: 'Arroz', detalle: 'grano', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: true },
  { _id: OID('e'), item: 'Descontinuado', detalle: '', ratio: 'gasto_de_producción', cuentaContable: 'compras', activo: false }
];
const ProductoFake = {
  find: (f) => {
    let docs = CATALOGO.filter((p) => p.activo === f.activo);
    const c = { sort(campo) { docs = [...docs].sort((a, b) => a[campo].localeCompare(b[campo])); return c; },
      select(campos) { const k = campos.split(' '); docs = docs.map((p) => Object.fromEntries(k.concat('_id').map((x) => [x, p[x]]))); return c; },
      then: (ok, err) => Promise.resolve(docs).then(ok, err) };
    return c;
  }
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
inyectar('models/Usuario.js', UsuarioFake);
inyectar('models/ProductoCatalogo.js', ProductoFake);
inyectar('models/Gasto.js', {});

const app = express();
app.use(express.json());
app.use('/api/auth', require(path.join(SRC, 'routes/auth.js')));
app.use('/api/catalogo', require(path.join(SRC, 'routes/catalogo.js')));

let pruebas = 0;
const t = async (nombre, fn) => { await fn(); pruebas += 1; console.log('  ✓', nombre); };
const token = (id, opciones = { expiresIn: '1h' }) => jwt.sign({ id, rol: 'ADMINISTRADOR' }, process.env.JWT_SECRET, opciones);

(async () => {
  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api`;
  const pedir = async (ruta, tk) => { const r = await fetch(base + ruta, { headers: tk ? { authorization: `Bearer ${tk}` } : {} }); return { status: r.status, cuerpo: await r.json() }; };

  console.log('Validar y renovar la sesión (GET /auth/me)');
  await t('sesión válida: devuelve los datos al día con los locales asignados y un token NUEVO de 7 días', async () => {
    const { status, cuerpo } = await pedir('/auth/me', token(ANA));
    assert.equal(status, 200);
    assert.deepEqual([cuerpo.usuario.nombre, cuerpo.usuario.rol], ['Ana Admin', 'ADMINISTRADOR']);
    assert.deepEqual(cuerpo.usuario.localesAsignados.map((l) => l.nombre), ['KAMI · Providencia', 'Latin Pizza · Ñuñoa']);
    const dias = (jwt.verify(cuerpo.token, process.env.JWT_SECRET).exp - Math.floor(Date.now() / 1000)) / 86400;
    assert.ok(dias > 6.9 && dias <= 7, `el token nuevo dura ${dias} días`);
  });
  await t('token vencido → 401 (la app lo usa para pedir iniciar sesión de nuevo)', async () => {
    const { status, cuerpo } = await pedir('/auth/me', token(ANA, { expiresIn: -60 }));
    assert.equal(status, 401); assert.match(cuerpo.error, /inválido o expirado/);
  });
  await t('sin token, token falso o firmado con otra clave → 401', async () => {
    assert.equal((await pedir('/auth/me')).status, 401);
    assert.equal((await pedir('/auth/me', 'no-es-un-token')).status, 401);
    assert.equal((await pedir('/auth/me', jwt.sign({ id: ANA }, 'otra-clave'))).status, 401);
  });
  await t('usuario desactivado o inexistente → 401', async () => {
    assert.equal((await pedir('/auth/me', token(DESACTIVADA))).status, 401);
    assert.equal((await pedir('/auth/me', token(OID('7')))).status, 401);
  });

  console.log('Catálogo completo (GET /catalogo/completo)');
  await t('devuelve solo los ítems activos, ordenados, con lo necesario para el formulario', async () => {
    const { status, cuerpo } = await pedir('/catalogo/completo', token(ANA));
    assert.equal(status, 200);
    assert.deepEqual(cuerpo.map((p) => p.item), ['Arroz', 'Zanahoria']);
    assert.deepEqual(Object.keys(cuerpo[0]).sort(), ['_id', 'cuentaContable', 'detalle', 'item', 'ratio']);
    assert.ok(!cuerpo.some((p) => p.item === 'Descontinuado'));
  });
  await t('exige sesión', async () => { assert.equal((await pedir('/catalogo/completo')).status, 401); });

  servidor.close();
  console.log(`\n${pruebas} pruebas de sesión y catálogo OK`);
})().catch((e) => { console.error('FALLÓ:', e); process.exit(1); });

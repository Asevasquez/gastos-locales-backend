const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const express = require('express');

const SRC = path.join(__dirname, '..', 'src');
const UPLOADS = path.join(__dirname, '..', 'uploads');
const CARPETA = path.join(UPLOADS, 'boletas');
const uploadsExistia = fs.existsSync(UPLOADS);
const OID = (c) => new mongoose.Types.ObjectId(c.repeat(24));
const USUARIOS = {
  admin: { _id: OID('1'), rol: 'ADMINISTRADOR', nombre: 'Ana', localesAsignados: [] },
  master: { _id: OID('9'), rol: 'MASTER', nombre: 'Seba', localesAsignados: [] },
  analista: { _id: OID('8'), rol: 'ANALISTA', nombre: 'Carla', localesAsignados: [] }
};
const inyectar = (ruta, exports) => { const p = require.resolve(path.join(SRC, ruta)); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
for (const m of ['Gasto', 'Local', 'HistorialGasto', 'ProductoCatalogo', 'Contador', 'DocumentoGasto']) inyectar(`models/${m}.js`, {});
inyectar('middleware/auth.js', (req, res, next) => { req.usuario = USUARIOS[req.headers['x-user']]; next(); });
process.env.PUBLIC_URL = 'https://api.ejemplo.cl';

const app = express();
app.use(express.json());
app.use('/api/gastos', require(path.join(SRC, 'routes/gastos.js')));
app.use((err, req, res, next) => res.status(500).json({ error: 'Error interno del servidor' })); // igual que server.js

let pruebas = 0;
const t = async (nombre, fn) => { await fn(); pruebas += 1; console.log('  ✓', nombre); };
const archivosAntes = () => (fs.existsSync(CARPETA) ? fs.readdirSync(CARPETA) : []);

(async () => {
  const servidor = app.listen(0);
  const base = `http://127.0.0.1:${servidor.address().port}/api/gastos/foto`;
  const subir = async (contenido, { nombre = 'boleta.jpg', tipo = 'image/jpeg', usuario = 'admin', campo = 'foto' } = {}) => {
    const form = new FormData(); if (contenido !== null) form.append(campo, new Blob([contenido], { type: tipo }), nombre);
    const r = await fetch(base, { method: 'POST', headers: { 'x-user': usuario }, body: form });
    return { status: r.status, cuerpo: await r.json() };
  };
  const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]); // cabecera de un JPEG
  const nuevoArchivo = (antes) => archivosAntes().find((a) => !antes.includes(a));

  console.log('Subida de la foto de la boleta');
  await t('una imagen JPG se guarda y devuelve su dirección pública', async () => {
    const antes = archivosAntes(); const { status, cuerpo } = await subir(JPG);
    assert.equal(status, 200); const guardado = nuevoArchivo(antes);
    assert.ok(guardado && guardado.endsWith('.jpg')); assert.equal(cuerpo.url, `https://api.ejemplo.cl/uploads/boletas/${guardado}`);
    assert.deepEqual(fs.readFileSync(path.join(CARPETA, guardado)), JPG);
  });
  await t('PNG y WEBP también se aceptan, y se guardan con la extensión que corresponde', async () => {
    for (const [tipo, ext] of [['image/png', '.png'], ['image/webp', '.webp'], ['image/jpg', '.jpg'], ['image/pjpeg', '.jpg']]) {
      const antes = archivosAntes(); const { status } = await subir(JPG, { tipo, nombre: 'cualquiera' }); assert.equal(status, 200, tipo); assert.ok(nuevoArchivo(antes).endsWith(ext), tipo);
    }
  });
  await t('la extensión sale del TIPO, no del nombre: un "boleta.html" que declara ser imagen se guarda como .jpg', async () => {
    const antes = archivosAntes(); const { status } = await subir(JPG, { nombre: 'boleta.html', tipo: 'image/jpeg' });
    assert.equal(status, 200); const guardado = nuevoArchivo(antes); assert.ok(guardado.endsWith('.jpg') && !guardado.includes('html'));
  });
  await t('formatos que no son imagen (HTML, PDF, scripts, HEIC) se rechazan con un mensaje claro y NO se guardan', async () => {
    for (const [tipo, nombre] of [['text/html', 'x.html'], ['application/pdf', 'x.pdf'], ['application/javascript', 'x.js'], ['image/svg+xml', 'x.svg'], ['image/heic', 'x.heic'], ['application/octet-stream', 'x.bin']]) {
      const antes = archivosAntes(); const { status, cuerpo } = await subir(Buffer.from('<script>alert(1)</script>'), { tipo, nombre });
      assert.equal(status, 400, tipo); assert.equal(cuerpo.error, 'Formato no permitido. Sube una imagen JPG, PNG o WEBP.'); assert.deepEqual(archivosAntes(), antes, `${tipo} no debe quedar guardado`);
    }
  });
  await t('una foto de más de 8 MB responde 413 con un mensaje claro (antes era un error 500 genérico) y no queda guardada', async () => {
    const antes = archivosAntes(); const { status, cuerpo } = await subir(Buffer.alloc(8 * 1024 * 1024 + 1024, 1));
    assert.equal(status, 413); assert.equal(cuerpo.error, 'La foto pesa más de 8 MB. Usa una imagen más liviana.'); assert.deepEqual(archivosAntes(), antes);
  });
  await t('justo en el límite (8 MB) sí se acepta', async () => { assert.equal((await subir(Buffer.alloc(8 * 1024 * 1024 - 100, 1))).status, 200); });
  await t('sin archivo, o con el archivo en un campo que no es "foto" → 400 "No se recibió ninguna foto"', async () => {
    for (const intento of [await subir(null), await subir(JPG, { campo: 'archivo' })]) { assert.equal(intento.status, 400); assert.equal(intento.cuerpo.error, 'No se recibió ninguna foto'); }
  });
  await t('permisos: MASTER y ADMINISTRADOR pueden; ANALISTA no (403)', async () => {
    assert.equal((await subir(JPG, { usuario: 'master' })).status, 200); assert.equal((await subir(JPG, { usuario: 'admin' })).status, 200);
    const antes = archivosAntes(); assert.equal((await subir(JPG, { usuario: 'analista' })).status, 403); assert.deepEqual(archivosAntes(), antes);
  });

  servidor.close();
  if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); else for (const a of archivosAntes()) fs.unlinkSync(path.join(CARPETA, a));
  console.log(`\n${pruebas} pruebas de subida de fotos OK`);
})().catch((e) => { console.error('FALLÓ:', e); if (!uploadsExistia) fs.rmSync(UPLOADS, { recursive: true, force: true }); process.exit(1); });

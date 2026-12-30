// «Revisar fotos» sin Python: las reglas (traducción de reglas_boletas.py) y el lector de fotos (descarga segura + OCR en Node).
// Las reglas se comparan con lo que daba la versión Python: los 18 casos del paquete TI y 600 casos más calculados con el código original.
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { evaluar } = require('../src/utils/reglasBoletas');
const { crearLector, bajar, hostsDe, Invalido } = require('../src/services/lectorFotos');

let pruebas = 0;
const t = async (nombre, fn) => { await fn(); pruebas += 1; console.log('  ✓', nombre); };
const foto = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', 'fotos', n));

const B = 'RUT: 11.111.111-1 | BOLETA ELECTRONICA | N° 40211 | FECHA: 05/12/2026 | TOTAL: | $12.990 | WWW.SII.CL';
const D = { folio: '40211', fecha: '2026-12-05', total: 12990 };
const CASOS = [ // nombre, documento, texto, lo que debe salir (los mismos de pruebas/probar_reglas.py)
  ['todo coincide', D, B, { tipo: 'boleta', grupo: 'lista', problemas: [] }],
  ['otra fecha', { ...D, fecha: '2026-12-03' }, B, { grupo: 'problema', fecha_leida: '2026-12-05' }],
  ['otro monto', { ...D, total: 1299 }, B, { grupo: 'problema', monto_ok: false }],
  ['escrito en miles', { ...D, total: 13 }, B, { grupo: 'problema' }],
  ['folio distinto: a mirar', { ...D, folio: '99999' }, B, { grupo: 'ver', folio_ok: false }],
  ['folio con ceros', { ...D, folio: '0040211' }, B, { grupo: 'lista' }],
  ['redondeo del efectivo', { ...D, total: 12992 }, B, { monto_ok: true }],
  ['fecha de la cámara no cuenta', D, `${B.replace('FECHA: 05/12/2026', '')} | GALAXY A55 5G | 07 DE DICIEMBRE DE 2026 19:16`, { grupo: 'ver', fecha_leida: '' }],
  ['vale a mano sin contacto', { folio: '655', fecha: '2026-12-11', total: 25000 }, 'VALE POR | 25.000 | N° 00655 | DIA | MES | ANO | FIRMA', { tipo: 'mano', grupo: 'mano', contacto: false }],
  ['vale a mano con contacto', { folio: '655', fecha: '2026-12-11', total: 25000 }, 'VALE POR | 25.000 | FONO 900000000 | FIRMA', { grupo: 'mano', contacto: true }],
  ['viaje terminado', { folio: '1', fecha: '2026-12-12', total: 6480 }, 'VIAJE FINALIZADO | 12 DIC 2026 | CONDUCTOR | TOTAL PAGADO | $6.480', { tipo: 'app', grupo: 'ver', problemas: [] }],
  ['viaje de madrugada, fecha del turno', { folio: '1', fecha: '2026-12-11', total: 6480 }, 'VIAJE FINALIZADO | 12 DIC 2026 | 1:14 A.M. | CONDUCTOR | TOTAL PAGADO | $6.480', { grupo: 'ver', fecha_ok: true, madrugada: true, problemas: [] }],
  ['viaje de la tarde siguiente', { folio: '1', fecha: '2026-12-11', total: 6480 }, 'VIAJE FINALIZADO | 12 DIC 2026 | 1:14 PM | CONDUCTOR | TOTAL PAGADO | $6.480', { grupo: 'problema', madrugada: false }],
  ['madrugada de dos días después', { folio: '1', fecha: '2026-12-10', total: 6480 }, 'VIAJE FINALIZADO | 12 DIC 2026 | 01:14 | CONDUCTOR | TOTAL PAGADO | $6.480', { grupo: 'problema', madrugada: false }],
  ['boleta del día siguiente: no aplica', { ...D, fecha: '2026-12-04' }, `${B} | 00:30`, { grupo: 'problema', madrugada: false }],
  ['viaje sin terminar', { folio: '1', fecha: '2026-12-12', total: 6480 }, 'TU VIAJE ACTUAL | CONDUCTOR EN CAMINO | CANCELAR VIAJE | CLP 6.480', { tipo: 'app', grupo: 'problema' }],
  ['dos boletas suman', { folio: '1', fecha: '2026-12-14', total: 2300 }, 'BOLETA ELECTRONICA | TOTAL $1.300 || BOLETA ELECTRONICA | TOTAL $1.000', { tipo: 'varios', suma_ok: true, grupo: 'ver' }],
  ['ticket que no es boleta', { folio: '4411', fecha: '2026-12-13', total: 3900 }, 'COMPROBANTE DE VENTA | TARJETA DE DEBITO | 13/12/2026 | OPERACION 4411 | TOTAL $3.900 | APROBADO', { tipo: 'ticket', grupo: 'ver' }],
  ['foto sin documento', D, 'MESA', { tipo: 'sin_doc', grupo: 'problema' }]
];

const respuesta = (cuerpo, status = 200) => new Response(cuerpo, { status });

(async () => {
  console.log('Reglas');
  for (const [nombre, doc, texto, espera] of CASOS) {
    await t(nombre, () => {
      const r = evaluar(doc, texto);
      for (const [k, v] of Object.entries(espera)) assert.deepEqual(r[k], v, `${nombre}: ${k}`);
    });
  }
  // Las reglas se corrigieron en dos cosas respecto del Python original (ver «Cambios a propósito»); en lo demás son idénticas.
  await t('casos calculados con el código Python original dan exactamente lo mismo, salvo los dos cambios a propósito', () => {
    const casos = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'reglas_python.json'), 'utf8'));
    assert.ok(casos.length >= 600);
    let cambiados = 0;
    for (const c of casos) {
      const r = evaluar(c.doc, c.texto);
      const totalChico = Math.round(Number(c.doc.total) || 0) < 100;
      const listaConAviso = c.r.grupo === 'lista' && c.r.problemas.length > 0;
      if (totalChico || listaConAviso) { cambiados += 1; assert.notEqual(r.grupo, 'lista', 'ya no queda «lista»'); continue; }
      assert.deepEqual(r, c.r, `${JSON.stringify(c.doc)} ${c.texto.slice(0, 120)}`);
    }
    assert.ok(cambiados > 0 && cambiados < casos.length / 2);
  });
  console.log('Cambios a propósito');
  const BOLETA_6700 = 'R.U.T.: 14545208-2 | BOLETA ELECTRONICA | N° 117197 | DAVID ALEXIS VIGUERA | Compra | $ 5.630 | IVA 19% | $ 1.070 | Total | $ 6.700 | Forma de pago | Efectivo | Fecha de emision 06/11/26 13:49:11 | Verifique documento en www.sii.cl | Res. 80 del 2014';
  await t('boleta de $6.700 ingresada como $6: el «06» de la fecha no cuenta como monto, y no queda en «lista»', () => {
    const r = evaluar({ folio: '117197', fecha: '2026-11-06', total: 6 }, BOLETA_6700);
    assert.deepEqual([r.tipo, r.monto_ok, r.folio_ok, r.fecha_ok, r.grupo], ['boleta', false, true, true, 'problema']);
    assert.match(r.problemas[0], /escrito en miles/); assert.equal(r.motivo, 'Monto no cuadra con el documento');
  });
  await t('la misma boleta con el monto correcto sí queda en «lista»', () => assert.equal(evaluar({ folio: '117197', fecha: '2026-11-06', total: 6700 }, BOLETA_6700).grupo, 'lista'));
  await t('un total menor a $100 nunca coincide, ni por el redondeo del efectivo', () => {
    assert.equal(evaluar({ folio: '117197', fecha: '2026-11-06', total: 95 }, 'BOLETA ELECTRONICA | N° 117197 | TOTAL $100 | 06/11/2026 | www.sii.cl').monto_ok, false);
  });

  console.log('Lector de fotos');
  const DOC = { folio: '40387', fecha: '2026-12-06', total: 4500 };
  const FOTO = 'https://fotos.example.com/a.jpg';
  const hosts = hostsDe('fotos.example.com, Otro.Example.com');
  await t('FOTOS_HOSTS: separa por coma, sin espacios ni mayúsculas', () => assert.deepEqual([...hosts], ['fotos.example.com', 'otro.example.com']));
  for (const u of ['https://otro-dominio.com/a.jpg', 'http://fotos.example.com/a.jpg', 'http://127.0.0.1/a', 'file:///c:/x', 'no es una dirección', 'https://fotos.example.com.malo.com/a.jpg']) {
    await t(`dirección no permitida: ${u}`, async () => {
      let llamado = false;
      await assert.rejects(bajar(u, { hosts, fetchFn: async () => { llamado = true; return respuesta('x'); } }), Invalido);
      assert.equal(llamado, false, 'ni siquiera se hace la petición');
    });
  }
  await t('no sigue redirecciones (evita saltar a otra dirección)', async () => {
    let pedido;
    await assert.rejects(bajar(FOTO, { hosts, fetchFn: async (url, opt) => { pedido = opt; return respuesta(null, 302); } }), /302/);
    assert.equal(pedido.redirect, 'manual');
  });
  await t('respuesta distinta de 200 es error', async () => assert.rejects(bajar(FOTO, { hosts, fetchFn: async () => respuesta('no', 404) }), /404/));
  await t('foto de más de 20 MB: se corta', async () => {
    const grande = Buffer.alloc(21 * 1024 * 1024, 1);
    await assert.rejects(bajar(FOTO, { hosts, fetchFn: async () => respuesta(grande) }), /pesa demasiado/);
  });
  await t('baja una foto normal', async () => {
    const b = await bajar(FOTO, { hosts, fetchFn: async () => respuesta(foto('102_1.jpg')) });
    assert.deepEqual(b, foto('102_1.jpg'));
  });

  // fotos guardadas en este mismo servidor: se leen del disco, sin ninguna petición de red
  const carpeta = path.join(__dirname, 'fixtures', 'fotos');
  const propio = { hosts, hostPropio: 'api.pcm.test', carpeta, fetchFn: async () => { throw new Error('no debe usar la red'); } };
  await t('foto de este servidor: se lee del disco, sin red', async () => assert.deepEqual(await bajar('https://api.pcm.test/uploads/boletas/102_1.jpg', propio), foto('102_1.jpg')));
  await t('foto de este servidor con PUBLIC_URL http y puerto', async () => assert.deepEqual(await bajar('http://localhost:5001/uploads/boletas/101_1.jpg', { ...propio, hostPropio: 'localhost:5001' }), foto('101_1.jpg')));
  await t('foto de este servidor que no existe: error (se reintenta luego)', async () => assert.rejects(bajar('https://api.pcm.test/uploads/boletas/no-existe.jpg', propio), /no está en el servidor/));
  await t('no se puede salir de la carpeta de boletas', async () => {
    for (const u of ['https://api.pcm.test/uploads/boletas/..%2F..%2Fpackage.json', 'https://api.pcm.test/uploads/boletas/%2e%2e', 'https://api.pcm.test/uploads/boletas/.env']) await assert.rejects(bajar(u, propio), Error, u);
  });
  await t('otro dominio con la misma ruta no se lee del disco', async () => assert.rejects(bajar('https://malo.com/uploads/boletas/102_1.jpg', propio), Invalido));
  await t('crearLector con publicUrl lee del disco', async () => {
    const l = crearLector({ publicUrl: 'https://api.pcm.test', carpeta, motor: { leer: async (b) => `BOLETA ELECTRONICA ${b.length}` }, fetchFn: propio.fetchFn });
    const r = await l.evaluar(DOC, ['https://api.pcm.test/uploads/boletas/102_1.jpg']);
    assert.ok(r.texto.includes(String(foto('102_1.jpg').length)));
  });

  const motorFalso = (texto) => ({ llamadas: [], leer(b) { this.llamadas.push(b.length); return Promise.resolve(typeof texto === 'function' ? texto(this.llamadas.length) : texto); } });
  const lectorCon = (motor, fetchFn = async () => respuesta(foto('102_1.jpg'))) => crearLector({ hosts, motor, fetchFn });
  await t('evaluar: junta varias fotos con « || » y aplica las reglas al texto completo', async () => {
    const m = motorFalso((n) => (n === 1 ? 'BOLETA ELECTRONICA | TOTAL $1.300' : 'BOLETA ELECTRONICA | TOTAL $1.000'));
    const r = await lectorCon(m).evaluar({ folio: '1', fecha: '2026-12-14', total: 2300 }, [FOTO, FOTO]);
    assert.equal(r.texto, 'BOLETA ELECTRONICA | TOTAL $1.300 || BOLETA ELECTRONICA | TOTAL $1.000');
    assert.equal(r.suma_ok, true); assert.equal(r.tipo, 'varios'); assert.equal(m.llamadas.length, 2);
  });
  await t('evaluar: sin fotos queda «problema» (no se ve un documento)', async () => assert.equal((await lectorCon(motorFalso('')).evaluar(DOC, [])).grupo, 'problema'));
  await t('evaluar: más de 8 fotos es inválido', async () => assert.rejects(lectorCon(motorFalso('')).evaluar(DOC, Array(9).fill(FOTO)), Invalido));
  await t('evaluar: dirección fuera de FOTOS_HOSTS es inválida y no lee nada', async () => {
    const m = motorFalso('x'); await assert.rejects(lectorCon(m).evaluar(DOC, ['https://otro.com/a.jpg']), Invalido); assert.equal(m.llamadas.length, 0);
  });
  await t('documento: sin documento, fecha mala o total mal escrito son inválidos', async () => {
    const l = lectorCon(motorFalso(''));
    for (const d of [undefined, { ...DOC, fecha: 'ayer' }, { ...DOC, fecha: '2026-02-31' }, { ...DOC, total: 'abc' }, { ...DOC, total: null }, { ...DOC, fecha: undefined }]) await assert.rejects(l.reglas(d, ''), Invalido);
  });
  await t('reglas: mismo texto, otro monto -> «problema»', async () => {
    const l = lectorCon(motorFalso(''));
    assert.equal((await l.reglas(D, B)).grupo, 'lista'); assert.equal((await l.reglas({ ...D, total: 9999 }, B)).grupo, 'problema');
  });
  await t('un error del OCR (imagen dañada) sale como error para que el proceso reintente', async () => {
    const m = { leer: () => Promise.reject(new Error('imagen dañada')) };
    await assert.rejects(lectorCon(m).evaluar(DOC, [FOTO]), /imagen dañada/);
  });

  // OCR de verdad (hilo aparte + onnxruntime) sobre fotos de la demo; se salta si este equipo no tiene el motor instalado
  let motorReal = null;
  try { require.resolve('@gutenye/ocr-node'); require.resolve('sharp'); motorReal = require('../src/services/lectorFotos').crearMotorOcr({ hilos: 2 }); } catch { /* sin motor */ }
  if (!motorReal) console.log('  - OCR real: omitido (falta @gutenye/ocr-node)');
  else {
    const real = crearLector({ hosts, motor: motorReal, fetchFn: async () => respuesta(foto('102_1.jpg')) });
    await t('OCR real: lee la foto de la demo y queda en «lista»', async () => {
      const r = await real.evaluar(DOC, [FOTO]);
      assert.equal(r.grupo, 'lista', JSON.stringify(r)); assert.ok(r.texto.length > 70);
    });
    await t('OCR real: dos fotos seguidas (una sola a la vez, mismo hilo)', async () => {
      const l = crearLector({ hosts, motor: motorReal, fetchFn: async (u) => respuesta(foto('101_1.jpg')) });
      const r = await l.evaluar({ folio: '40211', fecha: '2026-12-05', total: 12990 }, [FOTO, FOTO]);
      assert.ok(r.texto.includes(' || ')); assert.equal(r.tipo, 'varios'); // dos títulos de boleta = varios documentos, igual que en Python
    });
    await t('OCR real: una imagen dañada falla sin tumbar el servidor', async () => {
      const l = crearLector({ hosts, motor: motorReal, fetchFn: async () => respuesta(Buffer.from('esto no es una imagen')) });
      await assert.rejects(l.evaluar(DOC, [FOTO]));
      const ok = crearLector({ hosts, motor: motorReal, fetchFn: async () => respuesta(foto('102_1.jpg')) });
      assert.equal((await ok.evaluar(DOC, [FOTO])).grupo, 'lista'); // el hilo sigue vivo
    });
    await motorReal.cerrar();
  }
  console.log(`\n${pruebas} pruebas del lector de fotos OK`);
})().catch((e) => { console.error(e); process.exit(1); });

// «Revisar fotos»: la cola con la lectura de cada foto, los repetidos, el proceso que lee y la decisión (aprobar / rechazar).
const assert = require('node:assert/strict');
const path = require('path');
const { iniciar } = require('./_appRevision');
const { versionDe, datosDe, marcarRepetidos, variantesFolio, huellaTexto } = require('../src/utils/revisionFotos');

let pruebas = 0;
let T;
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.lecturas.docs.length = 0;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};

// Lo que respondería el lector de fotos (OCR + reglas)
const lectura = (extra = {}) => ({ tipo: 'boleta', monto_ok: true, folio_ok: true, fecha_ok: true, fecha_leida: '', totales_leidos: [3500], contacto: false, suma_ok: false, madrugada: false, grupo: 'lista', problemas: [], motivo: '', texto: 'BOLETA ELECTRONICA N 123456 TOTAL 3.500 '.repeat(4), ...extra });

(async () => {
  T = await iniciar();
  const { pedir, boleta } = T;
  const { procesarRonda } = require(path.join(__dirname, '../src/jobs/lecturaFotos.js'));
  const ver = (usuario, q = '') => pedir('GET', `/api/gastos/revision-fotos${q}`, { usuario });
  const resumen = (usuario) => pedir('GET', '/api/gastos/revision-fotos/resumen', { usuario });
  const decidir = (usuario, documentos, decision = 'APROBAR', motivo) => pedir('POST', '/api/gastos/revision-fotos/decidir', { usuario, cuerpo: { decision, motivo, documentos } });
  const estado = (b) => T.base.estado.gastos.filter((g) => b.gastos.some((x) => String(x._id) === String(g._id))).map((g) => g.estado);
  // un cliente de mentira del servicio: responde según la boleta (por su folio) y cuenta las llamadas
  const cliente = (resp = {}) => {
    const llamadas = { evaluar: [], reglas: [] };
    return { llamadas, evaluar: async (d, f) => { llamadas.evaluar.push({ d, f }); if (resp.falla) throw new Error('el servicio respondió 502'); return typeof resp.eval === 'function' ? resp.eval(d, f) : lectura({ texto: `BOLETA ELECTRONICA N ${d.folio} TOTAL ${d.total} FECHA ${d.fecha} `.repeat(3) }); }, reglas: async (d, texto) => { llamadas.reglas.push({ d, texto }); const { texto: _, ...r } = lectura(resp.reglas || {}); return r; } };
  };
  const leer = (c, extra) => procesarRonda({ lector: c, porRonda: 60, paralelo: 2, ...extra });

  console.log('Reglas puras');
  await t('la huella cambia con el folio, el total, la fecha o las fotos; los repetidos se marcan por folio y total o por la misma foto', async () => {
    const d = { folio: '12345', total: 3500, fecha: new Date('2026-11-20T00:00:00Z'), fotosBoletaUrls: ['https://x/1.jpg'] };
    const v = versionDe(datosDe(d));
    for (const cambio of [{ folio: '12346' }, { total: 3600 }, { fecha: new Date('2026-11-21T00:00:00Z') }, { fotosBoletaUrls: ['https://x/2.jpg'] }]) assert.notEqual(versionDe(datosDe({ ...d, ...cambio })), v);
    assert.equal(versionDe(datosDe({ ...d })), v);
    assert.deepEqual(variantesFolio('0012345').slice(0, 3), ['12345', '012345', '0012345']); assert.deepEqual(variantesFolio('123'), []);
    const a = { id: 'a', localId: 'L', numero: 1, folio: '0040387', total: 1000, grupo: 'lista', problemas: [], motivo: '', huella: null };
    const b = { id: 'b', localId: 'L', numero: 2, folio: '40387', total: 1000, grupo: 'lista', problemas: [], motivo: '', huella: null };
    const c = { id: 'c', localId: 'M', numero: 3, folio: '40387', total: 1000, grupo: 'lista', problemas: [], motivo: '', huella: null };
    const foto = { id: 'd', localId: 'L', numero: 4, folio: '9', total: 5, grupo: 'lista', problemas: [], motivo: '', huella: huellaTexto('x'.repeat(90)) };
    const foto2 = { ...foto, id: 'e', numero: 5 };
    marcarRepetidos([a, b, c, foto, foto2], [{ id: 'z', localId: 'L', numero: 9, folio: '40387', total: 1000, estado: 'APROBADO' }]);
    assert.deepEqual([a.grupo, b.grupo, c.grupo], ['problema', 'problema', 'lista'], 'otro local: no cuenta'); assert.equal(a.motivo, 'Boleta repetida'); assert.match(a.problemas[0], /Mismo folio y monto que la n° 2 \(pendiente\), 9 \(ya aprobada\)/);
    assert.deepEqual([foto.grupo, foto2.grupo], ['problema', 'problema']); assert.match(foto.problemas[0], /misma foto que la n° 5/);
  });

  console.log('La cola');
  await t('sin lecturas todo está «sin leer»; no aparece lo que subió uno mismo ni lo de otros locales; el administrador no entra', async () => {
    const b1 = await boleta({ usuario: 'ana' }); await boleta({ usuario: 'carla', productos: [['arroz', 900]] }); await boleta({ usuario: 'cris', local: T.L2, productos: [['gas', 700]] });
    const r = await ver('carla'); assert.equal(r.status, 200); assert.deepEqual(r.cuerpo.documentos.map((d) => [d.id, d.grupo, d.total]), [[b1.id, 'sin_leer', 3500]]);
    assert.equal(r.cuerpo.motivos[0], 'Monto no cuadra con el documento');
    assert.equal((await ver('ana')).status, 403); assert.equal((await resumen('ana')).status, 403); assert.equal((await decidir('ana', [{ id: b1.id, version: 'x' }])).status, 403);
    const g = (await resumen('gero')).cuerpo; assert.deepEqual([g.total.pendientes, g.locales.length, g.total.porGrupo.sin_leer], [3, 2, 3]);
    const sb = (await resumen('seba')).cuerpo; assert.equal(sb.total.pendientes, 3); assert.equal(sb.lecturaActiva, false);
    assert.equal((await ver('dani')).cuerpo.documentos.length, 1, 'cada analista ve su local');
  });
  await t('el proceso lee las pendientes sin lectura y la boleta cae en su grupo, con lo leído', async () => {
    const b = await boleta({ usuario: 'ana', productos: [['arroz', 3500]] }); const c = cliente({ eval: () => lectura({ grupo: 'problema', tipo: 'boleta', monto_ok: false, totales_leidos: [4200], problemas: ['El documento dice $4.200'], motivo: 'Monto no cuadra con el documento' }) });
    const r = await leer(c); assert.deepEqual([r.leidas, r.fallidas, r.pendientes], [1, 0, 0]);
    assert.deepEqual(c.llamadas.evaluar[0], { d: { folio: '123456', fecha: '2026-11-20', total: 3500 }, f: ['https://x/1.jpg'] });
    const d = (await ver('carla', '?grupo=problema')).cuerpo.documentos[0]; assert.equal(d.id, b.id);
    assert.deepEqual([d.monto_ok, d.totales_leidos, d.problemas, d.motivo], [false, [4200], ['El documento dice $4.200'], 'Monto no cuadra con el documento']); assert.ok(d.texto.length > 0 && d.leidoEn);
    const rs = (await resumen('carla')).cuerpo; assert.deepEqual([rs.total.porGrupo.problema, rs.total.porGrupo.sin_leer], [1, 0]); assert.ok(rs.ultimaLectura);
    assert.equal((await ver('carla', '?grupo=lista')).cuerpo.total, 0);
  });
  await t('una lectura «lista» que trae un aviso rojo se muestra como «con problema»', async () => {
    const b = await boleta({ usuario: 'ana', productos: [['arroz', 3500]] });
    await leer(cliente({ eval: () => lectura({ grupo: 'lista', problemas: ['Ingresaron $6: parece escrito en miles'], motivo: 'Monto no cuadra con el documento' }) }));
    assert.equal((await ver('carla', '?grupo=lista')).cuerpo.total, 0);
    const d = (await ver('carla', '?grupo=problema')).cuerpo.documentos[0]; assert.equal(d.id, b.id);
  });
  await t('si cambian las reglas, las lecturas guardadas se recalculan con su texto (sin leer las fotos otra vez)', async () => {
    const { recalcularReglas } = require(path.join(__dirname, '../src/jobs/lecturaFotos.js'));
    const b = await boleta({ usuario: 'ana', productos: [['arroz', 6]], folio: '117197' });
    const texto = 'R.U.T.: 14545208-2 | BOLETA ELECTRONICA | N° 117197 | DAVID ALEXIS VIGUERA | Compra | $ 5.630 | IVA 19% | $ 1.070 | Total | $ 6.700 | Forma de pago | Efectivo | Fecha de emision 20/11/26 13:49:11 | Verifique documento en www.sii.cl | Res. 80 del 2014';
    await leer(cliente({ eval: () => ({ ...lectura({ grupo: 'lista' }), texto }) }));
    const l = T.lecturas.docs[0]; assert.equal(l.documentoId, b.id);
    l.reglasV = 1; // como quedó guardada con las reglas antiguas
    assert.equal(await recalcularReglas(), 1);
    const d = (await ver('carla', '?grupo=problema')).cuerpo.documentos[0]; assert.equal(d.id, b.id);
    assert.deepEqual([d.monto_ok, d.folio_ok], [false, true]); assert.match(d.problemas[0], /escrito en miles/);
    assert.equal(l.reglasV, 2); assert.equal(await recalcularReglas(), 0, 'ya está al día: no repite');
  });
  await t('una boleta ya leída no se vuelve a leer; si cambia solo el folio, el total o la fecha se repiten las reglas con el texto guardado, sin leer la foto de nuevo', async () => {
    const b = await boleta({ usuario: 'ana' }); const c = cliente(); await leer(c); assert.equal(c.llamadas.evaluar.length, 1);
    await leer(c); assert.equal(c.llamadas.evaluar.length + c.llamadas.reglas.length, 1, 'sin cambios no hay llamadas');
    assert.equal((await ver('carla')).cuerpo.documentos[0].grupo, 'lista');
    T.base.estado.gastos.filter((g) => g.documentoId === b.id).forEach((g) => { g.folio = '555555'; });
    assert.equal((await ver('carla')).cuerpo.documentos[0].grupo, 'sin_leer', 'la lectura vieja ya no corresponde');
    await leer(c); assert.equal(c.llamadas.evaluar.length, 1, 'no se lee la foto otra vez'); assert.equal(c.llamadas.reglas.length, 1); assert.equal(c.llamadas.reglas[0].d.folio, '555555'); assert.match(c.llamadas.reglas[0].texto, /BOLETA ELECTRONICA/);
    assert.equal((await ver('carla')).cuerpo.documentos[0].grupo, 'lista');
    T.base.estado.gastos.filter((g) => g.documentoId === b.id).forEach((g) => { g.fotosBoletaUrls = ['https://x/nueva.jpg']; });
    await leer(c); assert.equal(c.llamadas.evaluar.length, 2, 'si cambió la foto, se lee de nuevo');
  });
  await t('si el servicio falla la boleta queda «sin leer», se reintenta pasada media hora y no traba a las demás', async () => {
    const b = await boleta({ usuario: 'ana' }); const falla = cliente({ falla: true });
    const r = await leer(falla); assert.deepEqual([r.leidas, r.fallidas], [0, 1]);
    assert.equal(T.lecturas.docs[0].ultimoError, 'el servicio respondió 502'); assert.equal(T.lecturas.docs[0].intentos, 1);
    assert.equal((await ver('carla')).cuerpo.documentos[0].grupo, 'sin_leer');
    await leer(falla); assert.equal(falla.llamadas.evaluar.length, 1, 'no se insiste enseguida');
    const ok = cliente(); const r2 = await leer(ok, { ahora: new Date(Date.now() + 31 * 60 * 1000) }); assert.equal(r2.leidas, 1);
    assert.equal((await ver('carla')).cuerpo.documentos[0].grupo, 'lista'); assert.equal(T.lecturas.docs[0].ultimoError, null); assert.equal(b.id, T.lecturas.docs[0].documentoId);
  });
  await t('el proceso solo mira boletas PENDIENTES y respeta el máximo por vuelta', async () => {
    await boleta({ usuario: 'ana', estado: 'APROBADO' }); for (let i = 0; i < 3; i += 1) await boleta({ usuario: 'ana', productos: [['arroz', 1000 + i]] });
    const c = cliente(); const r = await leer(c, { porRonda: 2 }); assert.deepEqual([r.leidas, r.pendientes], [2, 1]); assert.equal(c.llamadas.evaluar.length, 2);
    assert.equal((await leer(c)).leidas, 1); assert.equal(T.lecturas.docs.length, 3);
  });
  await t('repetidos: mismo local, folio y total que otra pendiente o ya aprobada pasa a «con problema» con el motivo «Boleta repetida»', async () => {
    const a = await boleta({ usuario: 'ana', folio: '40387', productos: [['arroz', 3500]] }); const b = await boleta({ usuario: 'beto', folio: '0040387', productos: [['arroz', 2000], ['gas', 1500]] });
    const otra = await boleta({ usuario: 'ana', folio: '77777', productos: [['arroz', 800]] }); await boleta({ usuario: 'ana', folio: '90001', estado: 'APROBADO', productos: [['arroz', 800]] });
    const aprobada = await boleta({ usuario: 'ana', folio: '77777', estado: 'APROBADO', numero: 50, productos: [['arroz', 800]] });
    await leer(cliente());
    const docs = (await ver('carla')).cuerpo.documentos; const g = (b0) => docs.find((d) => d.id === b0.id);
    assert.deepEqual([g(a).grupo, g(b).grupo, g(otra).grupo], ['problema', 'problema', 'problema']); assert.equal(g(a).motivo, 'Boleta repetida'); assert.match(g(a).problemas[0], /Mismo folio y monto que la n° \d+ \(pendiente\)/);
    assert.match(g(otra).problemas[0], /\(ya aprobada\)/); assert.ok(aprobada);
    const sinRepetir = await boleta({ usuario: 'ana', folio: '31313', productos: [['arroz', 500]] }); await leer(cliente());
    assert.equal((await ver('carla')).cuerpo.documentos.find((d) => d.id === sinRepetir.id).grupo, 'lista');
  });
  await t('el grupo y la página: se pide un grupo, de a tantas', async () => {
    for (let i = 0; i < 5; i += 1) await boleta({ usuario: 'ana', folio: `20${i}00`, productos: [['arroz', 1000 + i]] });
    await leer(cliente());
    const p0 = (await ver('carla', '?grupo=lista&limite=2&pagina=0')).cuerpo; const p2 = (await ver('carla', '?grupo=lista&limite=2&pagina=2')).cuerpo;
    assert.deepEqual([p0.documentos.length, p0.total, p2.documentos.length], [2, 5, 1]); assert.equal((await ver('carla', '?grupo=otro')).status, 400);
  });

  console.log('Decidir');
  await t('aprobar varias a la vez: quedan APROBADAS con quién y cuándo, y con su evento en el historial; ya no están en la cola', async () => {
    const a = await boleta({ usuario: 'ana', folio: '11111' }); const b = await boleta({ usuario: 'ana', folio: '22222' }); await leer(cliente());
    const docs = (await ver('carla')).cuerpo.documentos;
    const r = await decidir('carla', docs.map((d) => ({ id: d.id, version: d.version }))); assert.equal(r.status, 200); assert.deepEqual([r.cuerpo.documentos, r.cuerpo.gastos, r.cuerpo.omitidos.length, r.cuerpo.hechos.sort()], [2, 4, 0, [a.id, b.id].sort()]);
    assert.deepEqual([...estado(a), ...estado(b)], ['APROBADO', 'APROBADO', 'APROBADO', 'APROBADO']);
    for (const g of T.base.estado.gastos) { assert.equal(String(g.revisadoPor), String(T.U.carla._id)); assert.ok(g.revisadoEn instanceof Date); }
    assert.equal(T.base.estado.eventos.filter((e) => e.accion === 'APROBADO').length, 4);
    assert.equal((await ver('carla')).cuerpo.documentos.length, 0);
  });
  await t('rechazar pide un motivo (mínimo 5 caracteres), lo guarda y suma un rechazo', async () => {
    const a = await boleta({ usuario: 'ana' }); await leer(cliente()); const d = (await ver('carla')).cuerpo.documentos[0];
    for (const motivo of [undefined, 'no']) assert.equal((await decidir('carla', [{ id: d.id, version: d.version }], 'RECHAZAR', motivo)).status, 400);
    assert.deepEqual(estado(a), ['PENDIENTE', 'PENDIENTE']);
    const r = await decidir('carla', [{ id: d.id, version: d.version }], 'RECHAZAR', 'Boleta repetida'); assert.equal(r.status, 200);
    const g = T.base.estado.gastos[0]; assert.deepEqual([g.estado, g.motivoRechazo, g.vecesRechazado], ['RECHAZADO', 'Boleta repetida', 1]); assert.equal(T.base.estado.eventos.filter((e) => e.accion === 'RECHAZADO').length, 2);
    assert.equal((await decidir('carla', [{ id: d.id, version: d.version }], 'MEZCLAR')).status, 400); assert.equal((await decidir('carla', [])).status, 400);
  });
  await t('un gasto que el local corrigió mientras se revisaba NO se decide: vuelve en «omitidos», y el resto sí', async () => {
    const a = await boleta({ usuario: 'ana', folio: '11111' }); const b = await boleta({ usuario: 'ana', folio: '22222' }); await leer(cliente());
    const docs = (await ver('carla')).cuerpo.documentos;
    T.base.estado.gastos.filter((g) => g.documentoId === a.id).forEach((g) => { g.monto += 500; }); // el local cambió el monto
    const r = await decidir('carla', docs.map((d) => ({ id: d.id, version: d.version }))); assert.equal(r.status, 200);
    assert.deepEqual(r.cuerpo.hechos, [b.id]); assert.equal(r.cuerpo.omitidos.length, 1); assert.equal(r.cuerpo.omitidos[0].id, a.id); assert.match(r.cuerpo.omitidos[0].error, /cambió mientras lo revisabas/);
    assert.deepEqual([...estado(a), ...estado(b)], ['PENDIENTE', 'PENDIENTE', 'APROBADO', 'APROBADO']);
    assert.equal((await decidir('carla', [{ id: a.id }])).cuerpo.omitidos.length, 1, 'sin versión tampoco se decide');
  });
  await t('las reglas de siempre siguen: no se decide lo que uno subió, ni lo de otro local, ni lo ya revisado; gana el primero', async () => {
    const propia = await boleta({ usuario: 'carla' }); const ajena = await boleta({ usuario: 'cris', local: T.L2, productos: [['gas', 700]] }); const a = await boleta({ usuario: 'ana' }); await leer(cliente());
    const v = (b0) => versionDe(datosDe({ folio: '123456', total: b0 === ajena ? 700 : 3500, fecha: new Date('2026-11-20T00:00:00Z'), fotosBoletaUrls: ['https://x/1.jpg'] }));
    const r = await decidir('carla', [propia, ajena, a].map((b0) => ({ id: b0.id, version: v(b0) })));
    assert.deepEqual(r.cuerpo.hechos, [a.id]); assert.match(r.cuerpo.omitidos.find((o) => o.id === propia.id).error, /subiste tú/); assert.match(r.cuerpo.omitidos.find((o) => o.id === ajena.id).error, /No tienes acceso al local/);
    const otra = await decidir('gero', [{ id: a.id, version: v(a) }]); assert.match(otra.cuerpo.omitidos[0].error, /ya fue revisada/);
  });
  await t('se deshace con la ruta de siempre (reabrir): la boleta vuelve a la cola', async () => {
    const a = await boleta({ usuario: 'ana' }); await leer(cliente()); const d = (await ver('carla')).cuerpo.documentos[0];
    await decidir('carla', [{ id: d.id, version: d.version }]); assert.equal((await ver('carla')).cuerpo.documentos.length, 0);
    const r = await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'carla', cuerpo: { documentos: [a.id] } }); assert.equal(r.status, 200);
    const de = (await ver('carla')).cuerpo.documentos[0]; assert.deepEqual([de.id, de.grupo], [a.id, 'lista']);
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas de «Revisar fotos» OK`);
})().catch((e) => { console.error(e); process.exit(1); });

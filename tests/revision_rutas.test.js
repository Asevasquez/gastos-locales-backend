// Revisión de gastos por la API: aprobar, rechazar, reabrir, listar y resumen.
const assert = require('node:assert/strict');
const { iniciar } = require('./_appRevision');

let pruebas = 0;
let T;
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.base.estado.fallarHistorial = false; T.base.estado.antesDeActualizarMuchos = null;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};
const estados = (b) => b.gastos.map((g) => T.base.estado.gastos.find((x) => String(x._id) === String(g._id)).estado);
const eventos = (accion) => T.base.estado.eventos.filter((e) => e.accion === accion);

(async () => {
  T = await iniciar();
  const { pedir, boleta } = T;
  const revisar = (usuario, documentos, decision = 'APROBAR', motivo) => pedir('POST', '/api/gastos/revision', { usuario, cuerpo: { decision, documentos, motivo } });

  console.log('Aprobar');
  await t('un analista aprueba una boleta de 2 productos: ambos quedan aprobados, con su revisor y fecha, y hay un evento por producto', async () => {
    const b = await boleta(); const r = await revisar('carla', [b.id]);
    assert.equal(r.status, 200); assert.deepEqual([r.cuerpo.documentos, r.cuerpo.gastos, r.cuerpo.omitidos.length], [1, 2, 0]);
    assert.deepEqual(estados(b), ['APROBADO', 'APROBADO']);
    for (const g of T.base.estado.gastos) { assert.equal(String(g.revisadoPor), String(T.U.carla._id)); assert.ok(g.revisadoEn instanceof Date); assert.equal(g.motivoRechazo, null); }
    assert.equal(eventos('APROBADO').length, 2); assert.equal(eventos('APROBADO')[0].realizadoPor.nombre, 'Carla Analista'); assert.equal(eventos('APROBADO')[0].gasto.documentoId, b.id); assert.equal(eventos('APROBADO')[0].localNombre, 'KAMI · Providencia');
  });
  await t('gerencia y master también aprueban', async () => {
    const b1 = await boleta(); const b2 = await boleta();
    assert.equal((await revisar('gero', [b1.id])).cuerpo.documentos, 1); assert.equal((await revisar('seba', [b2.id])).cuerpo.documentos, 1);
    assert.deepEqual([...estados(b1), ...estados(b2)], ['APROBADO', 'APROBADO', 'APROBADO', 'APROBADO']);
  });
  await t('un gasto antiguo sin documentoId se aprueba con el id del gasto', async () => {
    const b = await boleta({ documentoId: null, productos: [['arroz', 900]] }); assert.equal(b.documentoId, null);
    assert.equal((await revisar('carla', [b.id])).cuerpo.documentos, 1); assert.deepEqual(estados(b), ['APROBADO']);
  });

  console.log('Rechazar');
  await t('rechazar exige un motivo de al menos 5 caracteres, y sin él no cambia nada', async () => {
    const b = await boleta();
    for (const motivo of [undefined, '', '   ', 'no']) { const r = await revisar('carla', [b.id], 'RECHAZAR', motivo); assert.equal(r.status, 400); assert.match(r.cuerpo.error, /motivo del rechazo \(mínimo 5 caracteres\)/); }
    assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']); assert.equal(T.base.estado.eventos.length, 0);
  });
  await t('al rechazar: todos los productos quedan rechazados con el motivo, cuenta una vez rechazado y el evento lo guarda', async () => {
    const b = await boleta(); const r = await revisar('carla', [b.id], 'RECHAZAR', '  Foto ilegible, súbela de nuevo  ');
    assert.equal(r.status, 200); assert.equal(r.cuerpo.documentos, 1); assert.deepEqual(estados(b), ['RECHAZADO', 'RECHAZADO']);
    for (const g of T.base.estado.gastos) { assert.equal(g.motivoRechazo, 'Foto ilegible, súbela de nuevo'); assert.equal(g.vecesRechazado, 1); }
    assert.equal(eventos('RECHAZADO').length, 2); assert.equal(eventos('RECHAZADO')[0].motivoRevision, 'Foto ilegible, súbela de nuevo');
  });

  await t('el motivo puede ser largo (varias respuestas rápidas y un comentario) hasta 500 caracteres; más se rechaza sin cambiar nada', async () => {
    const b = await boleta(); const largo = 'x'.repeat(501);
    const r = await revisar('carla', [b.id], 'RECHAZAR', largo); assert.equal(r.status, 400); assert.match(r.cuerpo.error, /demasiado largo \(máximo 500 caracteres\)/); assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']);
    const combinado = 'Falta documento válido. Montos no coinciden. Fecha no coincide. Faltan datos de contacto. Sin foto de respaldo. ' + 'y'.repeat(380);
    assert.ok(combinado.length <= 500); assert.equal((await revisar('carla', [b.id], 'RECHAZAR', combinado)).status, 200); assert.equal(T.base.estado.gastos[0].motivoRechazo, combinado);
  });

  console.log('Quién puede y quién no');
  await t('el administrador no puede revisar (403) y no cambia nada', async () => {
    const b = await boleta(); const r = await revisar('ana', [b.id]); assert.equal(r.status, 403); assert.equal((await revisar('beto', [b.id], 'RECHAZAR', 'no me gusta')).status, 403);
    assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']);
  });
  await t('un MASTER no revisa la boleta que subió él mismo: vuelve explicado y no cambia', async () => {
    const b = await boleta({ usuario: 'seba' }); const r = await revisar('seba', [b.id]);
    assert.equal(r.cuerpo.documentos, 0); assert.match(r.cuerpo.omitidos[0].error, /subiste tú/); assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']);
    assert.equal((await revisar('carla', [b.id])).cuerpo.documentos, 1, 'otra persona sí la puede revisar');
  });
  await t('un analista no revisa locales que no tiene asignados; gerencia con ambos locales sí', async () => {
    const enL2 = await boleta({ local: T.L2, usuario: 'cris' }); const r = await revisar('carla', [enL2.id]);
    assert.match(r.cuerpo.omitidos[0].error, /No tienes acceso al local/); assert.deepEqual(estados(enL2), ['PENDIENTE', 'PENDIENTE']); assert.equal((await revisar('gero', [enL2.id])).cuerpo.documentos, 1);
  });
  await t('una boleta ya revisada no se decide otra vez', async () => {
    const b = await boleta(); await revisar('carla', [b.id]); const r = await revisar('gero', [b.id], 'RECHAZAR', 'cambié de opinión');
    assert.equal(r.cuerpo.documentos, 0); assert.match(r.cuerpo.omitidos[0].error, /ya fue revisada \(aprobada\)/); assert.deepEqual(estados(b), ['APROBADO', 'APROBADO']);
  });

  console.log('Varias a la vez y casos límite');
  await t('aprobar varias: las válidas se aprueban y las que no, vuelven con su explicación', async () => {
    const ok1 = await boleta(); const ok2 = await boleta(); const propia = await boleta({ usuario: 'carla' }); const yaHecha = await boleta({ estado: 'APROBADO' });
    const r = await revisar('carla', [ok1.id, ok2.id, propia.id, yaHecha.id, 'no-existe-123']);
    assert.deepEqual([r.cuerpo.documentos, r.cuerpo.gastos], [2, 4]); assert.deepEqual(r.cuerpo.omitidos.map((o) => o.id), [propia.id, yaHecha.id, 'no-existe-123']);
    assert.equal(r.cuerpo.omitidos[2].error, 'La boleta no existe'); assert.deepEqual(estados(propia), ['PENDIENTE', 'PENDIENTE']);
  });
  await t('si otra persona revisó justo antes, no se pisa su decisión', async () => {
    const b = await boleta();
    T.base.estado.antesDeActualizarMuchos = async () => { for (const g of T.base.estado.gastos) { g.estado = 'RECHAZADO'; g.revisadoPor = T.U.gero._id; g.revisadoEn = new Date(); g.motivoRechazo = 'Ya la rechacé yo'; } };
    const r = await revisar('carla', [b.id]); assert.equal(r.cuerpo.documentos, 0); assert.match(r.cuerpo.omitidos[0].error, /Otra persona revisó esta boleta antes/);
    assert.deepEqual(estados(b), ['RECHAZADO', 'RECHAZADO']); assert.equal(T.base.estado.gastos[0].motivoRechazo, 'Ya la rechacé yo'); assert.equal(T.base.estado.eventos.length, 0, 'sin eventos falsos');
  });
  await t('entradas inválidas: decisión desconocida, lista vacía o de más de 200 boletas', async () => {
    const b = await boleta();
    assert.equal((await pedir('POST', '/api/gastos/revision', { usuario: 'carla', cuerpo: { decision: 'TAL_VEZ', documentos: [b.id] } })).status, 400);
    assert.equal((await revisar('carla', [])).status, 400); assert.equal((await pedir('POST', '/api/gastos/revision', { usuario: 'carla', cuerpo: { decision: 'APROBAR' } })).status, 400);
    const demasiadas = await revisar('carla', Array.from({ length: 201 }, (_, i) => `d${i}`)); assert.equal(demasiadas.status, 400); assert.match(demasiadas.cuerpo.error, /hasta 200/);
    assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']);
  });
  await t('si falla el registro en el historial, la decisión igual queda guardada', async () => {
    const b = await boleta(); T.base.estado.fallarHistorial = true; const r = await revisar('carla', [b.id]); assert.equal(r.status, 200); assert.deepEqual(estados(b), ['APROBADO', 'APROBADO']);
  });

  console.log('Reabrir la revisión');
  await t('quien aprobó la puede reabrir: vuelve a pendiente, se limpia la decisión y queda el evento con su motivo', async () => {
    const b = await boleta(); await revisar('carla', [b.id]); T.base.estado.eventos.length = 0;
    const r = await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'carla', cuerpo: { documentos: [b.id], motivo: 'Me equivoqué de boleta' } });
    assert.deepEqual([r.status, r.cuerpo.documentos, r.cuerpo.gastos], [200, 1, 2]); assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']);
    for (const g of T.base.estado.gastos) { assert.equal(g.revisadoPor, null); assert.equal(g.revisadoEn, null); }
    assert.equal(eventos('REABIERTO').length, 2); assert.equal(eventos('REABIERTO')[0].motivoRevision, 'Me equivoqué de boleta');
  });
  await t('otro analista no la reabre; el MASTER sí; un rechazo reabierto pierde su motivo pero conserva cuántas veces se rechazó', async () => {
    const b = await boleta(); await revisar('carla', [b.id], 'RECHAZAR', 'Falta la foto del reverso');
    const otro = await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'gero', cuerpo: { documentos: [b.id] } }); assert.match(otro.cuerpo.omitidos[0].error, /quien la hizo, o un MASTER/); assert.deepEqual(estados(b), ['RECHAZADO', 'RECHAZADO']);
    assert.equal((await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'seba', cuerpo: { documentos: [b.id] } })).cuerpo.documentos, 1);
    assert.deepEqual(estados(b), ['PENDIENTE', 'PENDIENTE']); assert.equal(T.base.estado.gastos[0].motivoRechazo, null); assert.equal(T.base.estado.gastos[0].vecesRechazado, 1);
  });
  await t('lo aprobado de antes de existir la revisión (sin revisor) solo lo reabre un MASTER; una pendiente o un administrador, no', async () => {
    const antigua = await boleta({ estado: 'APROBADO' }); const pend = await boleta();
    assert.equal((await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'carla', cuerpo: { documentos: [antigua.id] } })).cuerpo.documentos, 0);
    assert.match((await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'seba', cuerpo: { documentos: [pend.id] } })).cuerpo.omitidos[0].error, /ya está pendiente/);
    assert.equal((await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'ana', cuerpo: { documentos: [antigua.id] } })).status, 403);
    assert.equal((await pedir('POST', '/api/gastos/revision/reabrir', { usuario: 'seba', cuerpo: { documentos: [antigua.id] } })).cuerpo.documentos, 1);
  });

  console.log('Listas de boletas');
  await t('la cola de pendientes: agrupada por boleta, con productos, total, fotos y quién la subió; la más antigua primero', async () => {
    const nueva = await boleta({ createdAt: new Date('2026-11-22T12:00:00Z'), fotos: ['https://x/a.jpg', 'https://x/b.jpg'], numero: 160 });
    const vieja = await boleta({ createdAt: new Date('2026-11-18T12:00:00Z'), numero: 150 }); await boleta({ estado: 'APROBADO' });
    const r = await pedir('GET', '/api/gastos/revision/documentos?estado=PENDIENTE', { usuario: 'carla' });
    assert.equal(r.status, 200); assert.deepEqual(r.cuerpo.map((d) => d.numeroDocumento), [150, 160]);
    const d = r.cuerpo[1]; assert.deepEqual([d.id, d.total, d.lineas.length, d.estado, d.local.nombre, d.subidoPor.nombre], [nueva.id, 3500, 2, 'PENDIENTE', 'KAMI · Providencia', 'Ana Admin']); assert.deepEqual(d.fotosBoletaUrls, ['https://x/a.jpg', 'https://x/b.jpg']);
    assert.equal(vieja.gastos.length, 2);
  });
  await t('"excluirPropios" deja fuera lo que subió quien mira; "propios" trae solo eso', async () => {
    await boleta({ usuario: 'seba', numero: 1 }); await boleta({ usuario: 'ana', numero: 2 });
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/documentos?estado=PENDIENTE&excluirPropios=1', { usuario: 'seba' })).cuerpo.map((d) => d.numeroDocumento), [2]);
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/documentos?estado=PENDIENTE&propios=1', { usuario: 'seba' })).cuerpo.map((d) => d.numeroDocumento), [1]);
    assert.equal((await pedir('GET', '/api/gastos/revision/documentos?estado=PENDIENTE', { usuario: 'seba' })).cuerpo.length, 2);
  });
  await t('un administrador solo ve lo suyo, aunque pida otra cosa', async () => {
    await boleta({ usuario: 'ana', estado: 'RECHAZADO', numero: 1 }); await boleta({ usuario: 'beto', estado: 'RECHAZADO', numero: 2 });
    for (const q of ['estado=RECHAZADO', 'estado=RECHAZADO&excluirPropios=1', 'estado=RECHAZADO&propios=0']) assert.deepEqual((await pedir('GET', `/api/gastos/revision/documentos?${q}`, { usuario: 'ana' })).cuerpo.map((d) => d.numeroDocumento), [1], q);
  });
  await t('un analista solo ve los locales que tiene; el filtro de locales se intersecta con lo permitido', async () => {
    await boleta({ local: T.L1, numero: 1 }); await boleta({ local: T.L2, usuario: 'cris', numero: 2 });
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/documentos', { usuario: 'carla' })).cuerpo.map((d) => d.numeroDocumento), [1]);
    assert.deepEqual((await pedir('GET', `/api/gastos/revision/documentos?locales=${T.L2}`, { usuario: 'carla' })).cuerpo, [], 'no puede pedir un local ajeno');
    assert.equal((await pedir('GET', '/api/gastos/revision/documentos', { usuario: 'gero' })).cuerpo.length, 2);
    assert.deepEqual((await pedir('GET', `/api/gastos/revision/documentos?locales=${T.L2}`, { usuario: 'gero' })).cuerpo.map((d) => d.numeroDocumento), [2]);
  });
  await t('se pueden pedir varios estados juntos; un estado inválido vuelve a "pendientes"', async () => {
    await boleta({ estado: 'APROBADO', numero: 1 }); await boleta({ estado: 'RECHAZADO', numero: 2 }); await boleta({ estado: 'PENDIENTE', numero: 3 });
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/documentos?estado=APROBADO,RECHAZADO', { usuario: 'carla' })).cuerpo.map((d) => d.numeroDocumento).sort(), [1, 2]);
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/documentos?estado=BASURA', { usuario: 'carla' })).cuerpo.map((d) => d.numeroDocumento), [3]);
  });

  console.log('Avisos (resumen)');
  await t('el resumen cuenta boletas (no productos) según quién pregunta', async () => {
    await boleta({ usuario: 'ana' }); await boleta({ usuario: 'ana' }); await boleta({ usuario: 'beto' });                 // 3 pendientes de administradores
    await boleta({ usuario: 'ana', estado: 'RECHAZADO' }); await boleta({ usuario: 'beto', estado: 'RECHAZADO' });          // 2 rechazadas
    await boleta({ usuario: 'seba' }); await boleta({ usuario: 'seba', estado: 'RECHAZADO' }); await boleta({ local: T.L2, usuario: 'cris' }); // propias del master y otro local
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/resumen', { usuario: 'carla' })).cuerpo, { pendientes: 4, rechazadas: 3, porCorregir: 0 }, 'el analista ve solo el local 1 (sin lo que él subió)');
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/resumen', { usuario: 'ana' })).cuerpo, { pendientes: 0, rechazadas: 0, porCorregir: 1 }, 'el administrador solo sus rechazadas');
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/resumen', { usuario: 'seba' })).cuerpo, { pendientes: 4, rechazadas: 3, porCorregir: 1 }, 'el master ve todo, menos sus propias pendientes (5 pendientes en total, 1 es suya)');
    assert.deepEqual((await pedir('GET', '/api/gastos/revision/resumen', { usuario: 'gero' })).cuerpo, { pendientes: 5, rechazadas: 3, porCorregir: 0 }, 'gerencia ve ambos locales');
  });

  console.log('Una boleta (para corregirla)');
  await t('el dueño la ve con sus productos e ids; otro administrador no; un analista de ese local sí; de otro local no; una inexistente da 404', async () => {
    const b = await boleta({ estado: 'RECHAZADO', extra: { motivoRechazo: 'Foto ilegible', vecesRechazado: 1 } });
    const r = await pedir('GET', `/api/gastos/documento/${b.id}`, { usuario: 'ana' }); assert.equal(r.status, 200);
    assert.deepEqual([r.cuerpo.estado, r.cuerpo.motivoRechazo, r.cuerpo.lineas.length, r.cuerpo.folio], ['RECHAZADO', 'Foto ilegible', 2, '123456']); assert.deepEqual(r.cuerpo.lineas.map((l) => l._id), b.gastos.map((g) => String(g._id)));
    assert.equal((await pedir('GET', `/api/gastos/documento/${b.id}`, { usuario: 'beto' })).status, 403); assert.equal((await pedir('GET', `/api/gastos/documento/${b.id}`, { usuario: 'carla' })).status, 200);
    assert.equal((await pedir('GET', `/api/gastos/documento/${b.id}`, { usuario: 'dani' })).status, 403); assert.equal((await pedir('GET', '/api/gastos/documento/no-existe', { usuario: 'ana' })).status, 404);
    const antiguo = await boleta({ documentoId: null, productos: [['gas', 500]] }); assert.equal((await pedir('GET', `/api/gastos/documento/${antiguo.id}`, { usuario: 'ana' })).cuerpo.lineas.length, 1);
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas de la revisión por la API OK`);
})().catch((e) => { console.error('FALLÓ:', e.message ? e.message.slice(0, 700) : e); process.exit(1); });

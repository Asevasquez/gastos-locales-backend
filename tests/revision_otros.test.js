// Lo que cambia alrededor de la revisión: totales sin rechazados, listados, edición suelta, folio y eliminación.
const assert = require('node:assert/strict');
const { iniciar } = require('./_appRevision');

let pruebas = 0;
let T;
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.base.estado.consultas.length = 0; T.base.estado.fallarHistorial = false; T.fakes.estado.valor = 0; T.fakes.estado.documentos.length = 0;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};
const sinRechazados = { $ne: 'RECHAZADO' };

(async () => {
  T = await iniciar();
  const { pedir, boleta, P } = T;
  const consultas = (tipo) => T.base.estado.consultas.filter((c) => c.tipo === tipo);

  console.log('Los rechazados no suman');
  await t('el resumen del dashboard no cuenta los gastos rechazados (sí los pendientes y los aprobados)', async () => {
    await boleta({ estado: 'RECHAZADO', productos: [['arroz', 5000]] }); await boleta({ estado: 'PENDIENTE', productos: [['gas', 1000]] }); await boleta({ estado: 'APROBADO', productos: [['gas', 200]] });
    const r = await pedir('GET', '/api/dashboard/resumen?mes=2026-11', { usuario: 'seba' }); assert.equal(r.status, 200); assert.deepEqual([r.cuerpo.total, r.cuerpo.gastosRegistrados], [1200, 2]);
  });
  await t('una boleta rechazada vuelve a sumar cuando se corrige y queda pendiente', async () => {
    const b = await boleta({ estado: 'RECHAZADO', productos: [['arroz', 5000]], extra: { motivoRechazo: 'Monto mal' } });
    assert.equal((await pedir('GET', '/api/dashboard/resumen?mes=2026-11', { usuario: 'seba' })).cuerpo.total, 0);
    await pedir('PUT', `/api/gastos/documento/${b.id}`, { usuario: 'ana', cuerpo: { claveEdicion: 'k', folio: '123456', fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'], items: [{ gastoId: String(b.gastos[0]._id), productoCatalogoId: String(P.arroz), cantidad: 1, unidadMedida: 'UN', monto: 4500, motivo: 'ok' }] } });
    assert.equal((await pedir('GET', '/api/dashboard/resumen?mes=2026-11', { usuario: 'seba' })).cuerpo.total, 4500);
  });
  await t('las estadísticas por categoría y por cuenta excluyen los rechazados en todas sus consultas', async () => {
    await pedir('GET', '/api/gastos/estadisticas/resumen?mes=2026-11', { usuario: 'seba' }); await pedir('GET', '/api/gastos/estadisticas/por-cuenta-contable?mes=2026-11', { usuario: 'seba' });
    assert.ok(consultas('aggregate').length >= 3); for (const c of consultas('aggregate')) assert.deepEqual(c.pipeline[0].$match.estado, sinRechazados);
    assert.deepEqual(consultas('distinct')[0].filtro.estado, sinRechazados, 'tampoco cuentan para saber qué locales tienen gastos');
  });
  await t('las alertas y la actividad de los locales del dashboard también los excluyen', async () => {
    await pedir('GET', '/api/dashboard/locales?mes=2026-11', { usuario: 'seba' }); await pedir('GET', '/api/dashboard/control?mes=2026-11', { usuario: 'seba' });
    const matches = consultas('aggregate').map((c) => c.pipeline[0].$match); assert.ok(matches.length >= 3, 'ultimas (×2) y promedios');
    for (const m of matches) assert.deepEqual(m.estado, sinRechazados);
    for (const f of consultas('find').map((c) => c.filtro).filter((f) => f.$or)) assert.deepEqual(f.estado, sinRechazados);
  });

  console.log('Listados');
  await t('GET /api/gastos puede filtrar por estado y trae quién revisó y por qué se rechazó', async () => {
    await boleta({ estado: 'PENDIENTE', productos: [['arroz', 1]], numero: 1 }); await boleta({ estado: 'RECHAZADO', productos: [['arroz', 2]], numero: 2, extra: { motivoRechazo: 'Foto ilegible', revisadoPor: T.U.carla._id } });
    const todos = await pedir('GET', '/api/gastos?mes=2026-11', { usuario: 'seba' }); assert.equal(todos.cuerpo.length, 2);
    const r = await pedir('GET', '/api/gastos?mes=2026-11&estado=RECHAZADO', { usuario: 'seba' }); assert.equal(r.cuerpo.length, 1);
    assert.deepEqual([r.cuerpo[0].estado, r.cuerpo[0].motivoRechazo, r.cuerpo[0].revisadoPor.nombre, r.cuerpo[0].usuario.nombre], ['RECHAZADO', 'Foto ilegible', 'Carla Analista', 'Ana Admin']);
    assert.equal((await pedir('GET', '/api/gastos?mes=2026-11&estado=PENDIENTE,RECHAZADO', { usuario: 'seba' })).cuerpo.length, 2);
  });
  await t('el historial acepta consultar los nuevos tipos de evento y descarta los que no existen', async () => {
    await pedir('GET', '/api/historial-gastos?accion=APROBADO,RECHAZADO,EDITADO,REABIERTO,CREADO,ELIMINADO,BASURA', { usuario: 'seba' });
    const f = consultas('historial').pop().filtro; assert.deepEqual(f.accion.$in, ['APROBADO', 'RECHAZADO', 'EDITADO', 'REABIERTO', 'CREADO', 'ELIMINADO']);
  });

  console.log('Editar un gasto suelto');
  const edicion = (g, monto = 999) => ({ productoCatalogoId: String(P.arroz), cantidad: 2, unidadMedida: 'KG', monto, medioPago: 'EFECTIVO', fecha: '2026-11-20', fotoBoletaUrl: 'https://x/1.jpg', motivo: 'Editado' });
  await t('un administrador ya no edita gastos sueltos (ni siquiera los suyos): se le indica usar "Corregir"', async () => {
    const b = await boleta({ estado: 'RECHAZADO' }); const r = await pedir('PUT', `/api/gastos/${b.gastos[0]._id}`, { usuario: 'ana', cuerpo: edicion(b.gastos[0]) });
    assert.equal(r.status, 403); assert.match(r.cuerpo.error, /opción "Corregir"/); assert.equal(T.base.estado.gastos[0].monto, 1000);
  });
  await t('el MASTER edita un gasto aprobado y vuelve a revisión; uno pendiente sigue pendiente', async () => {
    const aprobada = await boleta({ estado: 'APROBADO', extra: { revisadoPor: T.U.carla._id } }); const pend = await boleta({ estado: 'PENDIENTE', numero: 2 });
    assert.equal((await pedir('PUT', `/api/gastos/${aprobada.gastos[0]._id}`, { usuario: 'seba', cuerpo: edicion(aprobada.gastos[0]) })).status, 200);
    const g = T.base.estado.gastos.find((x) => String(x._id) === String(aprobada.gastos[0]._id)); assert.deepEqual([g.estado, g.monto, g.revisadoPor, g.motivoRechazo], ['PENDIENTE', 999, null, null]);
    assert.equal((await pedir('PUT', `/api/gastos/${pend.gastos[0]._id}`, { usuario: 'seba', cuerpo: edicion(pend.gastos[0], 888) })).status, 200); assert.equal(T.base.estado.gastos.find((x) => String(x._id) === String(pend.gastos[0]._id)).estado, 'PENDIENTE');
  });

  console.log('Folio y eliminación');
  const nuevoDocumento = (claveDocumento, folio) => ({ claveDocumento, local: String(T.L1), folio, fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'], items: [{ productoCatalogoId: String(P.arroz), cantidad: 1, unidadMedida: 'UN', monto: 100, motivo: 'm' }] });
  await t('ingresar de nuevo una boleta rechazada con el mismo folio no pregunta "ya existe"; si el otro está pendiente, sí', async () => {
    await boleta({ usuario: 'beto', folio: 'F-1', estado: 'RECHAZADO' }); const r = await pedir('POST', '/api/gastos/documento', { usuario: 'ana', cuerpo: nuevoDocumento('nuevo-1', 'F-1') });
    assert.equal(r.status, 201); assert.equal(T.base.estado.gastos.find((g) => g.claveUnica === 'nuevo-1:0').estado, 'PENDIENTE', 'todo gasto nuevo queda pendiente');
    await boleta({ usuario: 'beto', folio: 'F-2', estado: 'PENDIENTE' }); const r2 = await pedir('POST', '/api/gastos/documento', { usuario: 'ana', cuerpo: nuevoDocumento('nuevo-2', 'F-2') });
    assert.equal(r2.status, 409); assert.equal(r2.cuerpo.codigo, 'FOLIO_REPETIDO');
    await boleta({ usuario: 'beto', folio: 'F-3', estado: 'APROBADO' }); assert.equal((await pedir('POST', '/api/gastos/documento', { usuario: 'ana', cuerpo: nuevoDocumento('nuevo-3', 'F-3') })).status, 409);
  });
  await t('el administrador no elimina un gasto aprobado; sí uno pendiente o rechazado; el MASTER cualquiera', async () => {
    const eliminar = (usuario, g) => pedir('DELETE', `/api/gastos/${g._id}`, { usuario, cuerpo: { motivo: 'Lo subí por error' } });
    const aprobada = await boleta({ estado: 'APROBADO', numero: 1 }); const pend = await boleta({ estado: 'PENDIENTE', numero: 2 }); const rech = await boleta({ estado: 'RECHAZADO', numero: 3 });
    const bloqueada = await eliminar('ana', aprobada.gastos[0]); assert.equal(bloqueada.status, 403); assert.match(bloqueada.cuerpo.error, /ya fue aprobado y no se puede eliminar/);
    assert.equal((await eliminar('ana', pend.gastos[0])).status, 200); assert.equal((await eliminar('ana', rech.gastos[0])).status, 200); assert.equal((await eliminar('seba', aprobada.gastos[0])).status, 200);
    assert.equal(T.base.estado.eventos.filter((e) => e.accion === 'ELIMINADO').length, 3);
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas de totales, listados y reglas de alrededor OK`);
})().catch((e) => { console.error('FALLÓ:', e.message ? e.message.slice(0, 900) : e); process.exit(1); });

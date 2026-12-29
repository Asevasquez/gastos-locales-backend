// Corregir una boleta rechazada (PUT /api/gastos/documento/:id) y devolverla a revisión.
const assert = require('node:assert/strict');
const { iniciar } = require('./_appRevision');

let pruebas = 0;
let T;
const t = async (nombre, fn) => {
  T.base.estado.gastos.length = 0; T.base.estado.eventos.length = 0; T.base.estado.fallarHistorial = false;
  await fn(); pruebas += 1; console.log('  ✓', nombre);
};
const lineasDe = (id) => T.base.estado.gastos.filter((g) => g.documentoId === id);
const eventos = (accion) => T.base.estado.eventos.filter((e) => e.accion === accion);

(async () => {
  T = await iniciar();
  const { pedir, boleta, P } = T;
  const rechazada = (extra = {}) => boleta({ estado: 'RECHAZADO', numero: 152, folio: '123456', extra: { motivoRechazo: 'El monto no coincide con la boleta', revisadoPor: T.U.carla._id, revisadoEn: new Date('2026-11-23T12:00:00Z'), vecesRechazado: 1 }, ...extra });
  const item = (gasto, producto, monto, extra = {}) => ({ ...(gasto ? { gastoId: String(gasto._id) } : {}), productoCatalogoId: String(P[producto]), cantidad: 1, unidadMedida: 'UN', monto, motivo: 'Motivo corregido', ...extra });
  const cuerpo = (b, cambios = {}) => ({ claveEdicion: 'edit-1', folio: '123456', fecha: '2026-11-20', medioPago: 'EFECTIVO', fotosBoletaUrls: ['https://x/1.jpg'], items: [item(b.gastos[0], 'arroz', 1000), item(b.gastos[1], 'gas', 2500)], ...cambios });
  const corregir = (usuario, b, c = cuerpo(b), id = b.id) => pedir('PUT', `/api/gastos/documento/${id}`, { usuario, cuerpo: c });

  console.log('Corregir y volver a revisión');
  await t('el administrador corrige el monto de un producto: TODA la boleta vuelve a pendiente, conserva su número y se recuerda el rechazo', async () => {
    const b = await rechazada(); const r = await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1800), item(b.gastos[1], 'gas', 2500)] }));
    assert.equal(r.status, 200); assert.deepEqual([r.cuerpo.estado, r.cuerpo.numeroDocumento, r.cuerpo.documentoId, r.cuerpo.total, r.cuerpo.gastos.length], ['PENDIENTE', 152, b.id, 4300, 2]);
    const ls = lineasDe(b.id); assert.equal(ls.length, 2);
    for (const g of ls) {
      assert.equal(g.estado, 'PENDIENTE'); assert.equal(g.revisadoPor, null); assert.equal(g.revisadoEn, null); assert.equal(g.motivoRechazo, null); assert.equal(g.ultimaEdicion, 'edit-1'); assert.ok(g.reenviadoEn instanceof Date); assert.ok(g.editadoEn instanceof Date);
      assert.deepEqual([g.rechazoAnterior.motivo, g.rechazoAnterior.por], ['El monto no coincide con la boleta', 'Carla Analista']); assert.equal(g.vecesRechazado, 1); assert.equal(g.numeroDocumento, 152); assert.equal(String(g.usuario), String(T.U.ana._id));
    }
    assert.deepEqual(ls.map((g) => g.monto), [1800, 2500]); assert.equal(ls[0].motivo, 'Motivo corregido');
  });
  await t('los datos de la boleta (folio, fecha, medio de pago, fotos) se aplican a TODOS sus productos y el mes se recalcula', async () => {
    const b = await rechazada(); const r = await corregir('ana', b, cuerpo(b, { folio: ' N° 998877 ', fecha: '2026-10-31', medioPago: 'TRANSFERENCIA', fotosBoletaUrls: ['https://x/n1.jpg', 'https://x/n2.jpg', 'https://x/n3.jpg'] }));
    assert.equal(r.status, 200); assert.equal(r.cuerpo.folio, 'N° 998877');
    for (const g of lineasDe(b.id)) { assert.deepEqual([g.folio, g.folioClave, g.medioPago, g.mes], ['N° 998877', '998877', 'TRANSFERENCIA', '2026-10']); assert.equal(g.fecha.toISOString().slice(0, 10), '2026-10-31'); assert.equal(g.fotoBoletaUrl, 'https://x/n1.jpg'); assert.deepEqual(g.fotosBoletaUrls, ['https://x/n1.jpg', 'https://x/n2.jpg', 'https://x/n3.jpg']); }
  });
  await t('cambiar el producto de una línea toma la categoría y la cuenta contable del catálogo', async () => {
    const b = await rechazada(); await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'gas', 1000), item(b.gastos[1], 'gas', 2500)] }));
    const g = lineasDe(b.id)[0]; assert.deepEqual([g.productoNombre, g.categoria, g.cuentaContable], ['Gas', 'gastos_de_administración_y_ventas', 'gas']);
  });
  await t('agregar un producto: se crea en la misma boleta, con el mismo número y dueño, pendiente, con su clave', async () => {
    const b = await rechazada(); const r = await corregir('ana', b, cuerpo(b, { items: [...cuerpo(b).items, item(null, 'arroz', 700)] }));
    assert.equal(r.status, 200); assert.equal(r.cuerpo.gastos.length, 3); assert.equal(r.cuerpo.total, 4200);
    const nuevo = lineasDe(b.id).find((g) => g.claveUnica === 'edit-1:2'); assert.ok(nuevo); assert.deepEqual([nuevo.estado, nuevo.numeroDocumento, nuevo.folio, nuevo.monto], ['PENDIENTE', 152, '123456', 700]); assert.equal(String(nuevo.usuario), String(T.U.ana._id));
    assert.equal(eventos('CREADO').length, 1); assert.equal(eventos('CREADO')[0].gasto.productoNombre, 'Arroz');
    // el producto nuevo hereda el historial de rechazos de su boleta (igual que los demás productos), y cuenta como modificado
    assert.deepEqual([nuevo.vecesRechazado, nuevo.rechazoAnterior.motivo, nuevo.rechazoAnterior.por], [1, 'El monto no coincide con la boleta', 'Carla Analista']); assert.ok(nuevo.editadoEn instanceof Date && nuevo.reenviadoEn instanceof Date);
    assert.ok(lineasDe(b.id).every((g) => g.vecesRechazado === 1 && g.rechazoAnterior.motivo === 'El monto no coincide con la boleta'), 'todos los productos de la boleta quedan iguales');
  });
  await t('quitar un producto: se elimina, y queda constancia en el historial con el motivo', async () => {
    const b = await rechazada(); const r = await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1000)] }));
    assert.equal(r.status, 200); assert.equal(lineasDe(b.id).length, 1); assert.equal(r.cuerpo.total, 1000);
    assert.equal(eventos('ELIMINADO').length, 1); assert.equal(eventos('ELIMINADO')[0].motivoEliminacion, 'Quitado al corregir la boleta'); assert.equal(eventos('ELIMINADO')[0].gasto.productoNombre, 'Gas'); assert.equal(eventos('EDITADO').length, 1);
  });
  await t('el historial registra una corrección por cada producto que sigue, con el nombre de quien corrigió', async () => {
    const b = await rechazada(); await corregir('ana', b); assert.equal(eventos('EDITADO').length, 2); assert.equal(eventos('EDITADO')[0].realizadoPor.nombre, 'Ana Admin'); assert.equal(eventos('EDITADO')[0].gasto.numeroDocumento, 152);
  });
  await t('una boleta antigua de un solo producto (sin documentoId) se corrige y se le pueden agregar productos', async () => {
    const b = await rechazada({ documentoId: null, productos: [['arroz', 900]], numero: null }); assert.equal(b.documentoId, null);
    const r = await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 950), item(null, 'gas', 300)] }));
    assert.equal(r.status, 200); assert.equal(r.cuerpo.documentoId, b.id); const ls = T.base.estado.gastos; assert.equal(ls.length, 2); assert.ok(ls.every((g) => g.documentoId === b.id && g.estado === 'PENDIENTE'), 'todas pasan a ser una misma boleta');
    assert.equal((await pedir('GET', `/api/gastos/documento/${b.id}`, { usuario: 'ana' })).cuerpo.lineas.length, 2);
  });
  await t('ciclo completo: corregida, un analista la aprueba y ya no se puede corregir; si la rechaza otra vez, cuenta 2', async () => {
    const b = await rechazada(); await corregir('ana', b);
    assert.equal((await pedir('POST', '/api/gastos/revision', { usuario: 'gero', cuerpo: { decision: 'RECHAZAR', documentos: [b.id], motivo: 'Sigue sin coincidir el total' } })).cuerpo.documentos, 1);
    assert.deepEqual(lineasDe(b.id).map((g) => [g.estado, g.vecesRechazado]), [['RECHAZADO', 2], ['RECHAZADO', 2]]);
    assert.equal((await corregir('ana', b, cuerpo(b, { claveEdicion: 'edit-2' }))).status, 200); assert.equal(lineasDe(b.id)[0].rechazoAnterior.motivo, 'Sigue sin coincidir el total'); assert.equal(lineasDe(b.id)[0].rechazoAnterior.por, 'Gero Gerencia');
    assert.equal((await pedir('POST', '/api/gastos/revision', { usuario: 'carla', cuerpo: { decision: 'APROBAR', documentos: [b.id] } })).cuerpo.documentos, 1);
    const otra = await corregir('ana', b, cuerpo(b, { claveEdicion: 'edit-3' })); assert.equal(otra.status, 403); assert.match(otra.cuerpo.error, /no está rechazada/); assert.equal(lineasDe(b.id)[0].estado, 'APROBADO');
  });

  console.log('Reintentos: no se duplica nada');
  await t('repetir la misma corrección (respuesta perdida) devuelve lo mismo y no duplica productos', async () => {
    const b = await rechazada(); const c = cuerpo(b, { items: [...cuerpo(b).items, item(null, 'arroz', 700)] });
    const r1 = await corregir('ana', b, c); const r2 = await corregir('ana', b, c);
    assert.equal(r1.status, 200); assert.equal(r2.status, 200); assert.equal(lineasDe(b.id).length, 3); assert.deepEqual([r2.cuerpo.total, r2.cuerpo.estado], [4200, 'PENDIENTE']); assert.equal(eventos('CREADO').length, 1, 'el segundo envío no registra de nuevo');
  });
  await t('un envío que quedó a medias se completa sin duplicar lo ya creado ni borrar lo nuevo', async () => {
    const b = await rechazada();
    // estado a medias: el producto 1 ya se actualizó y el nuevo ya se creó, pero el producto 2 sigue rechazado y sin quitar
    Object.assign(b.gastos[0], { estado: 'PENDIENTE', monto: 1800, ultimaEdicion: 'edit-1', motivoRechazo: null });
    await T.base.Gasto.create({ local: T.L1, usuario: T.U.ana._id, productoNombre: 'Arroz', productoCatalogoId: P.arroz, categoria: 'x', cuentaContable: 'compras', cantidad: 1, unidadMedida: 'UN', monto: 700, medioPago: 'EFECTIVO', fecha: new Date('2026-11-20'), mes: '2026-11', fotoBoletaUrl: 'https://x/1.jpg', motivo: 'm', claveUnica: 'edit-1:1', folio: '123456', folioClave: '123456', documentoId: b.id, numeroDocumento: 152, estado: 'PENDIENTE', ultimaEdicion: 'edit-1' });
    const r = await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1800), item(null, 'arroz', 700)] }));
    assert.equal(r.status, 200); const ls = lineasDe(b.id); assert.equal(ls.length, 2, 'queda el producto 1 y el nuevo, una sola vez'); assert.ok(ls.every((g) => g.estado === 'PENDIENTE')); assert.deepEqual(ls.map((g) => g.monto).sort((a, b) => a - b), [700, 1800]);
    assert.equal(T.base.estado.gastos.filter((g) => g.claveUnica === 'edit-1:1').length, 1);
  });
  await t('si no se puede dejar constancia de lo que se quita, no se borra nada', async () => {
    const b = await rechazada(); T.base.estado.fallarHistorial = true; const r = await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1000)] }));
    assert.equal(r.status, 500); assert.equal(lineasDe(b.id).length, 2); assert.ok(lineasDe(b.id).every((g) => g.estado === 'RECHAZADO'));
  });

  console.log('Quién puede corregir');
  await t('solo quien la subió: otro administrador y uno de otro local no; analista y gerencia tampoco', async () => {
    const b = await rechazada();
    for (const u of ['beto', 'cris', 'carla', 'gero']) { assert.equal((await corregir(u, b)).status, 403, u); }
    assert.ok(lineasDe(b.id).every((g) => g.estado === 'RECHAZADO' && g.monto !== 99));
  });
  await t('una boleta pendiente o aprobada no la corrige el administrador', async () => {
    for (const estado of ['PENDIENTE', 'APROBADO']) { const b = await boleta({ estado }); const r = await corregir('ana', b); assert.equal(r.status, 403, estado); assert.match(r.cuerpo.error, /no está rechazada/); }
  });
  await t('el MASTER corrige cualquier boleta (incluso aprobada), y vuelve a revisión sin cambiar de dueño', async () => {
    const b = await boleta({ estado: 'APROBADO', extra: { revisadoPor: T.U.carla._id } }); const r = await corregir('seba', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1100), item(b.gastos[1], 'gas', 2500)] }));
    assert.equal(r.status, 200); assert.ok(lineasDe(b.id).every((g) => g.estado === 'PENDIENTE' && String(g.usuario) === String(T.U.ana._id))); assert.equal(eventos('EDITADO')[0].realizadoPor.nombre, 'Seba Master');
  });

  console.log('Validaciones (no cambia nada si algo está mal)');
  const sinCambios = (b) => assert.ok(lineasDe(b.id).length === 2 && lineasDe(b.id).every((g) => g.estado === 'RECHAZADO' && g.monto !== 5), 'la boleta no debe cambiar');
  await t('faltan la clave, las fotos o los productos; más de 3 fotos; folio inválido', async () => {
    const b = await rechazada();
    assert.equal((await corregir('ana', b, cuerpo(b, { claveEdicion: '' }))).cuerpo.error, 'Falta la clave de la corrección');
    assert.match((await corregir('ana', b, cuerpo(b, { fotosBoletaUrls: [] }))).cuerpo.error, /al menos una foto/);
    assert.match((await corregir('ana', b, cuerpo(b, { fotosBoletaUrls: ['https://x/1', 'https://x/2', 'https://x/3', 'https://x/4'] }))).cuerpo.error, /hasta 3 fotos/);
    assert.match((await corregir('ana', b, cuerpo(b, { items: [] }))).cuerpo.error, /al menos un producto/); assert.match((await corregir('ana', b, cuerpo(b, { folio: '000' }))).cuerpo.error, /folio/i);
    assert.match((await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 0)] }))).cuerpo.error, /monto válido/); sinCambios(b);
  });
  await t('un producto que no es de esta boleta, o repetido, se rechaza', async () => {
    const b = await rechazada(); const otra = await boleta({ usuario: 'ana', productos: [['arroz', 5]] });
    assert.match((await corregir('ana', b, cuerpo(b, { items: [item(otra.gastos[0], 'arroz', 5)] }))).cuerpo.error, /no pertenece a esta boleta/);
    assert.match((await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1), item(b.gastos[0], 'arroz', 2)] }))).cuerpo.error, /repetido/); sinCambios(b);
  });
  await t('un producto nuevo debe estar activo en el catálogo; uno que ya estaba y no cambia se acepta aunque se haya retirado', async () => {
    const b = await rechazada({ productos: [['viejo', 1000], ['gas', 2500]] });
    assert.match((await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'viejo', 1000), item(null, 'viejo', 5)] }))).cuerpo.error, /Producto 2: el ítem no existe o ya no está activo/);
    assert.match((await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'arroz', 1000), item(b.gastos[1], 'viejo', 5)] }))).cuerpo.error, /Producto 2: el ítem no existe o ya no está activo/, 'cambiar a un producto retirado no');
    assert.equal((await corregir('ana', b, cuerpo(b, { items: [item(b.gastos[0], 'viejo', 1200), item(b.gastos[1], 'gas', 2500)] }))).status, 200, 'dejar el retirado tal cual sí');
  });
  await t('una boleta inexistente da 404', async () => { assert.equal((await pedir('PUT', '/api/gastos/documento/no-existe', { usuario: 'ana', cuerpo: { claveEdicion: 'k' } })).status, 404); });

  console.log('Folio');
  await t('cambiar el folio por uno que ya usa otra boleta del local: se pregunta, y al confirmar se guarda', async () => {
    const b = await rechazada(); await boleta({ usuario: 'beto', folio: '777', estado: 'PENDIENTE' });
    const r = await corregir('ana', b, cuerpo(b, { folio: '777' })); assert.equal(r.status, 409); assert.equal(r.cuerpo.codigo, 'FOLIO_REPETIDO'); sinCambios(b);
    assert.equal((await corregir('ana', b, cuerpo(b, { folio: '777', confirmarFolioRepetido: true }))).status, 200); assert.equal(lineasDe(b.id)[0].folioClave, '777');
  });
  await t('un folio usado solo por una boleta RECHAZADA no estorba, y si el folio no cambia no se revisa', async () => {
    const b = await rechazada(); await boleta({ usuario: 'beto', folio: '888', estado: 'RECHAZADO' });
    assert.equal((await corregir('ana', b, cuerpo(b, { folio: '888' }))).status, 200);
    const c = await rechazada({ folio: '555' }); await boleta({ usuario: 'beto', folio: '555', estado: 'APROBADO' });
    assert.equal((await corregir('ana', c, cuerpo(c, { folio: '555', claveEdicion: 'otra' }))).status, 200, 'mismo folio de antes: no se vuelve a preguntar');
  });

  T.cerrar();
  console.log(`\n${pruebas} pruebas de corrección de boletas OK`);
})().catch((e) => { console.error('FALLÓ:', e.message ? e.message.slice(0, 900) : e); process.exit(1); });

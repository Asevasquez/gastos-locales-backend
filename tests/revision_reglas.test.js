// Reglas puras de la revisión: quién puede aprobar / rechazar / reabrir / corregir, y cómo se agrupan las boletas.
const assert = require('node:assert/strict');
const path = require('path');
const R = require(path.join(__dirname, '..', 'src', 'utils', 'revisionGastos.js'));
const { evaluarEliminacion, construirEvento } = require(path.join(__dirname, '..', 'src', 'utils', 'historialGastos.js'));

let pruebas = 0;
const t = (nombre, fn) => { fn(); pruebas += 1; console.log('  ✓', nombre); };
const L1 = 'local-1'; const L2 = 'local-2';
const usuario = (rol, id, locales = [L1]) => ({ _id: id, rol, nombre: id, localesAsignados: locales });
const ANA = usuario('ADMINISTRADOR', 'ana'); const BETO = usuario('ADMINISTRADOR', 'beto');
const CARLA = usuario('ANALISTA', 'carla'); const GERO = usuario('GERENCIA', 'gero'); const SEBA = usuario('MASTER', 'seba', []);
const linea = (extra = {}) => ({ _id: `g${Math.random().toString(36).slice(2, 8)}`, local: L1, usuario: 'ana', documentoId: 'doc-1', estado: 'PENDIENTE', monto: 1000, productoNombre: 'Arroz', fecha: '2026-11-20', ...extra });

console.log('Quién puede revisar');
t('revisan MASTER, ANALISTA y GERENCIA; el ADMINISTRADOR no', () => {
  assert.deepEqual(R.ROLES_REVISORES, ['MASTER', 'ANALISTA', 'GERENCIA']);
  for (const u of [SEBA, CARLA, GERO]) assert.equal(R.puedeRevisar(u), true, u.rol);
  assert.equal(R.puedeRevisar(ANA), false); assert.equal(R.puedeRevisar(null), false);
});

console.log('Aprobar / rechazar');
t('un analista, gerencia o master aprueban una boleta pendiente de un local que ven', () => {
  for (const u of [CARLA, GERO, SEBA]) { const r = R.evaluarRevision(u, [linea(), linea()]); assert.equal(r.permitido, true, u.rol); assert.equal(r.pendientes.length, 2); }
});
t('un administrador no puede revisar (ni siquiera lo suyo)', () => {
  assert.match(R.evaluarRevision(ANA, [linea()]).error, /No tienes permiso para aprobar o rechazar/);
});
t('nadie revisa lo que subió él mismo, tampoco un MASTER', () => {
  const r = R.evaluarRevision(SEBA, [linea({ usuario: 'seba' })]); assert.equal(r.permitido, false); assert.match(r.error, /subiste tú/);
  assert.equal(R.evaluarRevision(SEBA, [linea({ usuario: 'ana' }), linea({ usuario: 'seba' })]).permitido, false, 'basta un producto propio');
});
t('un analista solo revisa los locales que tiene asignados; el MASTER, todos', () => {
  assert.match(R.evaluarRevision(CARLA, [linea({ local: L2 })]).error, /No tienes acceso al local/);
  assert.equal(R.evaluarRevision(SEBA, [linea({ local: L2 })]).permitido, true);
  assert.equal(R.evaluarRevision(usuario('GERENCIA', 'g2', [L2]), [linea({ local: { _id: L2, nombre: 'X' } })]).permitido, true, 'el local puede venir poblado');
});
t('una boleta ya revisada no se decide de nuevo (y el mensaje dice cómo quedó)', () => {
  assert.match(R.evaluarRevision(CARLA, [linea({ estado: 'APROBADO' })]).error, /ya fue revisada \(aprobada\)/);
  assert.match(R.evaluarRevision(CARLA, [linea({ estado: 'RECHAZADO' })]).error, /ya fue revisada \(rechazada\)/);
});
t('si solo algunos productos siguen pendientes, se decide sobre esos', () => {
  const r = R.evaluarRevision(CARLA, [linea({ estado: 'APROBADO' }), linea({ estado: 'PENDIENTE' }), linea({ estado: undefined })]);
  assert.equal(r.permitido, true); assert.equal(r.pendientes.length, 2, 'un gasto sin estado cuenta como pendiente');
});
t('aprobar y rechazar: los campos que se guardan (rechazar suma una vez rechazado)', () => {
  const ahora = new Date('2026-11-23T15:00:00Z');
  assert.deepEqual(R.camposDecision('APROBAR', CARLA, '', ahora), { $set: { estado: 'APROBADO', revisadoPor: 'carla', revisadoEn: ahora, motivoRechazo: null } });
  assert.deepEqual(R.camposDecision('RECHAZAR', CARLA, 'Foto ilegible', ahora), { $set: { estado: 'RECHAZADO', revisadoPor: 'carla', revisadoEn: ahora, motivoRechazo: 'Foto ilegible' }, $inc: { vecesRechazado: 1 } });
  assert.equal(R.MOTIVO_RECHAZO_MIN, 5);
});

console.log('Reabrir la revisión');
t('quien decidió puede reabrir; otro analista no; el MASTER sí', () => {
  const aprobada = [linea({ estado: 'APROBADO', revisadoPor: 'carla' })];
  assert.equal(R.evaluarReapertura(CARLA, aprobada).permitido, true);
  assert.match(R.evaluarReapertura(usuario('ANALISTA', 'otro'), aprobada).error, /quien la hizo, o un MASTER/);
  assert.equal(R.evaluarReapertura(SEBA, aprobada).permitido, true);
  assert.equal(R.evaluarReapertura(CARLA, [linea({ estado: 'RECHAZADO', revisadoPor: { _id: 'carla', nombre: 'Carla' } })]).permitido, true, 'el revisor puede venir poblado');
});
t('lo aprobado antes de existir la revisión (sin revisor) solo lo reabre un MASTER; una pendiente no se reabre; un administrador no', () => {
  const antigua = [linea({ estado: 'APROBADO', revisadoPor: null })];
  assert.equal(R.evaluarReapertura(CARLA, antigua).permitido, false); assert.equal(R.evaluarReapertura(SEBA, antigua).permitido, true);
  assert.match(R.evaluarReapertura(SEBA, [linea()]).error, /ya está pendiente/); assert.equal(R.evaluarReapertura(ANA, antigua).permitido, false);
  assert.deepEqual(R.camposReapertura(), { $set: { estado: 'PENDIENTE', revisadoPor: null, revisadoEn: null, motivoRechazo: null } });
});

console.log('Corregir una boleta rechazada');
t('el administrador corrige solo boletas RECHAZADAS que él subió, de un local que tiene', () => {
  const rechazada = [linea({ estado: 'RECHAZADO' }), linea({ estado: 'RECHAZADO' })];
  assert.deepEqual(R.evaluarCorreccion(ANA, rechazada, 'k1'), { permitido: true, yaAplicada: false });
  assert.match(R.evaluarCorreccion(BETO, rechazada, 'k1').error, /Solo puedes corregir las boletas que tú subiste/);
  assert.match(R.evaluarCorreccion(ANA, [linea({ estado: 'PENDIENTE' })], 'k1').error, /no está rechazada/);
  assert.match(R.evaluarCorreccion(ANA, [linea({ estado: 'APROBADO' })], 'k1').error, /no está rechazada/);
  assert.match(R.evaluarCorreccion(usuario('ADMINISTRADOR', 'ana', [L2]), rechazada, 'k1').error, /No tienes acceso al local/);
});
t('un analista o gerencia no corrigen; el MASTER corrige cualquier boleta, rechazada o no', () => {
  assert.equal(R.evaluarCorreccion(CARLA, [linea({ estado: 'RECHAZADO' })], 'k').permitido, false); assert.equal(R.evaluarCorreccion(GERO, [linea({ estado: 'RECHAZADO' })], 'k').permitido, false);
  assert.equal(R.evaluarCorreccion(SEBA, [linea({ estado: 'APROBADO', usuario: 'ana', local: L2 })], 'k').permitido, true);
});
t('un reintento de una corrección que ya se aplicó no es un error; una a medias se puede completar', () => {
  const aplicada = [linea({ estado: 'PENDIENTE', ultimaEdicion: 'k1' }), linea({ estado: 'PENDIENTE', ultimaEdicion: 'k1' })];
  assert.deepEqual(R.evaluarCorreccion(ANA, aplicada, 'k1'), { permitido: true, yaAplicada: true });
  assert.match(R.evaluarCorreccion(ANA, aplicada, 'otra-clave').error, /no está rechazada/, 'otra corrección distinta sí se rechaza');
  const aMedias = [linea({ estado: 'PENDIENTE', ultimaEdicion: 'k1' }), linea({ estado: 'RECHAZADO' })];
  assert.deepEqual(R.evaluarCorreccion(ANA, aMedias, 'k1'), { permitido: true, yaAplicada: false });
});
t('al reenviar: vuelve a PENDIENTE, se limpia la decisión y se recuerda por qué se había rechazado', () => {
  const ahora = new Date('2026-11-24T10:00:00Z'); const rechazada = linea({ estado: 'RECHAZADO', motivoRechazo: 'Monto no coincide', revisadoPor: { _id: 'carla', nombre: 'Carla' }, revisadoEn: new Date('2026-11-23T12:00:00Z') });
  assert.deepEqual(R.camposReenvio(rechazada, ahora, 'k1'), { estado: 'PENDIENTE', revisadoPor: null, revisadoEn: null, motivoRechazo: null, reenviadoEn: ahora, editadoEn: ahora, ultimaEdicion: 'k1', rechazoAnterior: { motivo: 'Monto no coincide', por: 'Carla', en: new Date('2026-11-23T12:00:00Z') } });
  const previo = { motivo: 'Antes', por: 'X', en: null }; assert.deepEqual(R.camposReenvio(linea({ estado: 'APROBADO', rechazoAnterior: previo }), ahora, 'k2').rechazoAnterior, previo, 'si no estaba rechazada, conserva lo anterior');
});

console.log('Boletas agrupadas');
t('los productos de una boleta se agrupan; el estado es "rechazada" si alguno lo está, si no "pendiente" mientras quede alguno', () => {
  assert.equal(R.estadoDeDocumento([linea({ estado: 'APROBADO' }), linea({ estado: 'RECHAZADO' })]), 'RECHAZADO');
  assert.equal(R.estadoDeDocumento([linea({ estado: 'APROBADO' }), linea({ estado: 'PENDIENTE' })]), 'PENDIENTE');
  assert.equal(R.estadoDeDocumento([linea({ estado: 'APROBADO' }), linea({ estado: 'APROBADO' })]), 'APROBADO');
});
t('agruparDocumentos: junta por boleta, suma el total, trae fotos, número y el motivo del rechazo; un gasto antiguo es su propia boleta', () => {
  const a1 = linea({ _id: 'a1', numeroDocumento: 152, folio: '123', monto: 1000, fotosBoletaUrls: ['f1', 'f2'], estado: 'RECHAZADO', motivoRechazo: 'Foto borrosa', vecesRechazado: 1, revisadoEn: new Date('2026-11-23'), createdAt: new Date('2026-11-20') });
  const a2 = linea({ _id: 'a2', numeroDocumento: 152, folio: '123', monto: 2500, estado: 'RECHAZADO', motivoRechazo: 'Foto borrosa', vecesRechazado: 1 });
  const antiguo = { _id: 'viejo1', local: L1, usuario: 'ana', monto: 700, fotoBoletaUrl: 'solo.jpg', estado: 'PENDIENTE', productoNombre: 'Gas' };
  const docs = R.agruparDocumentos([a1, a2, antiguo]);
  assert.equal(docs.length, 2); const d = docs[0];
  assert.deepEqual([d.id, d.numeroDocumento, d.folio, d.total, d.estado, d.motivoRechazo, d.vecesRechazado, d.lineas.length], ['doc-1', 152, '123', 3500, 'RECHAZADO', 'Foto borrosa', 1, 2]);
  assert.deepEqual(d.fotosBoletaUrls, ['f1', 'f2']); assert.equal(docs[1].id, 'viejo1', 'sin documentoId la boleta se identifica por el id del gasto'); assert.deepEqual(docs[1].fotosBoletaUrls, ['solo.jpg']); assert.equal(docs[1].documentoId, null);
  assert.equal(R.claveDocumento(antiguo), 'viejo1'); assert.equal(R.claveDocumento(a1), 'doc-1');
});

console.log('Eliminar y registrar');
t('un administrador ya no puede eliminar un gasto APROBADO; sí uno pendiente o rechazado del mes; el MASTER cualquiera', () => {
  const ahora = new Date('2026-11-23T15:00:00Z'); const g = (estado) => ({ _id: 'x', local: L1, usuario: 'ana', createdAt: new Date('2026-11-10T12:00:00Z'), estado });
  assert.match(evaluarEliminacion(ANA, g('APROBADO'), ahora).error, /ya fue aprobado y no se puede eliminar/);
  assert.equal(evaluarEliminacion(ANA, g('PENDIENTE'), ahora).permitido, true); assert.equal(evaluarEliminacion(ANA, g('RECHAZADO'), ahora).permitido, true); assert.equal(evaluarEliminacion(ANA, g(undefined), ahora).permitido, true, 'sin estado (antes de la migración) como siempre');
  assert.equal(evaluarEliminacion(SEBA, g('APROBADO'), ahora).permitido, true);
});
t('los eventos de revisión guardan el motivo (rechazo / reapertura) y no el de eliminación', () => {
  const base = { _id: 'g1', local: L1, usuario: 'ana' };
  assert.equal(construirEvento({ accion: 'RECHAZADO', gasto: base, realizadoPor: CARLA, motivoRevision: 'Foto ilegible' }).motivoRevision, 'Foto ilegible');
  assert.equal(construirEvento({ accion: 'APROBADO', gasto: base, realizadoPor: CARLA, motivoRevision: 'x' }).motivoRevision, null);
  assert.equal(construirEvento({ accion: 'REABIERTO', gasto: base, realizadoPor: CARLA, motivoRevision: 'Me equivoqué' }).motivoRevision, 'Me equivoqué');
  assert.equal(construirEvento({ accion: 'RECHAZADO', gasto: base, realizadoPor: CARLA, motivoRevision: 'x' }).motivoEliminacion, null);
});
t('el mes de inicio de la revisión se interpreta a medianoche de Chile', () => {
  assert.equal(R.inicioDeMes('2026-11').toISOString(), '2026-11-01T04:00:00.000Z'); assert.equal(R.inicioDeMes('2027-01').toISOString(), '2027-01-01T04:00:00.000Z');
});

console.log(`\n${pruebas} pruebas de las reglas de revisión OK`);

// Cruce automático entre la hoja GASTOS del presupuesto (Excel) y los gastos de la web de UN local y UN mes.
// Es la misma lógica del panel de presupuestos (portal_gastos.py → cruzar), pasada a Node para que corra aquí y no en cada PC.
// Función pura: no toca la base. La usa routes/conciliacion.js.
//
// Orden del cruce (lo que ya hay relacionado no se vuelve a tocar):
//   0. relaciones hechas a mano por un analista (mandan sobre todo lo demás)
//   1. correlativo: el N° de documento que el analista o el administrador escribió en la columna N del Excel
//   2. gasto por gasto: se miran TODAS las parejas posibles (gasto del presupuesto, línea de la web) y se evalúan tres reglas: monto (±$1),
//      cuenta contable y fecha (±2 días). Es pareja posible si calza el monto y al menos una de las otras dos. Se relacionan primero las
//      que cumplen más reglas (las 3 = «boleta»; 2 = «parcial», para revisar), y a igual puntaje la de fecha más cercana. Así una pareja
//      perfecta nunca se la lleva otro gasto parecido que llegó antes.
//   3. una fila contra la suma de varias líneas de la misma boleta (o cuenta y día), o contra una línea de monto parecido
// Lo que queda sin relacionar recibe sugerencias (líneas de la web de monto parecido) para relacionar a mano.

const DIAS_TOLERANCIA = 2; // la fecha del gasto del presupuesto y la de la web pueden diferir hasta 2 días (antes o después)
const DIAS_SOLO_CUENTA = 7; // si la fecha no calza pero sí monto y cuenta, solo se acepta hasta una semana de diferencia
const RATIOS_WEB = new Set(['GASTO DE PRODUCCION', 'GASTO DE PRODUCCION INDIRECTO', 'GASTOS DE ADMINISTRACION Y VENTAS']);
const MAX_SUGERENCIAS = 3;
const MONTO_SOSPECHOSO = 100; // montos menores a $100 en la web: probablemente cargados en miles

// 'artículos_de_oficina ' -> 'ARTICULOS DE OFICINA'
const normalizar = (v) => String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
const cuentaClave = (c) => normalizar(String(c == null ? '' : c).replace(/_/g, ' '));
const detalleDe = (g) => String(g.proveedor || g.item || '').trim();

function diasEntre(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  return Number.isNaN(x) || Number.isNaN(y) ? 99 : Math.abs(Math.round((x - y) / 86400000));
}

// Lo que identifica una fila aunque se muevan filas del Excel (se insertan o se borran gastos).
const firma = (g) => ({ fila: g.fila, fecha: String(g.fecha || ''), monto: g.monto || 0, detalle: detalleDe(g) });

// La fila de una relación guardada: misma fila y monto, o si se movió, misma fecha, monto y detalle.
function buscarFila(ppto, r) {
  for (const g of ppto) if (g.fila === r.fila && Math.abs((g.monto || 0) - r.monto) <= 1) return g;
  for (const g of ppto) {
    if (Math.abs((g.monto || 0) - r.monto) <= 1 && String(g.fecha || '') === r.fecha && detalleDe(g) === r.detalle) return g;
  }
  return null;
}

// Primera fila que ingresa el administrador: la siguiente a la última fila de plantilla (las que llevan "*" en FECHA).
function inicioAdmin(filas) {
  const marcadas = filas.filter((g) => String(g.fecha || '').trim() === '*').map((g) => g.fila);
  return marcadas.length ? Math.max(...marcadas) + 1 : 13;
}

const requiereWeb = (g, desde) => g.fila >= desde && Boolean(g.monto) && RATIOS_WEB.has(cuentaClave(g.ratio));

// Números de documento escritos en la columna CORRELATIVO: "7982", "3033, 3035", "3033 / 3035". "OK" o "NO ESTA APP" no son números.
function correlativosDe(v) {
  if (v == null) return [];
  const t = String(v);
  if (/[a-z]/i.test(t.replace(/\b(y|e)\b/gi, ''))) return [];
  return [...new Set((t.match(/\d+/g) || []).map(Number).filter((n) => n > 0))];
}

// filas: [{ fila, fecha, item, proveedor, monto, ratio, cuenta, medio, folio, correlativo }]
// web:   [{ id, fecha('AAAA-MM-DD'), producto, monto, estado, cuenta, documento, folio, numeroDocumento }]
// manuales: [{ tipo: 'relacion'|'separar', fila, fecha, monto, detalle, otras: [firma], gastoIds: [id] }]
// noAplica: { cuentas: [cuenta], filas: [firma] }
function cruzar({ filas, web, mes, manuales = [], noAplica = {} }) {
  const desde = inicioAdmin(filas);
  const ppto = filas
    .filter((g) => requiereWeb(g, desde) && (String(g.fecha || '').startsWith(mes) || !/^\d{4}/.test(String(g.fecha || ''))))
    .map((g) => ({ ...g, tipoCruce: null, portal: [] }));
  const naCuentas = new Set((noAplica.cuentas || []).map(cuentaClave));
  const excluidos = [];
  const excluidosFilas = new Set();
  for (const g of ppto) {
    if (naCuentas.has(cuentaClave(g.cuenta))) { excluidos.push({ g, por: 'cuenta' }); excluidosFilas.add(g.fila); }
    else if ((noAplica.filas || []).some((r) => buscarFila([g], r))) { excluidos.push({ g, por: 'gasto' }); excluidosFilas.add(g.fila); }
  }
  const activas = ppto.filter((g) => !excluidosFilas.has(g.fila));
  const portal = web.map((p) => ({ ...p, usado: false }));
  const porId = new Map(portal.map((p) => [String(p.id), p]));

  // «Desasociar»: filas que el cruce automático ya no toca (solo se relacionan a mano)
  const prohibido = new Set();
  const filasSep = new Set();
  const separados = [];
  for (const r of manuales) {
    if (r.tipo !== 'separar') continue;
    const g = buscarFila(activas, r);
    if (!g) continue;
    for (const i of r.gastoIds || []) prohibido.add(`${g.fila}|${i}`);
    filasSep.add(g.fila);
    separados.push({ fila: g.fila, fecha: r.fecha, monto: r.monto, detalle: r.detalle, gastoIds: r.gastoIds || [] });
  }
  const libre = (g, p) => !p.usado && !filasSep.has(g.fila);
  const sinRelacion = () => activas.filter((g) => !g.tipoCruce);

  // 0. Relaciones a mano. «otras»: más filas del presupuesto en la misma relación (p. ej. colación y uber subidos en una boleta)
  const huerfanas = [];
  for (const r of manuales) {
    if (r.tipo !== 'relacion') continue;
    const g = buscarFila(activas, r);
    const extras = (r.otras || []).map((o) => buscarFila(activas, o));
    const lineas = (r.gastoIds || []).map((i) => porId.get(String(i))).filter((p) => p && !p.usado);
    const grupo = [g, ...extras];
    if (!g || extras.includes(null) || grupo.some((x) => x.tipoCruce) || lineas.length === 0) {
      huerfanas.push({
        fila: r.fila, fecha: r.fecha, monto: r.monto, detalle: r.detalle,
        motivo: !g || extras.includes(null) ? 'la fila ya no está en GASTOS (cambió el monto o se borró)' : lineas.length === 0 ? 'las líneas de la web ya no están' : 'fila repetida'
      });
      continue;
    }
    lineas.forEach((l) => { l.usado = true; });
    for (const x of grupo) { x.tipoCruce = 'manual'; x.portal = lineas.map((l) => String(l.id)); }
  }

  // 1. Correlativo escrito en el Excel (columna N)
  const porNumero = new Map();
  for (const p of portal) if (p.numeroDocumento != null) { if (!porNumero.has(p.numeroDocumento)) porNumero.set(p.numeroDocumento, []); porNumero.get(p.numeroDocumento).push(p); }
  for (const g of sinRelacion()) {
    if (filasSep.has(g.fila)) continue;
    const nums = correlativosDe(g.correlativo);
    const lineas = nums.flatMap((n) => porNumero.get(n) || []).filter((p) => !p.usado || p.porCorrelativo);
    if (lineas.length === 0) continue;
    // las filas que comparten el mismo correlativo (colación + uber en una boleta) se relacionan con las mismas líneas
    lineas.forEach((l) => { l.usado = true; l.porCorrelativo = true; });
    g.tipoCruce = 'correlativo'; g.portal = [...new Set(lineas.map((l) => String(l.id)))];
  }

  // 2. Gasto por gasto: se puntúan todas las parejas (monto, cuenta, fecha) y se relacionan de la mejor a la peor
  const parejas = [];
  for (const g of sinRelacion()) {
    for (const p of portal) {
      if (!libre(g, p) || Math.abs(p.monto - g.monto) > 1) continue;
      const dias = diasEntre(p.fecha, g.fecha);
      const fechaOk = dias <= DIAS_TOLERANCIA;
      const cuentaOk = cuentaClave(p.cuenta) === cuentaClave(g.cuenta);
      if (!(fechaOk || (cuentaOk && dias <= DIAS_SOLO_CUENTA))) continue;
      parejas.push({ g, p, dias, puntaje: 1 + (fechaOk ? 1 : 0) + (cuentaOk ? 1 : 0) });
    }
  }
  parejas.sort((a, b) => b.puntaje - a.puntaje || a.dias - b.dias || a.g.fila - b.g.fila || String(a.p.id).localeCompare(String(b.p.id)));
  for (const { g, p, puntaje } of parejas) {
    if (g.tipoCruce || p.usado) continue;
    p.usado = true; g.tipoCruce = puntaje === 3 ? 'boleta' : 'parcial'; g.portal = [String(p.id)];
  }

  // 3. Un gasto contra varias líneas (misma boleta, o misma cuenta y día), o una sola línea de monto parecido
  for (const g of [...sinRelacion()].sort((a, b) => b.monto - a.monto)) {
    if (filasSep.has(g.fila)) continue;
    const grupos = new Map();
    const agregar = (k, p) => { if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(p); };
    for (const p of portal) {
      if (libre(g, p) && diasEntre(p.fecha, g.fecha) <= DIAS_TOLERANCIA) {
        if (p.documento) agregar(`doc|${p.documento}`, p);
        agregar(`dia|${p.fecha}|${cuentaClave(p.cuenta)}`, p);
      }
    }
    const tol = Math.max(Math.min(500, 0.1 * g.monto), 0.02 * g.monto);
    for (const p of portal) {
      if (libre(g, p) && diasEntre(p.fecha, g.fecha) <= DIAS_TOLERANCIA && (p.fecha === g.fecha || cuentaClave(p.cuenta) === cuentaClave(g.cuenta))) grupos.set(`linea|${p.id}`, [p]);
    }
    let mejor = null;
    for (const [k, ps] of grupos) {
      const dif = Math.abs(ps.reduce((a, p) => a + p.monto, 0) - g.monto);
      if (dif > tol) continue;
      if (!mejor || dif < mejor.dif || (dif === mejor.dif && ps.length < mejor.ps.length)) mejor = { dif, k, ps };
    }
    if (!mejor) continue;
    mejor.ps.forEach((p) => { p.usado = true; });
    g.tipoCruce = mejor.ps.length > 1 ? 'suma' : 'aprox'; g.portal = mejor.ps.map((p) => String(p.id));
  }

  // Sugerencias para relacionar a mano: líneas de la web sin gasto, de monto parecido
  const sobra = portal.filter((p) => !p.usado);
  const salidaFilas = [];
  for (const g of activas) {
    const fila = { fila: g.fila, fecha: /^\d{4}-\d{2}-\d{2}/.test(String(g.fecha)) ? String(g.fecha).slice(0, 10) : '', detalle: detalleDe(g), cuenta: String(g.cuenta || ''), monto: g.monto, tipoCruce: g.tipoCruce, gastoIds: g.portal, noAplica: null, sugerencias: [] };
    if (!g.tipoCruce) {
      const cands = [];
      for (const p of sobra) {
        if (prohibido.has(`${g.fila}|${p.id}`)) continue;
        const dif = Math.abs(p.monto - g.monto);
        if (g.monto && (dif <= 1 || dif / g.monto <= 0.3)) {
          cands.push([dif / g.monto + diasEntre(p.fecha, g.fecha) / 30 + (cuentaClave(p.cuenta) !== cuentaClave(g.cuenta) ? 0.2 : 0), String(p.id)]);
        }
      }
      fila.sugerencias = cands.sort((a, b) => a[0] - b[0]).slice(0, MAX_SUGERENCIAS).map((c) => c[1]);
    }
    salidaFilas.push(fila);
  }
  for (const { g, por } of excluidos) {
    salidaFilas.push({ fila: g.fila, fecha: /^\d{4}-\d{2}-\d{2}/.test(String(g.fecha)) ? String(g.fecha).slice(0, 10) : '', detalle: detalleDe(g), cuenta: String(g.cuenta || ''), monto: g.monto, tipoCruce: null, gastoIds: [], noAplica: por, sugerencias: [] });
  }
  salidaFilas.sort((a, b) => a.fila - b.fila);

  // Alertas: montos sospechosos y posibles repetidos (la misma boleta subida dos veces, o el mismo gasto anotado dos veces en GASTOS)
  const sospechosos = portal.filter((p) => p.monto > 0 && p.monto < MONTO_SOSPECHOSO).map((p) => String(p.id));
  const repWeb = new Map();
  for (const p of portal) {
    const folio = String(p.folio || '').trim();
    const clave = folio && folio !== '0' && folio !== 'None' ? `folio|${folio}|${Math.round(p.monto)}` : `dia|${p.fecha}|${Math.round(p.monto)}|${normalizar(p.producto)}`;
    if (!repWeb.has(clave)) repWeb.set(clave, []);
    repWeb.get(clave).push(String(p.id));
  }
  const repPpto = new Map();
  for (const g of ppto) {
    const clave = `${g.fecha || ''}|${Math.round(g.monto || 0)}|${normalizar(detalleDe(g))}`;
    if (!repPpto.has(clave)) repPpto.set(clave, []);
    repPpto.get(clave).push(g.fila);
  }
  const repetidos = [
    ...[...repWeb.values()].filter((v) => v.length > 1).map((ids) => ({ tipo: 'web', ids })),
    ...[...repPpto.values()].filter((v) => v.length > 1).map((f) => ({ tipo: 'ppto', filas: f.sort((a, b) => a - b) }))
  ];
  return { filas: salidaFilas, webSinPresupuesto: sobra.map((p) => String(p.id)), huerfanas, separados, repetidos, sospechosos, desde };
}

module.exports = { MONTO_SOSPECHOSO, DIAS_TOLERANCIA, DIAS_SOLO_CUENTA, RATIOS_WEB, normalizar, cuentaClave, firma, buscarFila, inicioAdmin, requiereWeb, correlativosDe, diasEntre, cruzar };

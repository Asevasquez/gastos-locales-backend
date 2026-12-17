// Conciliación del presupuesto (Excel) con los gastos de la web. Reglas puras, sin base de datos.
//
// El cruce lo calcula el PANEL de presupuestos (es quien lee los Excel) y lo envía a POST /api/conciliacion/lote.
// Aquí solo se guarda QUÉ gasto del presupuesto (fila) quedó relacionado con QUÉ gastos de la web (ids), y los
// estados se leen siempre de la base: así "aprobado / pendiente / por corregir" nunca queda desactualizado.
const mongoose = require('mongoose');

const MES_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIPOS_CRUCE = ['boleta', 'parcial', 'suma', 'aprox', 'manual', 'correlativo'];
const NO_APLICA = ['gasto', 'cuenta'];
const TOLERANCIA = 1; // $1 de diferencia sigue siendo "calza" (igual que el panel)
const MAX_LOCALES_POR_LOTE = 60;
const MAX_FILAS_POR_LOCAL = 3000;
const MAX_IDS_POR_FILA = 30;
const HORAS_VIGENCIA = 36; // un cruce con más horas que esto se avisa como desactualizado

const ORDEN_ESTADO_WEB = { RECHAZADO: 0, PENDIENTE: 1, APROBADO: 2 };

// ---------- Cierre del mes ----------
// El presupuesto de un mes se cierra el día CIERRE_DIA del mes siguiente (por defecto el 5): ese día todavía se puede
// trabajar y desde el día siguiente el mes queda congelado. CIERRE_DIA=0 desactiva el cierre.
function diaDeCierre() {
  const v = process.env.CIERRE_DIA === undefined || process.env.CIERRE_DIA === '' ? 5 : Number(process.env.CIERRE_DIA);
  return Number.isInteger(v) && v >= 0 && v <= 28 ? v : 5;
}

function sumarMes(mes) {
  const [y, m] = mes.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

// Último día en que se puede trabajar el mes ("2026-12-05" para noviembre), o null si no hay cierre.
function fechaDeCierre(mes, dia = diaDeCierre()) {
  if (!dia) return null;
  return `${sumarMes(mes)}-${String(dia).padStart(2, '0')}`;
}

// `hoyISO` = "YYYY-MM-DD" en la zona del negocio (utils/periodos.js → hoyEnZona).
function mesCerrado(mes, hoyISO, dia = diaDeCierre()) {
  const cierre = fechaDeCierre(mes, dia);
  return cierre !== null && hoyISO > cierre;
}

// ---------- Validar el envío del panel ----------
const texto = (v, max = 200) => String(v == null ? '' : v).trim().slice(0, max);
const esId = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);

function limpiarFila(f, i) {
  const donde = `fila ${i + 1}`;
  if (!f || typeof f !== 'object') return { error: `${donde}: formato no válido` };
  if (!Number.isInteger(f.fila) || f.fila < 1) return { error: `${donde}: falta el número de fila del presupuesto` };
  if (typeof f.monto !== 'number' || !Number.isFinite(f.monto) || f.monto < 0) return { error: `fila ${f.fila}: el monto no es válido` };
  // La fecha es solo informativa: si el presupuesto trae algo que no es AAAA-MM-DD (o una hora pegada), se toma el día o se deja vacía.
  const fechaCruda = texto(f.fecha, 40).slice(0, 10);
  const fecha = FECHA_RE.test(fechaCruda) ? fechaCruda : '';
  const gastoIds = Array.isArray(f.gastoIds) ? f.gastoIds : [];
  if (gastoIds.length > MAX_IDS_POR_FILA || !gastoIds.every(esId)) return { error: `fila ${f.fila}: los gastos relacionados no son válidos` };
  const sugerencias = Array.isArray(f.sugerencias) ? f.sugerencias.slice(0, 5) : [];
  if (!sugerencias.every(esId)) return { error: `fila ${f.fila}: las sugerencias no son válidas` };
  const noAplica = f.noAplica == null || f.noAplica === '' ? null : f.noAplica;
  if (noAplica !== null && !NO_APLICA.includes(noAplica)) return { error: `fila ${f.fila}: noAplica debe ser gasto o cuenta` };
  const tipoCruce = f.tipoCruce == null || f.tipoCruce === '' ? null : f.tipoCruce;
  if (tipoCruce !== null && !TIPOS_CRUCE.includes(tipoCruce)) return { error: `fila ${f.fila}: tipoCruce no válido` };
  if (gastoIds.length > 0 && noAplica) return { error: `fila ${f.fila}: no puede estar relacionada y marcada como «no aplica»` };
  return {
    fila: {
      fila: f.fila, fecha, detalle: texto(f.detalle), cuenta: texto(f.cuenta, 80), monto: f.monto, tipoCruce,
      gastoIds: [...new Set(gastoIds.map((x) => x.toLowerCase()))], noAplica, sugerencias: [...new Set(sugerencias.map((x) => x.toLowerCase()))]
    }
  };
}

// Cuerpo: { mes: "2026-11", forzar?: bool, locales: [{ codigoExterno, filas: [...], webSinPresupuesto: [id…] }] }
function validarLote(body) {
  if (!body || typeof body !== 'object') return { error: 'Falta el cuerpo del envío' };
  if (!MES_RE.test(String(body.mes || ''))) return { error: 'El mes debe tener el formato AAAA-MM' };
  if (!Array.isArray(body.locales) || body.locales.length === 0) return { error: 'Indica al menos un local' };
  if (body.locales.length > MAX_LOCALES_POR_LOTE) return { error: `Se pueden enviar hasta ${MAX_LOCALES_POR_LOTE} locales a la vez` };
  const codigos = new Set();
  const locales = [];
  for (const l of body.locales) {
    const codigoExterno = texto(l && l.codigoExterno, 60);
    if (!codigoExterno) return { error: 'Cada local necesita su codigoExterno' };
    if (codigos.has(codigoExterno)) return { error: `El local ${codigoExterno} viene repetido` };
    codigos.add(codigoExterno);
    if (!Array.isArray(l.filas)) return { error: `Local ${codigoExterno}: faltan las filas del presupuesto` };
    if (l.filas.length > MAX_FILAS_POR_LOCAL) return { error: `Local ${codigoExterno}: demasiadas filas (máximo ${MAX_FILAS_POR_LOCAL})` };
    const filas = [];
    const vistas = new Set();
    for (let i = 0; i < l.filas.length; i += 1) {
      const r = limpiarFila(l.filas[i], i);
      if (r.error) return { error: `Local ${codigoExterno}, ${r.error}` };
      if (vistas.has(r.fila.fila)) return { error: `Local ${codigoExterno}: la fila ${r.fila.fila} viene repetida` };
      vistas.add(r.fila.fila);
      filas.push(r.fila);
    }
    const web = Array.isArray(l.webSinPresupuesto) ? l.webSinPresupuesto : [];
    if (!web.every(esId)) return { error: `Local ${codigoExterno}: webSinPresupuesto tiene ids no válidos` };
    // Un gasto de la web no puede estar a la vez relacionado y "sin presupuesto".
    const usados = new Set(filas.flatMap((f) => f.gastoIds));
    const soloWeb = [...new Set(web.map((x) => x.toLowerCase()))].filter((id) => !usados.has(id));
    locales.push({ codigoExterno, filas, webSinPresupuesto: soloWeb });
  }
  return { mes: String(body.mes), forzar: body.forzar === true, locales };
}

// ---------- Evaluar una fila del presupuesto contra los gastos de la web ----------
const idStr = (v) => String(v && v._id !== undefined ? v._id : v);

// `porId`: Map(idString -> gasto). Devuelve el estado de la fila y su detalle.
//   SIN_BOLETA   no hay gasto de la web relacionado
//   NO_APLICA    no necesita boleta
//   CALZA        el monto de la web coincide (±$1)
//   DIFERENCIA   hay gasto en la web pero con otro monto
function evaluarFila(fila, porId) {
  const lineas = fila.gastoIds.map((id) => porId.get(String(id))).filter(Boolean);
  const base = { fila: fila.fila, fecha: fila.fecha, detalle: fila.detalle, cuenta: fila.cuenta, monto: fila.monto, tipoCruce: fila.tipoCruce, lineas };
  if (fila.noAplica) return { ...base, estado: 'NO_APLICA', noAplica: fila.noAplica, montoWeb: null, diferencia: null, estadoWeb: null, motivoRechazo: null };
  if (lineas.length === 0) return { ...base, estado: 'SIN_BOLETA', noAplica: null, montoWeb: null, diferencia: fila.monto, estadoWeb: null, motivoRechazo: null };
  const montoWeb = lineas.reduce((a, l) => a + (l.monto || 0), 0);
  const diferencia = Math.round(fila.monto - montoWeb);
  const estadoWeb = lineas.map((l) => l.estado || 'PENDIENTE').sort((a, b) => (ORDEN_ESTADO_WEB[a] ?? 1) - (ORDEN_ESTADO_WEB[b] ?? 1))[0];
  const motivos = [...new Set(lineas.filter((l) => l.estado === 'RECHAZADO' && l.motivoRechazo).map((l) => l.motivoRechazo))];
  return {
    ...base, estado: Math.abs(diferencia) <= TOLERANCIA ? 'CALZA' : 'DIFERENCIA', noAplica: null, montoWeb: Math.round(montoWeb), diferencia, estadoWeb,
    motivoRechazo: motivos.join('; ') || null
  };
}

// Evalúa todas las filas de un local. Varias filas del presupuesto pueden compartir UNA boleta (p. ej. colación y uber subidos juntos):
// son las que tienen exactamente los mismos gastos de la web. Se comparan juntas: la diferencia del grupo va en la primera fila
// y las demás quedan en 0 (igual que en el panel). Cada fila del grupo trae `grupo` (sus filas) y la primera, `montoGrupo`.
function evaluarFilas(filas, porId) {
  const evaluadas = filas.map((f) => evaluarFila(f, porId));
  const grupos = new Map();
  for (const e of evaluadas) {
    if (e.estado === 'NO_APLICA' || e.estado === 'SIN_BOLETA') continue;
    const original = filas.find((f) => f.fila === e.fila);
    const clave = [...original.gastoIds].map(String).sort().join(',');
    if (!grupos.has(clave)) grupos.set(clave, []);
    grupos.get(clave).push(e);
  }
  for (const miembros of grupos.values()) {
    if (miembros.length < 2) continue;
    const filasDelGrupo = miembros.map((m) => m.fila).sort((a, b) => a - b);
    const principal = miembros.find((m) => m.fila === filasDelGrupo[0]);
    const montoGrupo = miembros.reduce((a, m) => a + m.monto, 0);
    const diferencia = Math.round(montoGrupo - principal.montoWeb); // principal.montoWeb = total de la web de la boleta
    for (const m of miembros) {
      const esPrincipal = m === principal;
      m.grupo = filasDelGrupo;
      m.diferencia = esPrincipal ? diferencia : 0;
      m.montoWeb = esPrincipal ? Math.round(m.monto - diferencia) : m.monto;
      m.estado = Math.abs(m.diferencia) <= TOLERANCIA ? 'CALZA' : 'DIFERENCIA';
      if (esPrincipal) m.montoGrupo = montoGrupo;
    }
  }
  return evaluadas;
}

// Totales de un local a partir de sus filas ya evaluadas y de las líneas de la web que no están en el presupuesto.
// Tres niveles (en vez de "justificado"): aprobado, pendiente y por corregir (rechazado). Los importes son los del presupuesto.
function resumirLocal(evaluadas, soloWeb = []) {
  const exigidas = evaluadas.filter((e) => e.estado !== 'NO_APLICA');
  const suma = (lista) => lista.reduce((a, e) => a + e.monto, 0);
  const deNivel = (nivel) => exigidas.filter((e) => e.estadoWeb === nivel);
  const sinBoleta = exigidas.filter((e) => e.estado === 'SIN_BOLETA');
  const conWeb = exigidas.filter((e) => e.estado !== 'SIN_BOLETA');
  const conDiferencia = exigidas.filter((e) => e.estado === 'DIFERENCIA');
  const requiere = suma(exigidas);
  const enWeb = suma(conWeb);
  return {
    requiere, requiereN: exigidas.length,
    enWeb, enWebN: conWeb.length,
    cobertura: requiere > 0 ? enWeb / requiere : null,
    aprobado: suma(deNivel('APROBADO')), aprobadoN: deNivel('APROBADO').length,
    pendiente: suma(deNivel('PENDIENTE')), pendienteN: deNivel('PENDIENTE').length,
    porCorregir: suma(deNivel('RECHAZADO')), porCorregirN: deNivel('RECHAZADO').length,
    sinBoleta: suma(sinBoleta), sinBoletaN: sinBoleta.length,
    conDiferenciaN: conDiferencia.length,
    soloWeb: soloWeb.reduce((a, g) => a + (g.monto || 0), 0), soloWebN: soloWeb.length,
    noAplicaN: evaluadas.length - exigidas.length
  };
}

// Lo que se guarda en cada gasto de la web para mostrar el chip en la pantalla de Revisión.
//   CALZA / DIFERENCIA: el gasto está en el presupuesto (fila X)   ·   NO_ESTA: está en la web y no en el presupuesto
function marcasPorGasto(evaluadas, idsSoloWeb, ahora) {
  const marcas = new Map();
  for (const e of evaluadas) {
    if (e.estado !== 'CALZA' && e.estado !== 'DIFERENCIA') continue;
    if (e.grupo && e.fila !== e.grupo[0]) continue; // varias filas, una boleta: la marca la lleva la primera fila, con el total del grupo
    const montoPpto = e.grupo ? e.montoGrupo : e.monto;
    for (const l of e.lineas) {
      marcas.set(idStr(l._id), { estado: e.estado, fila: e.fila, montoPpto, diferencia: e.diferencia, tipoCruce: e.tipoCruce || null, actualizadoEn: ahora });
    }
  }
  for (const id of idsSoloWeb) marcas.set(String(id), { estado: 'NO_ESTA', fila: null, montoPpto: null, diferencia: null, tipoCruce: null, actualizadoEn: ahora });
  return marcas;
}

// Estado de una boleta completa (varios productos) para la cola de Revisión. Prioridad: DIFERENCIA > NO_ESTA > CALZA.
// Una boleta sin ninguna marca es SIN_CRUZAR (el panel aún no cruzó ese local o ese mes).
function conciliacionDeDocumento(lineas) {
  const marcas = lineas.map((l) => l.conciliacion).filter((m) => m && m.estado);
  if (marcas.length === 0) return { estado: 'SIN_CRUZAR', diferencia: 0, filas: [], actualizadoEn: null };
  const estados = new Set(marcas.map((m) => m.estado));
  const estado = estados.has('DIFERENCIA') ? 'DIFERENCIA' : estados.has('NO_ESTA') ? 'NO_ESTA' : 'CALZA';
  const porFila = new Map();
  for (const m of marcas) if (m.fila != null && !porFila.has(m.fila)) porFila.set(m.fila, m.diferencia || 0);
  const actualizadoEn = marcas.map((m) => m.actualizadoEn).filter(Boolean).sort((a, b) => new Date(a) - new Date(b)).pop() || null;
  return { estado, diferencia: [...porFila.values()].reduce((a, d) => a + d, 0), filas: [...porFila.keys()].sort((a, b) => a - b), actualizadoEn };
}

// ¿Pasaron más de HORAS_VIGENCIA desde el último envío del panel?
function estaVencido(actualizadoEn, ahora = new Date()) {
  if (!actualizadoEn) return true;
  return ahora.getTime() - new Date(actualizadoEn).getTime() > HORAS_VIGENCIA * 3600000;
}

const aObjectIds = (ids) => ids.map((id) => new mongoose.Types.ObjectId(id));

// ---------- Validar las filas del presupuesto que envía la web (POST /cruzar) ----------
const MAX_FILAS_PRESUPUESTO = 3000;
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '');
  s = /^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.'); // «15.000» en formato chileno
  return Number(s) || 0;
}

function validarPresupuesto(body) {
  if (!body || typeof body !== 'object') return { error: 'Falta el cuerpo del envío' };
  if (!MES_RE.test(String(body.mes || ''))) return { error: 'El mes debe tener el formato AAAA-MM' };
  if (!Array.isArray(body.filas) || body.filas.length === 0) return { error: 'No viene ninguna fila del presupuesto' };
  if (body.filas.length > MAX_FILAS_PRESUPUESTO) return { error: `Demasiadas filas (máximo ${MAX_FILAS_PRESUPUESTO})` };
  const vistas = new Set();
  const filas = [];
  for (const f of body.filas) {
    if (!f || !Number.isInteger(f.fila) || f.fila < 1) return { error: 'Una fila del presupuesto no trae su número de fila' };
    if (vistas.has(f.fila)) return { error: `La fila ${f.fila} viene repetida` };
    vistas.add(f.fila);
    const monto = num(f.monto);
    if (monto < 0) return { error: `fila ${f.fila}: el monto no es válido` };
    filas.push({
      fila: f.fila, fecha: texto(f.fecha, 40).slice(0, 10), item: texto(f.item), proveedor: texto(f.proveedor), monto, estatus: texto(f.estatus, 40), esteMes: texto(f.esteMes, 40), ratio: texto(f.ratio, 80),
      cuenta: texto(f.cuenta, 80), mes: texto(f.mes, 40), medio: texto(f.medio, 40), folio: texto(f.folio, 40), correlativo: texto(f.correlativo, 80)
    });
  }
  // Si el archivo trae fechas pero ninguna es del mes elegido, casi seguro se eligió el mes equivocado: no se cruza nada en silencio.
  const fechadas = filas.filter((f) => FECHA_RE.test(f.fecha));
  if (fechadas.length > 0 && !fechadas.some((f) => f.fecha.startsWith(String(body.mes)))) {
    const meses = [...new Set(fechadas.map((f) => f.fecha.slice(0, 7)))].sort();
    return { error: `Las fechas del presupuesto son de ${meses.join(', ')}, no de ${body.mes}. Elige el mes correcto.` };
  }
  return { mes: String(body.mes), filas, forzar: body.forzar === true };
}

module.exports = {
  validarPresupuesto, MAX_FILAS_PRESUPUESTO,
  MES_RE, TIPOS_CRUCE, TOLERANCIA, HORAS_VIGENCIA, MAX_LOCALES_POR_LOTE, MAX_FILAS_POR_LOCAL, MAX_IDS_POR_FILA, diaDeCierre, fechaDeCierre, mesCerrado, validarLote, evaluarFila, evaluarFilas, resumirLocal,
  marcasPorGasto, conciliacionDeDocumento, estaVencido, aObjectIds, idStr
};

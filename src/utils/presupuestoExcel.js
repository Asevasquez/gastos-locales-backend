// Lee la hoja GASTOS de un presupuesto (ya convertida a filas de celdas, como la entrega SheetJS con header:1 desde la fila 12)
// y la deja en el formato que espera POST /api/conciliacion/cruzar. El dashboard usa exactamente esta misma lógica
// (dashboard/src/utils/presupuestoExcel.js): si se cambia una, hay que cambiar la otra.
//
// Columnas de la hoja GASTOS (encabezado en la fila 12): B FECHA, C ITEM, D PROVEEDOR, E MONTO TOTAL, I RATIO,
// J CUENTA CONTABLE, L MEDIO DE PAGO, M FOLIO, N CORRELATIVO. Las filas del bloque fijo de la plantilla llevan "*" en FECHA.
const FILA_ENCABEZADO = 12;
const COL = { fecha: 1, item: 2, proveedor: 3, monto: 4, estatus: 5, esteMes: 6, ratio: 8, cuenta: 9, mes: 10, medio: 11, folio: 12, correlativo: 13 };

const t = (v) => (v == null ? '' : String(v).trim());
const dosDigitos = (n) => String(n).padStart(2, '0');
function aFechaISO(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return `${v.getUTCFullYear()}-${dosDigitos(v.getUTCMonth() + 1)}-${dosDigitos(v.getUTCDate())}`;
  // Fecha de Excel como número de serie (se lee así para no depender de la zona horaria del computador): 46327 = 2026-11-01
  if (typeof v === 'number' && v > 30000 && v < 80000) return aFechaISO(new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000));
  return t(v);
}
function numero(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  let s = String(v == null ? '' : v).replace(/[^\d.,-]/g, '');
  s = /^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.'); // «15.000» en formato chileno
  return Number(s) || 0;
}

// filasCelda: arreglo de filas (cada una, arreglo de celdas desde la columna A), la primera es la fila 12 (el encabezado).
function leerGastos(filasCelda) {
  const salida = [];
  filasCelda.forEach((r, i) => {
    if (i === 0) return;
    const fila = FILA_ENCABEZADO + i;
    const fecha = aFechaISO(r[COL.fecha]);
    const monto = numero(r[COL.monto]);
    if (fecha !== '*' && !monto) return; // filas vacías o de plantilla sin monto
    salida.push({
      fila, fecha, item: t(r[COL.item]), proveedor: t(r[COL.proveedor]), monto, estatus: t(r[COL.estatus]), esteMes: t(r[COL.esteMes]), ratio: t(r[COL.ratio]), cuenta: t(r[COL.cuenta]),
      mes: t(r[COL.mes]), medio: t(r[COL.medio]), folio: t(r[COL.folio]), correlativo: t(r[COL.correlativo])
    });
  });
  return salida;
}

module.exports = { FILA_ENCABEZADO, COL, leerGastos };

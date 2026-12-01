// Validación (pura) del cuerpo de POST /api/gastos/documento: una boleta o factura con uno o más productos.
const { validarFolio } = require('./folio');
const { normalizarFotos } = require('./fotosBoleta');
const { ITEM_MIN, ITEM_MAX } = require('./clasificacion');

const UNIDADES = ['KG', 'UN', 'LT', 'GR'];
const MEDIOS_PAGO = ['EFECTIVO', 'TRANSFERENCIA', 'EFECTIVO_FLUJO'];
const MAX_PRODUCTOS = 30;

function numeroPositivo(valor) {
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// Devuelve { error } o { datos } con todo ya normalizado.
function validarDocumento(body) {
  const { claveDocumento, local, folio, fecha, medioPago, items } = body || {};

  if (!local || !fecha || !medioPago) {
    return { error: 'Faltan campos obligatorios (local, fecha y medio de pago)' };
  }
  // 1 a 3 fotos: la lista nueva (`fotosBoletaUrls`) o la foto única de las apps antiguas (`fotoBoletaUrl`)
  const f0 = normalizarFotos(body || {});
  if (f0.error) return { error: f0.error };
  if (typeof claveDocumento !== 'string' || !claveDocumento.trim()) {
    return { error: 'Falta la clave única del documento' };
  }

  const f = validarFolio(folio);
  if (!f.ok) return { error: f.error };

  if (!MEDIOS_PAGO.includes(medioPago)) return { error: 'Medio de pago inválido' };
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(fecha)) || Number.isNaN(new Date(fecha).getTime())) {
    return { error: 'Fecha inválida' };
  }

  if (!Array.isArray(items) || items.length === 0) {
    return { error: 'El documento debe tener al menos un producto' };
  }
  if (items.length > MAX_PRODUCTOS) {
    return { error: `Un documento puede tener hasta ${MAX_PRODUCTOS} productos` };
  }

  const normalizados = [];
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i] || {};
    const n = i + 1;
    // Formato nuevo: categoría + cuenta contable + ítem escrito. Formato antiguo: producto del catálogo.
    let clasificacion = {};
    if (it.productoCatalogoId) {
      clasificacion = { productoCatalogoId: it.productoCatalogoId };
    } else {
      const categoria = typeof it.categoria === 'string' ? it.categoria.trim() : '';
      const cuentaContable = typeof it.cuentaContable === 'string' ? it.cuentaContable.trim() : '';
      const item = typeof it.item === 'string' ? it.item.trim().replace(/\s+/g, ' ') : '';
      if (!categoria) return { error: `Producto ${n}: selecciona la categoría` };
      if (!cuentaContable) return { error: `Producto ${n}: selecciona la cuenta contable` };
      if (item.length < ITEM_MIN) return { error: `Producto ${n}: escribe qué se compró o a qué corresponde (el ítem)` };
      if (item.length > ITEM_MAX) return { error: `Producto ${n}: el ítem es demasiado largo (máximo ${ITEM_MAX} caracteres)` };
      clasificacion = { categoria, cuentaContable, item };
    }
    const cantidad = numeroPositivo(it.cantidad);
    if (!cantidad) return { error: `Producto ${n}: ingresa una cantidad válida` };
    if (!UNIDADES.includes(it.unidadMedida)) return { error: `Producto ${n}: unidad de medida inválida` };
    const monto = numeroPositivo(it.monto);
    if (!monto) return { error: `Producto ${n}: ingresa un monto válido` };
    const motivo = typeof it.motivo === 'string' ? it.motivo.trim() : '';
    if (!motivo) return { error: `Producto ${n}: ingresa el motivo del gasto` };
    // `gastoId` (solo al corregir una boleta): el producto ya existente al que corresponde esta línea
    normalizados.push({ ...clasificacion, cantidad, unidadMedida: it.unidadMedida, monto, motivo, ...(it.gastoId ? { gastoId: String(it.gastoId) } : {}) });
  }

  return {
    datos: {
      claveDocumento: claveDocumento.trim().slice(0, 80),
      local,
      folio: f.folio,
      folioClave: f.clave,
      fecha,
      medioPago,
      fotos: f0.fotos,
      fotoBoletaUrl: f0.fotos[0],
      items: normalizados
    }
  };
}

module.exports = { validarDocumento, MAX_PRODUCTOS };

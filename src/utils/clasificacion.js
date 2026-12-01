// Cómo queda clasificado cada producto de una boleta: categoría, cuenta contable y nombre del ítem.
//   - Formato nuevo: la persona elige la categoría y la cuenta contable (del plan contable) y ESCRIBE el ítem (qué se compró o a
//     qué corresponde).
//   - Formato antiguo (apps ya instaladas): elige un producto del catálogo y de él salen el nombre, la categoría y la cuenta.
// Los dos se aceptan, para que una app sin actualizar siga funcionando.
const { validarClasificacion } = require('./planContable');

const ITEM_MIN = 2;
const ITEM_MAX = 120;

// "  Cebollín  Chino " -> "cebollin chino": sin tildes, mayúsculas ni espacios de más (sirve para reconocer el mismo ítem escrito
// de formas distintas).
function normalizarTexto(texto) {
  return String(texto == null ? '' : texto)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Con qué se agrupa un gasto para las alertas de montos atípicos y de precios: el producto del catálogo (formato antiguo), o la
// cuenta contable más el nombre normalizado del ítem (formato nuevo).
function claveItemDe({ productoCatalogoId, cuentaContable, productoNombre }) {
  if (productoCatalogoId) return String(productoCatalogoId);
  return `t:${normalizarTexto(cuentaContable)}|${normalizarTexto(productoNombre)}`;
}

// Resuelve los campos de clasificación de un producto de la boleta, o devuelve { error }.
//   it: el producto ya normalizado por validarDocumento.   productos: Map(id -> producto del catálogo) del formato antiguo.
//   existente: el gasto que se está corrigiendo (si lo hay): lo que no cambió se acepta tal cual, aunque ya no esté en el plan.
function resolverClasificacion(it, { productos = new Map(), existente = null } = {}) {
  if (it.productoCatalogoId) {
    const p = productos.get(String(it.productoCatalogoId));
    const sinCambio = existente && String(existente.productoCatalogoId || '') === String(it.productoCatalogoId);
    if (!p || (!p.activo && !sinCambio)) return { error: 'el ítem no existe o ya no está activo en el catálogo' };
    return { campos: { productoNombre: p.item, productoCatalogoId: p._id, categoria: p.ratio, cuentaContable: p.cuentaContable, claveItem: String(p._id) } };
  }

  const mismaClasificacion = existente && existente.categoria === it.categoria && existente.cuentaContable === it.cuentaContable;
  if (!mismaClasificacion) {
    const error = validarClasificacion(it.categoria, it.cuentaContable);
    if (error) return { error };
  }
  // un gasto antiguo que sigue igual (misma categoría, cuenta e ítem) conserva su vínculo con el catálogo
  if (existente && existente.productoCatalogoId && mismaClasificacion && normalizarTexto(existente.productoNombre) === normalizarTexto(it.item)) {
    return {
      campos: {
        productoNombre: existente.productoNombre, productoCatalogoId: existente.productoCatalogoId, categoria: it.categoria,
        cuentaContable: it.cuentaContable, claveItem: existente.claveItem || String(existente.productoCatalogoId)
      }
    };
  }
  return {
    campos: {
      productoNombre: it.item, productoCatalogoId: null, categoria: it.categoria, cuentaContable: it.cuentaContable,
      claveItem: claveItemDe({ cuentaContable: it.cuentaContable, productoNombre: it.item })
    }
  };
}

module.exports = { ITEM_MIN, ITEM_MAX, normalizarTexto, claveItemDe, resolverClasificacion };

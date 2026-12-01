// Plan contable: las categorías (RATIO) y, de cada una, las cuentas contables que se pueden elegir al ingresar un gasto.
// Es la lista oficial de la planilla. Las apps la descargan de GET /api/catalogo/plan-contable (y llevan una copia por si no hay
// conexión), así que para agregar o cambiar una cuenta basta editar este archivo y reiniciar el servidor.
// Los valores se guardan TAL CUAL (con sus tildes, guiones bajos y mayúsculas): son los que salen en la columna CUENTA CONTABLE
// del Excel.
const PLAN_CONTABLE = [
  { categoria: 'gasto_de_producción', cuentas: ['compras', 'compras_kamver'] },
  { categoria: 'gasto_de_producción_indirecto', cuentas: ['aseo', 'bebidas', 'bidón', 'botella', 'indirectos_kamver'] },
  {
    categoria: 'gastos_de_administración_y_ventas',
    cuentas: [
      'agua', 'arreglos_local', 'arriendo', 'artículos_de_oficina', 'asesoria', 'bencina', 'colación_personal', 'comisión_amipass',
      'comisión_aplicaciones', 'comisión_sodexo', 'comisión_transbank', 'control_de_plagas', 'cuota_fija_inversionistas', 'donativos',
      'faltante_aplicaciones', 'gas', 'honorarios_contabilidad', 'impuestos', 'internet', 'luz', 'máquinas_y_equipos', 'menaje', 'mermas',
      'multas', 'pasivos', 'patentes', 'publicidad_y_marketing', 'propinas', 'royalty', 'software', 'teléfonos', 'trámites', 'uber',
      'uniformes'
    ]
  },
  {
    categoria: 'remuneraciones',
    cuentas: [
      'administrador', 'ayudante', 'despachos', 'feriados', 'finiquitos', 'garzon', 'horas_extras', 'imposiciones', 'maestros',
      'part time', 'repartidor', 'subadministrador', 'vendedora'
    ]
  },
  { categoria: 'gastos_de_emprendedor', cuentas: ['Emprendedor', 'Pasivos Admin', 'Previred Admin', 'Otros'] }
];

const categorias = () => PLAN_CONTABLE.map((c) => c.categoria);
const cuentasDe = (categoria) => (PLAN_CONTABLE.find((c) => c.categoria === categoria) || { cuentas: [] }).cuentas;

// Devuelve el mensaje de error, o null si la categoría existe y la cuenta pertenece a ella.
function validarClasificacion(categoria, cuentaContable) {
  if (!categoria) return 'selecciona la categoría';
  if (!cuentaContable) return 'selecciona la cuenta contable';
  if (!categorias().includes(categoria)) return 'la categoría no es válida';
  if (!cuentasDe(categoria).includes(cuentaContable)) return 'la cuenta contable no corresponde a la categoría';
  return null;
}

module.exports = { PLAN_CONTABLE, categorias, cuentasDe, validarClasificacion };

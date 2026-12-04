const mongoose = require('mongoose');

// Resultado del cruce de UN local y UN mes entre su presupuesto (hoja GASTOS del Excel) y los gastos de la web.
// Lo envía el panel de presupuestos (POST /api/conciliacion/lote) y cada envío reemplaza el anterior del mismo local y mes.
// Solo se guarda qué fila del presupuesto quedó relacionada con qué gastos de la web: el estado de cada gasto
// (aprobado, pendiente, rechazado) se lee siempre de la colección de gastos, así nunca queda desactualizado.
const filaSchema = new mongoose.Schema(
  {
    fila: { type: Number, required: true }, // fila de la hoja GASTOS
    fecha: { type: String, default: '' }, // "AAAA-MM-DD" tal como está en el presupuesto
    detalle: { type: String, default: '' },
    cuenta: { type: String, default: '' },
    monto: { type: Number, required: true },
    tipoCruce: { type: String, enum: ['boleta', 'parcial', 'suma', 'aprox', 'manual', 'correlativo', null], default: null },
    gastoIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Gasto' }], // gastos de la web relacionados con esta fila
    noAplica: { type: String, enum: ['gasto', 'cuenta', null], default: null }, // no necesita boleta
    sugerencias: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Gasto' }] // líneas de la web de monto parecido (solo si no está relacionada)
  },
  { _id: false }
);

const conciliacionSchema = new mongoose.Schema(
  {
    local: { type: mongoose.Schema.Types.ObjectId, ref: 'Local', required: true },
    mes: { type: String, required: true }, // "2026-11": el mes del presupuesto
    filas: [filaSchema],
    webSinPresupuesto: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Gasto' }], // gastos de la web que no están en el presupuesto
    // Cuando el cruce se hizo en la web (POST /cruzar): las filas leídas del Excel, para poder recalcular tras cada relación manual
    presupuesto: { type: [mongoose.Schema.Types.Mixed], default: undefined },
    huerfanas: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // relaciones manuales cuya fila o líneas ya no existen
    separados: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // filas «desasociadas»
    repetidos: { type: [mongoose.Schema.Types.Mixed], default: undefined }, // posibles repetidos: { tipo:'web', ids } o { tipo:'ppto', filas }
    sospechosos: { type: [String], default: undefined }, // líneas de la web con monto menor a $100
    actualizadoEn: { type: Date, required: true },
    actualizadoPor: { type: mongoose.Schema.Types.ObjectId, ref: 'Usuario', default: null }
  },
  { timestamps: true }
);

conciliacionSchema.index({ local: 1, mes: 1 }, { unique: true });
conciliacionSchema.index({ mes: 1 });

module.exports = mongoose.model('Conciliacion', conciliacionSchema);

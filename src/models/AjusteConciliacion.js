const mongoose = require('mongoose');

// Decisiones de un analista que sobreviven a cada nueva carga del presupuesto:
//   relacion        una fila del presupuesto (y, si van juntas, `otras`) relacionada a mano con una o más líneas de la web
//   separar         «desasociar»: el cruce automático ya no junta esa fila con esas líneas
//   noAplicaGasto   una fila que no necesita boleta (solo ese mes)
//   noAplicaCuenta  toda una cuenta del local que no necesita boleta (vale para todos los meses; `mes` queda vacío)
// La fila se identifica por su «firma» (fila, fecha, monto, detalle) para que siga valiendo aunque se muevan filas del Excel.
const firmaSchema = new mongoose.Schema({ fila: Number, fecha: String, monto: Number, detalle: String }, { _id: false });

const ajusteSchema = new mongoose.Schema(
  {
    local: { type: mongoose.Schema.Types.ObjectId, ref: 'Local', required: true },
    mes: { type: String, default: null },
    tipo: { type: String, enum: ['relacion', 'separar', 'noAplicaGasto', 'noAplicaCuenta'], required: true },
    fila: { type: Number, default: null },
    fecha: { type: String, default: '' },
    monto: { type: Number, default: 0 },
    detalle: { type: String, default: '' },
    otras: [firmaSchema],
    gastoIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Gasto' }],
    cuenta: { type: String, default: '' },
    origen: { type: String, default: null }, // 'sugerencia' si se aceptó una sugerencia
    creadoPor: { type: mongoose.Schema.Types.ObjectId, ref: 'Usuario', default: null }
  },
  { timestamps: true }
);

ajusteSchema.index({ local: 1, mes: 1, tipo: 1 });

module.exports = mongoose.model('AjusteConciliacion', ajusteSchema);

const mongoose = require('mongoose');

// Resultado de leer las fotos de una boleta pendiente (lector de fotos) y compararlas con lo ingresado.
// Es una ayuda para quien revisa: no cambia el estado del gasto. Se vuelve a leer si la boleta cambia (`version`).
const lecturaFotoSchema = new mongoose.Schema({
  documentoId: { type: String, required: true, unique: true }, // el `id` de la boleta (documentoId, o el id del gasto en las antiguas)
  local: { type: mongoose.Schema.Types.ObjectId, ref: 'Local', index: true },
  version: { type: String, default: null }, // huella de folio, total, fecha y fotos con que se leyó; null = la lectura falló
  datos: { type: mongoose.Schema.Types.Mixed, default: null }, // { folio, total, fecha, fotos }
  resultado: { type: mongoose.Schema.Types.Mixed, default: null }, // lo que devuelve el lector, sin el texto
  reglasV: { type: Number, default: 1 }, // versión de las reglas con que se calculó `resultado` (utils/reglasBoletas.VERSION_REGLAS)
  texto: { type: String, default: '' }, // todo lo leído: sirve para repetir las reglas sin volver a leer la foto
  huellaTexto: { type: String, default: null }, // huella del texto leído (para detectar la misma foto subida dos veces)
  leidoEn: { type: Date, default: null },
  intentos: { type: Number, default: 0 },
  ultimoError: { type: String, default: null },
  ultimoIntento: { type: Date, default: null },
  actualizadoEn: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 120 } // las lecturas viejas se borran solas
});

module.exports = mongoose.model('LecturaFoto', lecturaFotoSchema);

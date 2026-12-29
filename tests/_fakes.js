// Simulaciones (sin MongoDB) del contador y del registro de documentos. Las usan las pruebas de rutas que
// crean gastos, porque ahora cada gasto nuevo recibe un número correlativo.
function crearFakesCorrelativo() {
  const estado = { valor: 0, documentos: [], antesDeUpsert: null };
  const Contador = {
    findOneAndUpdate: async (filtro, update) => {
      if (update.$inc) estado.valor += update.$inc.valor;
      return { _id: filtro._id, valor: estado.valor };
    },
    updateOne: async (filtro, update) => {
      if (update.$max) estado.valor = Math.max(estado.valor, update.$max.valor);
    }
  };
  const mismo = (d, f) => String(d.usuario) === String(f.usuario) && d.claveDocumento === f.claveDocumento;
  const DocumentoGasto = {
    findOne: (f) => Promise.resolve(estado.documentos.find((d) => mismo(d, f)) || null),
    findOneAndUpdate: async (f, update) => {
      if (estado.antesDeUpsert) { const hook = estado.antesDeUpsert; estado.antesDeUpsert = null; await hook(); }
      let doc = estado.documentos.find((d) => mismo(d, f));
      if (!doc) { doc = { usuario: f.usuario, claveDocumento: f.claveDocumento, numero: update.$setOnInsert.numero }; estado.documentos.push(doc); }
      return doc; // si ya existía (otro envío ganó la carrera), se devuelve el existente
    }
  };
  return { Contador, DocumentoGasto, estado };
}

module.exports = { crearFakesCorrelativo };

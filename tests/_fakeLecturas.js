// Colección LecturaFoto en memoria: lo justo que usan la cola de «Revisar fotos» y el proceso periódico.
const igual = (a, b) => String(a) === String(b);

function crearLecturas() {
  const docs = [];
  const copiar = (d) => JSON.parse(JSON.stringify(d));
  const coincide = (d, f) => Object.entries(f).every(([k, c]) => (c && c.$in ? c.$in.some((x) => igual(d[k], x)) : igual(d[k], c)));
  const LecturaFoto = {
    find: (filtro = {}) => {
      const r = () => docs.filter((d) => coincide(d, filtro)).map(copiar);
      const c = { select: () => c, lean: () => c, then: (ok, mal) => Promise.resolve(r()).then(ok, mal) };
      return c;
    },
    findOneAndUpdate: async (filtro, update, opciones = {}) => {
      let d = docs.find((x) => coincide(x, filtro));
      if (!d) { if (!opciones.upsert) return null; d = { ...filtro }; docs.push(d); }
      Object.assign(d, update.$set || {});
      for (const [k, v] of Object.entries(update.$inc || {})) d[k] = (d[k] || 0) + v;
      return copiar(d);
    }
  };
  return { LecturaFoto, docs };
}

module.exports = { crearLecturas };

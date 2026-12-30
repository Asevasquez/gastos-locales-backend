// Colección LecturaFoto en memoria: lo justo que usan la cola de «Revisar fotos» y el proceso periódico.
const igual = (a, b) => String(a) === String(b);

function crearLecturas() {
  const docs = [];
  const copiar = (d) => JSON.parse(JSON.stringify(d));
  const cumple = (v, c) => {
    if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).some((k) => k.startsWith('$'))) {
      return Object.entries(c).every(([op, x]) => {
        if (op === '$in') return x.some((y) => igual(v, y));
        if (op === '$ne') return !igual(v, x);
        if (op === '$gte') return v != null && v >= x;
        if (op === '$not') return !cumple(v, x);
        throw new Error(`operador no soportado en el fake: ${op}`);
      });
    }
    return igual(v, c);
  };
  const coincide = (d, f) => Object.entries(f).every(([k, c]) => cumple(d[k], c));
  const LecturaFoto = {
    find: (filtro = {}) => {
      let tope = Infinity;
      const r = () => docs.filter((d) => coincide(d, filtro)).slice(0, tope).map(copiar);
      const c = { select: () => c, lean: () => c, limit: (n) => { tope = n; return c; }, then: (ok, mal) => Promise.resolve(r()).then(ok, mal) };
      return c;
    },
    updateOne: async (filtro, update) => {
      const d = docs.find((x) => coincide(x, filtro));
      if (d) Object.assign(d, update.$set || {});
      return { matchedCount: d ? 1 : 0 };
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

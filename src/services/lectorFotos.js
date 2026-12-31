// Lee las fotos de un gasto (OCR) y las compara con lo ingresado, todo dentro de este mismo backend (antes era un servicio Python aparte).
// No aprueba, no rechaza y no guarda nada: solo devuelve la lectura y la sugerencia de las reglas.
//
//   lector.evaluar({ folio, fecha, total }, ['https://...jpg'])  -> { texto, ...reglas }   lee las fotos y aplica las reglas
//   lector.reglas({ folio, fecha, total }, texto)                -> reglas               solo reglas, con un texto ya leído
//
// Las fotos de las boletas se guardan en el disco de este mismo backend (uploads/boletas): se leen directo del archivo, sin descargarlas.
// Solo si una foto está en otro sitio se baja por https, y únicamente de los dominios de FOTOS_HOSTS.
// Variables: PUBLIC_URL (la dirección con la que se guardaron las fotos), FOTOS_HOSTS (otros dominios permitidos, por coma), OCR_HILOS (3).
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { evaluar: aplicarReglas } = require('../utils/reglasBoletas');

const MAX_FOTOS = 8;
const MAX_BYTES = 20 * 1024 * 1024;
const ESPERA_FOTO_MS = 60000;

class Invalido extends Error {}

function documento(d) {
  if (!d || typeof d !== 'object') throw new Invalido('Falta «documento»');
  const fecha = String(d.fecha || '').slice(0, 10);
  const total = Number(d.total);
  const f = /^\d{4}-\d{2}-\d{2}$/.test(fecha) ? new Date(`${fecha}T00:00:00Z`) : null;
  if (!f || Number.isNaN(f.getTime()) || f.toISOString().slice(0, 10) !== fecha || d.total === null || d.total === '' || !Number.isFinite(total)) {
    throw new Invalido('«fecha» (AAAA-MM-DD) y «total» (número) son obligatorios');
  }
  return { folio: String(d.folio || ''), fecha, total };
}

function hostsDe(texto) {
  return new Set(String(texto || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean));
}

const CARPETA_FOTOS = path.join(__dirname, '..', '..', 'uploads', 'boletas');
const RUTA_FOTOS = '/uploads/boletas/';

// Foto guardada en este mismo servidor: se lee del disco. Solo el nombre del archivo (nunca rutas) dentro de la carpeta de boletas.
async function leerLocal(u, carpeta) {
  const nombre = path.basename(decodeURIComponent(u.pathname));
  if (!nombre || nombre.startsWith('.')) throw new Invalido('Nombre de foto inválido');
  const archivo = path.join(carpeta, nombre);
  let st;
  try { st = await fs.promises.stat(archivo); } catch { throw new Error('la foto no está en el servidor'); }
  if (!st.isFile()) throw new Error('la foto no está en el servidor');
  if (st.size > MAX_BYTES) throw new Invalido('La foto pesa demasiado');
  return fs.promises.readFile(archivo);
}

// Obtiene una foto: del disco si es de este servidor; si no, solo https, solo de los dominios permitidos, sin seguir redirecciones y con tope de tamaño.
async function bajar(url, { hosts, fetchFn = fetch, carpeta = CARPETA_FOTOS, hostPropio = '' }) {
  let u;
  try { u = new URL(String(url)); } catch { throw new Invalido('La foto no es de un dominio permitido (FOTOS_HOSTS)'); }
  if (hostPropio && u.host.toLowerCase() === hostPropio && u.pathname.startsWith(RUTA_FOTOS)) return leerLocal(u, carpeta);
  if (u.protocol !== 'https:' || !hosts.has(u.hostname.toLowerCase())) throw new Invalido('La foto no es de un dominio permitido (FOTOS_HOSTS)');
  const r = await fetchFn(u.href, { redirect: 'manual', signal: AbortSignal.timeout(ESPERA_FOTO_MS) });
  if (r.status !== 200) throw new Error(`la foto respondió ${r.status}`);
  const partes = [];
  let total = 0;
  for await (const parte of r.body) {
    total += parte.length;
    if (total > MAX_BYTES) { try { await r.body.cancel(); } catch { /* ya cerrada */ } throw new Invalido('La foto pesa demasiado'); }
    partes.push(Buffer.from(parte));
  }
  return Buffer.concat(partes);
}

// Motor de OCR en un hilo aparte (se levanta al leer la primera foto y se reinicia solo si se cae).
// Se reinicia solo: cada `reciclarCada` fotos (para que la memoria no crezca) y tras `maxSeguidos` fallos seguidos (motor trabado).
function crearMotorOcr({ hilos = 3, archivo = path.join(__dirname, 'ocrWorker.js'), reciclarCada = 250, maxSeguidos = 3 } = {}) {
  let worker = null;
  let leidas = 0;
  let seguidos = 0;
  let siguiente = 1;
  const esperando = new Map();
  let cola = Promise.resolve(); // una foto a la vez

  function levantar() {
    const w = new Worker(archivo, { workerData: { hilos } });
    w.on('message', ({ id, texto, error }) => {
      const p = esperando.get(id);
      if (!p) return;
      esperando.delete(id);
      if (!esperando.size) w.unref(); // sin fotos en curso, el hilo no mantiene vivo el proceso
      if (error) p.reject(new Error(error)); else p.resolve(texto);
    });
    const caer = (err) => {
      for (const p of esperando.values()) p.reject(err);
      esperando.clear();
      if (worker === w) worker = null;
    };
    w.on('error', caer);
    w.on('exit', (code) => caer(new Error(`el lector de fotos se detuvo (${code})`)));
    w.unref();
    return w;
  }

  const reiniciar = async () => {
    if (!worker) return;
    const w = worker;
    worker = null;
    await w.terminate();
  };

  const leer = (foto) => {
    const tarea = cola.then(async () => {
      if (worker && leidas >= reciclarCada) { await reiniciar(); leidas = 0; }
      const texto = await new Promise((resolve, reject) => {
      if (!worker) worker = levantar();
      const id = siguiente++;
      esperando.set(id, { resolve, reject });
      worker.ref(); // mientras haya una foto en curso, el proceso espera su resultado
      worker.postMessage({ id, foto });
      });
      return texto;
    }).then(
      (texto) => { leidas += 1; seguidos = 0; return texto; },
      async (err) => {
        seguidos += 1;
        if (seguidos >= maxSeguidos) { seguidos = 0; leidas = 0; await reiniciar(); } // varios fallos seguidos: el motor está trabado, se parte de cero
        throw err;
      }
    );
    cola = tarea.catch(() => {});
    return tarea;
  };
  return { leer, cerrar: reiniciar };
}

// publicUrl: PUBLIC_URL del backend (las fotos subidas aquí tienen esa dirección). carpeta: dónde están en el disco.
function crearLector({ hosts, hilos = 3, motor, fetchFn = fetch, publicUrl = '', carpeta = CARPETA_FOTOS } = {}) {
  let hostPropio = '';
  try { hostPropio = publicUrl ? new URL(publicUrl).host.toLowerCase() : ''; } catch { /* PUBLIC_URL mal escrita: no se lee del disco */ }
  const permitidos = hosts instanceof Set ? hosts : hostsDe(hosts);
  const ocr = motor || crearMotorOcr({ hilos });
  return {
    async evaluar(doc, fotos) {
      const d = documento(doc);
      if (!Array.isArray(fotos) || fotos.length > MAX_FOTOS) throw new Invalido(`«fotos» debe ser una lista de hasta ${MAX_FOTOS} direcciones`);
      const textos = [];
      for (const u of fotos) {
        const bytes = await bajar(u, { hosts: permitidos, fetchFn, carpeta, hostPropio });
        textos.push(await ocr.leer(bytes));
      }
      const texto = textos.join(' || '); // el doble separador indica que hay más de una foto
      return { texto, ...aplicarReglas(d, texto) };
    },
    async reglas(doc, texto) {
      return aplicarReglas(documento(doc), String(texto || ''));
    },
    cerrar: () => (ocr.cerrar ? ocr.cerrar() : undefined)
  };
}

module.exports = { crearLector, crearMotorOcr, bajar, documento, hostsDe, Invalido, MAX_FOTOS, MAX_BYTES };

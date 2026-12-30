// Reglas para comparar el texto leído de las fotos con lo ingresado en el gasto. Solo texto: sin red ni base de datos.
// Es la traducción literal de servicio/reglas_boletas.py (paquete TI): mismas reglas, mismos motivos, mismo resultado.
//
//   evaluar(doc, texto) -> tipo de documento, qué coincide, grupo y motivo de rechazo sugerido
//
// Grupos:
//   lista      boleta donde coinciden monto, folio y fecha
//   problema   se leyó algo que contradice lo ingresado (otra fecha, otro total, viaje sin terminar, sin documento)
//   mano       vale o formulario escrito a mano: siempre lo decide la persona
//   ver        no se pudo confirmar todo: hay que mirar la foto
// El grupo y el motivo son una sugerencia: aquí nunca se aprueba ni se rechaza.

// Sube cuando cambia una regla: el proceso de lectura recalcula (sin volver a leer las fotos) las lecturas guardadas con una versión anterior.
// v2: «lista» exige que no haya problemas, y un total menor a $100 nunca «coincide» con un número suelto de la boleta.
const VERSION_REGLAS = 2;
const TOTAL_MINIMO = 100; // un gasto menor a esto es casi seguro un error de digitación (escrito en miles): no se busca en el texto
const MIN_FOLIO = 3; // dígitos mínimos del folio (sin ceros a la izquierda)
const TIPO = {
  boleta: 'Boleta', varios: 'Varios documentos', mano: 'Vale o formulario a mano', app: 'Viaje de app',
  ticket: 'Ticket que no parece boleta', sin_doc: 'No se ve un documento'
};
const MOTIVO = {
  monto: 'Monto no cuadra con el documento',
  fecha: 'La fecha no coincide con el documento',
  folio: 'El folio no coincide con el documento',
  documento: 'Falta documento válido',
  boleta: 'El documento no es una boleta',
  app: 'Falta el recibo de la app (viaje finalizado)',
  contacto: 'Falta dato de contacto en el comprobante',
  repetido: 'Boleta repetida',
  foto: 'En la foto no se distinguen los datos'
};
const MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const MESES_RE = MESES.join('|');

const digitos = (x) => String(x == null || x === false ? '' : x).replace(/\D/g, '');
const sinCeros = (s) => s.replace(/^0+/, '');
const plano = (t) => String(t || '').normalize('NFD').replace(/[^\x00-\x7f]/g, '').toUpperCase();
const todos = (re, t) => [...t.matchAll(new RegExp(re, 'g'))];

// hasta 10 dígitos: así no calza con códigos largos (AID de tarjeta, n° de operación)
function numeros(t) {
  const s = new Set();
  for (const m of todos('\\d[\\d.,]*', t)) {
    const d = digitos(m[0]);
    if (d.length > 0 && d.length <= 10) s.add(sinCeros(d));
  }
  return s;
}

// Fechas como texto AAAA-MM-DD (comparables y ordenables); «dias» las pasa a número de día para restar.
const dias = (iso) => Math.round(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000);
const pad = (n) => String(n).padStart(2, '0');
function fechaValida(a, m, d) {
  if (a < 1 || a > 9999 || m < 1 || m > 12 || d < 1) return null;
  const f = new Date(Date.UTC(2000, m - 1, d));
  f.setUTCFullYear(a);
  if (f.getUTCFullYear() !== a || f.getUTCMonth() !== m - 1 || f.getUTCDate() !== d) return null;
  return `${String(a).padStart(4, '0')}-${pad(m)}-${pad(d)}`;
}

function fechas(t) {
  const c = new Map(); // conserva el orden en que aparecen
  const poner = (a, m, d) => c.set(`${a}-${m}-${d}`, [a, m, d]);
  for (const m of todos('(?<!\\d)(20\\d\\d)[-/.](\\d\\d)[-/.](\\d\\d)', t)) poner(+m[1], +m[2], +m[3]);
  for (const m of todos('(?<!\\d)([0-3]?\\d)[-/.]([01]?\\d)[-/.](20\\d\\d|\\d\\d)', t)) poner((+m[3]) % 100 + 2000, +m[2], +m[1]);
  for (const m of todos(`([0-3]?\\d)\\s*(?:DE)?\\s*(${MESES_RE})[A-Z]*\\.?\\s*(?:DEL?)?\\s*(20\\d\\d)`, t)) poner(+m[3], MESES.indexOf(m[2]) + 1, +m[1]);
  const salida = [];
  for (const [a, m, d] of c.values()) {
    const iso = fechaValida(a, m, d);
    if (iso) salida.push(iso);
  }
  return salida;
}

const CELULAR = 'GALAXY|REDMI|XIAOMI|SAMSUNG|MOTOROLA|MOTO ?[GE]\\d|HUAWEI|HONOR|IPHONE|\\bPOCO\\b|\\bOPPO\\b|\\bVIVO [VY]\\d|REALME|INFINIX|TECNO|SHOT ON';

// Quita la fecha que estampa la cámara del celular («Galaxy A55 | 07 de diciembre de 2026 19:16»): no es la del documento.
function sinMarcaDeAgua(t) {
  const partes = t.split(/\|+/);
  const reCel = new RegExp(CELULAR);
  const hay = [];
  partes.forEach((p, i) => { if (reCel.test(p)) hay.push(i); });
  const larga = `\\d\\s*DE\\s*(?:${MESES_RE})[A-Z]*\\s*(?:DEL?)?\\s*20\\d\\d`;
  const reLargaHora = new RegExp(larga + '\\W{0,4}\\d{1,2}[:.]\\d\\d');
  const reLarga = new RegExp(larga);
  return partes
    .filter((p, i) => !(reLargaHora.test(p) || (hay.length && (reLarga.test(p) || hay.some((k) => Math.abs(i - k) <= 1)))))
    .join('|');
}

// Tipo de documento según el texto leído (t ya en plano).
function tipo(t) {
  const c = t.replace(/ /g, '').replace(/0/g, 'O');
  const titulos = todos('B[O]LETA(?:EL|FL)E|BOL\\.?ELEC|VALIDOCOMOBOLETA', c).length;
  const boleta = titulos || /N\W?BOLETA:|IDBOLETA|REVISATUBOLETA/.test(c);
  const sii = /SII\.C|TIMBREELE|RES\.?[89]O|RES\.99|APPBOLETA|VDOC/.test(c);
  const vale = /VALEP|HALLEY|MOTARRO/.test(c) || ['DIA', 'MES', 'FIRMA'].every((p) => new RegExp(`\\b${p}\\b`).test(t));
  const formulario = /ORDENDETRABAJO|COMPROBANTEDESERVICIO|NOMBRECHOFER|FIRMACLIENTE|FIRMAPRESTADOR|PRESTADORDELSERV/.test(c)
    || (c.includes('ORDENDECOMPRA') && c.includes('PROVEEDOR'));
  const app = /VIAJE|CONDUCTOR|YOPAGU|PUNTODERECOGIDA/.test(c) && !/TIMBREELE/.test(c);
  const sinVendedor = t.replace(/VENDED[O0]R\W*[\d.]+-?[\dK]?/g, ' ');
  const ruts = new Set(todos('\\d{1,2}[.,]?\\d{3}[.,]?\\d{3}-[\\dK]', sinVendedor).map((m) => digitos(m[0]).slice(0, 8)));
  ruts.delete('66666666');
  const cuantos = [boleta, vale || formulario, app].filter(Boolean).length;
  if (cuantos >= 2 || titulos >= 2 || (ruts.size >= 2 && boleta)) return 'varios';
  if (app) return 'app';
  if (vale || formulario) return 'mano';
  if (boleta || (sii && ruts.size)) return 'boleta';
  return t.length < 70 ? 'sin_doc' : 'ticket';
}

// Montos escritos junto a la palabra TOTAL (o a lo pagado en una app).
function totales(t) {
  const partes = t.split(/\|+/).map((p) => p.trim());
  const salida = [];
  partes.forEach((p, i) => {
    const c = p.replace(/ /g, '');
    if (!/(?<!SUB)TOTAL|YOPAGU/.test(c) || /NETO|IVA|AFECTO|EXENTO|ITEM|ARTIC/.test(c)) return;
    const candidatos = [p, ...partes.slice(i + 1, i + 3)];
    for (let j = 0; j < candidatos.length; j++) {
      const q = candidatos[j];
      // en los trozos vecinos solo vale algo con forma de monto ($ o separador de miles)
      const forma = j === 0
        ? /\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d{3,7})(?!\d)/
        : /(\d{1,3}(?:[.,]\d{3})+|(?<=\$)\s*\d{3,7}|\d{3,7}(?=\s*CLP))(?!\d)/;
      const m = forma.exec(q);
      if (m && !/\d[-/:]\d|RESOL|\bRES\b/.test(q)) {
        salida.push(parseInt(digitos(m[1]), 10));
        break;
      }
    }
  });
  for (const m of todos('CLP\\W{0,2}(\\d{1,3}(?:[.,]\\d{3})+|\\d{3,6})(?!\\d)', t)) salida.push(parseInt(digitos(m[1]), 10));
  return [...new Set(salida.filter((x) => x >= 100 && x <= 3000000))].sort((a, b) => b - a);
}

// El recibo muestra una hora entre las 00:00 y las 05:59. Una hora suelta tipo «1:32» no cuenta: puede ser el reloj del celular.
const deMadrugada = (t) => /(?<![\d:])(?:12|0?[1-5]):[0-5]\d\s*A\W?\s?M|(?<![\d:])0[0-5]:[0-5]\d(?!\d|\s*P\W?\s?M)/.test(t);

function combinaciones(arr, n, desde = 0, acum = []) {
  if (acum.length === n) return [acum];
  const r = [];
  for (let i = desde; i < arr.length; i++) r.push(...combinaciones(arr, n, i + 1, [...acum, arr[i]]));
  return r;
}

// round() de Python redondea el .5 hacia el par
function redondear(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

const miles = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const dma = (iso) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;

function evaluar(doc, texto) {
  texto = String(texto == null ? '' : texto);
  const t = plano(texto);
  const k = tipo(t);
  const nums = numeros(t);
  const largos = new Set(todos('\\d{5,14}', t).map((m) => digitos(m[0])));
  const total = redondear(Number(doc.total) || 0);
  const folio = sinCeros(digitos(doc.folio));
  const dia = String(doc.fecha || '1900-01-01').slice(0, 10);
  const nDia = dias(dia);
  const leidas = fechas(sinMarcaDeAgua(t)).filter((f) => Math.abs(dias(f) - nDia) <= 75); // más lejos suele ser mala lectura
  // un total chico («6») calzaría con cualquier número suelto de la boleta (el «06» de la fecha): solo se busca desde $100
  let montoOk = total >= TOTAL_MINIMO && nums.has(String(total));
  const candidatosFolio = [...nums, ...largos];
  const folioOk = folio.length >= MIN_FOLIO && candidatosFolio.some(
    (x) => x === folio || (folio.length >= 4 && x.length > folio.length && x.endsWith(folio)));
  let fechaOk = leidas.includes(dia);
  let otra = null;
  if (leidas.length && !fechaOk) otra = leidas.reduce((mejor, f) => { // si dos fechas están igual de cerca, Python (orden de un set) se queda con la posterior
    const df = Math.abs(dias(f) - nDia); const dm = Math.abs(dias(mejor) - nDia);
    return df < dm || (df === dm && f > mejor) ? f : mejor;
  });
  // viaje de vuelta del turno: se ingresa con la fecha del turno y el recibo sale con la del día siguiente
  const madrugada = Boolean(k === 'app' && otra && dias(otra) - nDia === 1 && deMadrugada(t));
  fechaOk = fechaOk || madrugada;
  const vistos = totales(t);
  montoOk = montoOk || (total >= TOTAL_MINIMO && vistos.some((v) => Math.abs(v - total) < 10)); // redondeo del efectivo: $7.798 se paga $7.800
  // dos o tres boletas en el mismo gasto: el monto ingresado es la suma de sus totales
  const sumaOk = !montoOk && ['varios', 'boleta', 'ticket', 'app'].includes(k)
    && [2, 3].some((n) => combinaciones(vistos.slice(0, 8), n).some((c) => c.reduce((a, b) => a + b, 0) === total));
  const variasFotos = texto.includes(' || ');
  const contacto = /(?<!\d)(?:\+?56)?9\d{8}(?!\d)|@/.test(t.replace(/ /g, ''));
  const problemas = [];
  let motivo = '';
  const falla = (clave, detalle) => {
    problemas.push(detalle);
    motivo = motivo || MOTIVO[clave];
  };
  const masCercano = () => vistos.reduce((mejor, v) => (Math.abs(v - total) < Math.abs(mejor - total) ? v : mejor));

  if (total > 0 && total < 100) falla('monto', `Ingresaron $${total}: parece escrito en miles`);
  if (k === 'sin_doc') {
    falla('documento', 'No se ve una boleta en la foto');
  } else if (k === 'app') {
    if (!/COMPLETAD|FINALIZAD|TOTALPAGADO|DETALLESDELVIAJE|CALIFICACION|GRACIASPORUSAR|GRACIASPORVIAJAR|HAYASDISFRUTADO/.test(t.replace(/ /g, ''))) {
      falla('app', 'No muestra el viaje finalizado');
    }
    if (!montoOk && !sumaOk && vistos.length && !variasFotos) falla('monto', `El recibo dice $${miles(masCercano())}`);
    if (otra && !madrugada) falla('fecha', `El recibo es del ${dma(otra)}`);
  } else if (k === 'boleta' || k === 'ticket') {
    if (!montoOk && !sumaOk && vistos.length && !variasFotos) falla('monto', `El documento dice $${miles(vistos[0])}`);
    if (otra) falla('fecha', `El documento es del ${dma(otra)}`);
  }
  let grupo;
  if (k === 'boleta' && montoOk && folioOk && fechaOk && !problemas.length) grupo = 'lista'; // con un aviso rojo no puede quedar «lista»
  else if (k === 'mano') grupo = 'mano';
  else if (problemas.length) grupo = 'problema';
  else grupo = 'ver';
  if (!motivo && k === 'ticket') motivo = MOTIVO.boleta;
  return {
    tipo: k, monto_ok: montoOk, folio_ok: folioOk, fecha_ok: fechaOk,
    fecha_leida: otra || '', totales_leidos: vistos.slice(0, 5), contacto,
    suma_ok: sumaOk, madrugada,
    grupo, problemas, motivo
  };
}

module.exports = { evaluar, VERSION_REGLAS, MOTIVO, TIPO, MIN_FOLIO, plano, digitos, numeros, fechas, tipo, totales, sinMarcaDeAgua, deMadrugada };

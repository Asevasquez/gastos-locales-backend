# Gastos de Locales — Backend

API para el registro de gastos mensuales de los locales (KAMI Sushi, Latin Pizza, Kelver).
Arquitectura y patrones reutilizados de KamiSushi Supervisión (Node/Express/MongoDB, JWT, roles).

**El catálogo de ítems ya NO se sincroniza con Bsale** — se carga subiendo un Excel
(columnas ITEM, DETALLE opcional, RATIO, CUENTA CONTABLE) desde el dashboard.

## Setup

```bash
npm install
cp .env.example .env   # completar MONGODB_URI, JWT_SECRET, PUBLIC_URL
npm run dev
```

Crear el primer usuario MASTER:

```bash
npm run crear:master -- "Tu Nombre" tu@pcm.cl tu-contraseña
```

## Cargar el catálogo de ítems

Sin script de terminal — se sube el Excel directo desde el dashboard (pantalla
"Catálogo"), que llama a `POST /api/catalogo/importar-excel` (multipart, campo
`archivo`, solo MASTER). Los ítems que ya existen se actualizan por nombre; los que
faltan en la planilla nueva se desactivan (no se borran, para no romper gastos
históricos que ya los referencian).

## Endpoints

| Método | Ruta | Rol | Descripción |
|---|---|---|---|
| POST | `/api/auth/login` | — | Login |
| GET/POST/PUT/DELETE | `/api/usuarios` | MASTER | CRUD de usuarios |
| PUT | `/api/usuarios/:id/locales` | MASTER | Asignar locales a un usuario |
| GET/POST/PUT/DELETE | `/api/locales` | MASTER (write), todos (read filtrado) | CRUD de locales |
| GET | `/api/catalogo/plan-contable` | todos | El **plan contable**: las 5 categorías y, de cada una, sus cuentas contables. Es lo que se elige al ingresar un gasto |
| GET | `/api/catalogo/buscar?q=` | todos | Autocompletado de ítems del catálogo (formato antiguo de las apps) |
| GET | `/api/catalogo/categorias` | todos | Valores de RATIO disponibles |
| GET | `/api/catalogo/cuentas-contables` | todos | Valores de CUENTA CONTABLE disponibles |
| POST | `/api/catalogo/importar-excel` | MASTER | Sube/reemplaza el catálogo desde un Excel |
| GET/POST/PUT | `/api/gastos` | ADMINISTRADOR/MASTER (write), todos (read filtrado) | CRUD de gastos. Filtros: `local`, `locales`, `mes`, `desde`/`hasta` (rango de fechas, para exportar por semana), `categoria`, `cuentaContable`, `medioPago` |
| GET | `/api/auth/me` | todos | Valida la sesión, entrega los datos al día del usuario (locales asignados) y **renueva el token por 7 días**. La app lo llama al abrirse: mientras se use al menos una vez por semana no hay que volver a iniciar sesión. Responde 401 si el token venció o el usuario fue desactivado |
| GET | `/api/catalogo/completo` | todos | Todos los ítems activos del catálogo (`item`, `detalle`, `ratio`, `cuentaContable`). La app guarda una copia en el teléfono para poder elegir productos aunque falle la conexión |
| POST | `/api/gastos/foto` | ADMINISTRADOR/MASTER | Sube la foto de boleta/factura (multipart) |
| POST | `/api/gastos/documento` | ADMINISTRADOR/MASTER | Registra una boleta o factura con **uno o más productos**. Body: `claveDocumento`, `local`, `folio` (obligatorio), `fecha`, `medioPago`, `fotoBoletaUrl`, `items: [{ productoCatalogoId, cantidad, unidadMedida, monto, motivo }]` (1 a 30). Cada producto se guarda como un gasto con su categoría y cuenta contable; todos comparten folio, foto y `documentoId`. Si el folio ya lo usó otro documento del mismo local responde 409 `FOLIO_REPETIDO` (se confirma con `confirmarFolioRepetido: true`) |
| DELETE | `/api/gastos/:id` | MASTER / ADMINISTRADOR | Elimina un gasto. Body `{ "motivo": "..." }` obligatorio (mín. 3 caracteres). MASTER: cualquiera. ADMINISTRADOR: solo los que él subió, durante el mes en que los subió y que no estén APROBADOS. ANALISTA y GERENCIA: no. Deja constancia en el historial antes de eliminar y conserva la foto de la boleta |
| GET | `/api/historial-gastos` | todos | Historial de gastos subidos y eliminados (quién, cuándo, por qué). Filtros: `accion` (CREADO/ELIMINADO), `desde`/`hasta` (fecha-hora ISO), `locales`, `medioPago`, `limite`. Limitado a los locales permitidos al usuario |
| GET | `/api/gastos/estadisticas/resumen` | todos | Totales, gasto por categoría, locales sin registro. Acepta `mes` o `desde`/`hasta` |
| GET | `/api/gastos/estadisticas/por-cuenta-contable` | todos | Gasto agrupado por cuenta contable. Acepta `mes` o `desde`/`hasta` |
| GET | `/api/dashboard/resumen` | todos | Pestaña Resumen: total y variación vs período anterior, proyección de cierre, local con mayor gasto, ranking, evolución diaria, categorías, medios de pago, marcas, cuentas contables con 6 períodos de tendencia, top ítems |
| GET | `/api/dashboard/locales` | todos | Pestaña Locales: una fila por local (total, % del total, N° de gastos, ticket, % efectivo, composición, último registro, variación) |
| GET | `/api/dashboard/control` | todos | Pestaña Control: locales sin registro/actividad, gastos atípicos, motivos cortos, editados, precio unitario entre locales, efectivo por local |

Los tres `/api/dashboard/*` aceptan `mes=YYYY-MM` o `desde`/`hasta`, `locales=id1,id2` y `medioPago=A,B`.
Siempre se limitan a los locales permitidos al usuario. Si el período está en curso, el anterior se
recorta a la misma cantidad de días (1–14 de octubre contra 1–14 de septiembre).
Umbrales de alerta (en `src/utils/dashboardCalculos.js`): efectivo 70%, atípico 2,5× el promedio del
ítem (últimos 90 días, mínimo 5 compras), local inactivo 3 días, motivo corto menos de 10 caracteres.
Variable opcional `TZ_NEGOCIO` (por defecto `America/Santiago`): zona horaria para saber qué día es "hoy".

Todas las rutas (salvo `/login`) requieren `Authorization: Bearer <token>`.
Los roles ADMINISTRADOR, ANALISTA y GERENCIA solo ven/operan sobre `localesAsignados`; MASTER ve todo.

## Historial de gastos

Cada gasto que se sube o se elimina deja un evento en la colección `historialgastos` (modelo
`HistorialGasto`) con una copia del gasto, quién lo hizo, la fecha-hora y, si se eliminó, el motivo.
Si falla el registro al eliminar, el gasto NO se elimina. Si falla al subir, el gasto se guarda igual.
Al arrancar el servidor, si el historial está vacío, se crea solo el registro de "subido" de los gastos
que ya existían. Para reparar gastos sin registro: `npm run historial:rellenar` (no duplica).

## Subida de la foto de la boleta

`POST /api/gastos/foto` (la usan la app y la web) acepta **solo imágenes JPG, PNG o WEBP de hasta 8 MB**. La extensión del
archivo guardado sale del tipo declarado, no del nombre; `/uploads` se sirve con `X-Content-Type-Options: nosniff`.
Responde 400 ("Formato no permitido…" o "No se recibió ninguna foto") y 413 ("La foto pesa más de 8 MB…"), en vez de un
error 500 genérico.

## Categoría, cuenta contable e ítem escrito

Al ingresar un gasto se elige la **categoría** (`gasto_de_producción`, `gasto_de_producción_indirecto`, `gastos_de_administración_y_ventas`,
`remuneraciones`, `gastos_de_emprendedor`), luego la **cuenta contable** de esa categoría, y el **ítem se escribe** (qué se compró o a qué
corresponde, de 2 a 120 caracteres). El plan vive en `src/utils/planContable.js` (para agregar o cambiar una cuenta, se edita ese archivo y
se reinicia el servidor; las apps lo descargan solas de `GET /api/catalogo/plan-contable`).

- **Cada producto** de `POST /api/gastos/documento` y de `PUT /api/gastos/documento/:id` lleva `categoria`, `cuentaContable` e `item`. El servidor
  comprueba que la categoría exista y que la cuenta pertenezca a ella (se distinguen tildes y mayúsculas); si algo no cuadra, responde 400
  (`Producto 2: la cuenta contable no corresponde a la categoría`) y no guarda nada.
- **Formato antiguo**: las apps sin actualizar siguen mandando `productoCatalogoId` y funcionan igual (categoría, cuenta y nombre salen del catálogo).
  Se pueden mezclar los dos formatos en una misma boleta.
- Los gastos con ítem escrito no tienen producto de catálogo (`productoCatalogoId: null`); `productoNombre` es el texto escrito. Cada gasto guarda
  `claveItem`, con la que se agrupa para las alertas de montos atípicos y de precios: el producto del catálogo (gastos antiguos) o la cuenta contable
  + el ítem normalizado (sin tildes, mayúsculas ni espacios de más: "Cebollín" y " cebollin " son el mismo ítem).
- Al **corregir** una boleta, lo que no cambió se acepta tal cual (aunque el plan o el catálogo hayan cambiado) y una línea antigua que sigue igual
  conserva su vínculo con el catálogo.

## Hasta 3 fotos por boleta

Cada boleta lleva de **1 a 3 fotos**, compartidas por todos sus productos. `POST /api/gastos/documento` recibe
`fotosBoletaUrls` (lista de direcciones devueltas por `POST /api/gastos/foto`, una llamada por foto); también acepta
`fotoBoletaUrl` (una sola foto) de las apps antiguas. Se rechazan más de 3 fotos distintas, las repetidas se cuentan una
vez y solo se aceptan direcciones http(s). En cada gasto, `fotosBoletaUrls` guarda la lista y `fotoBoletaUrl` la primera
foto (compatibilidad con los gastos de antes y los reportes). **No hace falta migrar nada:** un gasto antiguo sin lista se
lee como una lista de una foto (`utils/fotosBoleta.js → fotosDe`). El historial guarda todas las fotos en la copia del gasto,
y las alertas de montos atípicos del dashboard las traen todas.

## Revisión de gastos (aprobar / rechazar)

Todo gasto nuevo queda **PENDIENTE** hasta que lo revise un **ANALISTA, GERENCIA o MASTER**. La revisión es **por boleta
completa** (todos sus productos juntos). Rechazar exige un motivo (de 5 a 500 caracteres; el dashboard lo arma con respuestas rápidas y un comentario). Quien subió la boleta (ADMINISTRADOR o
MASTER) la **corrige** y vuelve sola a PENDIENTE. Nadie revisa lo que subió él mismo.

| Método | Ruta | Quién | Qué hace |
|---|---|---|---|
| GET | `/api/gastos/revision/resumen` | todos | `{ pendientes, rechazadas, porCorregir }` (cuenta boletas) para los avisos |
| GET | `/api/gastos/revision/documentos` | todos | Boletas agrupadas: `estado=PENDIENTE,RECHAZADO…`, `locales`, `propios=1`, `excluirPropios=1`. Un administrador solo ve las suyas |
| POST | `/api/gastos/revision` | MASTER / ANALISTA / GERENCIA | `{ decision: 'APROBAR'\|'RECHAZAR', documentos: [id…], motivo }` (hasta 200). Devuelve `{ documentos, gastos, omitidos: [{ id, error }] }`; si dos personas deciden a la vez, gana la primera |
| POST | `/api/gastos/revision/reabrir` | MASTER / ANALISTA / GERENCIA | Vuelve a PENDIENTE lo aprobado o rechazado. Solo quien decidió, o un MASTER |
| GET | `/api/gastos/documento/:id` | dueño o revisor | Una boleta con sus productos (para corregirla) |
| PUT | `/api/gastos/documento/:id` | ADMINISTRADOR (la suya, rechazada) / MASTER | Corrige la boleta: `claveEdicion`, folio, fecha, medio de pago, `fotosBoletaUrls` y `items` (con `gastoId` los que ya existían; los que no vengan se quitan, con constancia en el historial). Toda la boleta vuelve a PENDIENTE. Repetir el mismo envío no duplica nada |

`id` de una boleta = su `documentoId` (en los gastos antiguos de un solo producto, el id del gasto).

- **Totales:** los gastos RECHAZADOS no suman en el dashboard, las estadísticas ni las alertas (`utils/gastosComunes.js → SOLO_VIGENTES`). Un rechazado tampoco "ocupa" su folio.
- **`PUT /api/gastos/:id`** (editar un producto suelto) ahora es solo para MASTER y devuelve el gasto a revisión. Un administrador corrige con `PUT /api/gastos/documento/:id`.
- **Historial:** además de CREADO y ELIMINADO registra APROBADO, RECHAZADO (con su motivo), EDITADO (corrección) y REABIERTO.
- **Gastos que ya existían** (migración automática al arrancar, una sola vez): los subidos **antes del mes en curso** quedan APROBADOS y los **del mes en curso** quedan PENDIENTES. Con la variable `REVISION_DESDE=AAAA-MM` se cambia ese mes (uno futuro deja todo aprobado). También se puede correr a mano: `npm run gastos:estado-inicial -- --desde=2026-12`.
- **Rol GERENCIA:** ve y revisa los locales que se le asignen, igual que un ANALISTA.

## Boletas con varios productos y folio

- Un documento (boleta o factura) puede traer varios productos. Cada producto es un gasto propio (así los
  reportes, el Excel y las cuentas contables no cambian); todos comparten `folio`, la foto y `documentoId`.
- El folio es obligatorio en `POST /api/gastos/documento`. Se compara normalizado: "N° 001234", "Folio 1234" y
  "1.234" son el mismo folio. Un folio ya usado por otro documento del mismo local avisa (409) y se puede
  confirmar, porque dos proveedores distintos pueden repetir un número.
- Reintentos seguros: cada producto lleva la clave `${claveDocumento}:${posición}`; si el documento llega otra vez
  (doble toque, cola offline, respuesta perdida) solo se crean los productos que falten. No usa transacciones.
- `POST /api/gastos` (un solo producto, sin folio) sigue funcionando para las apps que aún no se actualizan.

## Correlativo de documentos

- Cada boleta o factura recibe un **número correlativo** (`numeroDocumento`: 1, 2, 3…), una sola secuencia para todo el
  sistema. **Todos los productos de una misma boleta comparten el mismo número.** Un gasto de un solo producto
  (apps antiguas) es un documento de una línea y recibe el suyo.
- Los números **no se reutilizan**: si se elimina un gasto, su número queda sin usar (puede haber saltos).
- Es estable ante reintentos: si el mismo documento llega dos veces (doble toque, cola offline, envíos simultáneos)
  recibe siempre el mismo número. El contador usa una operación atómica de MongoDB (colección `contadors`) y el número
  de cada documento nuevo queda registrado en `documentogastos`.
- Al arrancar el servidor se numeran, del más antiguo al más nuevo, los gastos que existían antes (los productos con
  el mismo `documentoId` comparten número). Es seguro repetirlo: `npm run documentos:numerar`.
- `POST /api/gastos/documento` devuelve `numeroDocumento`; el historial guarda el número en la copia de cada gasto.

## Anti-duplicados al subir gastos

- La app manda una `claveUnica` por gasto (única por usuario). Si la misma clave llega otra vez (doble toque,
  reintento de la cola offline, respuesta perdida por un timeout), el servidor devuelve el gasto ya creado (200)
  en vez de crear otro. Lo garantiza un índice único, también ante envíos simultáneos.
- Las apps antiguas no mandan clave: un gasto idéntico (mismo ítem, cantidad, monto, fecha, medio de pago y
  motivo) subido por el mismo usuario hace menos de 15 minutos se rechaza con 409 y un mensaje claro.
  Si es otra compra distinta, basta cambiar el motivo.
- En el dashboard (pestaña Detalle) los gastos que ya quedaron repetidos aparecen marcados para revisarlos.

## Pruebas

`npm test` corre las pruebas de los cálculos del dashboard, de las rutas `/api/dashboard/*`, de los permisos
para eliminar y del historial (con modelos simulados: no necesitan MongoDB).

## Reglas del formulario de gastos

- **Foto y motivo son obligatorios** — el backend rechaza el `POST`/`PUT` si falta
  cualquiera de los dos, no es solo una validación del lado de la app.
- **(Formato antiguo) El ítem debe existir en el catálogo** (`productoCatalogoId`) — ya no se
  acepta un producto libre sin match; categoría y cuenta contable siempre vienen del
  catálogo, nunca se reciben editadas desde el cliente.
- El administrador solo puede editar sus propios gastos dentro del mismo mes en que
  los ingresó.

## Pendiente

1. **Puerto**: por defecto `5001` para no chocar con el backend de Supervisión (`5000`)
   si conviven en el mismo VPS/Dockploy.
2. **Primer usuario MASTER**: no hay ruta de registro pública a propósito; se crea con
   `npm run crear:master`.
3. **`/uploads` sigue siendo estático público** (nombre de archivo no adivinable, pero
   sin requerir sesión para verlo) — pendiente si se necesita restringir a usuarios
   autenticados.

## Conciliación con el presupuesto

El analista cruza los gastos de la web con la hoja **GASTOS** del Excel de presupuesto de cada local, **desde el dashboard**: elige el local, selecciona el archivo (Dropbox sincronizado en su PC) y el **navegador** lee la hoja y envía solo las filas de gastos. El servidor nunca lee el Excel: hace el cruce (`src/utils/cruce.js`, el mismo algoritmo del panel Python pasado a Node), lo guarda y lo recalcula tras cada relación manual. El panel Python ya no se usa: todo vive en la web. `POST /lote` (el envío de ese panel) queda solo por compatibilidad, sin ningún cliente; con un cruce enviado así no se puede relacionar a mano. Se puede eliminar cuando quieras.

### Endpoints (`/api/conciliacion`)
Todos requieren sesión. Cada usuario trabaja solo con los locales que tiene asignados (MASTER, con todos).

| Método y ruta | Roles | Para qué |
|---|---|---|
| `POST /cruzar` `{ mes, localId \| codigoExterno, filas[], forzar? }` | ANALISTA, MASTER | Carga el presupuesto (filas de la hoja GASTOS) y hace el cruce. Reemplaza el anterior. |
| `POST /relacionar` `{ mes, localId, filas[], gastoIds[] }` | ANALISTA, MASTER | Relaciona a mano filas del presupuesto con líneas de la web. Varias filas = una sola boleta. |
| `POST /relacionar/varios` `{ mes, localId, pares:[{ fila, gastoIds[] }] }` | ANALISTA, MASTER | Acepta varias sugerencias de una vez (`hechos`, `noSePudo`). |
| `POST /relacionar/quitar` `{ mes, localId, fila, gastoIds?, separar?, deshacerSeparar? }` | ANALISTA, MASTER | Quita la relación; `separar` impide que el cruce automático las vuelva a juntar; `deshacerSeparar` lo permite de nuevo. |
| `POST /noaplica` `{ mes, localId, tipo:'gasto'\|'cuenta', fila?, cuenta?, quitar? }` | ANALISTA, MASTER | «No necesita boleta»: un gasto (solo ese mes) o una cuenta completa del local (todos los meses). |
| `GET /resumen?mes=` | ANALISTA, MASTER | Totales por local (aprobado / pendiente / por corregir, sin boleta, solo web). |
| `GET /local/:id?mes=[&planilla=1]` | ANALISTA, MASTER | Con `planilla=1` agrega `planilla`: todas las filas del Excel cargado (con ESTATUS, ESTE MES y MES), para la planilla «Descargar resultado». Detalle: sin boleta (con sugerencias), solo en la web, relacionados, no aplica, huérfanas, desasociados. |
| `POST /limpiar` `{ mes, localId?, incluirDecisiones? }` | ANALISTA, MASTER | Borra del servidor los datos del presupuesto (filas del Excel, cruce, alertas y marcas en los gastos) de un local, o de todos los del usuario si no hay `localId`. Con `incluirDecisiones` borra también relaciones a mano, «desasociar» y «no aplica» de gasto de ese mes (los de cuenta no). Los gastos de la web no se tocan. Mes cerrado: solo MASTER. |
| `POST /lote` | ANALISTA, MASTER | Heredado del panel Python, sin uso. |
| `GET /api/gastos/revision/documentos?conciliacion=CALZA\|DIFERENCIA\|NO_ESTA\|SIN_CRUZAR` | ANALISTA, MASTER | Filtra la cola de Revisión; cada boleta trae `conciliacion`. Los demás roles no reciben el campo y el filtro se ignora. |

### Cómo se cruza (en este orden; lo ya relacionado no se toca)
1. Relaciones hechas a mano (mandan sobre todo).
2. **Correlativo** escrito en la columna N del Excel («7982», «3033, 3035»). «OK» o «NO ESTA APP» no cuentan.
3. Gasto por gasto, con tres reglas: **monto** (±$1), **cuenta contable** y **fecha** (±2 días). Se evalúan todas las parejas posibles (deben calzar el monto y al menos otra regla; solo por cuenta, hasta 7 días) y se relaciona primero la que cumple más reglas: las 3 = `boleta`, 2 = `parcial` (para revisar); a igual puntaje, la fecha más cercana.
4. Un gasto contra la suma de varias líneas de la misma boleta, o contra una línea de monto parecido (2 %, o $500 sin pasar el 10 %).
Lo que queda sin relacionar recibe hasta 3 sugerencias. Solo deben estar en la web las filas **después del bloque fijo de la plantilla** (las que llevan `*` en FECHA) con ratio de producción, producción indirecta o administración y ventas.

Las decisiones del analista (relaciones, «desasociar», «no aplica») se guardan en `AjusteConciliacion` y sobreviven a cada nueva carga del presupuesto; se identifican por fila, fecha, monto y detalle, así que siguen valiendo si se mueven filas del Excel. Si una ya no se puede aplicar (la fila cambió o la boleta se borró) aparece como «huérfana».

### Alertas
`GET /local/:id` trae `alertas`: líneas de la web con monto menor a $100 (probablemente cargadas en miles), posibles boletas repetidas en la web (mismo folio y monto, o mismo día, monto y producto) y posibles gastos repetidos en el presupuesto (misma fecha, monto y detalle).

### Cierre del mes
El mes M se trabaja hasta el día `CIERRE_DIA` (por defecto **5**) del mes M+1 inclusive; desde el día 6 queda cerrado. `CIERRE_DIA=0` desactiva el cierre. Con el mes cerrado solo un MASTER puede cargar, relacionar o marcar «no aplica» (cargar de nuevo con `forzar:true`), y el ADMINISTRADOR no puede corregir boletas de ese mes. Los estados aprobado / pendiente / rechazado se leen siempre en vivo desde los gastos.

### Pruebas
`npm test` (24 suites). Las del módulo: `conciliacion_reglas`, `conciliacion_rutas`, `cruce` (algoritmo y lectura de la hoja) y `conciliacion_web` (cargar, relacionar, desasociar, «no aplica», permisos y cierre).

## Revisar fotos (módulo aparte)

Ventana nueva donde cada boleta pendiente aparece con la lectura de su foto (OCR) comparada con lo ingresado: monto, fecha, folio, tipo de
documento y contacto. **La persona siempre decide**; «Por revisar» y las rutas de revisión de siempre no cambian. Lo que se decide en una
ventana desaparece de la otra, porque ambas trabajan sobre el mismo estado del gasto.

| Pieza | Dónde |
|---|---|
| Lector de fotos (OCR + reglas, todo en Node, sin Python) | `src/services/lectorFotos.js` (descarga segura), `src/services/ocrWorker.js` (OCR en un hilo aparte), `src/utils/reglasBoletas.js` (reglas) |
| Lecturas guardadas | `src/models/LecturaFoto.js` (colección nueva; las lecturas viejas se borran solas a los 120 días) |
| Proceso periódico | `src/jobs/lecturaFotos.js` (se inicia en `server.js`) |
| Cola y grupos | `src/services/colaFotos.js`, `src/utils/revisionFotos.js` |
| Aprobar / rechazar (compartido con «Por revisar») | `src/services/decisionGastos.js` |
| Rutas | `src/routes/revisionFotos.js` |

**Las fotos no se descargan**: se guardan en el disco de este mismo backend (`uploads/boletas`) y el lector abre el archivo directo (solo por su nombre, dentro de esa carpeta). Reconoce que una foto es de aquí cuando su dirección empieza con `PUBLIC_URL`.

**Variables del backend** (sin `PUBLIC_URL` ni `FOTOS_HOSTS` no se leen fotos; la pantalla sigue funcionando con todo «sin leer»):

| Variable | Uso |
|---|---|
| `PUBLIC_URL` | La misma que ya usa el backend al guardar fotos. Con ella basta: las fotos se leen del disco |
| `FOTOS_HOSTS` | Opcional: otros dominios desde donde bajar fotos que no estén en este servidor (solo `https`, sin redirecciones; máx. 8 fotos y 20 MB cada una) |
| `OCR_HILOS` | Núcleos que usa el OCR en cada foto (3) |
| `LECTURA_FOTOS_MINUTOS` / `LECTURA_FOTOS_POR_RONDA` / `LECTURA_FOTOS_PARALELO` | Cada cuántos minutos (5), cuántas boletas por vuelta (60) y cuántas a la vez (3) |

El OCR (PP-OCRv4 vía `onnxruntime-node`) corre dentro del mismo backend, en un hilo aparte para no frenar la API; lee una foto a la vez (~1 s cada una).
**La imagen de Docker debe ser Debian (`node:20-slim`), no Alpine**: `onnxruntime-node` necesita glibc. Los modelos vienen dentro del paquete npm, no se descarga nada al arrancar.

| Método y ruta | Roles | Qué hace |
|---|---|---|
| `GET /api/gastos/revision-fotos/resumen` | ANALISTA, GERENCIA, MASTER | Pendientes por local y grupo (`lista`, `problema`, `mano`, `ver`, `sin_leer`) |
| `GET /api/gastos/revision-fotos?locales=&grupo=&pagina=&limite=` | ídem | Las boletas de un grupo con su lectura, de a 300 (máx. 500). Sin tope de 5.000 líneas |
| `POST /api/gastos/revision-fotos/decidir` `{ decision, motivo?, documentos:[{id, version}] }` | ídem | Aprueba o rechaza. Si la boleta cambió desde que se vio (`version`), no se decide y vuelve en `omitidos` |

Reglas que se mantienen: nadie revisa lo que subió, solo se ven los locales asignados, y la decisión deja constancia en el historial (quién y cuándo).
Para deshacer se usa `POST /api/gastos/revision/reabrir`. Los repetidos (mismo local, folio de 4+ dígitos y total que otra pendiente o aprobada, o la
misma foto) se calculan al consultar, porque cambian cuando entra otro gasto. Los motivos de rechazo sugeridos salen de `src/utils/reglasBoletas.js` (`MOTIVO`).

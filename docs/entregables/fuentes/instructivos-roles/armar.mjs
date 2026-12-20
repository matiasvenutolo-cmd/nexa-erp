// Instructivos por rol (20/12/2026): un PDF por puesto, con capturas de una
// copia local de la base (valores de costos de ejemplo). Uso:
//   node armar.mjs            → arma los HTML y los PDF en docs/entregables/instructivos/
// Necesita playwright-core (npx o un node_modules aparte) y Google Chrome.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const AQUI = dirname(fileURLToPath(import.meta.url));
const SALIDA = join(AQUI, "../../instructivos");
const CSS = readFileSync(join(AQUI, "base.css"), "utf8");
const URL_SISTEMA = "nexa-erp-two.vercel.app";

// ── piezas ──────────────────────────────────────────────────────────────
const b = (t) => `<span class="boton">${t}</span>`;
const ir = (t) => `<span class="camino">${t}</span>`;
const pasos = (...l) => `<ol class="pasos">${l.map((x) => `<li>${x}</li>`).join("")}</ol>`;
const lista = (...l) => `<ul class="ok">${l.map((x) => `<li>${x}</li>`).join("")}</ul>`;
const nota = (t, nar = false) => `<p class="nota${nar ? " nar" : ""}">${t}</p>`;
const bloque = (titulo, ...cont) => `<div><h3>${titulo}</h3>${cont.join("")}</div>`;
const web = (img, barra, cap = "", estilo = "") =>
  `<div><div class="browser"><div class="bar"><i></i><i></i><i></i><span>${barra}</span></div><div class="shot"><img src="img/${img}.jpg"${estilo ? ` style="${estilo}"` : ""}></div></div>${cap ? `<p class="cap">${cap}</p>` : ""}</div>`;
const tel = (img, cap = "", estilo = "") =>
  `<div><div class="phone sm"><div class="scr"><img src="img/${img}.jpg"${estilo ? ` style="${estilo}"` : ""}></div></div>${cap ? `<p class="cap">${cap}</p>` : ""}</div>`;
const fila = (izq, der, clase = "cols") => `<div class="${clase}"><div class="stack">${izq}</div><div class="stack">${der}</div></div>`;

const ENTRAR_OFICINA = `Abrir <b>${URL_SISTEMA}</b> → «Entrar al sistema» con el email y la contraseña. Funciona en la computadora, la tablet o el celular.`;
const ENTRAR_PLANTA = `Abrir <b>${URL_SISTEMA}</b> → en «Planta (nombre y PIN)» elegir el nombre, escribir el PIN y ${b("Entrar a mi turno")}.`;
const COMUN = [
  "Cada uno ve sólo lo que su tarea necesita: si un botón no aparece, esa tarea es de otro sector.",
  "Si algo se cargó mal: «Informar un error» (abajo del menú o de la pantalla), contar qué está mal y cuál es el dato correcto → " + b("Enviar a Supervisión") + ". Lo corrige Supervisión o Gerencia, con el motivo.",
];

function documento(r) {
  const total = r.paginas.length;
  const paginas = r.paginas
    .map((cont, i) => {
      const cab =
        i === 0
          ? `<div class="cab"><img class="logo" src="img/logo.png" alt="NEXA"><div class="t"><div class="kick">Instructivo · diciembre 2026</div><h1>${r.titulo}</h1><div class="quienes">${r.quienes}</div></div></div>
             <div class="entrar"><div class="card"><h4>Cómo entrar</h4><p style="font-size:8.6pt">${r.entrar}</p></div><div class="card"><h4>Para tener en cuenta</h4><p style="font-size:8.6pt">${COMUN.join(" ")}</p></div></div>`
          : "";
      return `<section class="page"><div class="run"><span class="marca"><i></i>NEXA · Instructivo</span><span>${r.corto}</span></div><div class="folio">${String(i + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}</div>${cab}${cont}</section>`;
    })
    .join("\n");
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>NEXA · Instructivo · ${r.corto}</title>
<link href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;500;600;700&family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<style>${CSS}</style></head><body>${paginas}</body></html>`;
}

// ── contenido ───────────────────────────────────────────────────────────
const ROLES = [
  {
    archivo: "1 - Producción",
    corto: "Producción",
    titulo: "Producción",
    quienes: "David Orellano · Encargado",
    entrar: ENTRAR_OFICINA,
    paginas: [
      fila(
        bloque("Los turnos de la semana", pasos(
          `${ir("Producción → Turnos y operarios")}.`,
          `Para cada día, el esquema: simple (7 a 16), doble o triple. Con ${b("Aplicar a los 7 días")} se carga la semana entera; un día distinto se cambia y ${b("Guardar")}.`,
          "Sin esquema cargado, el operario ve «El Encargado todavía no cargó el esquema de turnos de hoy» y elige el turno a mano.",
        )) +
        bloque("Planificar una tanda", pasos(
          `${ir("Producción → Planificación")}. En «Por planificar», cada producto y color junta todos sus pedidos, con lo que hay en stock y lo que falta.`,
          `${b("Planificar tanda")}: destildar los pedidos que quedan para otra tanda, sumar «Extra para stock» si hace falta y elegir inyectora, fecha y turno.`,
          `${b("Agregar a la secuencia")}. Para producir sin pedido: «Producción para stock (sin pedido)».`,
          "En el calendario se arrastra cada tanda al día, turno y máquina; con ↑ ↓ se ordena dentro del turno.",
        )) +
        nota("Cuando la tanda tiene día y turno, a Materia prima le llega el aviso de llevar el material. Si cambia de máquina y hace falta cambiar la matriz, el cambio se programa solo en Mantenimiento."),
        web("david-planificar", "Producción → Planificación", "Un pedido palletizado se ve marcado; el operario recibe el aviso de no ponerlo en cajas."),
      ),
      fila(
        bloque("Lo que pide el operario", pasos(
          "Si al operario le falta material, lo pide desde su pantalla. Aparece en " + ir("Producción") + ".",
          `${b("OK, avisar a Materia prima")} para que se lo lleven, o ${b("Descartar")} si no hace falta.`,
        )) +
        bloque("Revisar los turnos", pasos(
          `${ir("Producción → Relevos y novedades")}: cada turno con golpes, piezas y descarte.`,
          `Comprobar que estén las cajas (o el pallet) y tocar ${b("Revisado / OK")}. Lo palletizado se cuenta aparte.`,
          "Abajo, las novedades: pausas, cargas distintas de la receta con su motivo y diferencias en el relevo.",
        )) +
        bloque("Recetas, bolsas y etiquetas", pasos(
          `${ir("Configuración → Recetas de carga")}: qué bolsas lleva cada carga de cada producto.`,
          `Los tipos de bolsa (bolsitas de master, bolsa de 25 kg, medida de 10 kg) están en ${ir("Configuración → Master y dosificación")}.`,
          `Las etiquetas de una producción se reimprimen desde el menú ${ir("Etiquetas")}: imprimir no suma cajas al stock.`,
        )) +
        bloque("Historial en Excel", pasos(
          `${ir("Producción → Historial")}: elegir desde y hasta → ${b("Descargar Excel")}. Trae cada producción con piezas, horas, consumo y descarte.`,
        )),
        web("david-relevos", "Producción → Relevos y novedades") + web("david-turnos", "Producción → Turnos y operarios", "", "max-height:62mm; object-fit:cover; object-position:top left"),
      ),
    ],
  },
  {
    archivo: "2 - Operarios",
    corto: "Operarios · Mi turno",
    titulo: "Operarios · <span>Mi turno</span>",
    quienes: "Ariel Orellano, Facundo Troncoso, Franco Uribarri, Nicolás Acosta, Octavio Fretes",
    entrar: ENTRAR_PLANTA + " Se usa desde el celular o la PC de planta.",
    paginas: [
      fila(
        bloque("1 · Elegir la máquina y arrancar", pasos(
          `«¿En qué máquina vas a trabajar?» → ${b("Elegir")} en la inyectora.`,
          "Aparece la tanda que sigue: producto, color, cuántas piezas y para qué pedido. Si dice <b>«van en pallet: no las pongas en caja»</b>, esas piezas se apilan en pallet.",
          "Revisar que el material esté a pie de máquina (✓) y escribir los golpes que marca el contador. El sistema propone el número del cierre anterior: corregilo si la máquina marca otro.",
          `${b("Arrancar")}.`,
        )) +
        nota("Si quedó material de la producción anterior que no es de esta receta (por ejemplo, otro master), el sistema no deja arrancar: avisale a Materia prima para que lo retire.", true),
        tel("op-arrancar", "La tanda en cola, con el material a pie de máquina."),
        "cols tel",
      ),
      fila(
        bloque("2 · Cargar la tolva", pasos(
          `${b("Cargar la tolva")}: el sistema propone la receta (por ejemplo, 1 bolsa de 25 kg y 1 bolsita de master). Con − y + se ajusta lo que se cargó de verdad.`,
          `Si coincide dice «✓ Es la receta». Si es distinto, pide el motivo. ${b("Registrar la carga")}.`,
          "Hasta 4 bolsas por carga (lo que entra en el mezclador), más el master. Cada carga se registra cuando se hace.",
        )) +
        bloque("3 · Durante la producción", pasos(
          "Arriba dice cuándo terminar: «Terminá cuando el contador marque…».",
          `Si falta material: ${b("Pedir material")}, elegir qué hace falta y ${b("Enviar el pedido")}. Le llega al Encargado y, con su OK, a Materia prima.`,
          `Si la máquina para: ${b("Pausar")} con el motivo.`,
          "En un cambio de color o de modelo, el material de limpieza se registra en «Registrar material de limpieza».",
        )),
        tel("op-cargar", "Cargar la tolva con las bolsas reales.") + tel("op-pedir", "Pedir material al Encargado."),
        "cols tel",
      ),
      fila(
        bloque("4 · Cerrar el turno (si la producción sigue)", pasos(
          `${b("Cerrar mi turno")}: golpes que marca la máquina, piezas descartadas e indicaciones para el que entra.`,
          `${b("Cerrar mi turno y dejar relevo")}. El que entra cuenta las bolsas a pie de máquina y toca ${b("Recibí la máquina")}.`,
        )) +
        bloque("5 · Terminar la producción", pasos(
          `Cuando el contador llega al número: ${b("Terminar producción")}.`,
          "Golpes que marca la máquina y piezas descartadas.",
          "En «Más datos del cierre»: rebarba, scrap y el sobrante que se baja de la tolva, en kg. El código del sobrante lo propone el sistema (si la mezcla es nueva, «se crea solo»). Queda a pie de máquina para que Materia prima lo pese.",
          `${b("Terminar producción")} y confirmar. Lo producido entra al stock.`,
        )) +
        bloque("6 · Cajas y etiquetas", pasos(
          `Si va en cajas, aparece «Producción terminada. Imprimí las etiquetas y pegá una en cada caja» → ${b("Imprimir")}.`,
          "Si va en pallet, no hay etiquetas: el pallet se arma con su código desde el pedido.",
          "Si una etiqueta no salió, se reimprime desde la pantalla de la máquina («Imprimir las etiquetas de la producción que terminó»).",
        )) +
        nota("Cualquier dato cargado mal (bolsas, golpes, piezas): «Informar un error» abajo de la pantalla. No hace falta volver a cargarlo."),
        tel("op-terminar", "Terminar producción, con los datos opcionales del cierre.") + tel("op-etiquetas", "Una etiqueta por caja."),
        "cols tel",
      ),
    ],
  },
  {
    archivo: "3 - Materia prima",
    corto: "Materia prima",
    titulo: "Materia <span>prima</span>",
    quienes: "Daniela Tenorio · Materia prima — Dylan Romero · Retiros de MP",
    entrar: ENTRAR_OFICINA + " Retiros de MP también puede entrar con nombre y PIN.",
    paginas: [
      fila(
        bloque("Llevar material a pie de máquina", pasos(
          `${ir("Materia prima → Llevar a pie de máquina")}. Arriba está la lista de lo que hay que llevar, según la planificación del Encargado.`,
          "Elegir la producción o la tanda, la inyectora, quién lo lleva y quién lo registra.",
          "Por cada material: la <b>bolsa exacta</b> que se lleva (bolsa de 25 kg, bolsita de 375 g…) y cuántas. El sistema calcula los kilos.",
          "El master sale de las bolsitas ya armadas: la lista dice «(N armadas)». Un remanente va en «En kilos (suelto / remanente)».",
          `${b("Registrar retiro a pie de máquina")}. El operario lo ve en su pantalla con las mismas bolsas.`,
        )) +
        bloque("Armar bolsitas de master", pasos(
          `${ir("Materia prima → Operaciones de stock → Fraccionamiento de master")}: master, tipo de bolsita y cuántas se armaron → ${b("Registrar fraccionamiento")}.`,
        )),
        web("daniela-retiro", "Materia prima → Llevar a pie de máquina") + web("daniela-pie", "Stock a pie de máquina", "El pie de máquina muestra las bolsas reales que se llevaron."),
      ),
      fila(
        bloque("Lo que vuelve sin mezclar", pasos(
          `${ir("Materia prima → Stock a pie de máquina")} → abrir el retiro (RM-…).`,
          `En el material que vuelve: los kg y ${b("Devolver sin mezclar")}.`,
          "Cuando termina una producción y lo que quedó no es de la receta siguiente (por ejemplo, otro master), hay que devolverlo: hasta entonces el operario no puede arrancar la tanda nueva.",
          `Al final, ${b("Conciliar y cerrar retiro")}: lo que no cierre se justifica.`,
        )) +
        bloque("Pesar y pasar un sobrante", pasos(
          "Al terminar, el operario baja de la tolva el material mezclado. Queda a pie de máquina con su código.",
          `${ir("Stock a pie de máquina")} → «Sobrantes a pie de máquina»: los kg de la balanza y, si da distinto, el motivo → ${b("Pasar al stock general")}.`,
        )),
        web("mp-devolver", "Retiro RM-… · devolver sin mezclar") + web("daniela-sobrante", "Stock a pie de máquina → Sobrantes"),
      ),
      fila(
        bloque("Ingreso de proveedor", pasos(
          `${b("Registrar ingreso de MP")}: de qué compra es, el material y los kg.`,
          "Si trae certificado, pegar el link de la carpeta de Drive. También se puede pegar después, en el detalle del material: «Pegar link de Drive».",
        )) +
        bloque("Conteo físico", pasos(
          `${b("Conteo físico")}: fecha, el stock físico de cada material y la justificación si hay diferencia → ${b("Guardar conteo")}. El stock del sistema queda igual a lo contado.`,
          `Para contar en papel: ${b("Descargar Excel")} en el stock general trae la hoja «Planilla de conteo».`,
        )) +
        bloque("Pedir a Compras", pasos(
          "En el stock general, en la fila del material: «Pedir a Compras».",
          `Kg, aclaración y, si corre prisa, el tilde <b>Urgente</b> → ${b("Enviar pedido a Compras")}. A Carolina le aparece en Compras y en Avisos.`,
        )) +
        bloque("Molienda y materiales nuevos", pasos(
          `Cuando el Molino entrega un bolsón, aparece un aviso: ${ir("Molino")} → confirmar la recepción (entra al stock con su código) o rechazarla.`,
          `${b("+ Agregar material")} arriba del stock general: código, nombre y tipo. «Editar» en la fila: nombre, proveedor y «Reemplazado por».`,
        )),
        web("daniela-stock", "Materia prima · stock general", "", "max-height:95mm; object-fit:cover; object-position:top left"),
      ),
    ],
  },
  {
    archivo: "4 - Compras",
    corto: "Compras",
    titulo: "Compras",
    quienes: "Carolina · Compras",
    entrar: ENTRAR_OFICINA,
    paginas: [
      fila(
        bloque("Cuando llega un pedido", pasos(
          `Cuando Materia prima pide material, aparece en ${ir("Avisos")} y en ${ir("Compras → Pedidos para comprar")}.`,
          "Los <b>urgentes</b> aparecen primero, en rojo.",
          "Completar proveedor, cantidad, precio por kg o monto total, moneda, «Entrega que promete el proveedor» y el N° de orden de compra.",
          `${b("Ejecutar compra")}. Si no corresponde comprarlo: el motivo y ${b("Descartar")}.`,
        )) +
        bloque("Seguir las compras", pasos(
          `${ir("Compras → Estado de compras")}: abrir la compra y cambiar el estado (comprado, con demora, faltante, <b>en standby</b>…) o la fecha que promete el proveedor → ${b("Guardar cambios")}.`,
          "El Encargado planifica los colores según cuándo llega el master: conviene tener la fecha al día.",
          "La entrega la registra Materia prima al recibir el material.",
        )) +
        bloque("Proveedores, stock y certificados", pasos(
          `${ir("Compras → Proveedores")}: «+ Cargar un proveedor» y su ficha.`,
          `${ir("Materia prima")}: el stock general de cada material. ${b("Descargar Excel")} lo baja a una planilla.`,
          "Certificados de calidad: escanearlos y subirlos a la carpeta de Drive; Materia prima pega el link en el ingreso.",
        )),
        web("carolina-pedidos", "Compras → Pedidos para comprar") + web("carolina-estado", "Compras → Estado de compras", "", "max-height:58mm; object-fit:cover; object-position:top left") +
        nota("El precio que se carga en cada compra es el que usa Gerencia como referencia para el costo de la materia prima."),
      ),
    ],
  },
  {
    archivo: "5 - Pedidos y despacho",
    corto: "Pedidos y despacho",
    titulo: "Pedidos <span>y despacho</span>",
    quienes: "Alejandra Antón y Ailen Grivetto · Administración — Sabrina Orellano y Adriana Troncoso · Despacho",
    entrar: ENTRAR_OFICINA + " Despacho también puede entrar con nombre y PIN.",
    paginas: [
      fila(
        bloque("Cargar un pedido (Administración)", pasos(
          `${ir("Pedidos")} → ${b("+ Nuevo pedido")}.`,
          "Cliente existente o «Cliente nuevo» (nombre, CUIT, teléfono, domicilio, localidad). Contacto y domicilio de entrega.",
          "N° de orden y fecha del pedido. La entrega comprometida queda una semana después, salvo que se cambie.",
          "Prioridad, modo de entrega (retiro en fábrica o flete) y si requiere colocación.",
          "<b>¿Cómo se entrega?</b> En cajas (cerradas con etiqueta) o <b>palletizado</b> (desde 200 baldosas). Al operario le llega el aviso de no ponerlo en cajas.",
          `Un ítem por piso y color, en baldosas o m²; ${b("+ Agregar ítem")} para otro.`,
          `Pago: método, total, seña y N° de comprobante → ${b("Crear pedido")}.`,
        )) +
        bloque("Seguir los pedidos", pasos(
          "La lista muestra el estado y la situación de cada uno: «Falta producir 88», «Stock disponible para armar», «Armado y controlado: falta despachar».",
          `${b("Descargar Excel")} arriba de la lista baja los pedidos con sus renglones.`,
        )),
        web("adm-nuevo", "Pedidos → Nuevo pedido", "", "max-height:150mm; object-fit:cover; object-position:top left"),
      ),
      fila(
        bloque("Armar el pedido (Despacho)", pasos(
          `${ir("Pedidos → A armar")} → abrir el pedido → ${b("Comenzar a armar pedido")}.`,
          "Leer con el lector el código de cada caja. Con «Caja completa» tildado se toman todas las baldosas de la caja; para sacar sólo algunas, destildarlo e indicar cuántas <b>baldosas</b> (no cajas).",
          "Pedido palletizado: los pallets producidos para ese pedido aparecen primero; se lee su código igual que una caja.",
          `${b("Registrar lectura")} por cada caja o pallet.`,
          `${b("Confirmar primer control")}: el pedido pasa a «Listo para despachar» y se avisa a Administración. Lo que no se arme queda pendiente para otro despacho.`,
        )) +
        bloque("Control final y entrega", pasos(
          `En el pedido → ${b("Despachar →")}. Volver a leer cada caja o pallet que sale: lo controlado tiene que coincidir con lo armado.`,
          `${b("Confirmar control final y entregar")}: sale el stock, se numera el remito interno y el pedido queda entregado (o parcialmente, con lo pendiente).`,
          `${b("Imprimir remito para entrega")} (original y duplicado).`,
        )),
        web("desp-leido", "Pedido → Armado de pedido", "Lectura registrada del pallet; abajo, «Confirmar primer control».", "max-height:95mm; object-fit:cover; object-position:top left") +
        web("desp-control", "Pedido → Control final y despacho", "", "max-height:80mm; object-fit:cover; object-position:top left"),
      ),
      fila(
        bloque("Remito legal (Administración)", pasos(
          "En el pedido entregado, tabla «Remitos»: cada despacho con su remito interno.",
          `En el despacho, «Remito legal: sin registrar» → el N° → ${b("Registrar")}. Si se cargó mal, ${b("Corregir")}.`,
        )) +
        bloque("Registrar un reclamo (Administración)", pasos(
          `${ir("Reclamos")} → ${b("Registrar reclamo")}: el pedido, qué pasó, el motivo si hay devolución y el código de la caja o pallet si se sabe.`,
          `${b("Registrar reclamo")}: pasa al Supervisor, que recibe un aviso y registra el análisis y el cierre.`,
        )) +
        bloque("Indicadores y costos (Administración)", pasos(
          `${ir("Indicadores")}: producción, costos, materia prima, turnos y pedidos del período, con ${b("Descargar Excel")}.`,
          `${ir("Administración → Costos")}: Administración también carga los valores del mes (ver el instructivo de Gerencia).`,
        )) +
        nota("Un pedido modificado después de armado le avisa a Despacho para revisarlo antes de entregar."),
        web("adm-remitos", "Pedido entregado → Remitos y despachos") + web("adm-reclamo", "Reclamos → Registrar reclamo"),
      ),
    ],
  },
  {
    archivo: "6 - Gerencia",
    corto: "Gerencia",
    titulo: "Gerencia",
    quienes: "Braian Laleta y Catalina Laleta · Gerencia — Gabriel Laleta · Gerencia (consulta)",
    entrar: ENTRAR_OFICINA + " Gerencia (consulta) ve todo, con precios, pero no modifica.",
    paginas: [
      fila(
        bloque("Inicio", lista(
          "Pedidos por estado, producción en curso, entregas comprometidas próximas, novedades de máquina y relevos, material que falta comprar y stock de productos.",
          "Funciona a distancia: es la misma información que ve la planta en el momento.",
        )) +
        bloque("Indicadores", pasos(
          `${ir("Indicadores")} → el período: este mes, mes anterior, últimos 30 días o fechas a mano → ${b("Ver")}.`,
          "Producción: piezas, m², descarte, horas de máquina y piezas por hora, por producto y por inyectora.",
          "<b>Costos</b>: costo por m² y por pieza, costo total y sin administración, composición y margen por producto.",
          "Materia prima consumida, turnos por operario y pedidos del período.",
          `${b("Descargar Excel")} (una hoja por tabla) o ${b("Imprimir o guardar PDF")}.`,
        )) +
        nota("Si falta un valor del mes, el costo figura como <b>incompleto</b> y el aviso dice qué falta y de qué mes. Nunca se toma como $ 0.", true),
        web("ger-tablero", "Inicio") + web("ger-costos", "Indicadores → Costos", "Capturas con valores de ejemplo."),
      ),
      fila(
        bloque("Cargar los costos del mes", pasos(
          `${ir("Administración → Costos")} → elegir el mes.`,
          "Precio promedio por kg de copolímero, plastomer y master. Debajo de cada uno, el sugerido: el promedio de lo comprado en los últimos 6 meses.",
          `Costo de la hora de operario (con cargas) y horas de máquina del mes (por ejemplo, 320) → ${b("Guardar valores")}.`,
          `Gastos del mes: concepto, de fábrica o de administración, importe y % que le corresponde a NEXA → ${b("Agregar gasto")}. Al empezar un mes, ${b("Copiar los gastos")} del anterior y corregir lo que cambió.`,
          "Abajo: el grupo de costo de cada material (copolímero, plastomer o master) y el precio de venta de cada producto, por pieza o por m².",
        )) +
        nota("Un mes sin cargar usa los valores del último mes cargado. Cada cambio queda en el historial con quién lo hizo. Administración también puede cargarlos."),
        web("ger-valores", "Administración → Costos · valores del mes") + web("ger-gastos", "Administración → Costos · gastos del mes", "", "max-height:85mm; object-fit:cover; object-position:top left"),
      ),
      fila(
        bloque("Descargas en Excel", lista(
          `${ir("Indicadores")}: todo el período, con costos.`,
          `${ir("Producción → Historial")}: cada producción, con su costo.`,
          `${ir("Stock de productos")}, ${ir("Materia prima")} (con planilla de conteo) y ${ir("Pedidos")} (con montos).`,
        )) +
        bloque("Usuarios e historial", pasos(
          "Las altas, bajas y PIN los maneja Supervisión. Los perfiles de Gerencia sólo los otorga Gerencia.",
          `${ir("Administración → Historial de cambios")}: quién cambió qué, cuándo y por qué (precios, recetas, parámetros, correcciones).`,
        )) +
        bloque("Lo que ve sólo Gerencia", lista(
          "Precios, montos de pedidos, costos y márgenes los ven Gerencia, Gerencia (consulta) y Administración. Supervisión los ve sólo si elige «Vista completa».",
        )),
        web("ger-indicadores", "Indicadores", "", "max-height:95mm; object-fit:cover; object-position:top left"),
      ),
    ],
  },
  {
    archivo: "7 - Eduardo (Supervisión)",
    corto: "Supervisión",
    titulo: "Eduardo · <span>Supervisión</span>",
    quienes: "Eduardo González · Supervisor",
    entrar: ENTRAR_OFICINA,
    paginas: [
      fila(
        bloque("Qué ve", lista(
          "Todo el sistema: pedidos, producción, materia prima, compras, mantenimiento, molino, reclamos e indicadores. Puede hacer la tarea de cualquier puesto cuando falta alguien.",
          `En el menú, el botón ${b("Vista sin precios")} / ${b("Vista completa (con precios)")} cambia entre las dos. Sin precios, Indicadores muestra producción y consumo sin montos.`,
        )) +
        bloque("Avisos", pasos(
          `${ir("Avisos")}: errores informados, reclamos nuevos, pedidos listos, pedidos a Compras.`,
          `Cada aviso tiene el enlace a lo que corresponde. ${b("Marcar visto")} al leerlo y ${b("Marcar procesado")} cuando está resuelto.`,
        )) +
        bloque("Corregir un dato informado", pasos(
          "Un error informado dice qué está mal, quién lo informó y desde qué pantalla.",
          `En la producción: «Corrección autorizada del cierre» → golpes de fin, piezas descartadas, piezas a stock, colada, rebarba o scrap y el <b>motivo</b> → ${b("Guardar corrección")}. Si cambian las piezas a stock, el ajuste se registra solo.`,
          `En materia prima: ${ir("Materia prima → Operaciones de stock")} (ajuste de balanza, descarte, corrección del consumo de una producción).`,
          "Todo queda en el historial con el valor anterior y el nuevo.",
        )),
        web("edu-avisos", "Avisos") + web("edu-correccion", "Producción → Corrección autorizada del cierre"),
      ),
      fila(
        bloque("Reclamos", pasos(
          `Administración registra el reclamo y llega un aviso. ${ir("Reclamos")} → abrirlo.`,
          "Con «Trazabilidad del pedido» se ve de qué producción, partida y material salió la caja o el pallet.",
          `«Análisis del supervisor»: causa, solución y observaciones → ${b("Guardar análisis")}.`,
          `${b("Enviar informe a gerencia")} y, resuelto, ${b("Cerrar reclamo")}.`,
        )) +
        bloque("Usuarios", pasos(
          `${ir("Administración → Usuarios")} → «Dar de alta un usuario»: nombre y perfil principal (y perfiles adicionales si hace falta).`,
          "Oficina: email y contraseña (8 o más). Planta (Operario, Retiros de MP, Despacho, Molino, Matrices): PIN de 4 a 8 números, sin email.",
          "Hasta que tiene contraseña o PIN queda «pendiente de activación». Dar de baja no borra su historial.",
          "Los perfiles de Gerencia sólo los modifica Gerencia.",
        )) +
        bloque("Configuración", lista(
          `Productos, colores, materiales, ${ir("Recetas de carga")}, ${ir("Master y dosificación")} y ${ir("Parámetros")}. Cada cambio pide motivo y queda en ${ir("Historial de cambios")}.`,
        )),
        web("edu-reclamo", "Reclamos → Reclamo #…", "", "max-height:105mm; object-fit:cover; object-position:top left"),
      ),
    ],
  },
  {
    archivo: "8 - Mantenimiento y matrices",
    corto: "Mantenimiento y matrices",
    titulo: "Mantenimiento <span>y matrices</span>",
    quienes: "Alejandro Rivero · Matrices — cuenta compartida «Taller»",
    entrar: ENTRAR_PLANTA + " También con email y contraseña.",
    paginas: [
      fila(
        bloque("Qué hay pendiente", pasos(
          `${ir("Mantenimiento y Matrices")}: arriba, cuántos trabajos hay pendientes y la lista «Programados y en curso».`,
          "Los <b>cambios de matriz</b> que pide la planificación se programan solos cuando el Encargado asigna una tanda a una máquina. El sistema avisa; no frena la producción.",
          "Un trabajo con «Fecha pasada: reprogramalo o cerralo» quedó sin actualizar.",
        )) +
        bloque("Programar un trabajo", pasos(
          `«Programar un trabajo» → tipo: mantenimiento programado, reparación o cambio de matriz.`,
          "En un cambio: la matriz que entra (ej. Rejilla) y la que sale.",
          "Inyectora (o «taller / sin máquina»), fecha, duración estimada en horas, turno y responsable.",
          `Qué hay que hacer → ${b("Programar")}. Se ve en el calendario de Producción.`,
        )) +
        bloque("Actualizar y cerrar", pasos(
          `En cada trabajo: estado (programada, en curso, realizada o cancelada), fecha, observaciones y, si se cancela o se cambia, el motivo → ${b("Guardar")}.`,
          "«Historial de trabajos»: todo lo hecho, con filtro por matriz.",
        )),
        web("mat-programar", "Mantenimiento y Matrices → Programar un trabajo") + web("mat-pendientes", "Programados y en curso"),
      ),
    ],
  },
  {
    archivo: "9 - Molino",
    corto: "Molino",
    titulo: "Molino",
    quienes: "Yesica Troncoso · Molino",
    entrar: ENTRAR_PLANTA + " Al entrar abre directo la pantalla de Molino. Se usa desde el celular o la PC.",
    paginas: [
      fila(
        bloque("Qué se registra acá", lista(
          "Lo que llega al molino para moler (el <b>descarte</b>: coladas, piezas falladas, scrap) y la <b>molienda</b> que sale, pesada por bolsón o canasto.",
          "La molienda se maneja aparte del <b>sobrante</b> (material sin moler que vuelve de la tolva o de una bolsa abierta): el sobrante lo pesa Materia prima.",
          "El descarte no es stock. La molienda entra al stock general recién cuando Materia prima confirma que la recibió.",
          "Arriba se ven los kg de descarte por moler y las entregas que Materia prima todavía no confirmó.",
        )) +
        bloque("1 · Recibir un descarte", pasos(
          "En «Recibir descarte», <b>Origen</b>: de dónde viene (por ejemplo, «Inyectora 8, colada»).",
          "<b>Producción</b> (opcional): si se sabe, elegir de qué producción salió (número y máquina).",
          "<b>Material / composición</b>: qué es, por ejemplo «Rejilla negro (2240P + master negro)».",
          `<b>Peso (kg)</b> y, si hace falta, observaciones → ${b("Registrar descarte")}.`,
          "Queda en la tabla «Descarte pendiente de moler» hasta que se muele.",
        )),
        web("mol-inicio", "Molino") + web("mol-descarte", "Molino → Recibir descarte", "Al registrar, avisa «Descarte recibido» con los kg."),
      ),
      fila(
        bloque("2 · Moler y entregar a Materia prima", pasos(
          "Moler y pesar el bolsón o canasto.",
          "En «Entregar molienda a Materia Prima», <b>Código de molienda</b>: elegir de la lista (por ejemplo, «401 - molienda p. rejillas»). Si falta un código, lo da de alta Materia prima.",
          "<b>Bolsón / canasto</b>: cómo está identificado (por ejemplo, «n4»).",
          "<b>Peso pesado (kg)</b> y observaciones si hace falta.",
          "Tildar los descartes que se molieron en ese bolsón.",
          `${b("Entregar a MP")}. En «Moliendas entregadas» queda como «Entregada, falta confirmar».`,
        )) +
        bloque("3 · Materia prima confirma", pasos(
          `Daniela ve la entrega en ${ir("Molino")} y la pesa: ${b("Confirmar recepción")} (con su peso, si da distinto) o ${b("Rechazar")} con el motivo.`,
          "Confirmada, pasa a «Recibida en MP» y entra al stock general con el número de bolsón. Rechazada, no entra al stock.",
        )) +
        nota("Si algo se cargó mal (peso, código, descarte): «Informar un error» abajo de la pantalla, con el dato correcto. Lo corrige Supervisión."),
        web("mol-entregar", "Molino → Entregar molienda") + web("mol-mp", "Molino · lo que ve Materia prima") + web("mol-entregadas", "Molino → Moliendas entregadas"),
      ),
    ],
  },
];

// ── salida ──────────────────────────────────────────────────────────────
mkdirSync(SALIDA, { recursive: true });
const req = createRequire(process.env.PW_DIR ? join(process.env.PW_DIR, "x.js") : import.meta.url);
const { chromium } = req("playwright-core");
const navegador = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const previas = process.env.PREVIAS;
for (const r of ROLES.filter((x) => !process.env.SOLO || x.archivo.startsWith(process.env.SOLO))) {
  const html = join(AQUI, `${r.archivo}.html`);
  writeFileSync(html, documento(r));
  const p = await navegador.newPage({ viewport: { width: 900, height: 1200 } });
  await p.goto("file://" + html, { waitUntil: "networkidle" });
  await p.evaluate(() => document.fonts.ready);
  const desbordes = await p.evaluate(() =>
    [...document.querySelectorAll(".page")]
      .map((pg, i) => {
        const r = pg.getBoundingClientRect();
        let max = 0;
        pg.querySelectorAll("*").forEach((e) => {
          if (getComputedStyle(e).position === "absolute") return;
          const bb = e.getBoundingClientRect();
          if (bb.height) max = Math.max(max, bb.bottom - r.top);
        });
        return { pag: i + 1, mm: Math.round((max / r.height) * 297) };
      })
      .filter((x) => x.mm > 282),
  );
  if (previas) {
    mkdirSync(previas, { recursive: true });
    const pgs = await p.$$(".page");
    for (let i = 0; i < pgs.length; i++) await pgs[i].screenshot({ path: `${previas}/${r.archivo.slice(0, 1)}-${i + 1}.png` });
  }
  await p.pdf({ path: join(SALIDA, `NEXA - Instructivo ${r.archivo}.pdf`), preferCSSPageSize: true, printBackground: true });
  console.log(r.archivo, "páginas:", r.paginas.length, desbordes.length ? "DESBORDA " + JSON.stringify(desbordes) : "ok");
  await p.close();
}
await navegador.close();

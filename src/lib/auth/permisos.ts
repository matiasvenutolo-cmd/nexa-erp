/**
 * Reglas de permisos por rol — traducidas literalmente de la reunión del
 * 16/09/2026 (docs/01-analisis.md §3.10), no inventadas:
 *
 *   "el encargado de pisos tiene que ver todo menos precios... supervisor
 *   soy yo, también, todo menos precios... y de supervisor para arriba,
 *   ventas y gerencia, ellos pueden ver todo."
 *
 * Es decir: sólo GERENCIA y ADMINISTRACION (ventas — Alejandra) ven precios.
 * Todos los demás roles, de supervisor para abajo, no — salvo la vista
 * completa que se habilitó al Supervisor (ver puedeVerPrecios). Vive en una función,
 * no en una columna del usuario (`schema.ts` lo aclara en el comentario de
 * `usuario`), para que la regla no pueda quedar desincronizada fila por fila.
 */
import type { usuario } from "@/lib/db/schema";

type Rol = (typeof usuario.$inferSelect)["rol"];

/**
 * Mejoras 22/10 (Excel de usuarios): Gerencia (incluida la de consulta) y
 * Administración ven precios. El Supervisor vuelve a «todo el sistema, sin
 * precios»: se retira la vista completa que tenía desde octubre (el Excel del
 * propio Supervisor lo define así). El parámetro `vistaCompleta` queda por
 * compatibilidad y ya no habilita nada.
 */
const ROLES_CON_PRECIOS: readonly Rol[] = ["GERENCIA", "GERENCIA_CONSULTA", "ADMINISTRACION"];

export function puedeVerPrecios(rol: Rol, _vistaCompleta = false): boolean {
  void _vistaCompleta;
  return ROLES_CON_PRECIOS.includes(rol);
}

export function puedeElegirVistaPrecios(_rol: Rol): boolean {
  void _rol;
  return false;
}

/**
 * Gerencia de consulta (Gabriel Laleta): ve datos y reportes con precios pero
 * no escribe nada hasta que se confirme que lo necesita. Las funciones «ver»
 * la incluyen; las de alta, cambio o corrección no.
 */
export const CONSULTA: Rol = "GERENCIA_CONSULTA";

/**
 * Minuta del 15/10/2026 — "Permisos y cambios estructurales": sólo el
 * supervisor y el gerente hacen cambios estructurales (alta de productos,
 * materias primas y master, colores dentro y fuera de catálogo, precios,
 * reclamos) o corrigen datos ya cargados. El resto registra lo de su vista y,
 * si detecta un error, lo informa (ver puedeInformarError).
 */
export const ROLES_ESTRUCTURA: readonly Rol[] = ["SUPERVISOR", "GERENCIA"];

/**
 * Corrección de datos de inyección y materia prima por errores de carga
 * (anular retiros o movimientos de máquina, corregir el cierre de un ciclo o
 * la cantidad ingresada de un lote). Mismo requerimiento: sólo Supervisor.
 * Toda corrección queda auditada y, si tocó stock, se regulariza con un
 * movimiento propio (no se borra historial).
 */
export function puedeCorregirProduccionMp(rol: Rol): boolean {
  return ROLES_ESTRUCTURA.includes(rol);
}

/**
 * Quién puede armar/coordinar pedidos — no sólo verlos. Es la misma lista
 * que gobierna el menú de Catálogo y Clientes en src/lib/nav.ts (single
 * source of truth: `rol.ts` compone su navegación a partir de esto).
 *
 * Ver "Pedidos" es de todos los roles (así lo decidió el propio cliente en
 * el mockup); CREAR uno es una tarea de venta/coordinación. Sin esta
 * distinción, /pedidos/nuevo quedaba alcanzable por URL directa para
 * cualquier rol, sólo por ser una subruta de "/pedidos" — el mismo tipo de
 * hueco de acceso que REINER documentó y cerró (docs/01-analisis.md
 * hallazgo 1: ninguna URL debe quedar sin protección real).
 */
export const ROLES_GESTION: readonly Rol[] = ["GERENCIA", "SUPERVISOR", "ADMINISTRACION", "ENCARGADO"];

/** Cargar y modificar pedidos y clientes: Ventas/Administración, Supervisión y
 *  Gerencia. El Encargado ve los pedidos para planificar pero no los carga
 *  (filtrado por perfil, reunión 10/11/2026). */
const ROLES_VENTAS: readonly Rol[] = ["GERENCIA", "SUPERVISOR", "ADMINISTRACION"];

export function puedeCrearPedido(rol: Rol): boolean {
  return ROLES_VENTAS.includes(rol);
}

/** Ver Stock de productos y Clientes (sin poder editar, en el caso de la consulta). */
export function puedeVerVentas(rol: Rol): boolean {
  return ROLES_GESTION.includes(rol) || rol === CONSULTA;
}

/**
 * Dar de alta un producto/color nuevo desde la carga de un pedido (docs/06-
 * comentarios-produccion.md §5 — "colores a medida"). El procedimiento
 * firmado dice que la codificación de productos nuevos se hace "bajo la
 * autorización del supervisor" — mismo criterio que quién gestiona pedidos.
 */
export function puedeCrearProducto(rol: Rol): boolean {
  return ROLES_ESTRUCTURA.includes(rol);
}

/** Alta y edición de materias primas y master (minuta 15/10: cambio
 *  estructural). Reunión 10/12/2026: también el área de Materia prima. */
export function puedeAltaMateriaPrima(rol: Rol): boolean {
  return ROLES_ESTRUCTURA.includes(rol) || rol === "MATERIA_PRIMA";
}

/** Cualquier usuario que registra operación puede informar un error de carga
 *  para que Supervisión o Gerencia lo corrijan. */
export function puedeInformarError(rol: Rol): boolean {
  return !ROLES_ESTRUCTURA.includes(rol);
}

/**
 * Cargar/cerrar ciclos de producción — tarea de piso (Encargado) y de
 * supervisión, no de ventas. Administración queda en ROLES_GESTION por
 * Catálogo/Clientes (apoyo para armar pedidos) pero no tiene motivo para
 * entrar a Producción — regla 7, no agregar secciones que su tarea no usa.
 */
const ROLES_PRODUCCION: readonly Rol[] = ["GERENCIA", "SUPERVISOR", "ENCARGADO"];

export function puedeCargarProduccion(rol: Rol): boolean {
  return ROLES_PRODUCCION.includes(rol);
}

/**
 * Taller (Operario, PIN): el operario de inyección trabaja en la máquina, así
 * que ve Producción y registra lo que pasa en ella — la carga en tolva y el
 * cierre del día del ciclo ("el operario cierra el ciclo al final de cada
 * jornada", docs/06-comentarios-produccion.md, decisión del 29/09). No inicia
 * ciclos (planificación del Encargado), no retira ni devuelve material, no
 * cierra retiros ni corrige. Pregunta abierta en docs/12 §6 punto 7.
 */
const ROLES_TALLER: readonly Rol[] = [...ROLES_PRODUCCION, "OPERARIO"];

export function puedeVerProduccion(rol: Rol): boolean {
  return ROLES_TALLER.includes(rol) || rol === CONSULTA;
}

export function puedeCerrarCiclo(rol: Rol): boolean {
  return ROLES_TALLER.includes(rol);
}

/** Pantalla del operario (celular): tomar turno, cargar la receta, relevo. */
/** Cancelar una producción en curso: sólo quien planifica (Cambios en
 *  Producción, nov. 2026). El operario ya no cancela desde su pantalla. */
export function puedeCancelarProduccion(rol: Rol): boolean {
  return ROLES_PRODUCCION.includes(rol);
}

export function puedeOperarTaller(rol: Rol): boolean {
  return ROLES_TALLER.includes(rol);
}

/**
 * Planificación de la producción y recetas de carga (minuta 15/10, módulo
 * nuevo): las arma el Encargado; Supervisión y Gerencia también.
 */
const ROLES_PLANIFICACION: readonly Rol[] = ["ENCARGADO", "SUPERVISOR", "GERENCIA"];

export function puedePlanificar(rol: Rol): boolean {
  return ROLES_PLANIFICACION.includes(rol);
}

export function puedeEditarRecetas(rol: Rol): boolean {
  return ROLES_PLANIFICACION.includes(rol);
}

// ---------------------------------------------------------------------------
// Panel Admin — docs/08-configuracion-y-panel-admin.md §permisos
// ---------------------------------------------------------------------------

/**
 * Mínimos y máximos de stock. Definiciones pendientes, respuesta 3: "tendríamos
 * que tener la opción (solo para Encargado) de poder cambiarlos"; la tabla de
 * asunciones del mismo documento agrega "a consideración de gerencia". Se
 * habilita a los dos — contradicción anotada como pregunta abierta.
 */
const ROLES_MIN_MAX: readonly Rol[] = ["ENCARGADO", "SUPERVISOR", "GERENCIA"];

export function puedeEditarMinMax(rol: Rol): boolean {
  return ROLES_MIN_MAX.includes(rol);
}

/** Dosificación de master y parámetros de producción (cajas, margen del
 *  semáforo): quien carga producción. Sin definición explícita del cliente. */
export function puedeEditarParametrosProduccion(rol: Rol): boolean {
  return ROLES_PRODUCCION.includes(rol);
}

/** Colores (incluye registrar un color especial): mismo criterio que dar de
 *  alta un producto desde la carga del pedido. */
export function puedeGestionarColores(rol: Rol): boolean {
  return puedeCrearProducto(rol);
}

/** Alta, rol y baja de usuarios: el Supervisor hace todas las altas, bajas y
 *  cambios (mejoras 22/10); Gerencia conserva el permiso para urgencias. */
export function puedeAdministrarUsuarios(rol: Rol): boolean {
  return rol === "GERENCIA" || rol === "SUPERVISOR";
}

/** Los perfiles de gerencia sólo los otorga Gerencia (evita que un usuario se
 *  dé más permisos de los que tiene). */
export function puedeOtorgarRol(actor: Rol, rol: Rol): boolean {
  if (rol === "GERENCIA" || rol === CONSULTA) return actor === "GERENCIA";
  return puedeAdministrarUsuarios(actor);
}

/**
 * Usuarios de taller (Operario, entran con PIN): además de gerencia, los dan de
 * alta Administración y Supervisión, para no depender de gerencia cada vez que
 * entra alguien a planta. Sólo operarios: no pueden crear ni tocar usuarios con
 * contraseña, ni pasar a nadie a otro rol.
 */
const ROLES_OPERARIOS: readonly Rol[] = ["GERENCIA", "ADMINISTRACION", "SUPERVISOR"];

export function puedeAdministrarOperarios(rol: Rol): boolean {
  return ROLES_OPERARIOS.includes(rol);
}

/**
 * Cambiar la prioridad de inyección de un pedido. Definiciones pendientes:
 * "con opción a ser cambiada por el encargado o supervisor en base a
 * planificación".
 */
// Minuta 15/10: "las vendedoras pueden marcar un pedido como urgente,
// adelantado o postergado, y Producción lo muestra". Se suma Ventas
// (Administración) y Gerencia a quienes ya podían.
const ROLES_PRIORIDAD: readonly Rol[] = ["ADMINISTRACION", "ENCARGADO", "SUPERVISOR", "GERENCIA"];

export function puedeCambiarPrioridad(rol: Rol): boolean {
  return ROLES_PRIORIDAD.includes(rol);
}

export function puedeVerPanelAdmin(rol: Rol): boolean {
  return (
    puedeEditarMinMax(rol) ||
    puedeEditarParametrosProduccion(rol) ||
    puedeGestionarColores(rol) ||
    puedeAdministrarOperarios(rol)
  );
}

// ---------------------------------------------------------------------------
// Despacho, materia prima, reclamos (R4/R5)
// ---------------------------------------------------------------------------

/**
 * Armar un despacho, hacer el primer control (piqueo de armado) y el control
 * final: el sector despacho (Sabrina Orellano, procedimiento firmado) y quienes
 * coordinan la planta. El procedimiento no exige que los dos controles los haga
 * una persona distinta, así que no se bloquea: se registra y se muestra.
 */
const ROLES_DESPACHO: readonly Rol[] = ["DESPACHO", "ENCARGADO", "SUPERVISOR", "GERENCIA"];

export function puedeOperarDespacho(rol: Rol): boolean {
  return ROLES_DESPACHO.includes(rol);
}

/** El remito legal lo emite administración ("la orden de despacho es manejada
 *  por administración"). */
export function puedeRegistrarRemitoLegal(rol: Rol): boolean {
  return rol === "ADMINISTRACION" || rol === "GERENCIA";
}

/** Ingreso de materia prima con su certificado y lote (Daniela Tenorio). */
const ROLES_INGRESO_MP: readonly Rol[] = ["MATERIA_PRIMA", "SUPERVISOR", "GERENCIA"];

export function puedeIngresarMateriaPrima(rol: Rol): boolean {
  return ROLES_INGRESO_MP.includes(rol);
}

/** Retiro de materia prima a máquina (Dylan Romero) y quien la entrega. */
/** Cambios del 23/11/2026: el Encargado ya no registra lo que se lleva a pie
 *  de máquina; lo registra Materia prima (él da el OK al pedido del operario). */
const ROLES_RETIRO_MP: readonly Rol[] = ["RETIROS_MP", "MATERIA_PRIMA", "SUPERVISOR", "GERENCIA"];

export function puedeRetirarMateriaPrima(rol: Rol): boolean {
  return ROLES_RETIRO_MP.includes(rol);
}

/** Carga en tolva: quien retira el material y el operario de la máquina. */
export function puedeCargarTolva(rol: Rol): boolean {
  // El Encargado sigue pudiendo cargar la tolva y registrar el sobrante en la producción.
  return puedeRetirarMateriaPrima(rol) || rol === "OPERARIO" || rol === "ENCARGADO";
}

/** Ajustes autorizados del depósito (diferencia de balanza, molienda,
 *  fraccionamiento de master): Materia prima, Supervisión y Gerencia. */
const ROLES_AJUSTE_MP: readonly Rol[] = ["MATERIA_PRIMA", "SUPERVISOR", "GERENCIA"];

export function puedeAjustarMateriaPrima(rol: Rol): boolean {
  return ROLES_AJUSTE_MP.includes(rol);
}

export function puedeVerMateriaPrima(rol: Rol): boolean {
  // El Encargado sigue viendo el stock de materia prima, aunque ya no registre retiros ni conteos (23/11/2026).
  return puedeIngresarMateriaPrima(rol) || puedeRetirarMateriaPrima(rol) || rol === "COMPRAS" || rol === "ENCARGADO" || rol === CONSULTA;
}

/** "Las vendedoras tienen que buscar el pedido y detallar qué pasó". */
const ROLES_CARGAN_RECLAMO: readonly Rol[] = ["ADMINISTRACION", "SUPERVISOR", "GERENCIA"];

export function puedeCrearReclamo(rol: Rol): boolean {
  return ROLES_CARGAN_RECLAMO.includes(rol);
}

/** "Este reclamo pasa sí o sí por el supervisor"; la minuta del 15/10 suma a
 *  Gerencia en las acciones autorizadas de reclamos. */
export function puedeResolverReclamo(rol: Rol): boolean {
  return ROLES_ESTRUCTURA.includes(rol);
}

const ROLES_VEN_RECLAMOS: readonly Rol[] = ["ADMINISTRACION", "SUPERVISOR", "GERENCIA", "ENCARGADO"];

export function puedeVerReclamos(rol: Rol): boolean {
  return ROLES_VEN_RECLAMOS.includes(rol) || rol === CONSULTA;
}

/** Trazabilidad: quienes investigan reclamos o lotes. */
const ROLES_TRAZABILIDAD: readonly Rol[] = ["GERENCIA", "SUPERVISOR", "ENCARGADO", "ADMINISTRACION", "MATERIA_PRIMA"];

export function puedeVerTrazabilidad(rol: Rol): boolean {
  return ROLES_TRAZABILIDAD.includes(rol) || rol === CONSULTA;
}

// ---------------------------------------------------------------------------
// Mejoras 22/10: Compras, Matrices, Molino y turnos
// ---------------------------------------------------------------------------

/** Compras de MP: las registra Compras (Carolina); Supervisión coordina y
 *  Gerencia puede intervenir. Materia Prima y Encargado coordinan la necesidad
 *  (ven el módulo). */
const ROLES_GESTIONAN_COMPRAS: readonly Rol[] = ["COMPRAS", "SUPERVISOR", "GERENCIA"];
// Cambios del 23/11/2026: el Encargado ya no ve Compras.
const ROLES_VEN_COMPRAS: readonly Rol[] = [...ROLES_GESTIONAN_COMPRAS, "MATERIA_PRIMA", CONSULTA];

export function puedeGestionarCompras(rol: Rol): boolean {
  return ROLES_GESTIONAN_COMPRAS.includes(rol);
}

export function puedeVerCompras(rol: Rol): boolean {
  return ROLES_VEN_COMPRAS.includes(rol);
}

/** Matrices: programa cambios, reparaciones y services; el Encargado también
 *  (coordina la planificación). */
const ROLES_GESTIONAN_MATRICES: readonly Rol[] = ["MATRICES", "ENCARGADO", "SUPERVISOR", "GERENCIA"];

export function puedeGestionarMatrices(rol: Rol): boolean {
  return ROLES_GESTIONAN_MATRICES.includes(rol);
}

export function puedeVerMatrices(rol: Rol): boolean {
  return ROLES_GESTIONAN_MATRICES.includes(rol) || rol === CONSULTA;
}

/** Molino: recibe descartes y entrega moliendas; Materia Prima confirma la
 *  recepción (recién ahí entra al stock). */
const ROLES_MOLINO: readonly Rol[] = ["MOLINO", "SUPERVISOR", "GERENCIA"];
const ROLES_RECIBEN_MOLIENDA: readonly Rol[] = ["MATERIA_PRIMA", "SUPERVISOR", "GERENCIA"];

export function puedeOperarMolino(rol: Rol): boolean {
  return ROLES_MOLINO.includes(rol);
}

export function puedeRecibirMolienda(rol: Rol): boolean {
  return ROLES_RECIBEN_MOLIENDA.includes(rol);
}

export function puedeVerMolino(rol: Rol): boolean {
  return ROLES_MOLINO.includes(rol) || ROLES_RECIBEN_MOLIENDA.includes(rol) || rol === "ENCARGADO" || rol === CONSULTA;
}

/** Esquema de turnos y asignación de operarios: quien planifica. */
export function puedeAsignarTurnos(rol: Rol): boolean {
  return puedePlanificar(rol);
}

/** Perfiles con los que se puede entrar con nombre + PIN (planta). Los perfiles
 *  de gestión siempre piden contraseña. El Encargado entra de las dos formas:
 *  PIN en la planta y contraseña en la oficina (pedido del cliente, nov. 2026). */
export const ROLES_CON_PIN: readonly Rol[] = ["OPERARIO", "RETIROS_MP", "DESPACHO", "MOLINO", "MATRICES", "ENCARGADO"];

/**
 * Indicadores (reunión 10/12/2026): Gerencia, Administración y Supervisión.
 * Los montos (costo de materia prima, pedidos) sólo con `puedeVerPrecios`.
 */
export function puedeVerIndicadores(rol: Rol): boolean {
  return ROLES_CON_PRECIOS.includes(rol) || rol === "SUPERVISOR";
}

/**
 * Costos (docs/26): cargan precios de materia prima, costo de la hora, gastos
 * del mes y precios de venta. Gerencia de consulta los ve pero no los cambia.
 */
export function puedeEditarCostos(rol: Rol): boolean {
  return rol === "GERENCIA" || rol === "ADMINISTRACION";
}


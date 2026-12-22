/**
 * Pedidos — la pantalla central de R1 (docs/03-plan-release-1.md).
 *
 * No se usa el API relacional de Drizzle (`with: {...}`) porque el schema no
 * define `relations()` — mismo criterio que reiner-erp: joins explícitos con
 * `select().leftJoin()`, más simples de leer y de optimizar caso por caso.
 */
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  despacho,
  piqueo,
  pedido,
  pedidoLinea,
  cliente,
  producto,
  reserva,
  saldo,
  color,
  deposito,
  tanda,
  tandaPedido,
  caja,
  parametro,
} from "@/lib/db/schema";
import { claveColor, pareceMulticolor, resolverColorLibre } from "@/lib/catalogo-normalizacion";
import { etiquetaTipo } from "@/lib/etiquetas";
import { getDepositoNexaId } from "@/lib/data/depositos";
import { ROLES_ESTRUCTURA, puedeCambiarPrioridad, puedeCrearPedido } from "@/lib/auth/permisos";
import { anularDespachoActivoEnTx } from "@/lib/data/despachos";
import { registrarCambios, type Actor, type Resultado } from "@/lib/data/auditoria";

export type FilaPedido = {
  id: number;
  numeroOrden: string | null;
  clienteNombre: string;
  fechaPedido: string;
  fechaEntregaPactada: string | null;
  estado: (typeof pedido.$inferSelect)["estado"];
  prioridad: number;
  formaEntrega: "CAJA" | "PALLET";
  total: string | null;
  lineas: number;
  /** Armado en parte: el despacho listo no cubre todo lo pedido. */
  parcial: boolean;
};

export type OrdenPedidos = "fecha" | "cliente" | "entrega";

export async function listarPedidos(
  estado?: (typeof pedido.$inferSelect)["estado"] | (typeof pedido.$inferSelect)["estado"][],
  opts: { archivados?: boolean; orden?: OrdenPedidos } = {},
): Promise<FilaPedido[]> {
  const filas = await db
    .select({
      id: pedido.id,
      numeroOrden: pedido.numeroOrden,
      clienteNombre: cliente.nombre,
      fechaPedido: pedido.fechaPedido,
      fechaEntregaPactada: pedido.fechaEntregaPactada,
      estado: pedido.estado,
      prioridad: pedido.prioridad,
      formaEntrega: pedido.formaEntrega,
      total: pedido.total,
      lineas: sql<number>`count(${pedidoLinea.id})`.mapWith(Number),
      parcial: sql<boolean>`coalesce(sum(${pedidoLinea.unidadesArmadas}), 0) < coalesce(sum(${pedidoLinea.unidadesPedidas}), 0)`,
    })
    .from(pedido)
    .innerJoin(cliente, eq(pedido.clienteId, cliente.id))
    .leftJoin(pedidoLinea, eq(pedidoLinea.pedidoId, pedido.id))
    .where(
      and(
        Array.isArray(estado) ? inArray(pedido.estado, estado) : estado ? eq(pedido.estado, estado) : undefined,
        eq(pedido.archivado, Boolean(opts.archivados)),
      ),
    )
    .groupBy(pedido.id, cliente.nombre)
    // Por defecto, lo más nuevo arriba (listado de mejoras).
    .orderBy(
      ...(opts.orden === "cliente"
        ? [sql`lower(${cliente.nombre})`, desc(pedido.fechaPedido)]
        : opts.orden === "entrega"
          ? [sql`${pedido.fechaEntregaPactada} asc nulls last`, desc(pedido.id)]
          : [desc(pedido.fechaPedido), desc(pedido.id)]),
    );

  return filas;
}

export type SituacionPedido = {
  pendiente: number;
  sinProducto: number;
  faltaProducir: number;
  despachoEnCurso: boolean;
  /** Pendiente de los renglones con producto (lo único que se puede armar). */
  pendienteConProducto: number;
  /** Lo que el stock libre cubre hoy, por prioridad (sin tomar lo asignado a otros pedidos). */
  cubierto: number;
  /** De qué falta producir (reunión 20/11/2026: «dice falta producir 118 pero no te dice de qué»). */
  faltaDetalle: { producto: string; cantidad: number }[];
};

/** Qué se puede armar de un pedido: todo, una parte (con aviso) o nada. */
export function disponibilidadArmado(s: SituacionPedido | undefined): { disponible: boolean; aviso: string | null } {
  if (!s || s.pendienteConProducto === 0) return { disponible: false, aviso: null };
  if (s.cubierto <= 0) return { disponible: false, aviso: null };
  if (s.faltaProducir > 0) {
    return { disponible: true, aviso: `Se pueden armar ${s.cubierto} de ${s.pendienteConProducto} unidades; faltan ${s.faltaProducir} por producir (quedan pendientes).` };
  }
  return { disponible: true, aviso: null };
}
export type CoberturaLinea = { pendiente: number; cubierto: number; faltaProducir: number };

/**
 * Cuánto de lo pendiente de cada renglón cubre el stock actual, repartiendo el
 * stock con el MISMO orden que la cola de producción (prioridad manual y
 * después fecha de entrega comprometida). Lo ya armado en un despacho en curso
 * se cubre primero con su propia mercadería. Así la suma de lo que "falta
 * producir" en los pedidos coincide con el faltante global de cada producto.
 */
export async function coberturaPorLinea(productoIds?: number[]): Promise<Map<number, CoberturaLinea>> {
  const depositoId = await getDepositoNexaId();
  const lineas = await db
    .select({
      lineaId: pedidoLinea.id,
      productoId: pedidoLinea.productoId,
      pendiente: sql<number>`${pedidoLinea.unidadesPedidas} - ${pedidoLinea.unidadesDespachadas}`.mapWith(Number),
    })
    .from(pedidoLinea)
    .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
    .where(
      and(
        sql`${pedido.estado} not in ('ENTREGADO', 'CANCELADO')`,
        eq(pedido.archivado, false),
        sql`${pedidoLinea.productoId} is not null`,
        sql`${pedidoLinea.unidadesPedidas} > ${pedidoLinea.unidadesDespachadas}`,
        productoIds ? inArray(pedidoLinea.productoId, productoIds.length ? productoIds : [-1]) : undefined,
      ),
    )
    .orderBy(...ordenPrioridad, pedidoLinea.id);
  const ids = [...new Set(lineas.map((l) => l.productoId!))];
  if (ids.length === 0) return new Map();
  const [saldos, armado] = await Promise.all([
    db.select({ productoId: saldo.productoId, cantidad: saldo.cantidad }).from(saldo).where(and(eq(saldo.depositoId, depositoId), inArray(saldo.productoId, ids))),
    db
      .select({ lineaId: piqueo.pedidoLineaId, total: sql<number>`coalesce(sum(${piqueo.cantidad}), 0)`.mapWith(Number) })
      .from(piqueo)
      .innerJoin(despacho, eq(piqueo.despachoId, despacho.id))
      .where(and(eq(piqueo.tipo, "ARMADO"), eq(piqueo.conAlerta, false), inArray(despacho.estado, ["ARMANDO", "CONTROLADO"])))
      .groupBy(piqueo.pedidoLineaId),
  ]);
  const libre = new Map(saldos.map((x) => [x.productoId!, Number(x.cantidad)]));
  const armadoPorLinea = new Map(armado.map((a) => [a.lineaId!, a.total]));
  const res = new Map<number, CoberturaLinea>();
  // 1) lo armado ya tiene dueño
  for (const l of lineas) {
    const a = Math.min(armadoPorLinea.get(l.lineaId) ?? 0, l.pendiente);
    libre.set(l.productoId!, (libre.get(l.productoId!) ?? 0) - a);
    res.set(l.lineaId, { pendiente: l.pendiente, cubierto: a, faltaProducir: 0 });
  }
  // 1b) los pallets ya producidos son de su pedido (08/12/2026): no van al
  //     pozo común. Cuenta lo que todavía no se armó en un despacho.
  const pallets = await db
    .select({
      lineaId: caja.pedidoLineaId,
      libre: sql<number>`coalesce(sum("caja"."cantidad" - coalesce((select sum(pq.cantidad) from piqueo pq inner join despacho dd on dd.id = pq.despacho_id where pq.caja_id = "caja"."id" and pq.tipo = 'ARMADO' and pq.con_alerta = false and dd.estado <> 'ANULADO'), 0)), 0)`.mapWith(Number),
    })
    .from(caja)
    .where(and(eq(caja.esPallet, true), sql`${caja.estado} <> 'BAJA'`, inArray(caja.pedidoLineaId, lineas.map((l) => l.lineaId).length ? lineas.map((l) => l.lineaId) : [-1])))
    .groupBy(caja.pedidoLineaId);
  for (const p of pallets) {
    const l = lineas.find((x) => x.lineaId === p.lineaId);
    const r = l ? res.get(l.lineaId) : undefined;
    if (!l || !r || p.libre <= 0) continue;
    const toma = Math.min(p.libre, l.pendiente - r.cubierto);
    libre.set(l.productoId!, (libre.get(l.productoId!) ?? 0) - toma);
    r.cubierto += toma;
  }
  // 2) el resto, por prioridad
  for (const l of lineas) {
    const r = res.get(l.lineaId)!;
    const disponible = Math.max(0, libre.get(l.productoId!) ?? 0);
    const toma = Math.min(disponible, l.pendiente - r.cubierto);
    libre.set(l.productoId!, disponible - toma);
    r.cubierto += toma;
    r.faltaProducir = l.pendiente - r.cubierto;
  }
  return res;
}

/** Situación real de los pedidos abiertos: lo que falta producir (con la
 *  cobertura por prioridad) y los renglones sin producto (datos pendientes). */
export async function situacionPedidos(pedidoIds: number[]): Promise<Map<number, SituacionPedido>> {
  const res = new Map<number, SituacionPedido>();
  if (pedidoIds.length === 0) return res;
  const [lineas, enCursoFilas, cobertura] = await Promise.all([
    db
      .select({
        lineaId: pedidoLinea.id,
        pedidoId: pedidoLinea.pedidoId,
        productoId: pedidoLinea.productoId,
        pendiente: sql<number>`${pedidoLinea.unidadesPedidas} - ${pedidoLinea.unidadesDespachadas}`.mapWith(Number),
        codigo: producto.codigo,
        familia: producto.familia,
        tipo: producto.tipo,
        colorNombre: color.nombre,
      })
      .from(pedidoLinea)
      .leftJoin(producto, eq(pedidoLinea.productoId, producto.id))
      .leftJoin(color, eq(producto.colorId, color.id))
      .where(and(inArray(pedidoLinea.pedidoId, pedidoIds), sql`${pedidoLinea.unidadesPedidas} > ${pedidoLinea.unidadesDespachadas}`)),
    db
      .select({ pedidoId: despacho.pedidoId })
      .from(despacho)
      .where(and(inArray(despacho.pedidoId, pedidoIds), inArray(despacho.estado, ["ARMANDO", "CONTROLADO"]))),
    coberturaPorLinea(),
  ]);
  const enCurso = new Set(enCursoFilas.map((d) => d.pedidoId));
  for (const l of lineas) {
    const s = res.get(l.pedidoId) ?? { pendiente: 0, sinProducto: 0, faltaProducir: 0, despachoEnCurso: enCurso.has(l.pedidoId), pendienteConProducto: 0, cubierto: 0, faltaDetalle: [] };
    s.pendiente += l.pendiente;
    if (l.productoId == null) s.sinProducto += 1;
    else {
      const c = cobertura.get(l.lineaId);
      const falta = c?.faltaProducir ?? l.pendiente;
      s.faltaProducir += falta;
      if (falta > 0) s.faltaDetalle.push({ producto: `${etiquetaTipo(l.familia ?? "", l.tipo ?? "")} ${l.colorNombre ?? ""} (${(l.codigo ?? "").split("-")[0]})`.replace(/\s+/g, " ").trim(), cantidad: falta });
      s.cubierto += c?.cubierto ?? 0;
      s.pendienteConProducto += l.pendiente;
    }
    res.set(l.pedidoId, s);
  }
  return res;
}

export async function contarPedidosPorEstado(): Promise<
  Record<(typeof pedido.$inferSelect)["estado"], number>
> {
  const filas = await db
    .select({ estado: pedido.estado, n: sql<number>`count(*)`.mapWith(Number) })
    .from(pedido)
    .where(eq(pedido.archivado, false))
    .groupBy(pedido.estado);

  const base = {
    PEDIDO: 0,
    EN_ARMADO: 0,
    LISTO_PARA_DESPACHAR: 0,
    PARCIALMENTE_DESPACHADO: 0,
    ENTREGADO: 0,
    CANCELADO: 0,
  };
  for (const f of filas) base[f.estado] = f.n;
  return base;
}

export type LineaPedidoConProducto = typeof pedidoLinea.$inferSelect & {
  productoCodigo: string | null;
  productoDescripcion: string | null;
  productoEsAccesorio: boolean | null;
  productoUnidadesPorCaja: number | null;
  productoFamilia: (typeof producto.$inferSelect)["familia"] | null;
  productoTipo: (typeof producto.$inferSelect)["tipo"] | null;
  productoM2PorUnidad: number | null;
  productoColorNombre: string | null;
};

export type PedidoConDetalle = typeof pedido.$inferSelect & {
  clienteNombre: string;
  lineas: LineaPedidoConProducto[];
};

export async function obtenerPedido(id: number): Promise<PedidoConDetalle | null> {
  const [cabecera] = await db
    .select({ pedido, clienteNombre: cliente.nombre })
    .from(pedido)
    .innerJoin(cliente, eq(pedido.clienteId, cliente.id))
    .where(eq(pedido.id, id));
  if (!cabecera) return null;

  const lineas = await db
    .select({
      linea: pedidoLinea,
      productoCodigo: producto.codigo,
      productoDescripcion: producto.descripcion,
      productoEsAccesorio: producto.esAccesorio,
      productoUnidadesPorCaja: producto.unidadesPorCaja,
      productoFamilia: producto.familia,
      productoTipo: producto.tipo,
      productoM2PorUnidad: producto.m2PorUnidad,
      productoColorNombre: color.nombre,
    })
    .from(pedidoLinea)
    .leftJoin(producto, eq(pedidoLinea.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(eq(pedidoLinea.pedidoId, id));


  return {
    ...cabecera.pedido,
    clienteNombre: cabecera.clienteNombre,
    lineas: lineas.map((l) => ({
      ...l.linea,
      productoCodigo: l.productoCodigo,
      productoDescripcion: l.productoDescripcion,
      productoEsAccesorio: l.productoEsAccesorio,
      productoUnidadesPorCaja: l.productoUnidadesPorCaja,
      productoFamilia: l.productoFamilia,
      productoTipo: l.productoTipo,
      productoM2PorUnidad: l.productoM2PorUnidad != null && Number(l.productoM2PorUnidad) > 0 ? Number(l.productoM2PorUnidad) : null,
      productoColorNombre: l.productoColorNombre,
    })),
  };
}

export type NuevaLineaInput = {
  productoId: number | null;
  colorTexto: string | null;
  unidadesPedidas: number;
  /** Precio sin IVA por pieza (baldosa o unidad), si se cargó (22/12/2026). */
  precioUnitario?: string | null;
};

export type NuevoPedidoInput = {
  clienteId: number;
  fechaPedido: string;
  fechaEntregaPactada: string | null;
  numeroOrden: string | null;
  contacto: string | null;
  domicilioEntrega: string | null;
  modoEntrega: string | null;
  requiereColocacion: boolean;
  /** En cajas o palletizado: obligatorio al cargar el pedido (08/12/2026). */
  formaEntrega?: "CAJA" | "PALLET" | null;
  metodoPago: string | null;
  total: string | null;
  senia: string | null;
  numeroComprobante: string | null;
  observaciones: string | null;
  usuarioId: number;
  lineas: NuevaLineaInput[];
  /** Prioridad elegida en la misma carga (0 = automática), con su motivo. */
  prioridad?: number;
  motivoPrioridad?: string | null;
  /** Clave del formulario: un doble envío devuelve el pedido ya creado. */
  token?: string | null;
};

/**
 * Palletizado sólo desde cierta cantidad de baldosas (parámetro
 * «pallet_minimo_baldosas», 200 al arrancar): con pocas baldosas va en cajas.
 * Los accesorios no cuentan (no se embalan en cajas de todos modos).
 */
export async function validarFormaEntrega(forma: "CAJA" | "PALLET", lineas: { productoId: number | null; unidadesPedidas: number }[]): Promise<string | null> {
  if (forma !== "PALLET") return null;
  const ids = lineas.map((l) => l.productoId).filter((x): x is number => x != null);
  const prods = ids.length ? await db.select({ id: producto.id, esAccesorio: producto.esAccesorio }).from(producto).where(inArray(producto.id, ids)) : [];
  const baldosas = lineas.reduce((t, l) => t + (prods.find((p) => p.id === l.productoId)?.esAccesorio === false ? l.unidadesPedidas : 0), 0);
  const [par] = await db.select({ valor: parametro.valor }).from(parametro).where(eq(parametro.clave, "pallet_minimo_baldosas"));
  const minimo = Number(par?.valor ?? 200);
  if (baldosas < minimo) return `Para entregar palletizado hacen falta al menos ${minimo} baldosas (este pedido tiene ${baldosas}): va en cajas.`;
  return null;
}

/** Sin fecha comprometida, la entrega se fija una semana después del pedido. */
export function entregaPorDefecto(fechaPedido: string): string {
  const d = new Date(`${fechaPedido}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}

/**
 * Crea el pedido y, por cada línea con SKU resuelto, su reserva de stock —
 * en la misma transacción. Es la pieza que faltaba para que el bug que
 * detectó el cliente en el mockup no pueda volver a pasar: a partir de acá,
 * cargar un pedido reserva stock de verdad (docs/02-modelo-datos.md §3
 * `reserva`), no sólo lo descuenta al armar.
 */
export async function crearPedido(input: NuevoPedidoInput): Promise<{ id: number } | { error: string }> {
  // Cada renglón es un producto concreto: nunca un texto libre del tipo
  // "Negro, blanco y rojo" (Definiciones pendientes, respuesta 6). Las líneas
  // históricas sin producto vienen sólo del importador del Excel viejo.
  if (input.lineas.length === 0) return { error: "El pedido no tiene ítems." };
  if (input.lineas.some((l) => l.productoId == null)) {
    return { error: "Cada ítem tiene que ser un producto del catálogo, con su color y su cantidad." };
  }
  if (input.lineas.some((l) => !Number.isInteger(l.unidadesPedidas) || l.unidadesPedidas <= 0)) {
    return { error: "Cada ítem tiene que tener una cantidad mayor que cero." };
  }
  // El formulario la exige; los importadores y procesos internos cargan «en cajas».
  const formaEntrega = input.formaEntrega ?? "CAJA";
  const errForma = await validarFormaEntrega(formaEntrega, input.lineas);
  if (errForma) return { error: errForma };
  const prioridad = input.prioridad ?? 0;
  if (!NIVELES_PRIORIDAD.some((n) => n.valor === prioridad)) return { error: "Nivel de prioridad inválido." };
  if (prioridad !== 0 && !input.motivoPrioridad?.trim()) return { error: "Indicá el motivo de la prioridad (queda registrado)." };
  if (input.token) {
    const [ya] = await db.select({ id: pedido.id }).from(pedido).where(eq(pedido.token, input.token));
    if (ya) return { id: ya.id };
  }
  const depositoId = await getDepositoNexaId();
  // Bug de la demo ("al crear un pedido aparece una pantalla inesperada"): el
  // N° de orden es único y un duplicado rompía con un error de la base.
  if (input.numeroOrden) {
    const [ya] = await db.select({ id: pedido.id }).from(pedido).where(eq(pedido.numeroOrden, input.numeroOrden));
    if (ya) return { error: `Ya existe el pedido #${ya.id} con el N° de orden ${input.numeroOrden}. Revisá si no se cargó dos veces.` };
  }

  return db.transaction(async (tx) => {
    // N° de orden correlativo: la secuencia es segura ante altas simultáneas.
    let numeroOrden = input.numeroOrden;
    if (!numeroOrden) {
      const [{ n }] = await tx.execute<{ n: string }>(sql`select nextval('pedido_numero_seq') as n`).then((r) =>
        "rows" in r ? (r.rows as { n: string }[]) : (r as unknown as { n: string }[]),
      );
      numeroOrden = String(n);
    }
    const [nuevo] = await tx
      .insert(pedido)
      .values({
        clienteId: input.clienteId,
        fechaPedido: input.fechaPedido,
        fechaEntregaPactada: input.fechaEntregaPactada ?? entregaPorDefecto(input.fechaPedido),
        numeroOrden: numeroOrden || null,
        prioridad,
        token: input.token || null,
        estado: "PEDIDO",
        contacto: input.contacto,
        domicilioEntrega: input.domicilioEntrega,
        modoEntrega: input.modoEntrega,
        requiereColocacion: input.requiereColocacion,
        formaEntrega,
        metodoPago: input.metodoPago,
        total: input.total,
        senia: input.senia,
        numeroComprobante: input.numeroComprobante,
        observaciones: input.observaciones,
        usuarioId: input.usuarioId,
      })
      .returning();

    for (const l of input.lineas) {
      const [linea] = await tx
        .insert(pedidoLinea)
        .values({
          pedidoId: nuevo.id,
          productoId: l.productoId,
          colorTexto: l.colorTexto,
          unidadesPedidas: l.unidadesPedidas,
          precioUnitario: l.precioUnitario ?? null,
        })
        .returning();

      if (l.productoId != null) {
        await tx.insert(reserva).values({
          depositoId,
          productoId: l.productoId,
          pedidoLineaId: linea.id,
          cantidad: String(l.unidadesPedidas),
        });
      }
    }

    if (prioridad !== 0) {
      await registrarCambios(tx, input.usuarioId, [
        { entidad: "pedido", entidadId: nuevo.id, campo: "prioridad", anterior: etiquetaPrioridad(0), nuevo: etiquetaPrioridad(prioridad), motivo: input.motivoPrioridad },
      ]);
    }
    return { id: nuevo.id };
  });
}

export type CambioLineaPedido =
  | { lineaId: number; unidades: number } // 0 = quitar el renglón
  | { productoId: number; unidades: number }; // renglón nuevo

/**
 * Cambiar lo que pidió el cliente (reunión 10/11/2026): agregar un color,
 * cambiar cantidades o quitar un renglón, mientras el pedido no tenga nada
 * entregado (hasta «listo para despachar»). Lo ya entregado va como un pedido
 * nuevo. La cantidad no puede bajar de lo ya armado. Las reservas y lo
 * planificado en tandas se ajustan solos, y le llega el aviso a Administración
 * (para revisarlo antes del despacho) y al Encargado (por si cambia la
 * planificación).
 */
export async function editarLineasPedido(actor: Actor, pedidoId: number, cambios: CambioLineaPedido[], motivo?: string | null): Promise<Resultado> {
  if (!puedeCrearPedido(actor.rol)) return { error: "No tenés permiso para modificar pedidos." };
  if (cambios.length === 0) return { error: "No hay cambios." };
  if (cambios.some((c) => !Number.isInteger(c.unidades) || c.unidades < 0)) return { error: "Las cantidades van en unidades enteras." };
  const { crearAviso } = await import("@/lib/data/avisos");
  const { recalcularEstadoPedido } = await import("@/lib/data/despachos");
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(pedido).where(eq(pedido.id, pedidoId)).for("update");
    if (!p) return { error: "Pedido no encontrado." };
    if (p.estado === "CANCELADO" || p.estado === "ENTREGADO") return { error: "El pedido está cerrado." };
    const lineas = await tx.select().from(pedidoLinea).where(eq(pedidoLinea.pedidoId, pedidoId));
    if (p.estado === "PARCIALMENTE_DESPACHADO" || lineas.some((l) => l.unidadesDespachadas > 0)) {
      return { error: "El pedido ya tiene entregas: lo que agregue el cliente va como un pedido nuevo." };
    }
    const [dep] = await tx.select({ id: deposito.id }).from(deposito).where(eq(deposito.nombre, "NEXA"));
    const detalle: string[] = [];
    for (const c of cambios) {
      if ("lineaId" in c) {
        const l = lineas.find((x) => x.id === c.lineaId);
        if (!l) return { error: "Uno de los renglones no es de este pedido." };
        if (c.unidades === l.unidadesPedidas) continue;
        const nombre = await nombreProducto(tx, l.productoId);
        if (c.unidades < l.unidadesArmadas) return { error: `${nombre}: ya hay ${l.unidadesArmadas} armadas; la cantidad no puede quedar por debajo.` };
        if (c.unidades === 0) {
          const usado = await tx.select({ id: piqueo.id }).from(piqueo).where(eq(piqueo.pedidoLineaId, l.id)).limit(1);
          if (usado.length) return { error: `${nombre}: ya tiene lecturas de despacho; no se puede quitar.` };
          if (lineas.filter((x) => x.unidadesPedidas > 0).length <= 1 && !cambios.some((o) => "productoId" in o && o.unidades > 0)) {
            return { error: "El pedido quedaría sin productos: cancelalo en lugar de quitarle todo." };
          }
        }
        await tx.update(pedidoLinea).set({ unidadesPedidas: c.unidades }).where(eq(pedidoLinea.id, l.id));
        // Reserva: lo que queda pedido.
        const [r] = await tx.select().from(reserva).where(and(eq(reserva.pedidoLineaId, l.id), eq(reserva.estado, "ABIERTA")));
        if (r) await tx.update(reserva).set(c.unidades > 0 ? { cantidad: String(c.unidades) } : { cantidad: "0", estado: "LIBERADA", cerradoEn: new Date() }).where(eq(reserva.id, r.id));
        else if (c.unidades > 0 && l.productoId != null) await tx.insert(reserva).values({ depositoId: dep.id, productoId: l.productoId, pedidoLineaId: l.id, cantidad: String(c.unidades) });
        // Lo planificado en tandas no puede pasar de lo pedido.
        await recortarTandas(tx, l.id, c.unidades);
        if (c.unidades === 0) {
          await tx.delete(tandaPedido).where(eq(tandaPedido.pedidoLineaId, l.id));
          await tx.delete(reserva).where(eq(reserva.pedidoLineaId, l.id));
          await tx.delete(pedidoLinea).where(eq(pedidoLinea.id, l.id));
          detalle.push(`${nombre}: quitado (eran ${l.unidadesPedidas})`);
        } else detalle.push(`${nombre}: ${l.unidadesPedidas} → ${c.unidades}`);
      } else {
        if (c.unidades <= 0) continue;
        const [prod] = await tx.select({ id: producto.id, codigo: producto.codigo, activo: producto.activo }).from(producto).where(eq(producto.id, c.productoId));
        if (!prod?.activo) return { error: "Producto no encontrado." };
        if (lineas.some((l) => l.productoId === prod.id)) return { error: `${prod.codigo} ya está en el pedido: cambiá su cantidad.` };
        const [nueva] = await tx.insert(pedidoLinea).values({ pedidoId, productoId: prod.id, unidadesPedidas: c.unidades }).returning({ id: pedidoLinea.id });
        await tx.insert(reserva).values({ depositoId: dep.id, productoId: prod.id, pedidoLineaId: nueva.id, cantidad: String(c.unidades) });
        detalle.push(`${prod.codigo}: agregado (${c.unidades})`);
      }
    }
    if (detalle.length === 0) return { error: "No hay cambios." };
    await registrarCambios(tx, actor.id, [{ entidad: "pedido", entidadId: pedidoId, campo: "productos", anterior: null, nuevo: detalle.join(" · "), motivo: motivo?.trim() || null }]);
    const mensaje = `Pedido #${pedidoId}${p.numeroOrden ? ` (N° ${p.numeroOrden})` : ""} modificado: ${detalle.join(" · ")}.`;
    await crearAviso(tx, { tipo: "PEDIDO_MODIFICADO", destinoRol: "ADMINISTRACION", mensaje: `${mensaje} Revisalo antes del despacho.`, pedidoId, creadoPorId: actor.id });
    await crearAviso(tx, { tipo: "PEDIDO_MODIFICADO", destinoRol: "ENCARGADO", mensaje: `${mensaje} Revisá si cambia la planificación.`, pedidoId, creadoPorId: actor.id });
    await recalcularEstadoPedido(tx, pedidoId);
    return {};
  });
}

/**
 * Precios de venta de los renglones (22/12/2026). Llegan como los carga
 * Ventas (pisos por m², accesorios por unidad, sin IVA) y se guardan por pieza.
 * Vacío borra el precio. Se puede en cualquier estado: el precio no mueve stock.
 * El permiso de ver precios lo chequea la acción.
 */
export async function guardarPreciosPedido(actor: Actor, pedidoId: number, precios: { lineaId: number; valor: number | null }[]): Promise<Resultado> {
  if (!puedeCrearPedido(actor.rol)) return { error: "No tenés permiso para modificar pedidos." };
  if (precios.some((p) => p.valor != null && !(Number.isFinite(p.valor) && p.valor >= 0))) return { error: "El precio tiene que ser un número positivo." };
  const { precioPorPieza } = await import("@/lib/precio-linea");
  return db.transaction(async (tx) => {
    const lineas = await tx
      .select({ id: pedidoLinea.id, precio: pedidoLinea.precioUnitario, codigo: producto.codigo, esAccesorio: producto.esAccesorio, m2: producto.m2PorUnidad })
      .from(pedidoLinea)
      .leftJoin(producto, eq(pedidoLinea.productoId, producto.id))
      .where(eq(pedidoLinea.pedidoId, pedidoId));
    const cambios: { entidad: string; entidadId: number; campo: string; anterior: string | null; nuevo: string | null }[] = [];
    for (const p of precios) {
      const l = lineas.find((x) => x.id === p.lineaId);
      if (!l) return { error: "Algún renglón no es de este pedido." };
      const nuevo = p.valor == null ? null : precioPorPieza(p.valor, { esAccesorio: l.esAccesorio, m2PorUnidad: l.m2 != null ? Number(l.m2) : null }).toFixed(2);
      if ((l.precio == null ? null : Number(l.precio).toFixed(2)) === nuevo) continue;
      await tx.update(pedidoLinea).set({ precioUnitario: nuevo }).where(eq(pedidoLinea.id, l.id));
      cambios.push({ entidad: "pedido", entidadId: pedidoId, campo: `precio ${l.codigo ?? `renglón ${l.id}`} (por pieza)`, anterior: l.precio, nuevo });
    }
    if (cambios.length === 0) return { error: "No hay cambios." };
    await registrarCambios(tx, actor.id, cambios);
    return {};
  });
}

type TxPedidos = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function nombreProducto(tx: TxPedidos, productoId: number | null): Promise<string> {
  if (productoId == null) return "Renglón sin producto";
  const [p] = await tx.select({ codigo: producto.codigo }).from(producto).where(eq(producto.id, productoId));
  return p?.codigo ?? "Producto";
}

/** Si un renglón baja, lo planificado en tandas para él baja hasta lo pedido
 *  (empezando por las tandas más nuevas). */
async function recortarTandas(tx: TxPedidos, lineaId: number, unidades: number) {
  const filas = await tx.select().from(tandaPedido).where(eq(tandaPedido.pedidoLineaId, lineaId)).orderBy(desc(tandaPedido.id));
  let sobra = filas.reduce((t, f) => t + f.cantidad, 0) - unidades;
  for (const f of filas) {
    if (sobra <= 0) break;
    const baja = Math.min(sobra, f.cantidad);
    sobra -= baja;
    if (baja === f.cantidad) await tx.delete(tandaPedido).where(eq(tandaPedido.id, f.id));
    else await tx.update(tandaPedido).set({ cantidad: f.cantidad - baja }).where(eq(tandaPedido.id, f.id));
    await tx.update(tanda).set({ cantidadPedidos: sql`${tanda.cantidadPedidos} - ${baja}` }).where(eq(tanda.id, f.tandaId));
  }
}

/**
 * Cancela el pedido: libera las reservas abiertas y anula el despacho que esté
 * en curso. Lo que ya se entregó en despachos anteriores no se toca (salió de
 * verdad y tiene su remito).
 */
export async function cancelarPedido(actor: Actor, pedidoId: number): Promise<Resultado> {
  if (!puedeCrearPedido(actor.rol)) return { error: "No tenés permiso para cancelar pedidos." };
  return db.transaction(async (tx) => {
    const [actual] = await tx.select().from(pedido).where(eq(pedido.id, pedidoId));
    if (!actual) return { error: "Pedido no encontrado." };
    if (actual.estado === "ENTREGADO" || actual.estado === "CANCELADO") {
      return { error: `Un pedido ${ESTADO_LABEL[actual.estado].toLowerCase()} no se puede cancelar.` };
    }
    const anulado = await anularDespachoActivoEnTx(tx, actor, pedidoId);
    if (anulado.error) return anulado;
    // Se vuelve a leer con bloqueo: un control final pudo cerrar el pedido mientras tanto.
    const [vigente] = await tx.select({ estado: pedido.estado }).from(pedido).where(eq(pedido.id, pedidoId)).for("update");
    if (vigente.estado === "ENTREGADO" || vigente.estado === "CANCELADO") {
      return { error: `Un pedido ${ESTADO_LABEL[vigente.estado].toLowerCase()} no se puede cancelar.` };
    }
    const lineas = await tx.select({ id: pedidoLinea.id }).from(pedidoLinea).where(eq(pedidoLinea.pedidoId, pedidoId));
    const lineaIds = lineas.map((l) => l.id);
    if (lineaIds.length > 0) {
      await tx
        .update(reserva)
        .set({ estado: "LIBERADA", cerradoEn: new Date() })
        .where(and(inArray(reserva.pedidoLineaId, lineaIds), eq(reserva.estado, "ABIERTA")));
    }
    await tx.update(pedido).set({ estado: "CANCELADO" }).where(eq(pedido.id, pedidoId));
    return {};
  });
}

/**
 * Asigna el producto a un renglón histórico importado sin producto (el Excel
 * viejo traía colores como texto: "Gris oscuro y amarillo"). Sin esto, ese
 * renglón no se puede armar ni despachar. Reserva lo que queda pendiente.
 */
/**
 * Qué se puede vincular a un renglón histórico según su texto del Excel:
 * - texto con varios colores ("gris oscuro y violeta") para una sola cantidad:
 *   nada — falta la cantidad por color, es un dato a resolver con el cliente;
 * - texto con un color reconocible: sólo productos de ese color;
 * - texto que no identifica un color único ("gris"): nada;
 * - sin texto: cualquier producto, dejando registrado cómo se confirmó.
 */
export function compatibilidadRenglon(colorTexto: string | null, coloresConocidos: string[]):
  | { tipo: "multicolor" | "irreconocible"; texto: string }
  | { tipo: "color"; colorNombre: string }
  | { tipo: "sin-dato" } {
  const texto = colorTexto?.trim();
  if (!texto) return { tipo: "sin-dato" };
  if (pareceMulticolor(texto, coloresConocidos) || /\sy\s/i.test(texto)) return { tipo: "multicolor", texto };
  const c = resolverColorLibre(texto);
  return c ? { tipo: "color", colorNombre: c.nombre } : { tipo: "irreconocible", texto };
}

export async function asignarProductoALinea(
  actor: Actor,
  lineaId: number,
  productoId: number,
  confirmacion?: string | null,
): Promise<Resultado> {
  if (!puedeCrearPedido(actor.rol)) return { error: "No tenés permiso para modificar pedidos." };
  const depositoId = await getDepositoNexaId();
  return db.transaction(async (tx) => {
    const [l] = await tx
      .select({ linea: pedidoLinea, estado: pedido.estado })
      .from(pedidoLinea)
      .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
      .where(eq(pedidoLinea.id, lineaId));
    if (!l) return { error: "Renglón no encontrado." };
    if (l.linea.productoId != null) return { error: "El renglón ya tiene producto." };
    if (l.estado === "ENTREGADO" || l.estado === "CANCELADO") return { error: "El pedido está cerrado." };
    const [p] = await tx
      .select({ id: producto.id, codigo: producto.codigo, colorNombre: color.nombre })
      .from(producto)
      .innerJoin(color, eq(producto.colorId, color.id))
      .where(eq(producto.id, productoId));
    if (!p) return { error: "Producto no encontrado." };
    const conocidos = (await tx.select({ nombre: color.nombre }).from(color)).map((c) => c.nombre);
    const comp = compatibilidadRenglon(l.linea.colorTexto, conocidos);
    if (comp.tipo === "multicolor") {
      return { error: `El renglón dice “${comp.texto}”: varios colores para una sola cantidad. Falta la cantidad por color; no se puede vincular a un producto.` };
    }
    if (comp.tipo === "irreconocible") {
      return { error: `El texto “${comp.texto}” no identifica un único color del catálogo: no se puede vincular sin confirmar el color.` };
    }
    if (comp.tipo === "color" && claveColor(comp.colorNombre) !== claveColor(p.colorNombre)) {
      return { error: `El renglón es color ${comp.colorNombre} y el producto elegido (${p.codigo}) es ${p.colorNombre}.` };
    }
    const fuente = confirmacion?.trim();
    if (comp.tipo === "sin-dato" && !fuente) {
      return { error: "El renglón no tiene color ni producto en el Excel: indicá cómo se confirmó el producto (queda registrado)." };
    }
    await tx.update(pedidoLinea).set({ productoId }).where(eq(pedidoLinea.id, lineaId));
    const pendiente = l.linea.unidadesPedidas - l.linea.unidadesDespachadas;
    if (pendiente > 0) {
      await tx.insert(reserva).values({ depositoId, productoId, pedidoLineaId: lineaId, cantidad: String(pendiente) });
    }
    await registrarCambios(tx, actor.id, [
      {
        entidad: "pedido",
        entidadId: l.linea.pedidoId,
        campo: "producto del renglón",
        anterior: l.linea.colorTexto ?? l.linea.descripcion ?? "sin producto",
        nuevo: p.codigo,
        motivo: fuente || null,
      },
    ]);
    return {};
  });
}

export type EdicionPedidoInput = {
  fechaEntregaPactada: string | null;
  /** undefined = no se cambia (no se puede dejar un pedido sin N° de orden). */
  numeroOrden?: string;
  contacto: string | null;
  domicilioEntrega: string | null;
  modoEntrega: string | null;
  requiereColocacion: boolean;
  /** undefined = no se cambia. */
  formaEntrega?: "CAJA" | "PALLET";
  // Precios: undefined = "no toques esta columna" (quien no ve precios no
  // puede fijarlos), distinto de null = "bórrala".
  metodoPago?: string | null;
  total?: string | null;
  senia?: string | null;
  numeroComprobante?: string | null;
  observaciones: string | null;
};

/** Edita los datos comerciales y de entrega — no las líneas (agregar/quitar
 *  ítems requeriría reconciliar reservas, se deja para una vuelta futura). */
export async function editarPedido(pedidoId: number, input: EdicionPedidoInput): Promise<{ error?: string }> {
  const actual = await db.query.pedido.findFirst({ where: eq(pedido.id, pedidoId) });
  if (!actual) return { error: "Pedido no encontrado." };
  if (actual.estado === "CANCELADO") return { error: "Un pedido cancelado no se puede editar." };
  if (input.numeroOrden && input.numeroOrden !== actual.numeroOrden) {
    const [ya] = await db.select({ id: pedido.id }).from(pedido).where(eq(pedido.numeroOrden, input.numeroOrden));
    if (ya) return { error: `Ya existe el pedido #${ya.id} con el N° de orden ${input.numeroOrden}.` };
  }

  if (input.formaEntrega && input.formaEntrega !== actual.formaEntrega) {
    const lineas = await db.select({ id: pedidoLinea.id, productoId: pedidoLinea.productoId, unidadesPedidas: pedidoLinea.unidadesPedidas }).from(pedidoLinea).where(eq(pedidoLinea.pedidoId, pedidoId));
    const err = await validarFormaEntrega(input.formaEntrega, lineas);
    if (err) return { error: err };
    if (input.formaEntrega === "CAJA" && lineas.length) {
      const [p] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(caja).where(and(eq(caja.esPallet, true), inArray(caja.pedidoLineaId, lineas.map((l) => l.id))));
      if (p.n > 0) return { error: "Este pedido ya tiene piezas producidas en pallet: no se puede pasar a cajas." };
    }
  }

  await db.update(pedido).set(input).where(eq(pedido.id, pedidoId));
  return {};
}

export type FilaComprometido = {
  productoId: number;
  codigo: string;
  descripcion: string;
  comprometido: number;
  stock: number;
  faltaProducir: number;
};

/**
 * "Material comprometido a entregar" — panel del listado de pedidos. Por
 * producto, cuánto suman los pedidos ABIERTOS (ni entregados ni cancelados),
 * contra el stock actual. Es la versión agregada de lo mismo que ya se
 * calcula por pedido en `disponiblePorProducto` (src/lib/data/stock.ts).
 */
export async function materialComprometido(): Promise<FilaComprometido[]> {
  const depositoId = await getDepositoNexaId();

  const comprometidoPorProducto = await db
    .select({
      productoId: pedidoLinea.productoId,
      // Lo pendiente de entregar: con despachos parciales, lo ya entregado no compromete stock.
      comprometido: sql<string>`sum(${pedidoLinea.unidadesPedidas} - ${pedidoLinea.unidadesDespachadas})`,
    })
    .from(pedidoLinea)
    .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
    .where(
      and(
        ne(pedido.estado, "ENTREGADO"),
        ne(pedido.estado, "CANCELADO"),
        eq(pedido.archivado, false),
        sql`${pedidoLinea.productoId} is not null`,
      ),
    )
    .groupBy(pedidoLinea.productoId);

  if (comprometidoPorProducto.length === 0) return [];
  const productoIds = comprometidoPorProducto.map((c) => c.productoId!);

  const saldos = await db
    .select({ productoId: saldo.productoId, cantidad: saldo.cantidad })
    .from(saldo)
    .where(and(eq(saldo.depositoId, depositoId), inArray(saldo.productoId, productoIds)));
  const saldoPorProducto = new Map(saldos.map((s) => [s.productoId, Number(s.cantidad)]));

  const productos = await db
    .select({ id: producto.id, codigo: producto.codigo, descripcion: producto.descripcion })
    .from(producto)
    .where(inArray(producto.id, productoIds));
  const productoPorId = new Map(productos.map((p) => [p.id, p]));

  return comprometidoPorProducto
    .map((c) => {
      const p = productoPorId.get(c.productoId!);
      const comprometido = Number(c.comprometido);
      const stock = saldoPorProducto.get(c.productoId!) ?? 0;
      return {
        productoId: c.productoId!,
        codigo: p?.codigo ?? "—",
        descripcion: p?.descripcion ?? "—",
        comprometido,
        stock,
        faltaProducir: Math.max(0, comprometido - stock),
      };
    })
    .sort((a, b) => b.faltaProducir - a.faltaProducir || b.comprometido - a.comprometido);
}

export const ESTADO_LABEL: Record<(typeof pedido.$inferSelect)["estado"], string> = {
  PEDIDO: "Pedido",
  EN_ARMADO: "En armado",
  LISTO_PARA_DESPACHAR: "Listo para despachar",
  PARCIALMENTE_DESPACHADO: "Parcialmente despachado",
  ENTREGADO: "Entregado",
  CANCELADO: "Cancelado",
};


/**
 * Prioridad de inyección. Definiciones pendientes: "en producción la
 * prioridad de inyección estaría dada automáticamente por las fechas de los
 * pedidos, con opción a ser cambiada por el encargado o supervisor en base a
 * planificación. En ocasiones surgen urgencias...".
 *
 * Automática = orden por fecha de ingreso del pedido (minuta 15/10). El ajuste manual reutiliza `pedido.prioridad` (ya existía):
 * 0 = automática; valores negativos adelantan, positivos postergan. Cada
 * cambio queda auditado con valor anterior, nuevo, motivo, quién y cuándo.
 */
export const NIVELES_PRIORIDAD = [
  { valor: -2, etiqueta: "Urgente" },
  { valor: -1, etiqueta: "Adelantado" },
  { valor: 0, etiqueta: "Automática (por fecha de ingreso)" },
  { valor: 1, etiqueta: "Postergado" },
] as const;

/** Los motivos que nombró el cliente para cambiar la planificación. */
export const MOTIVOS_PRIORIDAD = [
  "Urgencia",
  "Planificación productiva",
  "Agrupar colores",
  "Reducir cambios de matriz o material",
  "Otro",
] as const;

export const PRIORIDAD_AUTOMATICA = 0;

export function etiquetaPrioridad(valor: number): string {
  return NIVELES_PRIORIDAD.find((n) => n.valor === valor)?.etiqueta ?? `Manual (${valor})`;
}

/**
 * Orden de la cola: ajuste manual primero (urgente, adelantado; postergado al
 * final) y después la FECHA DE INGRESO del pedido. Minuta 15/10/2026: "fecha
 * de ingreso del pedido (orden por defecto); urgencia marcada por ventas: un
 * pedido urgente sube aunque sea más nuevo". Reemplaza el orden anterior por
 * fecha de entrega; las entregas comprometidas se controlan con alertas
 * (src/lib/data/planificacion.ts).
 */
export const ordenPrioridad = [pedido.prioridad, pedido.fechaPedido, pedido.id];

export async function cambiarPrioridad(
  actor: Actor,
  pedidoId: number,
  nueva: number,
  motivo: string | null,
  detalle?: string | null,
): Promise<Resultado> {
  if (!puedeCambiarPrioridad(actor.rol)) return { error: "Sólo Encargado o Supervisor pueden cambiar la prioridad." };
  if (!NIVELES_PRIORIDAD.some((n) => n.valor === nueva)) return { error: "Nivel de prioridad inválido." };
  const motivoTxt = [motivo?.trim(), detalle?.trim()].filter(Boolean).join(" — ");
  if (!motivoTxt) return { error: "Indicá el motivo del cambio: queda registrado." };

  return db.transaction(async (tx) => {
    const [actual] = await tx.select({ prioridad: pedido.prioridad, estado: pedido.estado }).from(pedido).where(eq(pedido.id, pedidoId));
    if (!actual) return { error: "Pedido no encontrado." };
    if (actual.estado === "ENTREGADO" || actual.estado === "CANCELADO") {
      return { error: "Un pedido cerrado no tiene prioridad de inyección." };
    }
    if (actual.prioridad === nueva) return { error: "El pedido ya tiene esa prioridad." };
    await tx.update(pedido).set({ prioridad: nueva }).where(eq(pedido.id, pedidoId));
    await registrarCambios(tx, actor.id, [
      {
        entidad: "pedido",
        entidadId: pedidoId,
        campo: "prioridad",
        anterior: etiquetaPrioridad(actual.prioridad),
        nuevo: etiquetaPrioridad(nueva),
        motivo: motivoTxt,
      },
    ]);
    return {};
  });
}

/**
 * Archivado reversible (minuta 15/10: "datos viejos de prueba, pedidos sin
 * producto, ensucian las vistas"). Sólo Supervisión o Gerencia, con motivo.
 * No borra nada. Para no dejar stock reservado por un pedido invisible, se
 * archivan pedidos cerrados (entregados o cancelados) o sin productos
 * reservados; un pedido abierto con reservas se cancela primero.
 */
export async function archivarPedido(actor: Actor, pedidoId: number, motivo: string | null, desarchivar = false): Promise<Resultado> {
  if (!ROLES_ESTRUCTURA.includes(actor.rol)) return { error: "Archivar pedidos lo hacen Supervisión o Gerencia." };
  if (!desarchivar && !motivo?.trim()) return { error: "Indicá el motivo (por ejemplo «dato de prueba» o «histórico sin producto»)." };
  return db.transaction(async (tx) => {
    const [p] = await tx.select().from(pedido).where(eq(pedido.id, pedidoId)).for("update");
    if (!p) return { error: "Pedido no encontrado." };
    if (p.archivado === !desarchivar) return {};
    if (!desarchivar && p.estado !== "ENTREGADO" && p.estado !== "CANCELADO") {
      const [r] = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(reserva)
        .innerJoin(pedidoLinea, eq(reserva.pedidoLineaId, pedidoLinea.id))
        .where(and(eq(pedidoLinea.pedidoId, pedidoId), eq(reserva.estado, "ABIERTA")));
      if (r.n > 0) return { error: "El pedido está abierto y tiene stock reservado: cancelalo antes de archivarlo." };
    }
    await tx
      .update(pedido)
      .set(desarchivar ? { archivado: false, archivadoMotivo: null, archivadoEn: null, archivadoPorId: null } : { archivado: true, archivadoMotivo: motivo!.trim(), archivadoEn: new Date(), archivadoPorId: actor.id })
      .where(eq(pedido.id, pedidoId));
    await registrarCambios(tx, actor.id, [
      { entidad: "pedido", entidadId: pedidoId, campo: "archivado", anterior: desarchivar ? "sí" : "no", nuevo: desarchivar ? "no" : "sí", motivo },
    ]);
    return {};
  });
}

/**
 * Pallets producidos para un pedido palletizado (08/12/2026): cantidad,
 * partida y si ya salió. Sin etiqueta, pero con la misma trazabilidad que una
 * caja (partida → pallet → despacho → cliente).
 */
export async function palletsDelPedido(pedidoId: number) {
  const { partidaNexaSql } = await import("@/lib/data/partida-sql");
  const { partida } = await import("@/lib/db/schema");
  return db
    .select({ id: caja.id, codigo: caja.codigoBarra, cantidad: caja.cantidad, estado: caja.estado, fecha: caja.fecha, partida: partidaNexaSql, productoCodigo: producto.codigo })
    .from(caja)
    .innerJoin(pedidoLinea, eq(caja.pedidoLineaId, pedidoLinea.id))
    .innerJoin(producto, eq(caja.productoId, producto.id))
    .innerJoin(partida, eq(caja.partidaId, partida.id))
    .where(and(eq(caja.esPallet, true), eq(pedidoLinea.pedidoId, pedidoId)))
    .orderBy(caja.fecha, caja.id);
}

/**
 * Indicadores de producción (reunión 10/12/2026: «dashboard de producción;
 * idealmente costos de materia prima, mano de obra, precios de pedidos»).
 *
 * Primera versión con lo que el sistema ya registra, sin inventar datos:
 *  - producción: producciones terminadas en el período (piezas, descarte,
 *    m², horas de máquina, rebarba/scrap) por producto e inyectora;
 *  - materia prima: consumo real del ledger (movimientos CONSUMO de cada
 *    producción) y su costo estimado con el último precio por kg de Compras;
 *  - mano de obra: turnos cerrados (horas y piezas por operario). El costo
 *    no se calcula: el sistema no tiene el costo de la hora (pregunta abierta);
 *  - ventas: pedidos ingresados y lo despachado; el monto sale del «total»
 *    del pedido cuando se cargó (los renglones no tienen precio).
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { cicloProduccion, color, compraMp, despacho, despachoLinea, materiaPrima, movimiento, pedido, pedidoLinea, producto, turnoProduccion, usuario } from "@/lib/db/schema";

const ZONA = "America/Argentina/Buenos_Aires";
const diaDe = (col: unknown) => sql`(${col} at time zone ${ZONA})::date`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
// El ritmo por hora sólo con al menos una hora registrada (un turno de minutos da números sin sentido).
const horas = (a: Date, b: Date) => Math.max(0, (b.getTime() - a.getTime()) / 3_600_000);

export type Periodo = { desde: string; hasta: string };

type Acum = { piezas: number; descartadas: number; m2: number; kgTeoricos: number; horas: number; producciones: number };
const acum = (): Acum => ({ piezas: 0, descartadas: 0, m2: 0, kgTeoricos: 0, horas: 0, producciones: 0 });

export async function indicadoresProduccion({ desde, hasta }: Periodo) {
  const ciclos = await db
    .select({
      id: cicloProduccion.id,
      inyectora: cicloProduccion.inyectora,
      inicio: cicloProduccion.fechaInicio,
      fin: cicloProduccion.fechaFin,
      piezas: cicloProduccion.piezasProducidas,
      descartadas: cicloProduccion.piezasDescartadas,
      rebarba: cicloProduccion.rebarbaKg,
      scrap: cicloProduccion.scrapKg,
      descarteKg: cicloProduccion.descarteKg,
      productoId: producto.id,
      codigo: producto.codigo,
      descripcion: producto.descripcion,
      m2: producto.m2PorUnidad,
      kg: producto.kgPorUnidad,
      color: color.nombre,
    })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(and(isNotNull(cicloProduccion.fechaFin), eq(cicloProduccion.cancelada, false), sql`${diaDe(cicloProduccion.fechaFin)} between ${desde} and ${hasta}`));

  const total = acum();
  let rebarbaKg = 0;
  let scrapKg = 0;
  let descarteKg = 0;
  const porProducto = new Map<number | null, Acum & { codigo: string; nombre: string }>();
  const porInyectora = new Map<string, Acum>();
  for (const c of ciclos) {
    const piezas = c.piezas ?? 0;
    const desc = c.descartadas ?? 0;
    const m2 = c.m2 != null ? piezas * Number(c.m2) : 0;
    const kgT = c.kg != null ? piezas * Number(c.kg) : 0;
    const h = c.fin ? horas(c.inicio, c.fin) : 0;
    for (const a of [
      total,
      porProducto.get(c.productoId) ??
        porProducto.set(c.productoId, { ...acum(), codigo: c.codigo ?? "—", nombre: c.descripcion ?? "Sin producto" }).get(c.productoId)!,
      porInyectora.get(c.inyectora) ?? porInyectora.set(c.inyectora, acum()).get(c.inyectora)!,
    ]) {
      a.piezas += piezas;
      a.descartadas += desc;
      a.m2 += m2;
      a.kgTeoricos += kgT;
      a.horas += h;
      a.producciones += 1;
    }
    rebarbaKg += Number(c.rebarba ?? 0);
    scrapKg += Number(c.scrap ?? 0);
    descarteKg += Number(c.descarteKg ?? 0);
  }

  // Consumo real de materia prima (ledger) de esas producciones.
  const ids = ciclos.map((c) => c.id);
  const consumos = ids.length
    ? await db
        .select({
          materiaPrimaId: movimiento.materiaPrimaId,
          nombre: materiaPrima.nombre,
          tipo: materiaPrima.tipo,
          kg: sql<number>`sum(abs(${movimiento.cantidad}))`.mapWith(Number),
        })
        .from(movimiento)
        .innerJoin(materiaPrima, eq(movimiento.materiaPrimaId, materiaPrima.id))
        .where(and(eq(movimiento.origen, "CONSUMO"), inArray(movimiento.origenId, ids)))
        .groupBy(movimiento.materiaPrimaId, materiaPrima.nombre, materiaPrima.tipo)
    : [];
  const precios = await ultimoPrecioPorKg();
  const consumo = consumos
    .map((c) => {
      const p = precios.get(c.materiaPrimaId!);
      return {
        materiaPrimaId: c.materiaPrimaId!,
        nombre: c.nombre,
        esMaster: c.tipo === "MASTER",
        kg: r3(c.kg),
        precioKg: p?.precio ?? null,
        moneda: p?.moneda ?? null,
        precioDel: p?.fecha ?? null,
        costo: p ? r2(c.kg * p.precio) : null,
      };
    })
    .sort((a, b) => b.kg - a.kg);
  const kgConsumidos = r3(consumo.reduce((t, c) => t + c.kg, 0));
  const costoArs = r2(consumo.filter((c) => c.moneda === "ARS").reduce((t, c) => t + (c.costo ?? 0), 0));
  const costoUsd = r2(consumo.filter((c) => c.moneda === "USD").reduce((t, c) => t + (c.costo ?? 0), 0));
  const sinPrecio = consumo.filter((c) => c.precioKg == null);

  const fin = <T extends Acum>(a: T) => ({
    ...a,
    m2: r2(a.m2),
    kgTeoricos: r2(a.kgTeoricos),
    horas: r2(a.horas),
    descartePct: a.piezas > 0 ? r2((a.descartadas / a.piezas) * 100) : null,
    piezasHora: a.horas >= 1 ? Math.round(a.piezas / a.horas) : null,
  });

  return {
    total: fin(total),
    rebarbaKg: r3(rebarbaKg),
    scrapKg: r3(scrapKg),
    descarteKg: r3(descarteKg),
    porProducto: [...porProducto.values()].map(fin).sort((a, b) => b.piezas - a.piezas),
    porInyectora: [...porInyectora.entries()].map(([inyectora, a]) => ({ inyectora, ...fin(a) })).sort((a, b) => a.inyectora.localeCompare(b.inyectora, "es", { numeric: true })),
    consumo,
    kgConsumidos,
    costoArs,
    costoUsd,
    sinPrecio,
    costoPorPieza: total.piezas > 0 && sinPrecio.length === 0 && costoUsd === 0 ? r2(costoArs / total.piezas) : null,
    costoPorM2: total.m2 > 0 && sinPrecio.length === 0 && costoUsd === 0 ? r2(costoArs / total.m2) : null,
  };
}

/** Último precio por kg de cada material según Compras (precio por kg, o total ÷ kg). */
async function ultimoPrecioPorKg() {
  const filas = await db
    .select({ mp: compraMp.materiaPrimaId, precioKg: compraMp.precioKg, total: compraMp.montoTotal, kg: compraMp.cantidadKg, moneda: compraMp.moneda, fecha: compraMp.fechaPedido })
    .from(compraMp)
    .where(and(sql`(${compraMp.precioKg} is not null or ${compraMp.montoTotal} is not null)`, sql`${compraMp.estado} <> 'CANCELADA'`))
    .orderBy(desc(compraMp.fechaPedido), desc(compraMp.id));
  const m = new Map<number, { precio: number; moneda: string; fecha: string }>();
  for (const f of filas) {
    if (m.has(f.mp)) continue;
    const precio = f.precioKg != null ? Number(f.precioKg) : Number(f.kg) > 0 ? Number(f.total) / Number(f.kg) : null;
    if (precio != null && Number.isFinite(precio) && precio > 0) m.set(f.mp, { precio, moneda: f.moneda, fecha: f.fecha });
  }
  return m;
}

export async function indicadoresTurnos({ desde, hasta }: Periodo) {
  const filas = await db
    .select({ operarioNombre: turnoProduccion.operarioNombre, usuarioNombre: usuario.nombre, inicio: turnoProduccion.inicio, fin: turnoProduccion.fin, piezas: turnoProduccion.piezas })
    .from(turnoProduccion)
    .leftJoin(usuario, eq(turnoProduccion.operarioId, usuario.id))
    .where(and(eq(turnoProduccion.estado, "CERRADO"), isNotNull(turnoProduccion.fin), sql`${diaDe(turnoProduccion.fin)} between ${desde} and ${hasta}`));
  const por = new Map<string, { turnos: number; horas: number; piezas: number }>();
  for (const f of filas) {
    const quien = f.operarioNombre?.trim() || f.usuarioNombre || "Sin nombre";
    const a = por.get(quien) ?? { turnos: 0, horas: 0, piezas: 0 };
    a.turnos += 1;
    a.horas += horas(f.inicio, f.fin!);
    a.piezas += f.piezas ?? 0;
    por.set(quien, a);
  }
  const operarios = [...por.entries()]
    .map(([nombre, a]) => ({ nombre, turnos: a.turnos, horas: r2(a.horas), piezas: a.piezas, piezasHora: a.horas >= 1 ? Math.round(a.piezas / a.horas) : null }))
    .sort((a, b) => b.piezas - a.piezas);
  return {
    turnos: filas.length,
    horas: r2(operarios.reduce((t, o) => t + o.horas, 0)),
    piezas: operarios.reduce((t, o) => t + o.piezas, 0),
    operarios,
  };
}

export async function indicadoresVentas({ desde, hasta }: Periodo) {
  const [ing] = await db
    .select({
      pedidos: sql<number>`count(distinct ${pedido.id})`.mapWith(Number),
      conTotal: sql<number>`count(distinct ${pedido.id}) filter (where ${pedido.total} is not null)`.mapWith(Number),
    })
    .from(pedido)
    .where(and(eq(pedido.archivado, false), sql`${pedido.fechaPedido} between ${desde} and ${hasta}`));
  const [monto] = await db
    .select({ total: sql<number>`coalesce(sum(${pedido.total}), 0)`.mapWith(Number) })
    .from(pedido)
    .where(and(eq(pedido.archivado, false), sql`${pedido.fechaPedido} between ${desde} and ${hasta}`));
  const [unid] = await db
    .select({
      unidades: sql<number>`coalesce(sum(${pedidoLinea.unidadesPedidas}), 0)`.mapWith(Number),
      m2: sql<number>`coalesce(sum(${pedidoLinea.unidadesPedidas} * ${producto.m2PorUnidad}) filter (where not ${producto.esAccesorio}), 0)`.mapWith(Number),
    })
    .from(pedidoLinea)
    .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
    .leftJoin(producto, eq(pedidoLinea.productoId, producto.id))
    .where(and(eq(pedido.archivado, false), sql`${pedido.fechaPedido} between ${desde} and ${hasta}`));
  const [desp] = await db
    .select({
      despachos: sql<number>`count(distinct ${despacho.id})`.mapWith(Number),
      unidades: sql<number>`coalesce(sum(${despachoLinea.unidades}), 0)`.mapWith(Number),
    })
    .from(despachoLinea)
    .innerJoin(despacho, eq(despachoLinea.despachoId, despacho.id))
    .where(and(eq(despacho.estado, "ENTREGADO"), sql`${despacho.fecha} between ${desde} and ${hasta}`));
  return {
    pedidos: ing.pedidos,
    pedidosConTotal: ing.conTotal,
    montoPedidos: r2(monto.total),
    unidadesPedidas: unid.unidades,
    m2Pedidos: r2(unid.m2),
    despachos: desp.despachos,
    unidadesDespachadas: desp.unidades,
  };
}

/** Períodos rápidos: este mes, el anterior y los últimos 30 días. */
export function periodosRapidos(hoy: string) {
  const [y, m] = hoy.split("-").map(Number);
  const pad = (n: number) => String(n).padStart(2, "0");
  const ultimoDia = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const hace30 = new Date(`${hoy}T12:00:00Z`);
  hace30.setUTCDate(hace30.getUTCDate() - 29);
  return [
    { id: "mes", label: "Este mes", desde: `${y}-${pad(m)}-01`, hasta: hoy },
    { id: "anterior", label: "Mes anterior", desde: `${py}-${pad(pm)}-01`, hasta: `${py}-${pad(pm)}-${pad(ultimoDia(py, pm))}` },
    { id: "30", label: "Últimos 30 días", desde: hace30.toISOString().slice(0, 10), hasta: hoy },
  ];
}

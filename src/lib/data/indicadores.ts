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
 *    del pedido o, si no lo tiene, de la suma de sus renglones con precio
 *    (precio por renglón desde el 22/12/2026, sin IVA).
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { cicloProduccion, color, compraMp, despacho, despachoLinea, materiaPrima, movimiento, pedido, pedidoLinea, producto, turnoProduccion, usuario } from "@/lib/db/schema";
import { calcularCosto, margen, precioPorPieza, type Componentes, type Faltante, type GrupoCosto } from "@/lib/costos-reglas";
import { vigentesPorMes } from "@/lib/data/costos";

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

/**
 * Costos del período (docs/26): cada producción terminada con los valores
 * vigentes del mes en que terminó. Por producto: costo, costo por pieza (las
 * que pasaron a stock), por m², precio de venta sin IVA y margen. Lo que falta
 * cargar se lista; el costo de un producto con faltantes es «incompleto».
 */
export async function costosDelPeriodo({ desde, hasta }: Periodo) {
  const ciclos = await db
    .select({
      id: cicloProduccion.id,
      inyectora: cicloProduccion.inyectora,
      inicio: cicloProduccion.fechaInicio,
      fin: cicloProduccion.fechaFin,
      rebarba: cicloProduccion.rebarbaKg,
      scrap: cicloProduccion.scrapKg,
      descarteKg: cicloProduccion.descarteKg,
      mes: sql<string>`to_char(${cicloProduccion.fechaFin} at time zone ${ZONA}, 'YYYY-MM-01')`,
      piezas: cicloProduccion.piezasProducidas,
      descartadas: cicloProduccion.piezasDescartadas,
      aStock: cicloProduccion.piezasEntregadas,
      productoId: producto.id,
      codigo: producto.codigo,
      descripcion: producto.descripcion,
      color: color.nombre,
      m2: producto.m2PorUnidad,
      precio: producto.precioVenta,
      por: producto.precioVentaPor,
    })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(and(isNotNull(cicloProduccion.fechaFin), eq(cicloProduccion.cancelada, false), sql`${diaDe(cicloProduccion.fechaFin)} between ${desde} and ${hasta}`));
  const ids = ciclos.map((c) => c.id);
  const consumos = ids.length
    ? await db
        .select({ cicloId: movimiento.origenId, grupo: materiaPrima.grupoCosto, kg: sql<number>`sum(abs(${movimiento.cantidad}))`.mapWith(Number) })
        .from(movimiento)
        .innerJoin(materiaPrima, eq(movimiento.materiaPrimaId, materiaPrima.id))
        .where(and(eq(movimiento.origen, "CONSUMO"), inArray(movimiento.origenId, ids)))
        .groupBy(movimiento.origenId, materiaPrima.grupoCosto)
    : [];
  const vigentes = await vigentesPorMes();
  // Precio de venta (22/12/2026): el promedio ponderado de los renglones con
  // precio de los pedidos del período; si no hay, el precio de lista.
  const preciosPedidos = new Map(
    (
      await db
        .select({
          productoId: pedidoLinea.productoId,
          precio: sql<number>`sum(${pedidoLinea.precioUnitario} * ${pedidoLinea.unidadesPedidas}) / nullif(sum(${pedidoLinea.unidadesPedidas}), 0)`.mapWith(Number),
        })
        .from(pedidoLinea)
        .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
        .where(and(isNotNull(pedidoLinea.precioUnitario), isNotNull(pedidoLinea.productoId), sql`${pedido.estado} <> 'CANCELADO'`, sql`${pedido.fechaPedido} between ${desde} and ${hasta}`))
        .groupBy(pedidoLinea.productoId)
    ).map((x) => [x.productoId, x.precio] as const),
  );

  const cero = (): Componentes => ({ materiaPrima: 0, manoDeObra: 0, fabrica: 0, administracion: 0 });
  const sumar = (a: Componentes, b: Componentes) => {
    a.materiaPrima += b.materiaPrima;
    a.manoDeObra += b.manoDeObra;
    a.fabrica += b.fabrica;
    a.administracion += b.administracion;
  };
  type Acc = {
    productoId: number | null;
    codigo: string;
    nombre: string;
    m2: number | null;
    precio: number | null;
    por: "PIEZA" | "M2";
    producciones: number;
    piezasBuenas: number;
    horas: number;
    kg: Partial<Record<GrupoCosto, number>>;
    componentes: Componentes;
    faltantes: Set<Faltante>;
  };
  const porProducto = new Map<number | null, Acc>();
  const total = { componentes: cero(), piezasBuenas: 0, m2: 0, horas: 0, faltantes: new Set<Faltante>() };
  const meses = new Set<string>();
  const faltantesPorMes = new Map<string, Set<Faltante>>();
  const detalle: {
    id: number;
    inyectora: string;
    inicio: Date;
    fin: Date | null;
    codigo: string;
    nombre: string;
    piezas: number | null;
    descartadas: number | null;
    aStock: number;
    horas: number;
    kgPorGrupo: Partial<Record<GrupoCosto, number>>;
    kgSinCosto: number;
    rebarbaKg: number;
    scrapKg: number;
    descarteKg: number;
    componentes: Componentes;
    costo: number | null;
    faltantes: Faltante[];
  }[] = [];
  for (const c of ciclos.sort((a, b) => a.inicio.getTime() - b.inicio.getTime())) {
    const h = c.fin ? horas(c.inicio, c.fin) : 0;
    const kgPorGrupo: Partial<Record<GrupoCosto, number>> = {};
    let kgSinCosto = 0;
    for (const x of consumos.filter((k) => k.cicloId === c.id)) {
      if (x.grupo) kgPorGrupo[x.grupo] = (kgPorGrupo[x.grupo] ?? 0) + x.kg;
      else kgSinCosto += x.kg;
    }
    const v = vigentes(c.mes);
    meses.add(c.mes);
    const costo = calcularCosto({ kgPorGrupo, horas: h }, v);
    const buenas = c.aStock ?? Math.max(0, (c.piezas ?? 0) - (c.descartadas ?? 0));
    const a =
      porProducto.get(c.productoId) ??
      porProducto
        .set(c.productoId, {
          productoId: c.productoId,
          codigo: c.codigo ?? "—",
          nombre: c.descripcion ? `${c.descripcion}${c.color ? ` · ${c.color}` : ""}` : "Sin producto",
          m2: c.m2 != null ? Number(c.m2) : null,
          precio: c.precio != null ? Number(c.precio) : null,
          por: c.por ?? "PIEZA",
          producciones: 0,
          piezasBuenas: 0,
          horas: 0,
          kg: {},
          componentes: cero(),
          faltantes: new Set(),
        })
        .get(c.productoId)!;
    a.producciones++;
    a.piezasBuenas += buenas;
    a.horas += h;
    for (const [g, kg] of Object.entries(kgPorGrupo) as [GrupoCosto, number][]) a.kg[g] = (a.kg[g] ?? 0) + kg;
    sumar(a.componentes, costo.componentes);
    costo.faltantes.forEach((f) => a.faltantes.add(f));
    sumar(total.componentes, costo.componentes);
    costo.faltantes.forEach((f) => total.faltantes.add(f));
    if (costo.faltantes.length) {
      const fm = faltantesPorMes.get(c.mes) ?? faltantesPorMes.set(c.mes, new Set()).get(c.mes)!;
      costo.faltantes.forEach((f) => fm.add(f));
    }
    detalle.push({
      id: c.id,
      inyectora: c.inyectora,
      inicio: c.inicio,
      fin: c.fin,
      codigo: c.codigo ?? "—",
      nombre: c.descripcion ? `${c.descripcion}${c.color ? ` · ${c.color}` : ""}` : "Sin producto",
      piezas: c.piezas,
      descartadas: c.descartadas,
      aStock: buenas,
      horas: r2(h),
      kgPorGrupo,
      kgSinCosto: r3(kgSinCosto),
      rebarbaKg: Number(c.rebarba ?? 0),
      scrapKg: Number(c.scrap ?? 0),
      descarteKg: Number(c.descarteKg ?? 0),
      componentes: costo.componentes,
      costo: costo.faltantes.length ? null : costo.total,
      faltantes: costo.faltantes,
    });
    total.piezasBuenas += buenas;
    total.m2 += c.m2 != null ? buenas * Number(c.m2) : 0;
    total.horas += h;
  }
  const totalDe = (k: Componentes) => r2(k.materiaPrima + k.manoDeObra + k.fabrica + k.administracion);
  const redondear = (k: Componentes): Componentes => ({ materiaPrima: r2(k.materiaPrima), manoDeObra: r2(k.manoDeObra), fabrica: r2(k.fabrica), administracion: r2(k.administracion) });
  const productos = [...porProducto.values()]
    .map((a) => {
      const costo = totalDe(a.componentes);
      const completo = a.faltantes.size === 0;
      const porPieza = completo && a.piezasBuenas > 0 ? r2(costo / a.piezasBuenas) : null;
      const dePedidos = a.productoId != null ? preciosPedidos.get(a.productoId) : undefined;
      const venta = dePedidos != null && Number.isFinite(dePedidos) ? dePedidos : precioPorPieza(a.precio, a.por, a.m2);
      const origenPrecio: "pedidos" | "lista" | null = dePedidos != null && Number.isFinite(dePedidos) ? "pedidos" : venta != null ? "lista" : null;
      return {
        productoId: a.productoId,
        codigo: a.codigo,
        nombre: a.nombre,
        producciones: a.producciones,
        piezasBuenas: a.piezasBuenas,
        horas: r2(a.horas),
        kgPorGrupo: Object.fromEntries(Object.entries(a.kg).map(([g, kg]) => [g, r3(kg)])) as Partial<Record<GrupoCosto, number>>,
        componentes: redondear(a.componentes),
        costo: completo ? costo : null,
        sinAdministracion: completo ? r2(costo - a.componentes.administracion) : null,
        costoPorPieza: porPieza,
        costoPorM2: porPieza != null && a.m2 ? r2(porPieza / a.m2) : null,
        precioVentaPieza: venta != null ? r2(venta) : null,
        origenPrecio,
        margen: margen(venta, porPieza),
        faltantes: [...a.faltantes],
      };
    })
    .sort((x, y) => y.piezasBuenas - x.piezasBuenas);
  const completo = total.faltantes.size === 0;
  const costoTotal = totalDe(total.componentes);
  // Margen del período: sólo con los productos que tienen costo y precio.
  const conMargen = productos.filter((p) => p.margen && p.costoPorPieza != null && p.precioVentaPieza != null);
  const ventas = conMargen.reduce((t, p) => t + p.precioVentaPieza! * p.piezasBuenas, 0);
  const costos = conMargen.reduce((t, p) => t + p.costoPorPieza! * p.piezasBuenas, 0);
  return {
    producciones: ciclos.length,
    meses: [...meses].sort(),
    valoresDe: [...meses].sort().map((m) => ({ ...vigentes(m), deMes: m })),
    componentes: redondear(total.componentes),
    costo: completo ? costoTotal : null,
    sinAdministracion: completo ? r2(costoTotal - total.componentes.administracion) : null,
    piezasBuenas: total.piezasBuenas,
    m2: r2(total.m2),
    costoPorPieza: completo && total.piezasBuenas > 0 ? r2(costoTotal / total.piezasBuenas) : null,
    costoPorM2: completo && total.m2 > 0 ? r2(costoTotal / total.m2) : null,
    faltantes: [...total.faltantes],
    /** Qué falta en cada mes del período (un período puede abarcar meses sin cargar). */
    faltantesPorMes: [...faltantesPorMes.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([mes, f]) => ({ mes, faltantes: [...f] })),
    productos,
    margenPeriodo: ventas > 0 ? { productos: conMargen.length, pct: r2(((ventas - costos) / ventas) * 100) } : null,
    sinPrecioVenta: productos.filter((p) => p.precioVentaPieza == null).length,
    detalle,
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
      conTotal: sql<number>`count(distinct ${pedido.id}) filter (where ${pedido.total} is not null or exists (select 1 from pedido_linea pl where pl.pedido_id = ${pedido.id} and pl.precio_unitario is not null))`.mapWith(Number),
    })
    .from(pedido)
    .where(and(eq(pedido.archivado, false), sql`${pedido.fechaPedido} between ${desde} and ${hasta}`));
  const [monto] = await db
    .select({
      total: sql<number>`coalesce(sum(coalesce(${pedido.total}, (select sum(pl.precio_unitario * pl.unidades_pedidas) from pedido_linea pl where pl.pedido_id = ${pedido.id}))), 0)`.mapWith(Number),
    })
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

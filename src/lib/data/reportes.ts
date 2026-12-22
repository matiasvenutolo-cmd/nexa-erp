/**
 * Reportes descargables en Excel (docs/26, versión chica): Indicadores,
 * Producción, Stock de productos, Materia prima y Pedidos. Cada uno arma sus
 * hojas con las mismas funciones que usa su pantalla; los costos y precios
 * sólo van si quien descarga los puede ver.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { pedido, pedidoLinea, producto } from "@/lib/db/schema";
import type { Hoja } from "@/lib/xlsx";
import { soloFecha } from "@/lib/xlsx";
import { costosDelPeriodo, indicadoresProduccion, indicadoresTurnos, indicadoresVentas, type Periodo } from "@/lib/data/indicadores";
import { listarProductos } from "@/lib/data/catalogo";
import { materialComprometido, listarPedidos, situacionPedidos, ESTADO_LABEL } from "@/lib/data/pedidos";
import { stockMpPorUbicacion } from "@/lib/data/stock-mp";
import { situacionCompraMp, ESTADO_COMPRA_MP_LABEL } from "@/lib/data/necesidad-mp";
import { FALTANTE_LABEL } from "@/lib/costos-reglas";
import { etiquetaInyectora } from "@/lib/inyectoras";

const faltan = (f: (keyof typeof FALTANTE_LABEL)[]) => (f.length ? `Falta ${f.map((x) => FALTANTE_LABEL[x]).join(", ")}` : "");

export async function reporteIndicadores(p: Periodo, conCostos: boolean): Promise<Hoja[]> {
  const [prod, turnos, ventas, costos] = await Promise.all([indicadoresProduccion(p), indicadoresTurnos(p), indicadoresVentas(p), conCostos ? costosDelPeriodo(p) : null]);
  const resumen: [string, string | number | null][] = [
    ["Desde", p.desde],
    ["Hasta", p.hasta],
    ["Producciones terminadas", prod.total.producciones],
    ["Piezas producidas", prod.total.piezas],
    ["m² producidos", prod.total.m2],
    ["Descarte (%)", prod.total.descartePct],
    ["Horas de máquina", prod.total.horas],
    ["Piezas por hora", prod.total.piezasHora],
    ["Materia prima consumida (kg)", prod.kgConsumidos],
    ["Rebarba (kg)", prod.rebarbaKg],
    ["Scrap (kg)", prod.scrapKg],
    ["Turnos cerrados", turnos.turnos],
    ["Pedidos ingresados", ventas.pedidos],
    ["m² pedidos", ventas.m2Pedidos],
    ["Unidades despachadas", ventas.unidadesDespachadas],
  ];
  if (costos) {
    resumen.push(
      ["Costo total", costos.costo],
      ["Costo sin administración", costos.sinAdministracion],
      ["Costo por pieza", costos.costoPorPieza],
      ["Costo por m²", costos.costoPorM2],
      ["Margen (%)", costos.margenPeriodo?.pct ?? null],
      ["Costo: materia prima", costos.componentes.materiaPrima],
      ["Costo: mano de obra", costos.componentes.manoDeObra],
      ["Costo: gastos de fábrica", costos.componentes.fabrica],
      ["Costo: gastos de administración", costos.componentes.administracion],
      ["Datos faltantes", faltan(costos.faltantes) || "Ninguno"],
      ["Monto de pedidos (total del pedido o suma de sus renglones)", ventas.montoPedidos],
    );
  }
  const hojas: Hoja[] = [
    { nombre: "Resumen", columnas: ["Indicador", "Valor"], filas: resumen.map(([k, v]) => [k, typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? soloFecha(v) : v]) },
    {
      nombre: "Por producto",
      columnas: ["Código", "Producto", "Piezas", "m²", "Descarte (%)", "Horas", "Piezas por hora"],
      filas: prod.porProducto.map((x) => [x.codigo, x.nombre, x.piezas, x.m2, x.descartePct, x.horas, x.piezasHora]),
    },
    {
      nombre: "Por inyectora",
      columnas: ["Inyectora", "Producciones", "Horas", "Piezas", "Piezas por hora"],
      filas: prod.porInyectora.map((x) => [etiquetaInyectora(x.inyectora), x.producciones, x.horas, x.piezas, x.piezasHora]),
    },
    {
      nombre: "Materia prima",
      columnas: conCostos ? ["Material", "Consumido (kg)", "Precio por kg (Compras)", "Moneda", "Costo"] : ["Material", "Consumido (kg)"],
      filas: prod.consumo.map((c) => (conCostos ? [c.nombre, c.kg, c.precioKg, c.moneda, c.costo] : [c.nombre, c.kg])),
    },
    {
      nombre: "Operarios",
      columnas: ["Operario", "Turnos", "Horas", "Piezas", "Piezas por hora"],
      filas: turnos.operarios.map((o) => [o.nombre, o.turnos, o.horas, o.piezas, o.piezasHora]),
    },
  ];
  if (costos) {
    hojas.push({
      nombre: "Costos por producto",
      columnas: [
        "Código",
        "Producto",
        "Piezas a stock",
        "Horas",
        "Materia prima",
        "Mano de obra",
        "Gastos de fábrica",
        "Gastos de administración",
        "Costo total",
        "Costo por pieza",
        "Costo por m²",
        "Precio de venta por pieza (sin IVA)",
        "Margen por pieza",
        "Margen (%)",
        "Observaciones",
      ],
      filas: costos.productos.map((x) => [
        x.codigo,
        x.nombre,
        x.piezasBuenas,
        x.horas,
        x.componentes.materiaPrima,
        x.componentes.manoDeObra,
        x.componentes.fabrica,
        x.componentes.administracion,
        x.costo,
        x.costoPorPieza,
        x.costoPorM2,
        x.precioVentaPieza,
        x.margen?.monto ?? null,
        x.margen?.pct ?? null,
        [faltan(x.faltantes), x.precioVentaPieza == null ? "Sin precio de venta" : ""].filter(Boolean).join(" · "),
      ]),
    });
  }
  return hojas;
}

export async function reporteProduccion(p: Periodo, conCostos: boolean): Promise<Hoja[]> {
  const c = await costosDelPeriodo(p);
  const columnas = [
    "Inicio",
    "Fin",
    "Inyectora",
    "Código",
    "Producto",
    "Piezas producidas",
    "Descartadas",
    "A stock",
    "Horas de máquina",
    "Copolímero (kg)",
    "Plastomer (kg)",
    "Master (kg)",
    "Molienda y sin costo (kg)",
    "Rebarba (kg)",
    "Scrap (kg)",
    "Descarte (kg)",
  ];
  if (conCostos) columnas.push("Materia prima ($)", "Mano de obra ($)", "Gastos de fábrica ($)", "Gastos de administración ($)", "Costo total ($)", "Costo por pieza ($)", "Observaciones");
  return [
    {
      nombre: "Producciones",
      columnas,
      filas: c.detalle.map((d) => {
        const fila = [
          d.inicio,
          d.fin,
          etiquetaInyectora(d.inyectora),
          d.codigo,
          d.nombre,
          d.piezas,
          d.descartadas,
          d.aStock,
          d.horas,
          d.kgPorGrupo.COPOLIMERO ?? null,
          d.kgPorGrupo.PLASTOMER ?? null,
          d.kgPorGrupo.MASTER ?? null,
          d.kgSinCosto || null,
          d.rebarbaKg,
          d.scrapKg,
          d.descarteKg,
        ];
        if (conCostos)
          fila.push(
            // Un componente sin su valor cargado va vacío, no en $ 0.
            d.faltantes.some((f) => f.startsWith("precio_")) ? null : d.componentes.materiaPrima,
            d.faltantes.includes("costo_hora") ? null : d.componentes.manoDeObra,
            d.faltantes.includes("gastos") || d.faltantes.includes("horas_mes") ? null : d.componentes.fabrica,
            d.faltantes.includes("gastos") || d.faltantes.includes("horas_mes") ? null : d.componentes.administracion,
            d.costo,
            d.costo != null && d.aStock > 0 ? Math.round((d.costo / d.aStock) * 100) / 100 : null,
            faltan(d.faltantes),
          );
        return fila;
      }),
    },
  ];
}

export async function reporteStockProductos(): Promise<Hoja[]> {
  const [productos, comprometido] = await Promise.all([listarProductos(), materialComprometido()]);
  const comp = new Map(comprometido.map((c) => [c.productoId, c]));
  const ESTADO: Record<string, string> = { critico: "Crítico", bajo: "Bajo", ok: "OK", exceso: "Exceso", "sin-datos": "Sin mínimo" };
  return [
    {
      nombre: "Stock de productos",
      columnas: ["Código", "Producto", "Color", "Familia", "Clase", "Stock", "Mínimo", "Máximo", "Estado", "Comprometido en pedidos", "Falta producir"],
      filas: productos.map((p) => {
        const c = comp.get(p.id);
        return [
          p.codigo,
          p.descripcion,
          p.colorNombre,
          p.familia === "REJILLA" ? "Rejilla" : "Ciego",
          p.esAccesorio ? "Accesorio" : "Piso",
          p.stock,
          p.minimo,
          p.maximo,
          ESTADO[p.estado] ?? p.estado,
          c?.comprometido ?? 0,
          c?.faltaProducir ?? 0,
        ];
      }),
    },
  ];
}

export async function reporteMateriaPrima(conMinimos: boolean): Promise<Hoja[]> {
  const [stock, situacion] = await Promise.all([stockMpPorUbicacion(), situacionCompraMp()]);
  const TIPO: Record<string, string> = { VIRGEN: "Materia prima", MASTER: "Master", MOLIENDA: "Molienda", SOBRANTE: "Sobrante", MUESTRA: "Muestra" };
  return [
    {
      nombre: "Stock por ubicación",
      columnas: conMinimos
        ? ["Código", "Material", "Tipo", "Stock general (kg)", "Pie de máquina (kg)", "Tolva (kg)", "Total (kg)", "Mínimo (kg)", "Comprometido a producción (kg)", "Estado de compra"]
        : ["Código", "Material", "Tipo", "Stock general (kg)"],
      filas: stock.map((m) => {
        const s = situacion.get(m.id);
        return conMinimos
          ? [m.codigo, m.nombre, TIPO[m.tipo] ?? m.tipo, m.deposito, m.pie, m.proceso, m.total, m.minimo, s?.comprometidoKg ?? null, s ? ESTADO_COMPRA_MP_LABEL[s.estado] : null]
          : [m.codigo, m.nombre, TIPO[m.tipo] ?? m.tipo, m.deposito];
      }),
    },
    {
      nombre: "Planilla de conteo",
      columnas: ["Código", "Material", "Stock del sistema (kg)", "Contado (kg)", "Diferencia (kg)", "Justificación"],
      filas: stock.filter((m) => m.deposito !== 0 || m.tipo !== "SOBRANTE").map((m) => [m.codigo, m.nombre, m.deposito, null, null, null]),
    },
  ];
}

export async function reportePedidos(conPrecios: boolean, hoy: string): Promise<Hoja[]> {
  const pedidos = await listarPedidos(undefined, { orden: "fecha" });
  const abiertos = pedidos.filter((p) => p.estado !== "ENTREGADO" && p.estado !== "CANCELADO").map((p) => p.id);
  const situacion = await situacionPedidos(abiertos);
  const ids = pedidos.map((p) => p.id);
  const lineas = ids.length
    ? await db
        .select({
          pedidoId: pedidoLinea.pedidoId,
          codigo: producto.codigo,
          producto: producto.descripcion,
          descripcion: pedidoLinea.descripcion,
          pedidas: pedidoLinea.unidadesPedidas,
          armadas: pedidoLinea.unidadesArmadas,
          despachadas: pedidoLinea.unidadesDespachadas,
          precio: pedidoLinea.precioUnitario,
          m2: producto.m2PorUnidad,
        })
        .from(pedidoLinea)
        .innerJoin(pedido, eq(pedidoLinea.pedidoId, pedido.id))
        .leftJoin(producto, eq(pedidoLinea.productoId, producto.id))
        .where(and(inArray(pedidoLinea.pedidoId, ids)))
        .orderBy(asc(pedidoLinea.pedidoId), asc(pedidoLinea.id))
    : [];
  const porPedido = new Map(pedidos.map((p) => [p.id, p]));
  const columnas = ["N°", "N° de orden", "Cliente", "Fecha del pedido", "Entrega pactada", "Estado", "Entrega", "Prioridad", "Vencido", "Unidades pendientes", "Falta producir"];
  if (conPrecios) columnas.push("Total");
  return [
    {
      nombre: "Pedidos",
      columnas,
      filas: pedidos.map((p) => {
        const s = situacion.get(p.id);
        const abierto = p.estado !== "ENTREGADO" && p.estado !== "CANCELADO";
        const fila = [
          p.id,
          p.numeroOrden,
          p.clienteNombre,
          soloFecha(p.fechaPedido),
          soloFecha(p.fechaEntregaPactada),
          ESTADO_LABEL[p.estado],
          p.formaEntrega === "PALLET" ? "Palletizado" : "En cajas",
          p.prioridad,
          abierto && p.fechaEntregaPactada != null && p.fechaEntregaPactada < hoy ? "Sí" : "No",
          abierto ? (s?.pendiente ?? null) : 0,
          abierto ? (s?.faltaProducir ?? null) : 0,
        ] as (string | number | Date | null)[];
        if (conPrecios) fila.push(p.total != null ? Number(p.total) : null);
        return fila;
      }),
    },
    {
      nombre: "Renglones",
      columnas: conPrecios
        ? ["Pedido", "Cliente", "Código", "Producto", "Pedidas", "Armadas", "Despachadas", "m²", "Precio por pieza sin IVA"]
        : ["Pedido", "Cliente", "Código", "Producto", "Pedidas", "Armadas", "Despachadas", "m²"],
      filas: lineas.map((l) => {
        const fila: (string | number | null)[] = [
          l.pedidoId,
          porPedido.get(l.pedidoId)?.clienteNombre ?? null,
          l.codigo,
          l.producto ?? l.descripcion,
          l.pedidas,
          l.armadas,
          l.despachadas,
          l.m2 != null ? Math.round(l.pedidas * Number(l.m2) * 100) / 100 : null,
        ];
        if (conPrecios) fila.push(l.precio != null ? Number(l.precio) : null);
        return fila;
      }),
    },
  ];
}


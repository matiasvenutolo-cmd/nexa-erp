/**
 * Costos (docs/26, versión recortada aprobada el 20/12/2026): precios de
 * materia prima por grupo, costo de la hora, gastos del mes con su % para
 * NEXA, horas de máquina por mes y precio de venta por producto.
 *
 * Cada cambio queda en el Historial de cambios (auditoria_config) en la misma
 * transacción. Un mes sin valores usa los del último mes cargado.
 */
import { and, asc, desc, eq, gte, isNotNull, lte, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { compraMp, costoMes, gastoMes, materiaPrima, producto, color } from "@/lib/db/schema";
import { puedeEditarCostos } from "@/lib/auth/permisos";
import { registrarCambios, type Actor, type Resultado } from "@/lib/data/auditoria";
import { horasMaquinaPorDefecto, type GrupoCosto, type ValoresMes } from "@/lib/costos-reglas";

const MES = /^\d{4}-\d{2}-01$/;
const SIN_PERMISO = { error: "Los costos los cargan Gerencia y Administración." };

type FilaCosto = typeof costoMes.$inferSelect;
type FilaGasto = typeof gastoMes.$inferSelect;
const num = (v: string | null | undefined) => (v == null ? null : Number(v));

/** Valores vigentes de cada mes a partir de las filas cargadas (tablas chicas: se leen enteras). */
export function resolverVigentes(costos: FilaCosto[], gastos: FilaGasto[]) {
  const ordenCostos = [...costos].sort((a, b) => b.mes.localeCompare(a.mes));
  const mesesGastos = [...new Set(gastos.map((g) => g.mes))].sort().reverse();
  return (mes: string): ValoresMes => {
    const c = ordenCostos.find((x) => x.mes <= mes) ?? null;
    const mesGastos = mesesGastos.find((m) => m <= mes) ?? null;
    const delMes = mesGastos ? gastos.filter((g) => g.mes === mesGastos) : [];
    // Horas de máquina: las cargadas para ese mes; si no, 16 por día hábil
    // (respuesta del cliente, 22/12/2026). No se arrastran de un mes a otro.
    const horasCargadas = ordenCostos.find((x) => x.mes === mes)?.horasMaquinaMes;
    const suma = (tipo: "FABRICA" | "ADMINISTRACION") => delMes.filter((g) => g.tipo === tipo).reduce((t, g) => t + (Number(g.importe) * Number(g.porcentajeNexa)) / 100, 0);
    return {
      mes: c?.mes ?? null,
      precio: { COPOLIMERO: num(c?.precioCopolimero), PLASTOMER: num(c?.precioPlastomer), MASTER: num(c?.precioMaster) },
      costoHoraOperario: num(c?.costoHoraOperario),
      horasMaquinaMes: horasCargadas != null ? Number(horasCargadas) : horasMaquinaPorDefecto(mes),
      horasCalculadas: horasCargadas == null,
      mesGastos,
      gastosFabrica: mesGastos ? suma("FABRICA") : null,
      gastosAdministracion: mesGastos ? suma("ADMINISTRACION") : null,
    };
  };
}

export async function vigentesPorMes() {
  const [costos, gastos] = await Promise.all([db.select().from(costoMes), db.select().from(gastoMes)]);
  return resolverVigentes(costos, gastos);
}

/** Último día del mes de «AAAA-MM-01». */
function finDeMes(mes: string): string {
  const [y, m] = mes.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Precio promedio sugerido por grupo: compras con precio de los 6 meses hasta
 * el fin del mes, ponderadas por kg. Sólo pesos (hoy no hay compras en dólares
 * con precio; si aparecen, se avisan aparte).
 */
export async function preciosSugeridos(mes: string) {
  const hasta = finDeMes(mes);
  const desdeD = new Date(`${mes}T12:00:00Z`);
  desdeD.setUTCMonth(desdeD.getUTCMonth() - 5);
  const desde = desdeD.toISOString().slice(0, 10);
  const filas = await db
    .select({ grupo: materiaPrima.grupoCosto, moneda: compraMp.moneda, kg: compraMp.cantidadKg, precioKg: compraMp.precioKg, total: compraMp.montoTotal })
    .from(compraMp)
    .innerJoin(materiaPrima, eq(compraMp.materiaPrimaId, materiaPrima.id))
    .where(
      and(
        ne(compraMp.estado, "CANCELADA"),
        isNotNull(materiaPrima.grupoCosto),
        gte(compraMp.fechaPedido, desde),
        lte(compraMp.fechaPedido, hasta),
        sql`(${compraMp.precioKg} is not null or ${compraMp.montoTotal} is not null)`,
      ),
    );
  const acc = new Map<GrupoCosto, { kg: number; monto: number; compras: number }>();
  let enDolares = 0;
  for (const f of filas) {
    const kg = Number(f.kg);
    if (!(kg > 0) || !f.grupo) continue;
    if (f.moneda !== "ARS") {
      enDolares++;
      continue;
    }
    const monto = f.precioKg != null ? Number(f.precioKg) * kg : Number(f.total);
    if (!Number.isFinite(monto) || monto <= 0) continue;
    const a = acc.get(f.grupo) ?? { kg: 0, monto: 0, compras: 0 };
    a.kg += kg;
    a.monto += monto;
    a.compras++;
    acc.set(f.grupo, a);
  }
  const sug = (g: GrupoCosto) => {
    const a = acc.get(g);
    return a && a.kg > 0 ? { precio: Math.round((a.monto / a.kg) * 100) / 100, compras: a.compras, kg: a.kg } : null;
  };
  return { desde, hasta, enDolares, COPOLIMERO: sug("COPOLIMERO"), PLASTOMER: sug("PLASTOMER"), MASTER: sug("MASTER") };
}

/** Todo lo que muestra Administración → Costos para un mes. */
export async function costosDelMes(mes: string) {
  const [costos, gastos, sugeridos] = await Promise.all([
    db.select().from(costoMes).orderBy(desc(costoMes.mes)),
    db.select().from(gastoMes).orderBy(asc(gastoMes.mes), asc(gastoMes.tipo), asc(gastoMes.id)),
    preciosSugeridos(mes),
  ]);
  const propio = costos.find((c) => c.mes === mes) ?? null;
  const heredado = propio ? null : (costos.find((c) => c.mes < mes) ?? null);
  const gastosDelMes = gastos.filter((g) => g.mes === mes);
  const mesGastosAnterior = gastosDelMes.length ? null : ([...new Set(gastos.map((g) => g.mes))].filter((m) => m < mes).sort().pop() ?? null);
  const vigente = resolverVigentes(costos, gastos)(mes);
  return {
    mes,
    valores: propio ?? heredado,
    heredadoDe: heredado?.mes ?? null,
    gastos: gastosDelMes,
    gastosAnteriores: mesGastosAnterior ? gastos.filter((g) => g.mes === mesGastosAnterior) : [],
    mesGastosAnterior,
    vigente,
    sugeridos,
    mesesCargados: costos.map((c) => c.mes),
  };
}

export type ValoresCostoMes = {
  precioCopolimero: number | null;
  precioPlastomer: number | null;
  precioMaster: number | null;
  costoHoraOperario: number | null;
  horasMaquinaMes: number | null;
};

const CAMPOS: (keyof ValoresCostoMes)[] = ["precioCopolimero", "precioPlastomer", "precioMaster", "costoHoraOperario", "horasMaquinaMes"];

export async function guardarCostoMes(actor: Actor, mes: string, v: ValoresCostoMes, motivo?: string | null): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  if (!MES.test(mes)) return { error: "Mes inválido." };
  for (const k of CAMPOS) {
    const x = v[k];
    if (x != null && !(Number.isFinite(x) && x >= 0)) return { error: "Los valores tienen que ser números positivos." };
  }
  if (v.horasMaquinaMes === 0) return { error: "Las horas de máquina por mes no pueden ser 0." };
  return db.transaction(async (tx) => {
    const [antes] = await tx.select().from(costoMes).where(eq(costoMes.mes, mes));
    const fila = Object.fromEntries(CAMPOS.map((k) => [k, v[k] == null ? null : String(v[k])])) as Record<keyof ValoresCostoMes, string | null>;
    await tx
      .insert(costoMes)
      .values({ mes, ...fila, actualizadoEn: new Date(), actualizadoPorId: actor.id })
      .onConflictDoUpdate({ target: costoMes.mes, set: { ...fila, actualizadoEn: new Date(), actualizadoPorId: actor.id } });
    await registrarCambios(
      tx,
      actor.id,
      CAMPOS.map((k) => ({ entidad: "costo_mes", entidadId: mes.slice(0, 7), campo: k, anterior: antes?.[k] ?? null, nuevo: v[k], motivo })),
    );
    return {};
  });
}

export type GastoInput = { mes: string; concepto: string; tipo: "FABRICA" | "ADMINISTRACION"; importe: number; porcentajeNexa: number };

function validarGasto(g: Omit<GastoInput, "mes">): string | null {
  if (!g.concepto.trim()) return "Falta el concepto.";
  if (!(Number.isFinite(g.importe) && g.importe >= 0)) return "El importe tiene que ser un número positivo.";
  if (!(Number.isFinite(g.porcentajeNexa) && g.porcentajeNexa >= 0 && g.porcentajeNexa <= 100)) return "El % para NEXA va de 0 a 100.";
  return null;
}

export async function agregarGasto(actor: Actor, g: GastoInput): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  if (!MES.test(g.mes)) return { error: "Mes inválido." };
  const e = validarGasto(g);
  if (e) return { error: e };
  return db.transaction(async (tx) => {
    const [n] = await tx
      .insert(gastoMes)
      .values({ mes: g.mes, concepto: g.concepto.trim(), tipo: g.tipo, importe: String(g.importe), porcentajeNexa: String(g.porcentajeNexa), usuarioId: actor.id })
      .returning({ id: gastoMes.id });
    await registrarCambios(tx, actor.id, [
      { entidad: "gasto_mes", entidadId: n.id, campo: "alta", anterior: null, nuevo: `${g.mes.slice(0, 7)} · ${g.concepto.trim()} · ${g.importe} · ${g.porcentajeNexa} %` },
    ]);
    return {};
  });
}

export async function editarGasto(actor: Actor, id: number, g: Omit<GastoInput, "mes">, motivo?: string | null): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  const e = validarGasto(g);
  if (e) return { error: e };
  return db.transaction(async (tx) => {
    const [antes] = await tx.select().from(gastoMes).where(eq(gastoMes.id, id));
    if (!antes) return { error: "No se encontró el gasto." };
    await tx.update(gastoMes).set({ concepto: g.concepto.trim(), tipo: g.tipo, importe: String(g.importe), porcentajeNexa: String(g.porcentajeNexa) }).where(eq(gastoMes.id, id));
    await registrarCambios(tx, actor.id, [
      { entidad: "gasto_mes", entidadId: id, campo: "concepto", anterior: antes.concepto, nuevo: g.concepto.trim(), motivo },
      { entidad: "gasto_mes", entidadId: id, campo: "tipo", anterior: antes.tipo, nuevo: g.tipo, motivo },
      { entidad: "gasto_mes", entidadId: id, campo: "importe", anterior: antes.importe, nuevo: g.importe, motivo },
      { entidad: "gasto_mes", entidadId: id, campo: "porcentaje_nexa", anterior: antes.porcentajeNexa, nuevo: g.porcentajeNexa, motivo },
    ]);
    return {};
  });
}

export async function quitarGasto(actor: Actor, id: number): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  return db.transaction(async (tx) => {
    const [antes] = await tx.select().from(gastoMes).where(eq(gastoMes.id, id));
    if (!antes) return { error: "No se encontró el gasto." };
    await tx.delete(gastoMes).where(eq(gastoMes.id, id));
    await registrarCambios(tx, actor.id, [
      { entidad: "gasto_mes", entidadId: id, campo: "baja", anterior: `${antes.mes.slice(0, 7)} · ${antes.concepto} · ${antes.importe} · ${antes.porcentajeNexa} %`, nuevo: null },
    ]);
    return {};
  });
}

/** «Cada mes nuevo propone el último % cargado»: copia los gastos del último mes con gastos, para editar los importes. */
export async function copiarGastos(actor: Actor, mes: string): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  if (!MES.test(mes)) return { error: "Mes inválido." };
  return db.transaction(async (tx) => {
    const ya = await tx.select({ id: gastoMes.id }).from(gastoMes).where(eq(gastoMes.mes, mes)).limit(1);
    if (ya.length) return { error: "Este mes ya tiene gastos cargados." };
    const [ult] = await tx.select({ mes: gastoMes.mes }).from(gastoMes).where(sql`${gastoMes.mes} < ${mes}`).orderBy(desc(gastoMes.mes)).limit(1);
    if (!ult) return { error: "No hay un mes anterior con gastos para copiar." };
    const previos = await tx.select().from(gastoMes).where(eq(gastoMes.mes, ult.mes));
    await tx.insert(gastoMes).values(previos.map((g) => ({ mes, concepto: g.concepto, tipo: g.tipo, importe: g.importe, porcentajeNexa: g.porcentajeNexa, usuarioId: actor.id })));
    await registrarCambios(tx, actor.id, [{ entidad: "gasto_mes", entidadId: mes.slice(0, 7), campo: "copia", anterior: null, nuevo: `${previos.length} gastos copiados de ${ult.mes.slice(0, 7)}` }]);
    return {};
  });
}

/** Materiales con su grupo de precio (para asignarlos). */
export async function materialesConGrupo() {
  return db
    .select({ id: materiaPrima.id, codigo: materiaPrima.codigoInterno, nombre: materiaPrima.nombre, tipo: materiaPrima.tipo, grupo: materiaPrima.grupoCosto })
    .from(materiaPrima)
    .where(eq(materiaPrima.activo, true))
    .orderBy(asc(materiaPrima.tipo), asc(materiaPrima.codigoInterno));
}

export async function guardarGrupoCosto(actor: Actor, materiaPrimaId: number, grupo: GrupoCosto | null): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  return db.transaction(async (tx) => {
    const [antes] = await tx.select({ grupo: materiaPrima.grupoCosto }).from(materiaPrima).where(eq(materiaPrima.id, materiaPrimaId));
    if (!antes) return { error: "No se encontró el material." };
    await tx.update(materiaPrima).set({ grupoCosto: grupo }).where(eq(materiaPrima.id, materiaPrimaId));
    await registrarCambios(tx, actor.id, [{ entidad: "materia_prima", entidadId: materiaPrimaId, campo: "grupo_costo", anterior: antes.grupo, nuevo: grupo }]);
    return {};
  });
}

/** Productos activos con su precio de venta. */
export async function productosConPrecio() {
  return db
    .select({
      id: producto.id,
      codigo: producto.codigo,
      descripcion: producto.descripcion,
      color: color.nombre,
      esAccesorio: producto.esAccesorio,
      m2: producto.m2PorUnidad,
      precio: producto.precioVenta,
      por: producto.precioVentaPor,
    })
    .from(producto)
    .innerJoin(color, eq(producto.colorId, color.id))
    .where(eq(producto.activo, true))
    .orderBy(asc(producto.esAccesorio), asc(producto.codigo));
}

export async function guardarPrecioVenta(actor: Actor, productoId: number, precio: number | null, por: "PIEZA" | "M2", motivo?: string | null): Promise<Resultado> {
  if (!puedeEditarCostos(actor.rol)) return SIN_PERMISO;
  if (precio != null && !(Number.isFinite(precio) && precio >= 0)) return { error: "El precio tiene que ser un número positivo." };
  return db.transaction(async (tx) => {
    const [antes] = await tx.select({ precio: producto.precioVenta, por: producto.precioVentaPor, m2: producto.m2PorUnidad }).from(producto).where(eq(producto.id, productoId));
    if (!antes) return { error: "No se encontró el producto." };
    if (por === "M2" && !(Number(antes.m2) > 0)) return { error: "Este producto no tiene m² por unidad: cargá el precio por pieza." };
    await tx.update(producto).set({ precioVenta: precio == null ? null : String(precio), precioVentaPor: por }).where(eq(producto.id, productoId));
    await registrarCambios(tx, actor.id, [
      { entidad: "producto", entidadId: productoId, campo: "precio_venta", anterior: antes.precio, nuevo: precio, motivo },
      { entidad: "producto", entidadId: productoId, campo: "precio_venta_por", anterior: antes.por, nuevo: por, motivo },
    ]);
    return {};
  });
}

/**
 * Pantalla del operario y relevo de turno (minuta 15/10/2026).
 *
 * El operario abre el celular y ve sólo lo de su máquina: qué producir, cuánto
 * falta, la receta en bolsas, el material a pie de máquina y en tolva. Ejecuta
 * la receta con un toque (el sistema calcula los kg y descuenta del pie de
 * máquina las líneas de retiro, primero las más viejas). Sólo escribe ante una
 * excepción, eligiendo el motivo de una lista.
 *
 * El turno es un corte intermedio: golpes al relevo, piezas y descarte del
 * turno, material que queda. El turno entrante ve el saldo heredado, verifica
 * el material y acepta el relevo o registra la diferencia. El cierre de la
 * producción (definitivo) sigue siendo otro paso.
 */
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { partidaNexaSql } from "@/lib/data/partida-sql";
import { db } from "@/lib/db/client";
import { alias } from "drizzle-orm/pg-core";
import {
  cicloProduccion,
  cicloPedido,
  cliente,
  pedido,
  tandaPedido,
  color,
  caja,
  movimiento,
  movimientoMaquina,
  novedadMaquina,
  partida,
  presentacionMp,
  producto,
  retiroMaquina,
  retiroMp,
  materiaPrima,
  tanda,
  turnoProduccion,
  usuario,
  eventoProduccion,
} from "@/lib/db/schema";
import { puedeCancelarProduccion, puedeOperarTaller } from "@/lib/auth/permisos";
import { registrarCambios, type Actor, type Resultado } from "@/lib/data/auditoria";
import { crearAviso } from "@/lib/data/avisos";
import { ubicacionesMp } from "@/lib/data/depositos";
import { ErrorCarga, cargarEnTolvaTx, obtenerRetirosMaquina } from "@/lib/data/maquina";
import { cerrarCajasDelTurno, cerrarCiclo } from "@/lib/data/produccion";
import { listarPresentaciones, presentacionesDe, recetasDe, type Receta } from "@/lib/data/recetas";
import { ErrorStock } from "@/lib/data/ubicaciones";
import { etiquetaTurno, iniciarProduccionDeTanda, type Turno } from "@/lib/data/planificacion";
import { opcionesTurno } from "@/lib/data/turnos";
import { registrarSobrante } from "@/lib/data/maquina";
import { nombreCortoMp } from "@/lib/codigos-mp";
import { hoyISO } from "@/lib/format";
import { INYECTORAS } from "@/lib/inyectoras";
import { BOLSAS_MAX_POR_CARGA, aGramos, bolsasReales, fmtBolsasReales, fmtPeso, fmtPresentacion, kgDe, multiploDeReceta, type BolsasDe } from "@/lib/presentaciones";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const EPS = 1e-6;

export const MOTIVOS_NO_CARGA = ["Máquina detenida o rota", "Cambio de matriz", "Falta de material a pie de máquina", "Cambio de color", "Otro"] as const;
export const MOTIVOS_EXCEPCION_CARGA = [
  "Arranque por cambio de color",
  "Carga parcial (tolva llena)",
  "Falta material a pie de máquina",
  "Ajuste de color pedido por el Encargado",
  "Otro",
] as const;
export const MOTIVOS_DIFERENCIA_RELEVO = ["Faltan bolsas", "Sobran bolsas", "Bolsa abierta o con otro peso", "Material de otro color o código", "Otro"] as const;
export const MOTIVOS_INTERRUPCION = ["Sin interrupciones", "Máquina detenida o rota", "Cambio de matriz", "Falta de material", "Corte de luz", "Otro"] as const;

/** Inyectora en número ("Inyectora 8" → "8"). */
const num = (iny: string) => iny.replace(/[^0-9]/g, "");
const sqlInyectora = (iny: string) => sql`regexp_replace(${cicloProduccion.inyectora}, '[^0-9]', '', 'g') = ${num(iny)}`;

/** Material por material, con su equivalente en bolsas cuando hay presentación. */
export type MaterialEnMaquina = {
  materiaPrimaId: number;
  nombre: string;
  esMaster: boolean;
  kg: number;
  bolsas: string | null;
  /** A pie de máquina (reunión 10/12/2026): las bolsas reales que se llevaron y lo suelto. */
  enBolsas?: BolsasDe[];
  sueltoKg?: number;
};

/** «12 bolsas de 25 kg + 0,3 kg» (función pura en src/lib/presentaciones.ts). */
export { enBolsas } from "@/lib/presentaciones";

export type VistaTaller = Awaited<ReturnType<typeof vistaTaller>>;

type RetiroAbierto = Awaited<ReturnType<typeof obtenerRetirosMaquina>>[number];

/**
 * Retiros abiertos que le corresponden a una producción: los suyos, los de su
 * misma partida (continuidad entre jornadas) y los que se llevaron para ese
 * producto antes de arrancar. El material de otra producción o de otra tanda
 * en cola no se toca (Cambios en Producción, nov. 2026).
 */
export function retirosDeProduccion(retiros: RetiroAbierto[], c: { id: number; productoId: number | null; partidaId: number | null }) {
  return retiros.filter(
    (r) =>
      r.cicloId === c.id ||
      (r.cicloId == null && (r.productoPrevistoId == null || r.productoPrevistoId === c.productoId)) ||
      (r.cicloId != null && c.partidaId != null && r.partidaId === c.partidaId),
  );
}

/**
 * Material a pie de máquina por material, con las bolsas reales (reunión
 * 10/12/2026: «se entregaron 5 de 375 y el sistema mostraba 2 de 750 + 1 de
 * 375»). Lo llevado en kilos se muestra suelto.
 */
function armarPie(retiros: RetiroAbierto[]): MaterialEnMaquina[] {
  const porMp = new Map<number, { nombre: string; esMaster: boolean; lineas: Parameters<typeof bolsasReales>[0] }>();
  for (const r of retiros) {
    for (const l of r.lineas) {
      if (l.anulado || l.saldo.pie <= EPS) continue;
      const a = porMp.get(l.materiaPrimaId) ?? { nombre: nombreCortoMp(l.materiaPrimaNombre), esMaster: l.materiaPrimaTipo === "MASTER", lineas: [] };
      a.lineas.push({ kg: l.saldo.pie, presentacionId: l.presentacionId, presentacion: l.presentacionNombre, kgPres: l.kgPresentacion });
      porMp.set(l.materiaPrimaId, a);
    }
  }
  return [...porMp.entries()].map(([materiaPrimaId, m]) => {
    const real = bolsasReales(m.lineas);
    return {
      materiaPrimaId,
      nombre: m.nombre,
      esMaster: m.esMaster,
      kg: m.lineas.reduce((t, l) => (aGramos(t) + aGramos(l.kg)) / 1000, 0),
      bolsas: fmtBolsasReales(real),
      enBolsas: real.bolsas,
      sueltoKg: real.sueltoKg,
    };
  });
}

/**
 * Cola de una máquina: tandas en cola con máquina asignada, por día, turno y
 * orden. El operario arranca la primera; otra, sólo indicando el motivo.
 */
export async function colaDeMaquina(inyectora: string) {
  return db
    .select({
      id: tanda.id,
      productoId: tanda.productoId,
      productoCodigo: producto.codigo,
      productoDescripcion: producto.descripcion,
      piezasPorGolpe: producto.piezasPorGolpe,
      colorNombre: color.nombre,
      colorHex: color.hex,
      cantidad: sql<number>`${tanda.cantidadPedidos} + ${tanda.cantidadStock}`.mapWith(Number),
      fecha: tanda.fecha,
      turno: tanda.turno,
      observaciones: tanda.observaciones,
    })
    .from(tanda)
    .innerJoin(producto, eq(tanda.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(and(eq(tanda.estado, "PLANIFICADA"), eq(tanda.inyectora, num(inyectora))))
    .orderBy(
      sql`${tanda.fecha} asc nulls last`,
      sql`case ${tanda.turno} when 'MANANA' then 0 when 'TARDE' then 1 when 'NOCHE' then 2 else 3 end`,
      asc(tanda.orden),
      asc(tanda.id),
    )
    .limit(10);
}

/**
 * Pedidos palletizados de una producción o de una tanda (08/12/2026): cuántas
 * piezas van en pallet y para quién, para que el operario no las encaje.
 */
async function palletsDe(filtro: { cicloId?: number; tandaIds?: number[] }) {
  if (filtro.cicloId) {
    const filas = await db
      .select({ pedidoId: pedido.id, cliente: cliente.nombre, piezas: cicloPedido.cantidadAsignada })
      .from(cicloPedido)
      .innerJoin(pedido, eq(cicloPedido.pedidoId, pedido.id))
      .innerJoin(cliente, eq(pedido.clienteId, cliente.id))
      .where(and(eq(cicloPedido.cicloId, filtro.cicloId), eq(pedido.formaEntrega, "PALLET")));
    const [{ hechas }] = await db.select({ hechas: sql<number>`coalesce(sum(${caja.cantidad}), 0)`.mapWith(Number) }).from(caja).where(and(eq(caja.cicloId, filtro.cicloId), eq(caja.esPallet, true)));
    return { pedidos: filas, hechas };
  }
  if (!filtro.tandaIds?.length) return { pedidos: [], hechas: 0 };
  const filas = await db
    .select({ tandaId: tandaPedido.tandaId, pedidoId: pedido.id, cliente: cliente.nombre, piezas: tandaPedido.cantidad })
    .from(tandaPedido)
    .innerJoin(pedido, eq(tandaPedido.pedidoId, pedido.id))
    .innerJoin(cliente, eq(pedido.clienteId, cliente.id))
    .where(and(inArray(tandaPedido.tandaId, filtro.tandaIds), eq(pedido.formaEntrega, "PALLET")));
  return { pedidos: filas, hechas: 0 };
}

/** Todo lo que necesita ver el operario de una inyectora. */
export async function vistaTaller(inyectora: string) {
  const iny = num(inyectora);
  const [prod] = await db
    .select({
      ciclo: cicloProduccion,
      productoCodigo: producto.codigo,
      productoDescripcion: producto.descripcion,
      productoNumero: producto.numero,
      kgPorUnidad: producto.kgPorUnidad,
      coladaKgPorGolpe: producto.coladaKgPorGolpe,
      colorNombre: color.nombre,
      partidaNumero: partidaNexaSql,
    })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .leftJoin(partida, eq(cicloProduccion.partidaId, partida.id))
    .where(and(isNull(cicloProduccion.fechaFin), sqlInyectora(iny)))
    .orderBy(desc(cicloProduccion.id))
    .limit(1);

  const retiros = await obtenerRetirosMaquina({ estado: "ABIERTO", inyectora: iny });
  // Con producción en curso, sólo el material de esa producción; sin ella,
  // todo lo que hay junto a la máquina.
  const pie = armarPie(prod ? retirosDeProduccion(retiros, prod.ciclo) : retiros);

  // Cola de la máquina: la arranca el operario. Para cada tanda, el material
  // que ya se le llevó a pie de máquina.
  const asignadas = await colaDeMaquina(iny);
  const proxima = asignadas[0] ?? null;
  const recetasAsignadas = await recetasDe(asignadas.map((a) => a.productoId));
  const hoy = hoyISO();
  const palletsCola = await palletsDe({ tandaIds: asignadas.map((a) => a.id) });
  const asignadasConReceta = asignadas.map((a) => {
    const rs = recetasAsignadas.get(a.productoId) ?? {};
    const deLaReceta = new Set([...(rs.REGIMEN?.items ?? []), ...(rs.ARRANQUE?.items ?? [])].map((i) => i.materiaPrimaId));
    // Lo que quedó de una producción anterior (reunión 20/11/2026): lo de la
    // receta pasa a esta tanda al arrancar; lo demás lo devuelve Materia prima.
    const resto = armarPie(retiros.filter((r) => r.cicloId != null && r.productoPrevistoId != null && r.productoPrevistoId !== a.productoId));
    return {
      ...a,
      receta: rs.REGIMEN ?? null,
      sePuedeArrancar: !a.fecha || a.fecha <= hoy,
      enPie: armarPie(retiros.filter((r) => r.cicloId == null && r.productoPrevistoId === a.productoId)),
      enPallet: palletsCola.pedidos.filter((p) => "tandaId" in p && p.tandaId === a.id).map((p) => ({ cliente: p.cliente, pedidoId: p.pedidoId, piezas: p.piezas })),
      restoAnterior: resto.filter((m) => deLaReceta.has(m.materiaPrimaId)),
      restoAjeno: resto.filter((m) => !deLaReceta.has(m.materiaPrimaId)),
    };
  });
  // Última producción terminada en la máquina (últimas 12 h): para imprimir sus etiquetas.
  const [terminada] = prod
    ? []
    : await db
        .select({ cicloId: cicloProduccion.id, cajas: sql<number>`(select count(*) from caja where caja.ciclo_id = ${cicloProduccion.id} and caja.es_pallet = false)`.mapWith(Number) })
        .from(cicloProduccion)
        .where(and(sqlInyectora(iny), sql`${cicloProduccion.fechaFin} > now() - interval '12 hours'`))
        .orderBy(desc(cicloProduccion.fechaFin))
        .limit(1);
  if (!prod) return { inyectora: iny, produccion: null, pie, proxima, asignadas: asignadasConReceta, ultimaTerminada: terminada && terminada.cajas > 0 ? terminada : null } as const;

  const c = prod.ciclo;
  const palletsCiclo = await palletsDe({ cicloId: c.id });
  const [turnos, recetas, novedades, cargasTolva, sobrantes, tandaRow] = await Promise.all([
    db
      .select({ t: turnoProduccion, usuarioNombre: usuario.nombre })
      .from(turnoProduccion)
      .innerJoin(usuario, eq(turnoProduccion.operarioId, usuario.id))
      .where(eq(turnoProduccion.cicloId, c.id))
      .orderBy(asc(turnoProduccion.inicio)),
    c.productoId ? recetasDe([c.productoId]) : Promise.resolve(new Map<number, Partial<Record<"REGIMEN" | "ARRANQUE", Receta>>>()),
    db.select().from(novedadMaquina).where(eq(novedadMaquina.cicloId, c.id)).orderBy(desc(novedadMaquina.fecha)).limit(10),
    db
      .select({ mpId: retiroMp.materiaPrimaId, nombre: materiaPrima.nombre, tipo: materiaPrima.tipo, cantidad: movimientoMaquina.cantidad, turnoId: movimientoMaquina.turnoId, fecha: movimientoMaquina.fecha, motivo: movimientoMaquina.motivoExcepcion })
      .from(movimientoMaquina)
      .innerJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
      .innerJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
      .where(and(eq(movimientoMaquina.cicloId, c.id), eq(movimientoMaquina.tipo, "CARGA_TOLVA"), eq(movimientoMaquina.anulado, false))),
    db
      .select({ mpId: movimiento.materiaPrimaId, total: sql<number>`coalesce(sum(${movimiento.cantidad}), 0)`.mapWith(Number) })
      .from(movimiento)
      .innerJoin(movimientoMaquina, eq(movimiento.origenId, movimientoMaquina.id))
      .where(and(eq(movimiento.origen, "TRANSFORMACION"), eq(movimientoMaquina.tipo, "SOBRANTE"), eq(movimientoMaquina.cicloId, c.id), sql`${movimiento.cantidad} < 0`))
      .groupBy(movimiento.materiaPrimaId),
    c.tandaId ? db.select().from(tanda).where(eq(tanda.id, c.tandaId)) : Promise.resolve([]),
  ]);
  // Producto de la producción anterior en la máquina: si cambia, hay limpieza del inyector.
  const [ant] = await db
    .select({ productoId: cicloProduccion.productoId })
    .from(cicloProduccion)
    .where(and(sqlInyectora(iny), ne(cicloProduccion.id, c.id), lte(cicloProduccion.fechaInicio, c.fechaInicio)))
    .orderBy(desc(cicloProduccion.fechaInicio), desc(cicloProduccion.id))
    .limit(1);
  const anteriorProducto = ant?.productoId ?? null;
  const abierto = turnos.find((t) => t.t.estado === "ABIERTO") ?? null;
  const cerrados = turnos.filter((t) => t.t.estado === "CERRADO");
  const ultimo = cerrados.at(-1) ?? null;
  const producido = cerrados.reduce((t, x) => t + (x.t.piezas ?? 0), 0);
  const objetivo = c.cantidadDeseada ?? null;
  const r = c.productoId ? (recetas.get(c.productoId) ?? {}) : {};
  const hayCargas = cargasTolva.length > 0;
  const usarArranque = Boolean(tandaRow[0]?.usarArranque) && !hayCargas && Boolean(r.ARRANQUE);

  const tolvaMap = new Map<number, MaterialEnMaquina>();
  for (const x of cargasTolva) {
    const a = tolvaMap.get(x.mpId) ?? { materiaPrimaId: x.mpId, nombre: nombreCortoMp(x.nombre), esMaster: x.tipo === "MASTER", kg: 0, bolsas: null };
    a.kg = (aGramos(a.kg) + aGramos(Number(x.cantidad))) / 1000;
    tolvaMap.set(x.mpId, a);
  }
  for (const sb of sobrantes) {
    const a = tolvaMap.get(sb.mpId!);
    if (a) a.kg = Math.max(0, (aGramos(a.kg) - aGramos(Math.abs(sb.total))) / 1000);
  }
  const cargasDelTurno = abierto ? cargasTolva.filter((x) => x.turnoId === abierto.t.id) : [];
  const ppg = c.piezasPorGolpe ?? 1;
  const kgPorUnidad = prod.kgPorUnidad != null ? Number(prod.kgPorUnidad) : null;
  const falta = objetivo != null ? Math.max(0, objetivo - producido) : null;
  const golpesFaltantes = falta != null ? Math.ceil(falta / ppg) : null;
  // Contador al que tiene que llegar: golpes del inicio del turno (o del
  // último relevo) + los que faltan. No hay avance en vivo: los golpes se
  // cargan al cerrar el turno.
  const golpesBase = abierto?.t.golpesInicio ?? ultimo?.t.golpesFin ?? c.golpesInicio ?? null;
  // Tolva estimada (sólo informativa): lo cargado menos lo que ya se inyectó.
  const kgCargados = [...tolvaMap.values()].reduce((t, m) => (aGramos(t) + aGramos(m.kg)) / 1000, 0);
  const golpesHechos = c.golpesInicio != null && ultimo?.t.golpesFin != null ? ultimo.t.golpesFin - c.golpesInicio : 0;
  const kgPorGolpe = kgPorUnidad != null ? kgPorUnidad * ppg + Number(prod.coladaKgPorGolpe ?? 0) : null;
  const tolvaEstimadaKg = kgPorGolpe != null ? Math.max(0, Math.round((kgCargados - golpesHechos * kgPorGolpe) * 10) / 10) : null;

  return {
    inyectora: iny,
    proxima,
    asignadas: asignadasConReceta,
    pie,
    ultimaTerminada: null,
    produccion: {
      cicloId: c.id,
      pausada: c.pausada,
      productoId: c.productoId,
      productoCodigo: prod.productoCodigo,
      productoDescripcion: prod.productoDescripcion,
      productoNumero: prod.productoNumero,
      colorNombre: prod.colorNombre,
      partidaNumero: prod.partidaNumero,
      kgPorUnidad,
      piezasPorGolpe: ppg,
      golpesInicioProduccion: c.golpesInicio,
      objetivo,
      producido,
      falta,
      golpesFaltantes,
      contadorObjetivo: golpesBase != null && golpesFaltantes != null ? golpesBase + golpesFaltantes : null,
      // La limpieza del inyector no cuenta como carga de la receta.
      hayCargas: cargasTolva.some((x) => !x.motivo?.startsWith(MOTIVO_LIMPIEZA)),
      cambioDeProducto: anteriorProducto !== c.productoId,
      enPallet: palletsCiclo.pedidos.map((p) => ({ cliente: p.cliente, pedidoId: p.pedidoId, piezas: p.piezas })),
      piezasEnPallet: palletsCiclo.hechas,
      ultimaCarga: cargasTolva.reduce<Date | null>((m, x) => (!m || x.fecha > m ? x.fecha : m), null),
      tolvaEstimadaKg,
      descartePiezas: kgPorUnidad ? Math.round(Number(c.descarteKg ?? 0) / kgPorUnidad) : 0,
      receta: r.REGIMEN ?? null,
      recetaArranque: r.ARRANQUE ?? null,
      usarArranque,
      tolva: [...tolvaMap.values()],
      turnoAbierto: abierto ? { ...abierto.t, usuarioNombre: abierto.usuarioNombre } : null,
      ultimoTurno: ultimo ? { ...ultimo.t, usuarioNombre: ultimo.usuarioNombre } : null,
      cargasDelTurno: cargasDelTurno.length,
      kgCargadosTurno: cargasDelTurno.reduce((t, x) => (aGramos(t) + aGramos(Number(x.cantidad))) / 1000, 0),
      novedades,
      descarteKg: c.descarteKg != null ? Number(c.descarteKg) : 0,
    },
  } as const;
}

/** Inyectoras con producción en curso o una tanda asignada (para elegir máquina). */
export async function inyectorasActivas(): Promise<{ inyectora: string; detalle: string }[]> {
  const enCurso = await db
    .select({ inyectora: cicloProduccion.inyectora, codigo: producto.codigo, colorNombre: color.nombre })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(isNull(cicloProduccion.fechaFin));
  const asignadas = await db
    .select({ inyectora: tanda.inyectora, codigo: producto.codigo, colorNombre: color.nombre })
    .from(tanda)
    .innerJoin(producto, eq(tanda.productoId, producto.id))
    .leftJoin(color, eq(producto.colorId, color.id))
    .where(and(eq(tanda.estado, "PLANIFICADA"), sql`${tanda.inyectora} is not null`))
    .orderBy(asc(tanda.orden));
  const res = new Map<string, string>();
  for (const e of enCurso) res.set(num(e.inyectora), `En producción: ${e.codigo ?? ""} ${e.colorNombre ?? ""}`.trim());
  for (const a of asignadas) if (a.inyectora && !res.has(a.inyectora)) res.set(a.inyectora, `Próxima tanda: ${a.codigo} ${a.colorNombre ?? ""}`.trim());
  return INYECTORAS.filter((i) => res.has(i)).map((i) => ({ inyectora: i, detalle: res.get(i)! }));
}

async function cicloAbierto(tx: Tx | typeof db, cicloId: number) {
  const [c] = await tx.select().from(cicloProduccion).where(eq(cicloProduccion.id, cicloId));
  if (!c) return { error: "Producción no encontrada." } as const;
  if (c.fechaFin) return { error: "La producción ya está cerrada." } as const;
  return { c } as const;
}

// ---------------------------------------------------------------------------
// Turno: inicio con recepción del relevo
// ---------------------------------------------------------------------------

export type TomarTurnoInput = {
  cicloId: number;
  /** Si no se indica, sale de la hora y del esquema de turnos del día. */
  turno?: Turno | null;
  operarioNombre?: string | null;
  golpesInicio?: number | null;
  /** Sólo si hay un turno anterior: el material recibido coincide. */
  recepcionOk?: boolean | null;
  recepcionMotivo?: string | null;
  recepcionDetalle?: string | null;
  token?: string | null;
};

/** Turno que corresponde ahora según el esquema del día (y la asignación del
 *  operario si hay superposición). Null si hay que preguntarlo. */
export async function turnoActual(ahora = new Date(), usuarioId: number | null = null) {
  const o = await opcionesTurno(usuarioId, ahora);
  return o.sugerido ? { turno: o.sugerido.turno, fecha: o.sugerido.fecha } : null;
}

export async function tomarTurno(actor: Actor, input: TomarTurnoInput): Promise<Resultado & { id?: number }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const turno = input.turno ?? (await turnoActual(new Date(), actor.id))?.turno ?? null;
  if (!turno || !["MANANA", "TARDE", "NOCHE"].includes(turno)) {
    return { error: "Ahora hay más de un turno posible (o el esquema del día no está cargado): elegí el turno." };
  }
  return db.transaction(async (tx) => {
    if (input.token) {
      const [ya] = await tx.select({ id: turnoProduccion.id }).from(turnoProduccion).where(eq(turnoProduccion.token, input.token));
      if (ya) return { id: ya.id };
    }
    const r = await cicloAbierto(tx, input.cicloId);
    if ("error" in r) return r;
    const { c } = r;
    // Una sola persona por máquina a la vez: bloquea la producción.
    await tx.select({ id: cicloProduccion.id }).from(cicloProduccion).where(eq(cicloProduccion.id, c.id)).for("update");
    const [abierto] = await tx.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
    if (abierto) return { error: `Hay un turno abierto (${etiquetaTurno(abierto.turno)}) en esta máquina: se cierra antes de tomar el siguiente.` };
    const [anterior] = await tx
      .select()
      .from(turnoProduccion)
      .where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "CERRADO")))
      .orderBy(desc(turnoProduccion.fin))
      .limit(1);
    if (anterior && input.recepcionOk == null) return { error: "Verificá el material que recibís y confirmá si coincide." };
    if (anterior && input.recepcionOk === false && !input.recepcionMotivo?.trim()) return { error: "Elegí el motivo de la diferencia en el material recibido." };
    const golpesInicio = input.golpesInicio ?? anterior?.golpesFin ?? c.golpesInicio ?? null;
    if (golpesInicio != null && (!Number.isInteger(golpesInicio) || golpesInicio < 0)) return { error: "Los golpes tienen que ser un número entero." };
    const [t] = await tx
      .insert(turnoProduccion)
      .values({
        cicloId: c.id,
        inyectora: num(c.inyectora),
        turno,
        operarioId: actor.id,
        operarioNombre: input.operarioNombre?.trim() || null,
        golpesInicio,
        recepcionOk: anterior ? Boolean(input.recepcionOk) : null,
        recepcionMotivo: input.recepcionOk === false ? input.recepcionMotivo!.trim() : null,
        recepcionDetalle: input.recepcionDetalle?.trim() || null,
        token: input.token || null,
      })
      .returning();
    if (anterior && input.recepcionOk === false) {
      await tx.insert(novedadMaquina).values({
        cicloId: c.id,
        turnoId: t.id,
        inyectora: num(c.inyectora),
        tipo: "DIFERENCIA_RELEVO",
        motivo: input.recepcionMotivo!.trim(),
        detalle: input.recepcionDetalle?.trim() || null,
        usuarioId: actor.id,
      });
    }
    return { id: t.id };
  });
}

// ---------------------------------------------------------------------------
// Carga de la receta (un toque) o con excepción
// ---------------------------------------------------------------------------

export type CargarRecetaInput = {
  cicloId: number;
  tipo: "REGIMEN" | "ARRANQUE";
  /**
   * Lo que realmente se cargó, elegido de lo que hay a pie de máquina: bolsas
   * de una presentación (`presentacionId` + `cantidad`) o material suelto en
   * kilos (`presentacionId` null + `kg`: el remanente, reunión 10/12/2026).
   */
  ajustes?: { materiaPrimaId: number; presentacionId: number | null; cantidad?: number; kg?: number | null }[] | null;
  motivoExcepcion?: string | null;
  token?: string | null;
};

type ItemACargar = { materiaPrimaId: number; presentacionId: number | null; cantidad: number; kgPres: number; kg: number; nombre: string; presNombre: string };

/**
 * Ejecuta la carga: por cada material, toma los kg del pie de máquina de esa
 * producción y los pasa a la tolva. Todo o nada: si falta material, no carga
 * nada y lo explica. Nunca descuenta del stock general: el material llega a
 * pie de máquina sólo por un retiro (Cambios en Producción, nov. 2026).
 *
 * Reunión 10/12/2026: la receta repetida (2 de copolímero y 2 de master con
 * una receta de 1 y 1) no es una excepción; se compara en kilos por material,
 * así da igual con qué bolsas se armó. Las bolsas salen primero de las líneas
 * con esa misma bolsa; lo suelto, de lo llevado en kilos y después de una
 * bolsa abierta.
 */
export async function cargarReceta(actor: Actor, input: CargarRecetaInput): Promise<Resultado & { kg?: number; repetido?: boolean; cargas?: number | null }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const [c] = await db.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  if (!c || c.fechaFin) return { error: "No hay una producción en curso en esta máquina." };
  if (!c.productoId) return { error: "La producción no tiene producto." };
  if (c.pausada) return { error: "La producción está pausada: reanudala para cargar la tolva." };
  const receta = (await recetasDe([c.productoId])).get(c.productoId)?.[input.tipo];
  if (!receta) return { error: input.tipo === "ARRANQUE" ? "Este producto no tiene receta de arranque." : "Este producto no tiene receta de carga: pedile al Encargado que la defina." };

  let items: ItemACargar[] = receta.items.map((i) => ({ materiaPrimaId: i.materiaPrimaId, presentacionId: i.presentacionId, cantidad: i.cantidad, kgPres: i.kgPresentacion, kg: kgDe(i.cantidad, i.kgPresentacion), nombre: i.materiaPrimaNombre, presNombre: i.presentacionNombre }));
  const planKg = new Map<number, number>();
  for (const i of receta.items) planKg.set(i.materiaPrimaId, (aGramos(planKg.get(i.materiaPrimaId) ?? 0) + aGramos(i.kg)) / 1000);
  let excepcion = false;
  let multiplo: number | null = 1;
  if (input.ajustes && input.ajustes.length) {
    const presIds = input.ajustes.map((a) => a.presentacionId).filter((x): x is number => x != null);
    const pres = presIds.length ? await db.select().from(presentacionMp).where(inArray(presentacionMp.id, presIds)) : [];
    const mps = await db.select({ id: materiaPrima.id, nombre: materiaPrima.nombre, tipo: materiaPrima.tipo }).from(materiaPrima).where(inArray(materiaPrima.id, input.ajustes.map((a) => a.materiaPrimaId)));
    for (const a of input.ajustes) {
      if (a.presentacionId == null) {
        if (a.kg != null && (!Number.isFinite(a.kg) || a.kg < 0)) return { error: "Lo suelto va en kilos o gramos, mayor o igual a cero." };
      } else if (!Number.isFinite(a.cantidad) || a.cantidad! < 0 || Math.abs(a.cantidad! * 2 - Math.round(a.cantidad! * 2)) > 1e-9) {
        return { error: "Las cantidades van en bolsas enteras o medias." };
      }
    }
    const nuevos: ItemACargar[] = [];
    for (const a of input.ajustes) {
      const mp = mps.find((m) => m.id === a.materiaPrimaId);
      if (!mp) return { error: "Material inexistente." };
      if (a.presentacionId == null) {
        if ((a.kg ?? 0) > 0) nuevos.push({ materiaPrimaId: mp.id, presentacionId: null, cantidad: 0, kgPres: 0, kg: Math.round(a.kg! * 1000) / 1000, nombre: mp.nombre, presNombre: "" });
        continue;
      }
      const p = pres.find((x) => x.id === a.presentacionId);
      if (!p) return { error: "Presentación inexistente." };
      if ((a.cantidad ?? 0) > 0) nuevos.push({ materiaPrimaId: mp.id, presentacionId: p.id, cantidad: a.cantidad!, kgPres: Number(p.kg), kg: kgDe(a.cantidad!, Number(p.kg)), nombre: mp.nombre, presNombre: p.nombre });
    }
    // Hasta 4 bolsas por carga en el mezclador, sin contar el master: con la
    // receta repetida el tope es por carga.
    const cargado = new Map<number, number>();
    for (const n of nuevos) cargado.set(n.materiaPrimaId, (aGramos(cargado.get(n.materiaPrimaId) ?? 0) + aGramos(n.kg)) / 1000);
    multiplo = multiploDeReceta(planKg, cargado);
    const bolsas = nuevos.filter((n) => n.presentacionId != null && mps.find((m) => m.id === n.materiaPrimaId)?.tipo !== "MASTER").reduce((t, n) => t + n.cantidad, 0);
    if (bolsas > BOLSAS_MAX_POR_CARGA * (multiplo ?? 1) + 1e-9) return { error: `En cada carga entran hasta ${BOLSAS_MAX_POR_CARGA} bolsas en el mezclador (sin contar el master).` };
    excepcion = multiplo == null;
    if (excepcion && !input.motivoExcepcion?.trim()) return { error: "Cargaste distinto de la receta: elegí el motivo." };
    items = nuevos;
  }
  if (items.length === 0) return { error: "No hay nada para cargar. Si falta material, tocá «Pedir material»." };

  const ub = await ubicacionesMp();
  const motivo = excepcion ? input.motivoExcepcion!.trim() : null;
  const obs = excepcion ? null : `Receta ${input.tipo === "ARRANQUE" ? "de arranque" : "de régimen"}${multiplo && multiplo > 1 ? ` × ${multiplo}` : ""}`;
  // Líneas a pie de máquina de esta producción: se leen antes de la
  // transacción; cada carga vuelve a bloquear y validar su línea adentro.
  const retiros = retirosDeProduccion(await obtenerRetirosMaquina({ estado: "ABIERTO", inyectora: num(c.inyectora) }), c);
  return db
    .transaction(async (tx) => {
      if (input.token) {
        const [ya] = await tx.select({ id: movimientoMaquina.id }).from(movimientoMaquina).where(eq(movimientoMaquina.token, `${input.token}:0`));
        if (ya) return { repetido: true };
      }
      const [turno] = await tx.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
      if (!turno) throw new ErrorCarga("Tomá el turno antes de cargar la tolva.");
      // Saldo de cada línea a pie de máquina (se descuenta a medida que se carga).
      const lineas = retiros
        .slice()
        .sort((a, b) => a.id - b.id)
        .flatMap((r) => r.lineas)
        .filter((l) => !l.anulado && l.saldo.pie > EPS)
        .map((l) => ({ id: l.id, mpId: l.materiaPrimaId, presentacionId: l.presentacionId, pie: l.saldo.pie }));
      let n = 0;
      let total = 0;
      // Primero las bolsas (necesitan su línea), después lo suelto.
      for (const it of [...items].sort((a, b) => Number(a.presentacionId == null) - Number(b.presentacionId == null))) {
        const delMp = lineas.filter((l) => l.mpId === it.materiaPrimaId && l.pie > EPS);
        const nombre = nombreCortoMp(it.nombre);
        let orden: typeof delMp;
        if (it.presentacionId != null && input.ajustes?.length) {
          // Bolsas elegidas de lo que hay: de las líneas con esa bolsa y, si no
          // alcanzan, de lo llevado en kilos (no de otra bolsa).
          orden = [...delMp.filter((l) => l.presentacionId === it.presentacionId), ...delMp.filter((l) => l.presentacionId == null)];
          const hay = orden.reduce((t, l) => (aGramos(t) + aGramos(l.pie)) / 1000, 0);
          if (it.kg > hay + EPS) {
            const enteras = Math.floor(aGramos(hay) / aGramos(it.kgPres) + 1e-9);
            throw new ErrorCarga(`A pie de máquina ${enteras === 1 ? "hay 1" : `hay ${enteras}`} de ${it.presNombre.toLowerCase()} de ${nombre} y elegiste ${fmtPresentacion(it.cantidad, it.presNombre)}.`);
          }
        } else {
          // Lo suelto sale de lo llevado en kilos y después de una bolsa abierta;
          // la receta, primero de su misma bolsa.
          const prio = (l: (typeof delMp)[number]) => (it.presentacionId != null ? (l.presentacionId === it.presentacionId ? 0 : l.presentacionId == null ? 1 : 2) : l.presentacionId == null ? 0 : 1);
          orden = delMp.slice().sort((a, b) => prio(a) - prio(b));
          const hay = orden.reduce((t, l) => (aGramos(t) + aGramos(l.pie)) / 1000, 0);
          if (it.kg > hay + EPS) {
            const n = (x: number) => new Intl.NumberFormat("es-AR").format(x);
            throw new ErrorCarga(`A pie de máquina hay ${n(hay)} kg de ${nombre} y la carga pide ${n(it.kg)} kg. Pedí material, o cargá lo que hay eligiendo las bolsas.`);
          }
        }
        let resta = it.kg;
        for (const l of orden) {
          if (resta <= EPS) break;
          const toma = Math.min(resta, l.pie);
          await cargarEnTolvaTx(
            tx,
            actor,
            {
              retiroMpId: l.id,
              cantidadKg: Math.round(toma * 1000) / 1000,
              cicloId: c.id,
              turnoId: turno.id,
              token: input.token ? `${input.token}:${n}` : null,
              planificadoKg: excepcion ? (planKg.get(it.materiaPrimaId) ?? 0) : null,
              motivoExcepcion: motivo,
              observaciones: obs,
            },
            ub,
          );
          n++;
          l.pie = (aGramos(l.pie) - aGramos(toma)) / 1000;
          resta = (aGramos(resta) - aGramos(toma)) / 1000;
        }
        total = (aGramos(total) + aGramos(it.kg)) / 1000;
      }
      if (excepcion) {
        await tx.insert(novedadMaquina).values({
          cicloId: c.id,
          turnoId: turno.id,
          inyectora: num(c.inyectora),
          tipo: "CARGA_DISTINTA",
          motivo: motivo!,
          detalle: `Receta: ${receta.items.map((i) => `${i.texto} ${i.materiaPrimaNombre}`).join(" + ")} · Cargado: ${items.map((i) => `${i.presentacionId != null ? fmtPresentacion(i.cantidad, i.presNombre) : `${fmtPeso(i.kg)} suelto`} ${i.nombre}`).join(" + ")}`,
          usuarioId: actor.id,
        });
      }
      return { kg: total, cargas: multiplo };
    })
    .catch((e) => {
      if (e instanceof ErrorCarga || e instanceof ErrorStock) return { error: e.message };
      throw e;
    });
}

/** "No pude cargar" o una interrupción: queda para el Encargado y el turno siguiente. */
export async function registrarNovedad(
  actor: Actor,
  input: { cicloId: number; tipo: "NO_CARGA" | "INTERRUPCION"; motivo: string; detalle?: string | null },
): Promise<Resultado> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  if (!input.motivo?.trim()) return { error: "Elegí el motivo." };
  const r = await cicloAbierto(db, input.cicloId);
  if ("error" in r) return r;
  const [turno] = await db.select({ id: turnoProduccion.id }).from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, r.c.id), eq(turnoProduccion.estado, "ABIERTO")));
  await db.insert(novedadMaquina).values({
    cicloId: r.c.id,
    turnoId: turno?.id ?? null,
    inyectora: num(r.c.inyectora),
    tipo: input.tipo,
    motivo: input.motivo.trim(),
    detalle: input.detalle?.trim() || null,
    usuarioId: actor.id,
  });
  return {};
}

// ---------------------------------------------------------------------------
// Cierre de turno (relevo) y cierre de producción
// ---------------------------------------------------------------------------

export type CerrarTurnoInput = {
  cicloId: number;
  golpesFin: number;
  /** Piezas descartadas en el turno: el sistema calcula los kg con el peso por
   *  pieza (Cambios en Producción, nov. 2026: el operario cuenta piezas). */
  descartePiezas?: number | null;
  motivoInterrupcion?: string | null;
  observaciones?: string | null;
  /** Foto del material a pie de máquina y en tolva al cerrar (lo calcula el sistema). */
  materialAlCierre?: string | null;
};

async function cerrarTurnoTx(tx: Tx, actor: Actor, input: CerrarTurnoInput) {
  const [c] = await tx.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId)).for("update");
  if (!c || c.fechaFin) return { error: "La producción ya está cerrada." } as const;
  const [t] = await tx.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO"))).for("update");
  if (!t) return { error: "No hay un turno abierto en esta máquina." } as const;
  if (!Number.isInteger(input.golpesFin) || input.golpesFin < 0) return { error: "Los golpes tienen que ser un número entero." } as const;
  if (t.golpesInicio != null && input.golpesFin < t.golpesInicio) {
    return { error: `Los golpes al cierre (${input.golpesFin}) no pueden ser menores que al inicio del turno (${t.golpesInicio}).` } as const;
  }
  const piezas = t.golpesInicio != null ? (input.golpesFin - t.golpesInicio) * (c.piezasPorGolpe ?? 1) : null;
  const descartadas = input.descartePiezas ?? 0;
  if (!Number.isInteger(descartadas) || descartadas < 0) return { error: "El descarte va en piezas: un número entero (0 o más)." } as const;
  if (piezas != null && descartadas > piezas) return { error: `El descarte (${descartadas}) no puede superar las piezas del turno (${piezas}).` } as const;
  let descarte = 0;
  if (descartadas > 0) {
    const [pr] = c.productoId ? await tx.select({ kg: producto.kgPorUnidad }).from(producto).where(eq(producto.id, c.productoId)) : [];
    const kgPieza = pr?.kg != null ? Number(pr.kg) : 0;
    if (!(kgPieza > 0)) return { error: "El producto no tiene peso por pieza para registrar el descarte: avisale al Encargado." } as const;
    descarte = Math.round(descartadas * kgPieza * 1000) / 1000;
  }
  const interrupcion = input.motivoInterrupcion && input.motivoInterrupcion !== "Sin interrupciones" ? input.motivoInterrupcion.trim() : null;
  await tx
    .update(turnoProduccion)
    .set({ estado: "CERRADO", fin: new Date(), golpesFin: input.golpesFin, piezas, descarteKg: String(descarte), motivoInterrupcion: interrupcion, observaciones: input.observaciones?.trim() || null, materialAlCierre: input.materialAlCierre ?? null, cerradoPorId: actor.id })
    .where(eq(turnoProduccion.id, t.id));
  await tx
    .update(cicloProduccion)
    .set({ descarteKg: sql`coalesce(${cicloProduccion.descarteKg}, 0) + ${descarte}` })
    .where(eq(cicloProduccion.id, c.id));
  if (interrupcion) {
    await tx.insert(novedadMaquina).values({ cicloId: c.id, turnoId: t.id, inyectora: num(c.inyectora), tipo: "INTERRUPCION", motivo: interrupcion, detalle: input.observaciones?.trim() || null, usuarioId: actor.id });
  }
  // Las cajas completas del turno entran a stock y quedan para imprimir.
  const { cajas, enPallet } = await cerrarCajasDelTurno(tx, { cicloId: c.id, turnoId: t.id, usuarioId: actor.id });
  return { piezas, cajas, enPallet, turnoId: t.id } as const;
}

/** Texto con el material que queda: «A pie de máquina: …; en tolva: …». */
async function fotoMaterial(cicloId: number): Promise<string | null> {
  const [c] = await db.select({ inyectora: cicloProduccion.inyectora }).from(cicloProduccion).where(eq(cicloProduccion.id, cicloId));
  if (!c) return null;
  const v = await vistaTaller(c.inyectora);
  const t = (l: readonly MaterialEnMaquina[]) => l.map((m) => `${m.nombre} ${m.bolsas ?? fmtPeso(m.kg, { gramos: m.esMaster })}`).join(", ") || "nada";
  return `A pie de máquina: ${t(v.pie)}. En tolva: ${t(v.produccion?.tolva ?? [])}.`;
}

export async function cerrarTurno(actor: Actor, input: CerrarTurnoInput): Promise<Resultado & { piezas?: number | null; cajas?: number; enPallet?: number; turnoId?: number }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const foto = await fotoMaterial(input.cicloId);
  const r = await db.transaction((tx) => cerrarTurnoTx(tx, actor, { ...input, materialAlCierre: input.materialAlCierre ?? foto }));
  return "error" in r ? { error: r.error } : { piezas: r.piezas, cajas: r.cajas, enPallet: r.enPallet, turnoId: r.turnoId };
}

/**
 * Cierre definitivo de la producción desde la máquina: cierra el turno abierto
 * (si lo hay) y la producción. Piezas = golpes; el descarte se carga en piezas
 * por turno (se guarda en kg con el peso por pieza); entra a stock lo bueno.
 * Rebarba y scrap en kg.
 */
export async function cerrarProduccionTaller(
  actor: Actor,
  input: {
    cicloId: number;
    golpesFin?: number | null;
    /** Piezas descartadas en el último turno. */
    descartePiezas?: number | null;
    rebarbaKg?: number | null;
    scrapKg?: number | null;
    cerrarPartida?: boolean;
    observaciones?: string | null;
    /** Material mezclado que se baja de la tolva al terminar: queda a pie de
     *  máquina con su código (null = el de esa mezcla, que se crea si no existe). */
    sobrante?: { materiaPrimaDestinoId: number | null; kg: number } | null;
  },
): Promise<Resultado & { piezasAStock?: number; cajas?: number; enPallet?: number; sobrante?: string }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const [c0] = await db.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  if (!c0 || c0.fechaFin) return { error: "La producción ya está cerrada." };
  let sobranteTxt: string | null = null;
  if (input.sobrante && input.sobrante.kg > 0) {
    // Antes de registrar el sobrante, lo que haría fallar el cierre (así un
    // reintento no lo registra dos veces).
    const [ab] = await db.select({ id: turnoProduccion.id }).from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c0.id), eq(turnoProduccion.estado, "ABIERTO")));
    if (ab && input.golpesFin == null) return { error: "Indicá los golpes de la máquina al terminar." };
    // El sobrante se registra al cierre (no en la carga en tolva).
    // Queda asociado al último retiro abierto del que se cargó (la cuenta del
    // sobrante es sobre toda la producción, aunque haya cargado de varios retiros).
    const [ret] = await db
      .select({ id: movimientoMaquina.retiroMaquinaId })
      .from(movimientoMaquina)
      .innerJoin(retiroMaquina, eq(movimientoMaquina.retiroMaquinaId, retiroMaquina.id))
      .where(and(eq(movimientoMaquina.cicloId, c0.id), eq(movimientoMaquina.tipo, "CARGA_TOLVA"), eq(movimientoMaquina.anulado, false)))
      .orderBy(sql`${retiroMaquina.estado} = 'ABIERTO' desc`, desc(movimientoMaquina.id))
      .limit(1);
    if (!ret) return { error: "No hay material cargado en tolva en esta producción: no hay sobrante que registrar." };
    const sb = await registrarSobrante(actor, { retiroMaquinaId: ret.id, materiaPrimaDestinoId: input.sobrante.materiaPrimaDestinoId, cantidadKg: input.sobrante.kg, cicloId: c0.id, composicionDeCiclo: true });
    if (sb.error) return { error: sb.error };
    sobranteTxt = sb.codigo ?? null;
  }
  const [abierto] = await db.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c0.id), eq(turnoProduccion.estado, "ABIERTO")));
  if (abierto) {
    if (input.golpesFin == null) return { error: "Indicá los golpes de la máquina al terminar." };
    const r = await db.transaction((tx) => cerrarTurnoTx(tx, actor, { cicloId: c0.id, golpesFin: input.golpesFin!, descartePiezas: input.descartePiezas }));
    if ("error" in r) return { error: r.error };
  }
  const [c] = await db.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  const [ult] = await db
    .select({ golpesFin: turnoProduccion.golpesFin })
    .from(turnoProduccion)
    .where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "CERRADO")))
    .orderBy(desc(turnoProduccion.fin))
    .limit(1);
  const golpesFin = input.golpesFin ?? ult?.golpesFin ?? null;
  if (golpesFin == null) return { error: "Indicá los golpes de la máquina al terminar." };
  const [prod] = c.productoId ? await db.select({ kg: producto.kgPorUnidad }).from(producto).where(eq(producto.id, c.productoId)) : [];
  const kgPieza = prod?.kg != null && Number(prod.kg) > 0 ? Number(prod.kg) : null;
  const producidas = c.golpesInicio != null ? (golpesFin - c.golpesInicio) * (c.piezasPorGolpe ?? 1) : null;
  if (producidas == null) return { error: "La producción no tiene golpes de inicio: la cierra el Encargado desde Producción." };
  const descarteKg = Number(c.descarteKg ?? 0);
  if (descarteKg > 0 && !kgPieza) return { error: "El producto no tiene peso por pieza para convertir el descarte: la cierra el Encargado desde Producción." };
  const descartadas = kgPieza ? Math.min(producidas, Math.round(descarteKg / kgPieza)) : 0;
  const aStock = Math.max(0, producidas - descartadas);
  const r = await cerrarCiclo(c.id, {
    golpesFin,
    piezasDescartadas: descartadas,
    piezasEntregadas: aStock,
    coladaKg: null,
    rebarbaKg: input.rebarbaKg != null ? String(input.rebarbaKg) : null,
    scrapKg: input.scrapKg != null ? String(input.scrapKg) : null,
    cambioCicloCausa: null,
    observaciones: input.observaciones ?? null,
    cerrarPartida: Boolean(input.cerrarPartida),
    usuarioId: actor.id,
  });
  if (r.error) return r;
  const [{ cajas }] = await db.select({ cajas: sql<number>`count(*)`.mapWith(Number) }).from(caja).where(and(eq(caja.cicloId, c.id), eq(caja.esPallet, false)));
  const [{ enPallet }] = await db.select({ enPallet: sql<number>`coalesce(sum(${caja.cantidad}), 0)`.mapWith(Number) }).from(caja).where(and(eq(caja.cicloId, c.id), eq(caja.esPallet, true)));
  return { piezasAStock: aStock, cajas, enPallet, sobrante: sobranteTxt ?? undefined };
}

/** El turno abierto de una producción, si hay. */
export async function turnoAbiertoDe(cicloId: number) {
  const [t] = await db.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, cicloId), eq(turnoProduccion.estado, "ABIERTO")));
  return t ?? null;
}

/** Turnos y novedades recientes (para el Encargado y Materia prima). */
/**
 * «Revisado / OK» del Encargado (reunión 10/11/2026): vio que estén las cajas
 * del turno, sin escanearlas. No cambia el stock; queda quién y cuándo.
 */
export async function revisarTurno(actor: Actor, turnoId: number): Promise<Resultado> {
  if (!puedeCancelarProduccion(actor.rol)) return { error: "La revisión del turno la hace el Encargado o Supervisión." };
  const [t] = await db.select().from(turnoProduccion).where(eq(turnoProduccion.id, turnoId));
  if (!t) return { error: "Turno no encontrado." };
  if (t.estado !== "CERRADO") return { error: "El turno todavía está abierto." };
  if (t.revisadoEn) return {};
  await db.update(turnoProduccion).set({ revisadoPorId: actor.id, revisadoEn: new Date() }).where(eq(turnoProduccion.id, turnoId));
  return {};
}

/** Reimpresión de la etiqueta de una caja: sólo Encargado o Supervisión, con
 *  motivo. No crea cajas ni toca el stock; queda en el historial. */
export async function registrarReimpresion(actor: Actor, cajaId: number, motivo: string | null): Promise<Resultado> {
  if (!puedeCancelarProduccion(actor.rol)) return { error: "Reimprimir una etiqueta le corresponde al Encargado." };
  if (!motivo?.trim()) return { error: "Indicá por qué se reimprime." };
  const [c] = await db.select({ id: caja.id, codigo: sql<string>`coalesce(${caja.codigoEtiqueta}, ${caja.codigoBarra})` }).from(caja).where(eq(caja.id, cajaId));
  if (!c) return { error: "Caja no encontrada." };
  await db.transaction((tx) => registrarCambios(tx, actor.id, [{ entidad: "caja", entidadId: c.id, campo: "reimpresión de etiqueta", anterior: null, nuevo: c.codigo, motivo: motivo.trim() }]));
  return {};
}

/** Turnos que pasaron cajas a stock y el Encargado todavía no revisó. */
export async function turnosSinRevisar(): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(turnoProduccion)
    .where(and(eq(turnoProduccion.estado, "CERRADO"), isNull(turnoProduccion.revisadoEn), sql`exists (select 1 from caja where caja.turno_id = ${turnoProduccion.id})`));
  return n;
}

export async function relevosRecientes(limite = 30) {
  const revisor = alias(usuario, "revisor");
  const turnos = await db
    .select({
      t: turnoProduccion,
      usuarioNombre: usuario.nombre,
      productoCodigo: producto.codigo,
      revisadoPorNombre: revisor.nombre,
      // Cajas que el turno pasó a stock: sólo esos turnos se revisan (reunión 20/11/2026).
      cajas: sql<number>`(select count(*) from caja where caja.turno_id = ${turnoProduccion.id} and caja.es_pallet = false)`.mapWith(Number),
      // Reunión 10/12/2026: lo palletizado se revisa como pallet, no como caja.
      pallets: sql<number>`(select count(*) from caja where caja.turno_id = ${turnoProduccion.id} and caja.es_pallet = true)`.mapWith(Number),
    })
    .from(turnoProduccion)
    .leftJoin(revisor, eq(turnoProduccion.revisadoPorId, revisor.id))
    .innerJoin(usuario, eq(turnoProduccion.operarioId, usuario.id))
    .innerJoin(cicloProduccion, eq(turnoProduccion.cicloId, cicloProduccion.id))
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .orderBy(desc(turnoProduccion.inicio))
    .limit(limite);
  const novedades = await db
    .select({
      n: novedadMaquina,
      usuarioNombre: usuario.nombre,
      // Fin de una pausa: la reanudación siguiente de esa producción (reunión
      // 20/11/2026: «no te dice cuánto duró la pausa»).
      finPausa: sql<string | null>`case when ${novedadMaquina.motivo} like 'Pausa:%' then (
        select min(ep.fecha) from evento_produccion ep
        where ep.ciclo_id = ${novedadMaquina.cicloId} and ep.tipo = 'REANUDACION' and ep.fecha >= ${novedadMaquina.fecha}
      ) end`,
    })
    .from(novedadMaquina)
    .innerJoin(usuario, eq(novedadMaquina.usuarioId, usuario.id))
    .orderBy(desc(novedadMaquina.fecha))
    .limit(limite);
  // Diferencias entre lo planificado (receta) y lo cargado.
  const excepciones = await db
    .select({
      id: movimientoMaquina.id,
      fecha: movimientoMaquina.fecha,
      cicloId: movimientoMaquina.cicloId,
      cantidad: movimientoMaquina.cantidad,
      planificado: movimientoMaquina.planificadoKg,
      motivo: movimientoMaquina.motivoExcepcion,
      mp: materiaPrima.nombre,
      usuarioNombre: usuario.nombre,
    })
    .from(movimientoMaquina)
    .innerJoin(usuario, eq(movimientoMaquina.usuarioId, usuario.id))
    .leftJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
    .leftJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
    .where(and(sql`${movimientoMaquina.motivoExcepcion} is not null`, eq(movimientoMaquina.anulado, false)))
    .orderBy(desc(movimientoMaquina.fecha))
    .limit(limite);
  return { turnos, novedades, excepciones };
}

// ---------------------------------------------------------------------------
// Inicio, pausa, reanudación y cancelación (listado de mejoras)
// ---------------------------------------------------------------------------

/**
 * El operario inicia la tanda que el Encargado le asignó a su máquina: anota
 * los golpes de inicio y el sistema abre la producción y su turno (turno según
 * la hora; operario = usuario autenticado). Las piezas por golpe vienen del
 * producto.
 */
export async function iniciarTandaAsignada(
  actor: Actor,
  input: { tandaId: number; golpesInicio: number | null; operarioNombre?: string | null; turno?: Turno | null; motivo?: string | null },
): Promise<Resultado & { cicloId?: number }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const motivo = input.motivo?.trim() || null;
  // Arranca el operario. Si no tiene el celular, el Encargado puede arrancar en
  // su nombre, con motivo (Cambios en Producción, nov. 2026).
  const enNombre = actor.rol !== "OPERARIO";
  if (enNombre && !input.operarioNombre?.trim()) return { error: "Elegí qué operario está en la máquina." };
  if (enNombre && !motivo) return { error: "Indicá por qué arrancás en nombre del operario." };
  const [td] = await db.select({ inyectora: tanda.inyectora }).from(tanda).where(eq(tanda.id, input.tandaId));
  const cola = td?.inyectora ? await colaDeMaquina(td.inyectora) : [];
  const fueraDeOrden = cola.length > 0 && cola[0].id !== input.tandaId;
  if (fueraDeOrden && !motivo) return { error: "Esa tanda no es la primera de la cola: indicá el motivo para arrancarla antes." };
  const turno = input.turno ?? (await turnoActual(new Date(), actor.id))?.turno ?? null;
  if (!turno) return { error: "Ahora hay más de un turno posible (o el esquema del día no está cargado en Producción → Turnos y operarios): elegí el turno." };
  const detalle = [fueraDeOrden ? "fuera de orden" : null, enNombre ? `en nombre de ${input.operarioNombre!.trim()}` : null].filter(Boolean).join(", ");
  const r = await iniciarProduccionDeTanda(actor, input.tandaId, { golpesInicio: input.golpesInicio, motivo: detalle ? `Arranque ${detalle}: ${motivo}` : null });
  if (r.error || !r.cicloId) return { error: r.error ?? "No se pudo iniciar la producción." };
  const t = await tomarTurno(actor, { cicloId: r.cicloId, turno, golpesInicio: input.golpesInicio, operarioNombre: input.operarioNombre });
  if (t.error) return { error: t.error, cicloId: r.cicloId };
  if (detalle) {
    // Queda a la vista del Encargado en Producción → Relevos y novedades.
    await db.insert(novedadMaquina).values({ cicloId: r.cicloId, turnoId: t.id ?? null, inyectora: td!.inyectora!, tipo: "INTERRUPCION", motivo: `Arranque ${detalle}`, detalle: motivo, usuarioId: actor.id });
  }
  return { cicloId: r.cicloId };
}

export const MOTIVO_LIMPIEZA = "Limpieza del inyector";

/**
 * Material para limpiar el inyector en el cambio de color o de modelo
 * (listado del 7/11): el operario elige el material de lo que hay a pie de
 * máquina y los kg. Entra a la tolva como una carga marcada «limpieza», así se
 * consume en esta producción y queda a la vista del Encargado.
 */
export async function registrarLimpieza(actor: Actor, input: { cicloId: number; materiaPrimaId: number; kg: number; detalle?: string | null; token?: string | null }): Promise<Resultado> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  if (!Number.isFinite(input.kg) || input.kg <= 0) return { error: "Indicá cuántos kg usaste para limpiar." };
  const [c] = await db.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  if (!c || c.fechaFin) return { error: "No hay una producción en curso en esta máquina." };
  const retiros = retirosDeProduccion(await obtenerRetirosMaquina({ estado: "ABIERTO", inyectora: num(c.inyectora) }), c);
  const lineas = retiros.flatMap((r) => r.lineas).filter((l) => l.materiaPrimaId === input.materiaPrimaId && !l.anulado && l.saldo.pie > EPS).sort((a, b) => a.id - b.id);
  const hay = lineas.reduce((t, l) => (aGramos(t) + aGramos(l.saldo.pie)) / 1000, 0);
  if (input.kg > hay + EPS) return { error: `A pie de máquina hay ${new Intl.NumberFormat("es-AR").format(hay)} kg de ese material.` };
  const ub = await ubicacionesMp();
  const motivo = `${MOTIVO_LIMPIEZA} (cambio de color o modelo)`;
  return db
    .transaction(async (tx) => {
      const [turno] = await tx.select().from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
      if (!turno) throw new ErrorCarga("Recibí la máquina antes de registrar la limpieza.");
      let resta = input.kg;
      let n = 0;
      for (const l of lineas) {
        if (resta <= EPS) break;
        const toma = Math.min(resta, l.saldo.pie);
        await cargarEnTolvaTx(tx, actor, { retiroMpId: l.id, cantidadKg: Math.round(toma * 1000) / 1000, cicloId: c.id, turnoId: turno.id, token: input.token ? `${input.token}:${n}` : null, motivoExcepcion: motivo, observaciones: input.detalle?.trim() || null }, ub);
        n++;
        resta = (aGramos(resta) - aGramos(toma)) / 1000;
      }
      await tx.insert(novedadMaquina).values({ cicloId: c.id, turnoId: turno.id, inyectora: num(c.inyectora), tipo: "CARGA_DISTINTA", motivo: MOTIVO_LIMPIEZA, detalle: `${input.kg} kg${input.detalle?.trim() ? ` · ${input.detalle.trim()}` : ""}`, usuarioId: actor.id });
      return {};
    })
    .catch((e) => {
      if (e instanceof ErrorCarga || e instanceof ErrorStock) return { error: e.message };
      throw e;
    });
}

export const MOTIVO_PEDIDO_MATERIAL = "Pedido de material";

/**
 * «Pedir material» (cambios del 23/11/2026): el operario elige qué y cuánto
 * necesita, en bolsas. Le llega al Encargado, que da el OK (recién ahí le
 * llega a Materia prima por Avisos) o lo descarta. Queda pendiente hasta que
 * se lleva el material a esa máquina.
 */
export async function pedirMaterial(
  actor: Actor,
  input: { cicloId: number; items?: { materiaPrimaId: number; presentacionId: number; cantidad: number }[] | null },
): Promise<Resultado & { yaPedido?: boolean }> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  const r = await cicloAbierto(db, input.cicloId);
  if ("error" in r) return r;
  const { c } = r;
  const pendientes = await pedidosDeMaterialPendientes();
  if (pendientes.some((p) => p.n.cicloId === c.id)) return { yaPedido: true };
  const items = (input.items ?? []).filter((i) => i.cantidad > 0);
  if (items.length === 0) return { error: "Elegí qué material necesitás." };
  if (items.some((i) => !Number.isFinite(i.cantidad) || Math.abs(i.cantidad * 2 - Math.round(i.cantidad * 2)) > 1e-9)) return { error: "Las cantidades van en bolsas enteras o medias." };
  const pres = await db.select().from(presentacionMp).where(inArray(presentacionMp.id, items.map((i) => i.presentacionId)));
  const mps = await db.select({ id: materiaPrima.id, nombre: materiaPrima.nombre }).from(materiaPrima).where(inArray(materiaPrima.id, items.map((i) => i.materiaPrimaId)));
  const pedido = items.map((i) => {
    const p = pres.find((x) => x.id === i.presentacionId);
    const kg = kgDe(i.cantidad, Number(p?.kg ?? 0));
    return { ...i, kg, texto: `${fmtPresentacion(i.cantidad, p?.nombre ?? "")} ${nombreCortoMp(mps.find((m) => m.id === i.materiaPrimaId)?.nombre ?? "")}` };
  });
  if (pedido.some((x) => !(x.kg > 0))) return { error: "Presentación inexistente." };
  const [prod] = c.productoId ? await db.select({ codigo: producto.codigo, color: color.nombre }).from(producto).leftJoin(color, eq(producto.colorId, color.id)).where(eq(producto.id, c.productoId)) : [];
  const [turno] = await db.select({ id: turnoProduccion.id }).from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
  await db.insert(novedadMaquina).values({
    cicloId: c.id,
    turnoId: turno?.id ?? null,
    inyectora: num(c.inyectora),
    tipo: "NO_CARGA",
    motivo: MOTIVO_PEDIDO_MATERIAL,
    detalle: `${prod?.codigo ?? ""} ${prod?.color ?? ""}`.trim() + ` · pide: ${pedido.map((x) => x.texto).join(" + ")}`,
    pedido,
    usuarioId: actor.id,
  });
  return {};
}

/** Pedidos de material sin atender: producción en curso, no descartados y
 *  ningún retiro a esa máquina después del pedido. */
export async function pedidosDeMaterialPendientes(opciones: { soloAvisados?: boolean } = {}) {
  return db
    .select({ n: novedadMaquina, usuarioNombre: usuario.nombre })
    .from(novedadMaquina)
    .innerJoin(cicloProduccion, eq(novedadMaquina.cicloId, cicloProduccion.id))
    .innerJoin(usuario, eq(novedadMaquina.usuarioId, usuario.id))
    .where(
      and(
        eq(novedadMaquina.motivo, MOTIVO_PEDIDO_MATERIAL),
        isNull(cicloProduccion.fechaFin),
        isNull(novedadMaquina.descartadoEn),
        opciones.soloAvisados ? sql`${novedadMaquina.avisadoMpEn} is not null` : undefined,
        sql`not exists (select 1 from retiro_maquina rm where rm.inyectora = ${novedadMaquina.inyectora} and rm.creado_en > ${novedadMaquina.fecha})`,
      ),
    )
    .orderBy(desc(novedadMaquina.fecha));
}

/** El Encargado da el OK al pedido del operario: le llega a Materia prima. */
export async function avisarPedidoMaterial(actor: Actor, novedadId: number): Promise<Resultado> {
  if (!puedeCancelarProduccion(actor.rol)) return { error: "El OK al pedido de material lo da el Encargado." };
  const [n] = await db.select().from(novedadMaquina).where(eq(novedadMaquina.id, novedadId));
  if (!n || n.motivo !== MOTIVO_PEDIDO_MATERIAL) return { error: "Pedido no encontrado." };
  if (n.descartadoEn) return { error: "Ese pedido ya se descartó." };
  if (n.avisadoMpEn) return {};
  await db.transaction(async (tx) => {
    await tx.update(novedadMaquina).set({ avisadoMpEn: new Date(), avisadoMpPorId: actor.id }).where(eq(novedadMaquina.id, novedadId));
    const que = n.pedido?.length ? n.pedido.map((x) => x.texto).join(" + ") : (n.detalle ?? "material");
    await crearAviso(tx, { tipo: "MATERIAL_PIE", destinoRol: "MATERIA_PRIMA", mensaje: `Llevar a la inyectora ${n.inyectora}: ${que}. Lo pidió el operario y el Encargado dio el OK. Está en «Llevar a pie de máquina».`, creadoPorId: actor.id });
  });
  return {};
}

/** El Encargado descarta el pedido (no hace falta): deja de aparecer. */
export async function descartarPedidoMaterial(actor: Actor, novedadId: number): Promise<Resultado> {
  if (!puedeCancelarProduccion(actor.rol)) return { error: "El pedido de material lo descarta el Encargado." };
  const [n] = await db.select().from(novedadMaquina).where(eq(novedadMaquina.id, novedadId));
  if (!n || n.motivo !== MOTIVO_PEDIDO_MATERIAL) return { error: "Pedido no encontrado." };
  await db.update(novedadMaquina).set({ descartadoEn: new Date(), descartadoPorId: actor.id }).where(eq(novedadMaquina.id, novedadId));
  return {};
}

export async function pausarProduccion(actor: Actor, input: { cicloId: number; motivo: string | null; reanudar?: boolean }): Promise<Resultado> {
  if (!puedeOperarTaller(actor.rol)) return { error: "No tenés permiso para operar la máquina." };
  if (!input.reanudar && !input.motivo?.trim()) return { error: "Indicá el motivo de la pausa." };
  return db.transaction(async (tx) => {
    const [c] = await tx.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId)).for("update");
    if (!c || c.fechaFin) return { error: "La producción ya está cerrada." };
    if (Boolean(input.reanudar) !== c.pausada) return { error: input.reanudar ? "La producción no está pausada." : "La producción ya está pausada." };
    await tx.update(cicloProduccion).set({ pausada: !input.reanudar }).where(eq(cicloProduccion.id, c.id));
    await tx.insert(eventoProduccion).values({ cicloId: c.id, tipo: input.reanudar ? "REANUDACION" : "PAUSA", motivo: input.motivo?.trim() || null, usuarioId: actor.id });
    if (!input.reanudar) {
      const [turno] = await tx.select({ id: turnoProduccion.id }).from(turnoProduccion).where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
      await tx.insert(novedadMaquina).values({ cicloId: c.id, turnoId: turno?.id ?? null, inyectora: num(c.inyectora), tipo: "INTERRUPCION", motivo: `Pausa: ${input.motivo!.trim()}`, usuarioId: actor.id });
    }
    return {};
  });
}

/**
 * Cancelar una producción que no produjo: se cierra sin piezas y la tanda
 * vuelve a la planificación. Si ya se cargó material en la tolva, no se
 * revierte solo: hay que bajarlo como sobrante (movimiento compensatorio) o
 * finalizar la producción.
 */
export async function cancelarProduccion(actor: Actor, input: { cicloId: number; motivo: string | null }): Promise<Resultado> {
  if (!puedeCancelarProduccion(actor.rol)) return { error: "Cancelar una producción le corresponde al Encargado o a Supervisión." };
  if (!input.motivo?.trim()) return { error: "Indicá el motivo de la cancelación." };
  const [c] = await db.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  if (!c || c.fechaFin) return { error: "La producción ya está cerrada." };
  const v = await vistaTaller(c.inyectora);
  const enTolva = (v.produccion?.cicloId === c.id ? v.produccion.tolva : []).filter((m) => m.kg > EPS);
  if (enTolva.length) {
    return { error: `Hay material cargado en la tolva (${enTolva.map((m) => `${m.nombre} ${m.kg} kg`).join(", ")}): finalizá la producción y registrá el sobrante, en lugar de cancelar.` };
  }
  const [hecho] = await db
    .select({ n: sql<number>`coalesce(sum(${turnoProduccion.piezas}), 0)`.mapWith(Number) })
    .from(turnoProduccion)
    .where(eq(turnoProduccion.cicloId, c.id));
  if (hecho.n > 0) return { error: "La producción ya tiene piezas registradas: finalizala en lugar de cancelarla." };
  return db.transaction(async (tx) => {
    await tx
      .update(turnoProduccion)
      .set({ estado: "CERRADO", fin: new Date(), golpesFin: c.golpesInicio, piezas: 0, descarteKg: "0", motivoInterrupcion: `Producción cancelada: ${input.motivo!.trim()}`, cerradoPorId: actor.id })
      .where(and(eq(turnoProduccion.cicloId, c.id), eq(turnoProduccion.estado, "ABIERTO")));
    await tx
      .update(cicloProduccion)
      .set({ fechaFin: new Date(), cancelada: true, pausada: false, golpesFin: c.golpesInicio, piezasProducidas: 0, piezasDescartadas: 0, piezasEntregadas: 0, observaciones: `Cancelada: ${input.motivo!.trim()}` })
      .where(and(eq(cicloProduccion.id, c.id), isNull(cicloProduccion.fechaFin)));
    if (c.tandaId) await tx.update(tanda).set({ estado: "PLANIFICADA", cicloId: null, actualizadoEn: new Date() }).where(eq(tanda.id, c.tandaId));
    await tx.insert(eventoProduccion).values({ cicloId: c.id, tipo: "CANCELACION", motivo: input.motivo!.trim(), usuarioId: actor.id });
    return {};
  });
}

/** Historial de la producción (inicio, pausas, cancelación, fin). */
export async function eventosDe(cicloId: number) {
  // Con la cuenta compartida del taller, el nombre real es el que el operario
  // escribió en su turno: se toma el del turno de ese usuario vigente al evento.
  return db
    .select({
      e: eventoProduccion,
      usuarioNombre: sql<string>`coalesce((
        select tp.operario_nombre from turno_produccion tp
        where tp.ciclo_id = ${eventoProduccion.cicloId} and tp.operario_id = ${eventoProduccion.usuarioId}
          and tp.operario_nombre is not null
          and tp.inicio <= ${eventoProduccion.fecha} + interval '5 minutes'
          and (tp.fin is null or tp.fin >= ${eventoProduccion.fecha} - interval '5 minutes')
        order by tp.inicio desc limit 1
      ), ${usuario.nombre})`,
    })
    .from(eventoProduccion)
    .innerJoin(usuario, eq(eventoProduccion.usuarioId, usuario.id))
    .where(eq(eventoProduccion.cicloId, cicloId))
    .orderBy(asc(eventoProduccion.fecha));
}

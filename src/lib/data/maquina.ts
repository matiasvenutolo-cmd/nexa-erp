/**
 * Circuito de materia prima en la máquina (turnos rotativos de 24 h).
 *
 *   depósito ──retiro──▶ pie de máquina ──carga──▶ tolva ──▶ producción
 *                           │                        │
 *                           └─devolución (sin mezclar)┘─sobrante (mezclado con master)
 *
 * - Minuta 15/10/2026: depósito, pie de máquina y tolva/en proceso son
 *   UBICACIONES del ledger (src/lib/data/ubicaciones.ts). El retiro traslada
 *   del depósito al pie de máquina; la carga, del pie a la tolva; la
 *   devolución, del pie al depósito. El inventario baja recién con el consumo
 *   (cierre de producción), el sobrante (transformación) o un ajuste.
 * - El saldo a pie de máquina de cada línea de retiro se calcula de sus
 *   registros: retirado − cargado − devuelto − diferencia justificada, y
 *   coincide con el saldo de la ubicación "Pie de máquina". Las
 *   operaciones bloquean la línea (FOR UPDATE) y aceptan una clave (`token`)
 *   para que un doble envío no cargue ni devuelva dos veces.
 * - Un retiro queda ABIERTO entre turnos y jornadas; se cierra sólo cuando el
 *   saldo a pie de máquina de todas sus líneas es cero, justificando lo que no
 *   cierra. No se ajustan cantidades solas ni se borra historial.
 */
import { grupoPorDefecto } from "@/lib/costos-reglas";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { compararCodigoMp } from "@/lib/codigos-mp";
import { partidaNexaSql } from "@/lib/data/partida-sql";
import { db } from "@/lib/db/client";
import {
  certificadoCalidad,
  cicloMateriaPrima,
  cicloProduccion,
  fraccionamientoMp,
  loteMp,
  materiaPrima,
  movimientoMaquina,
  partida,
  presentacionMp,
  producto,
  retiroMaquina,
  retiroMp,
  saldo,
  tanda,
  usuario,
} from "@/lib/db/schema";
import { ubicacionesMp } from "@/lib/data/depositos";
import { ErrorStock, moverEnUbicacion, repartirProporcional, trasladarMp } from "@/lib/data/ubicaciones";
import { puedeCargarTolva, puedeRetirarMateriaPrima } from "@/lib/auth/permisos";
import { registrarCambios, type Actor, type Resultado } from "@/lib/data/auditoria";
import { INYECTORAS } from "@/lib/inyectoras";
import { hoyISO } from "@/lib/format";
import { aGramos, kgDe } from "@/lib/presentaciones";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Ejecutor = Tx | typeof db;

const EPS = 1e-6;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function numeroRetiro(id: number): string {
  return `RM-${String(id).padStart(5, "0")}`;
}

// ---------------------------------------------------------------------------
// Código de barras de materia prima
// ---------------------------------------------------------------------------

export type CodigoIdentificado = {
  codigo: string;
  bloques: { producto: string; materiaPrima: string; proveedorCertificado: string; lote: string };
  lote: { id: number; codigoBarra: string; numeroLote: string; materiaPrimaId: number; materiaPrimaNombre: string } | null;
  certificado: { numero: number; proveedor: string } | null;
  disponibleKg: number | null;
  advertencias: string[];
};

/**
 * Identifica un código de 27 dígitos. Los 3 primeros son 000 en el depósito y
 * el número de producto una vez asignado a producción: se busca el lote por el
 * código de ingreso (000 + resto). Sólo devuelve datos que existen en el código
 * o en un registro; lo demás queda para cargar a mano.
 */
export async function identificarCodigoMp(codigo: string, productoNumero?: string | null): Promise<Resultado & { dato?: CodigoIdentificado }> {
  const c = codigo.replace(/\s+/g, "");
  if (!/^\d{27}$/.test(c)) return { error: "El código de materia prima tiene 27 dígitos (3 + 4 + 8 + 12)." };
  const bloques = { producto: c.slice(0, 3), materiaPrima: c.slice(3, 7), proveedorCertificado: c.slice(7, 15), lote: c.slice(15) };
  const advertencias: string[] = [];
  if (bloques.producto !== "000") {
    const esperado = productoNumero ? productoNumero.padStart(3, "0").slice(-3) : null;
    if (esperado && bloques.producto !== esperado) {
      return { error: `El código está asignado al producto ${bloques.producto}, no al ${esperado} de este ciclo.` };
    }
    advertencias.push(`Código ya asignado al producto ${bloques.producto}.`);
  }
  const codigoIngreso = `000${c.slice(3)}`;
  const [l] = await db
    .select({
      id: loteMp.id,
      codigoBarra: loteMp.codigoBarra,
      numeroLote: loteMp.numeroLote,
      materiaPrimaId: loteMp.materiaPrimaId,
      materiaPrimaNombre: materiaPrima.nombre,
      certNumero: certificadoCalidad.numeroCorrelativo,
      certProveedor: certificadoCalidad.proveedor,
    })
    .from(loteMp)
    .innerJoin(materiaPrima, eq(loteMp.materiaPrimaId, materiaPrima.id))
    .leftJoin(certificadoCalidad, eq(loteMp.certificadoId, certificadoCalidad.id))
    .where(eq(loteMp.codigoBarra, codigoIngreso));
  if (!l) {
    advertencias.push("El código no corresponde a ningún lote ingresado: completá materia prima y lote a mano.");
    return { dato: { codigo: c, bloques, lote: null, certificado: null, disponibleKg: null, advertencias } };
  }
  const disponible = (await disponibleDeLotes(db, [l.id])).get(l.id) ?? 0;
  if (l.certNumero == null) advertencias.push("El lote no tiene certificado de calidad registrado.");
  return {
    dato: {
      codigo: c,
      bloques,
      lote: { id: l.id, codigoBarra: l.codigoBarra, numeroLote: l.numeroLote, materiaPrimaId: l.materiaPrimaId, materiaPrimaNombre: l.materiaPrimaNombre },
      certificado: l.certNumero != null ? { numero: l.certNumero, proveedor: l.certProveedor ?? "" } : null,
      disponibleKg: disponible,
      advertencias,
    },
  };
}

/** Variantes de un código interno de MP: el listado estandarizado del cliente
 *  usa ceros y prefijo de proveedor («031», «B24», «B01», «A04») y el sistema
 *  tiene «31», «24», «B1», «A4». */
export function variantesCodigoMp(codigo: string): string[] {
  const c = codigo.trim().toUpperCase().replace(/-+$/, "");
  const m = /^([A-Z]?)0*(\d+)$/.exec(c);
  if (!m) return [c];
  const [, letra, n] = m;
  return [...new Set([c, `${letra}${n}`, letra ? n : c])];
}

export type LecturaRetiro =
  | { tipo: "lote"; dato: CodigoIdentificado }
  | { tipo: "material"; materiaPrima: { id: number; nombre: string; codigo: string; tipo: string } };

/**
 * Lectura en el retiro a pie de máquina: el código de 27 dígitos de la bolsa
 * (lote) o el código interno del material. Un código de producto terminado
 * se rechaza: no es materia prima.
 */
export async function identificarCodigoRetiro(codigo: string, productoNumero?: string | null): Promise<Resultado & { lectura?: LecturaRetiro }> {
  const c = codigo.trim().replace(/\s+/g, "").toUpperCase();
  if (!c) return { error: "Código vacío." };
  if (!/^[A-Z0-9-]+$/.test(c)) return { error: "El código sólo puede tener letras, números y guiones." };
  if (/^\d{27}$/.test(c)) {
    const r = await identificarCodigoMp(c, productoNumero);
    if (r.error || !r.dato) return { error: r.error ?? "No se pudo leer el código." };
    return { lectura: { tipo: "lote", dato: r.dato } };
  }
  if (/^\d{20,}$/.test(c)) return { error: "El código de la bolsa tiene 27 dígitos: la lectura vino incompleta, volvé a leerla." };
  const variantes = variantesCodigoMp(c);
  const mps = await db.select({ id: materiaPrima.id, nombre: materiaPrima.nombre, codigo: materiaPrima.codigoInterno, tipo: materiaPrima.tipo, activo: materiaPrima.activo }).from(materiaPrima).where(inArray(sql`upper(${materiaPrima.codigoInterno})`, variantes));
  const mp = variantes.map((v) => mps.find((m) => m.codigo.toUpperCase() === v)).find(Boolean);
  if (mp) {
    if (!mp.activo) return { error: `${mp.nombre} está dado de baja.` };
    return { lectura: { tipo: "material", materiaPrima: { id: mp.id, nombre: mp.nombre, codigo: mp.codigo, tipo: mp.tipo } } };
  }
  const [prod] = await db.select({ codigo: producto.codigo }).from(producto).where(sql`upper(${producto.codigo}) = ${c} or upper(${producto.codigoBarras}) = ${c}`);
  if (prod) return { error: `${prod.codigo} es un producto terminado, no materia prima.` };
  return { error: "El código no corresponde a ninguna materia prima ni lote registrado: elegí el material a mano." };
}

/** Disponible de cada lote en el depósito: ingresado − retirado (no anulado) + devuelto. */
export async function disponibleDeLotes(ex: Ejecutor, loteIds: number[]): Promise<Map<number, number>> {
  if (loteIds.length === 0) return new Map();
  const lotes = await ex.select({ id: loteMp.id, ingresado: loteMp.cantidadIngresada }).from(loteMp).where(inArray(loteMp.id, loteIds));
  const retirado = await ex
    .select({ loteId: retiroMp.loteMpId, total: sql<number>`coalesce(sum(${retiroMp.cantidad}), 0)`.mapWith(Number) })
    .from(retiroMp)
    .where(and(inArray(retiroMp.loteMpId, loteIds), eq(retiroMp.anulado, false)))
    .groupBy(retiroMp.loteMpId);
  const devuelto = await ex
    .select({ loteId: retiroMp.loteMpId, total: sql<number>`coalesce(sum(${movimientoMaquina.cantidad}), 0)`.mapWith(Number) })
    .from(movimientoMaquina)
    .innerJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
    .where(and(inArray(retiroMp.loteMpId, loteIds), eq(movimientoMaquina.tipo, "DEVOLUCION"), eq(movimientoMaquina.anulado, false)))
    .groupBy(retiroMp.loteMpId);
  const ret = new Map(retirado.map((r) => [r.loteId!, r.total]));
  const dev = new Map(devuelto.map((r) => [r.loteId!, r.total]));
  return new Map(lotes.map((l) => [l.id, r3(Number(l.ingresado) - (ret.get(l.id) ?? 0) + (dev.get(l.id) ?? 0))]));
}

// ---------------------------------------------------------------------------
// Saldos de pie de máquina
// ---------------------------------------------------------------------------

export type SaldoLinea = {
  retiroMpId: number;
  retirado: number;
  cargado: number;
  devuelto: number;
  diferencia: number;
  /** Lo que sigue junto a la máquina, sin cargar. */
  pie: number;
};

export async function saldosDeLineas(ex: Ejecutor, retiroMpIds: number[]): Promise<Map<number, SaldoLinea>> {
  if (retiroMpIds.length === 0) return new Map();
  const lineas = await ex.select({ id: retiroMp.id, cantidad: retiroMp.cantidad, anulado: retiroMp.anulado }).from(retiroMp).where(inArray(retiroMp.id, retiroMpIds));
  const movs = await ex
    .select({ lineaId: movimientoMaquina.retiroMpId, tipo: movimientoMaquina.tipo, total: sql<number>`coalesce(sum(${movimientoMaquina.cantidad}), 0)`.mapWith(Number) })
    .from(movimientoMaquina)
    .where(and(inArray(movimientoMaquina.retiroMpId, retiroMpIds), eq(movimientoMaquina.anulado, false)))
    .groupBy(movimientoMaquina.retiroMpId, movimientoMaquina.tipo);
  const res = new Map<number, SaldoLinea>();
  for (const l of lineas) {
    const de = (t: string) => movs.find((m) => m.lineaId === l.id && m.tipo === t)?.total ?? 0;
    const retirado = l.anulado ? 0 : Number(l.cantidad);
    const s = { retiroMpId: l.id, retirado, cargado: de("CARGA_TOLVA"), devuelto: de("DEVOLUCION"), diferencia: de("DIFERENCIA"), pie: 0 };
    s.pie = r3(s.retirado - s.cargado - s.devuelto - s.diferencia);
    res.set(l.id, s);
  }
  return res;
}

// ---------------------------------------------------------------------------
// Movimiento A: retiro del depósito a pie de máquina
// ---------------------------------------------------------------------------

/**
 * Una línea del retiro. Reunión 10/12/2026: se registra por bolsa exacta
 * (`presentacionId` + `bolsas`: «5 bolsitas de 375 g», «8 bolsas de 25 kg»);
 * los kilos salen de las bolsas. Sin presentación, en kilos (remanentes).
 */
export type LineaRetiroInput = { materiaPrimaId: number; loteMpId: number | null; cantidadKg: number; codigoLeido?: string | null; presentacionId?: number | null; bolsas?: number | null };

/**
 * Bolsitas de master ya armadas en el depósito, por master y presentación
 * (clave «mp:presentación»): lo fraccionado − lo retirado en esas bolsitas +
 * lo devuelto de esos retiros. Son las que se eligen al retirar (reunión
 * 10/12/2026).
 */
export async function bolsitasArmadas(ex: Ejecutor, mpIds?: number[]): Promise<Map<string, number>> {
  const filtroMp = (col: typeof fraccionamientoMp.materiaPrimaId | typeof retiroMp.materiaPrimaId) => (mpIds ? inArray(col, mpIds.length ? mpIds : [-1]) : undefined);
  const fr = await ex
    .select({ mp: fraccionamientoMp.materiaPrimaId, pres: fraccionamientoMp.presentacionId, n: sql<number>`coalesce(sum(${fraccionamientoMp.cantidad}), 0)`.mapWith(Number) })
    .from(fraccionamientoMp)
    .where(filtroMp(fraccionamientoMp.materiaPrimaId))
    .groupBy(fraccionamientoMp.materiaPrimaId, fraccionamientoMp.presentacionId);
  const res = new Map<string, number>();
  for (const f of fr) res.set(`${f.mp}:${f.pres}`, f.n);
  if (res.size === 0) return res;
  const lineas = await ex
    .select({ id: retiroMp.id, mp: retiroMp.materiaPrimaId, pres: retiroMp.presentacionId, kg: retiroMp.cantidad, kgPres: presentacionMp.kg })
    .from(retiroMp)
    .innerJoin(presentacionMp, eq(retiroMp.presentacionId, presentacionMp.id))
    .innerJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
    .where(and(eq(retiroMp.anulado, false), eq(materiaPrima.tipo, "MASTER"), filtroMp(retiroMp.materiaPrimaId)));
  if (lineas.length === 0) return res;
  const devuelto = await ex
    .select({ linea: movimientoMaquina.retiroMpId, kg: sql<number>`coalesce(sum(${movimientoMaquina.cantidad}), 0)`.mapWith(Number) })
    .from(movimientoMaquina)
    .where(and(inArray(movimientoMaquina.retiroMpId, lineas.map((l) => l.id)), eq(movimientoMaquina.tipo, "DEVOLUCION"), eq(movimientoMaquina.anulado, false)))
    .groupBy(movimientoMaquina.retiroMpId);
  for (const l of lineas) {
    const k = `${l.mp}:${l.pres}`;
    const g = aGramos(Number(l.kgPres));
    if (!res.has(k) || g <= 0) continue;
    const dev = devuelto.find((d) => d.linea === l.id)?.kg ?? 0;
    res.set(k, (res.get(k) ?? 0) - Math.round(aGramos(Number(l.kg)) / g) + Math.floor(aGramos(dev) / g + 1e-9));
  }
  return res;
}

export type RetiroMaquinaInput = {
  cicloId: number | null;
  /** Material llevado antes de arrancar (Cambios en Producción, nov. 2026):
   *  la tanda en cola fija inyectora y producto; al arrancar, el retiro pasa a
   *  la producción. */
  tandaId?: number | null;
  /** Sin ciclo: obligatoria y de la lista de la planta. Con ciclo: la del ciclo. */
  inyectora?: string | null;
  operarioId?: number | null;
  entregaId?: number | null;
  piezasPrevistas?: number | null;
  observaciones?: string | null;
  lineas: LineaRetiroInput[];
  token?: string | null;
  fecha?: string;
};

export async function registrarRetiroMaquina(actor: Actor, input: RetiroMaquinaInput): Promise<Resultado & { id?: number; lineaIds?: number[]; repetido?: boolean }> {
  // El material llega a la máquina sólo por quien retira (Encargado,
  // Supervisor, Retiros de MP, Materia prima): el operario nunca saca del
  // depósito (Cambios en Producción, nov. 2026).
  if (!puedeRetirarMateriaPrima(actor.rol)) return { error: "No tenés permiso para retirar materia prima." };
  const lineas = input.lineas.filter((l) => l.materiaPrimaId);
  if (lineas.length === 0) return { error: "Agregá al menos un material." };
  if (lineas.some((l) => l.presentacionId != null && (!Number.isInteger(l.bolsas) || (l.bolsas ?? 0) <= 0))) return { error: "Indicá cuántas bolsas enteras se llevan (lo suelto va en kilos)." };
  // Por bolsa exacta: los kilos salen de las bolsas, no de lo que se escribió.
  const presIds = [...new Set(lineas.map((l) => l.presentacionId).filter((x): x is number => x != null))];
  const presentaciones = presIds.length ? await db.select().from(presentacionMp).where(inArray(presentacionMp.id, presIds)) : [];
  for (const l of lineas) {
    if (l.presentacionId == null) continue;
    const p = presentaciones.find((x) => x.id === l.presentacionId);
    if (!p) return { error: "La bolsa elegida no existe." };
    l.cantidadKg = kgDe(l.bolsas!, Number(p.kg));
  }
  if (lineas.some((l) => !Number.isFinite(l.cantidadKg) || l.cantidadKg <= 0)) return { error: "Cada material necesita una cantidad mayor que cero." };
  if (input.piezasPrevistas != null && (!Number.isInteger(input.piezasPrevistas) || input.piezasPrevistas <= 0)) {
    return { error: "Las piezas previstas tienen que ser un número entero mayor que cero." };
  }
  const ub = await ubicacionesMp();
  const depositoId = ub.deposito;

  return db.transaction(async (tx) => {
    if (input.token) {
      const [ya] = await tx.select({ id: retiroMaquina.id }).from(retiroMaquina).where(eq(retiroMaquina.token, input.token));
      if (ya) {
        const ls = await tx.select({ id: retiroMp.id }).from(retiroMp).where(eq(retiroMp.retiroMaquinaId, ya.id));
        return { id: ya.id, lineaIds: ls.map((x) => x.id), repetido: true };
      }
    }

    let inyectora: string;
    let productoPrevistoId: number | null = null;
    let productoNumero: string | null = null;
    if (input.cicloId != null) {
      const [c] = await tx
        .select({ id: cicloProduccion.id, inyectora: cicloProduccion.inyectora, fechaFin: cicloProduccion.fechaFin, productoId: cicloProduccion.productoId, numero: producto.numero })
        .from(cicloProduccion)
        .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
        .where(eq(cicloProduccion.id, input.cicloId));
      if (!c) return { error: "La producción indicada no existe." };
      if (c.fechaFin) return { error: `La producción #${c.id} ya está cerrada: iniciá la producción para retirar material.` };
      inyectora = c.inyectora.replace(/inyectora/i, "").trim();
      productoPrevistoId = c.productoId;
      productoNumero = c.numero;
    } else if (input.tandaId != null) {
      const [t] = await tx.select({ estado: tanda.estado, inyectora: tanda.inyectora, productoId: tanda.productoId }).from(tanda).where(eq(tanda.id, input.tandaId));
      if (!t || t.estado !== "PLANIFICADA") return { error: "La tanda no está en cola: si ya arrancó, retirá para la producción." };
      if (!t.inyectora) return { error: "La tanda todavía no tiene máquina asignada." };
      inyectora = t.inyectora;
      productoPrevistoId = t.productoId;
    } else {
      const v = String(input.inyectora ?? "").replace(/inyectora/i, "").trim();
      if (!v) return { error: "Indicá la inyectora a la que va el material." };
      if (!(INYECTORAS as readonly string[]).includes(v)) return { error: `La inyectora ${v} no existe en la planta (1 a 8).` };
      inyectora = v;
    }

    const [cab] = await tx
      .insert(retiroMaquina)
      .values({
        inyectora,
        cicloId: input.cicloId,
        operarioId: input.operarioId ?? null,
        entregaId: input.entregaId ?? null,
        productoPrevistoId,
        piezasPrevistas: input.piezasPrevistas ?? null,
        observaciones: input.observaciones?.trim() || null,
        token: input.token || null,
        creadoPorId: actor.id,
      })
      .returning();

    const lineaIds: number[] = [];
    // Bolsitas de master: sólo las ya armadas en «Fraccionamiento de master».
    const armadas = await bolsitasArmadas(tx, lineas.map((l) => l.materiaPrimaId));
    for (const l of lineas) {
      const [mp] = await tx.select().from(materiaPrima).where(eq(materiaPrima.id, l.materiaPrimaId));
      if (!mp) throw new ErrorRetiro("Materia prima no encontrada.");
      if (l.presentacionId != null) {
        const p = presentaciones.find((x) => x.id === l.presentacionId)!;
        if (!(p.materiaPrimaId === mp.id || (p.materiaPrimaId == null && p.tipoMp === mp.tipo))) throw new ErrorRetiro(`${p.nombre} no es una presentación de ${mp.nombre}.`);
        if (mp.tipo === "MASTER") {
          const k = `${mp.id}:${p.id}`;
          const hay = armadas.get(k) ?? 0;
          if (l.bolsas! > hay) {
            throw new ErrorRetiro(
              hay > 0
                ? `De ${mp.nombre} hay ${hay} ${hay === 1 ? "bolsita armada" : "bolsitas armadas"} de ${p.nombre.replace(/^bolsita\s*/i, "")}: no alcanzan para ${l.bolsas}. Registrá el fraccionamiento o llevá el resto en kilos.`
                : `De ${mp.nombre} no hay bolsitas de ${p.nombre.replace(/^bolsita\s*/i, "")} armadas: registrá el fraccionamiento (Operaciones de stock) o llevalo en kilos.`,
            );
          }
          armadas.set(k, hay - l.bolsas!);
        }
      }
      // Serializa los retiros de la misma MP (dos retiros simultáneos no superan el stock).
      const [s] = await tx
        .select({ cantidad: saldo.cantidad })
        .from(saldo)
        .where(and(eq(saldo.depositoId, depositoId), eq(saldo.materiaPrimaId, mp.id)))
        .for("update");
      if (l.loteMpId != null) {
        const [lote] = await tx.select().from(loteMp).where(eq(loteMp.id, l.loteMpId));
        if (!lote || lote.materiaPrimaId !== mp.id) throw new ErrorRetiro(`El lote no corresponde a ${mp.nombre}.`);
        const disponible = (await disponibleDeLotes(tx, [lote.id])).get(lote.id) ?? 0;
        if (l.cantidadKg > disponible + EPS) throw new ErrorRetiro(`El lote ${lote.numeroLote} tiene ${disponible} kg disponibles.`);
        if (l.codigoLeido) {
          const c = l.codigoLeido.replace(/\s+/g, "");
          if (`000${c.slice(3)}` !== lote.codigoBarra) throw new ErrorRetiro(`El código leído no corresponde al lote ${lote.numeroLote}.`);
          if (c.slice(0, 3) !== "000" && productoNumero && c.slice(0, 3) !== productoNumero.padStart(3, "0").slice(-3)) {
            throw new ErrorRetiro("El código leído está asignado a otro producto.");
          }
        }
      } else if (l.codigoLeido) {
        throw new ErrorRetiro("Se leyó un código pero no se eligió el lote correspondiente.");
      }
      if (l.cantidadKg > Number(s?.cantidad ?? 0) + EPS) throw new ErrorRetiro(`Hay ${Number(s?.cantidad ?? 0)} kg en stock de ${mp.nombre}.`);

      const [linea] = await tx
        .insert(retiroMp)
        .values({
          fecha: input.fecha ?? hoyISO(),
          materiaPrimaId: mp.id,
          loteMpId: l.loteMpId,
          cicloId: input.cicloId,
          cantidad: String(l.cantidadKg),
          inyectora,
          retiraId: input.operarioId ?? actor.id,
          entregaId: input.entregaId ?? null,
          observaciones: input.observaciones?.trim() || null,
          retiroMaquinaId: cab.id,
          codigoLeido: l.codigoLeido?.replace(/\s+/g, "") || null,
          presentacionId: l.presentacionId ?? null,
        })
        .returning();
      // Traslado depósito → pie de máquina: el material sigue siendo de la
      // empresa hasta que se consume.
      await trasladarMp(tx, {
        desdeId: depositoId,
        haciaId: ub.pie,
        mpId: mp.id,
        loteMpId: l.loteMpId,
        kg: l.cantidadKg,
        origen: "RETIRO_MP",
        origenId: linea.id,
        motivo: `Retiro ${numeroRetiro(cab.id)} a pie de máquina · inyectora ${inyectora}${input.cicloId ? ` · producción #${input.cicloId}` : ""}`,
        usuarioId: actor.id,
        nombreMp: mp.nombre,
        nombreDesde: "En el depósito",
      });
      lineaIds.push(linea.id);
    }
    return { id: cab.id, lineaIds };
  }).catch((e) => {
    if (e instanceof ErrorRetiro || e instanceof ErrorStock) return { error: e.message };
    throw e;
  });
}

/** Error de validación dentro de la transacción: la revierte entera. */
class ErrorRetiro extends Error {}

// ---------------------------------------------------------------------------
// Movimiento B: carga en tolva · devolución · sobrante
// ---------------------------------------------------------------------------

async function lineaBloqueada(tx: Tx, retiroMpId: number) {
  const [l] = await tx.select().from(retiroMp).where(eq(retiroMp.id, retiroMpId)).for("update");
  if (!l) return null;
  if (!l.retiroMaquinaId) return null;
  const [cab] = await tx.select().from(retiroMaquina).where(eq(retiroMaquina.id, l.retiroMaquinaId)).for("update");
  return { linea: l, cab };
}

async function porToken(tx: Tx, token: string | null | undefined) {
  if (!token) return null;
  const [m] = await tx.select({ id: movimientoMaquina.id }).from(movimientoMaquina).where(eq(movimientoMaquina.token, token));
  return m ?? null;
}

export type CargaTolvaInput = {
  retiroMpId: number;
  cantidadKg: number;
  cicloId: number;
  observaciones?: string | null;
  token?: string | null;
  turnoId?: number | null;
  /** Carga distinta de la receta: lo que pedía la receta y el motivo. */
  planificadoKg?: number | null;
  motivoExcepcion?: string | null;
};

export async function cargarEnTolva(actor: Actor, input: CargaTolvaInput): Promise<Resultado & { id?: number; repetido?: boolean }> {
  if (!puedeCargarTolva(actor.rol)) return { error: "No tenés permiso para operar la carga de máquina." };
  if (!Number.isFinite(input.cantidadKg) || input.cantidadKg <= 0) return { error: "La cantidad cargada tiene que ser mayor que cero." };
  const ub = await ubicacionesMp();
  return db
    .transaction(async (tx) => {
      const ya = await porToken(tx, input.token);
      if (ya) return { id: ya.id, repetido: true };
      return cargarEnTolvaTx(tx, actor, input, ub);
    })
    .catch((e) => {
      if (e instanceof ErrorStock || e instanceof ErrorCarga) return { error: e.message };
      throw e;
    });
}

/** Error de validación de una carga dentro de una transacción mayor. */
export class ErrorCarga extends Error {}

/**
 * Carga en tolva dentro de una transacción (la usa también la pantalla del
 * operario, que carga toda la receta de una vez). Traslada pie de máquina →
 * tolva y vincula lote → producción → partida.
 */
export async function cargarEnTolvaTx(
  tx: Tx,
  actor: Actor,
  input: CargaTolvaInput,
  ub: { deposito: number; pie: number; proceso: number },
): Promise<{ id: number }> {
  const b = await lineaBloqueada(tx, input.retiroMpId);
  if (!b) throw new ErrorCarga("Línea de retiro no encontrada en el circuito de pie de máquina.");
  const { linea, cab } = b;
  if (cab.estado !== "ABIERTO") throw new ErrorCarga(`El retiro ${numeroRetiro(cab.id)} está cerrado.`);
  if (linea.anulado) throw new ErrorCarga("La línea de retiro está anulada.");

  const [c] = await tx.select().from(cicloProduccion).where(eq(cicloProduccion.id, input.cicloId));
  if (!c) throw new ErrorCarga("Producción no encontrada.");
  if (c.fechaFin) throw new ErrorCarga(`La producción #${c.id} está cerrada: la carga va a la producción en curso.`);
  if (c.inyectora.replace(/inyectora/i, "").trim() !== cab.inyectora) {
    throw new ErrorCarga(`El material está en la inyectora ${cab.inyectora} y la producción #${c.id} es de la ${c.inyectora}.`);
  }
  if (cab.cicloId != null && cab.cicloId !== c.id) {
    // Entre jornadas sigue la misma partida; con otro producto hay que devolver o registrar sobrante.
    const [origen] = await tx.select({ partidaId: cicloProduccion.partidaId }).from(cicloProduccion).where(eq(cicloProduccion.id, cab.cicloId));
    if (origen?.partidaId !== c.partidaId) {
      throw new ErrorCarga("El material se retiró para otra producción (otra partida): devolvelo al depósito o registralo como sobrante.");
    }
  }
  const saldoLinea = (await saldosDeLineas(tx, [linea.id])).get(linea.id)!;
  if (input.cantidadKg > saldoLinea.pie + EPS) throw new ErrorCarga(`A pie de máquina quedan ${saldoLinea.pie} kg de esta línea.`);

  const [mp] = await tx.select({ tipo: materiaPrima.tipo, nombre: materiaPrima.nombre }).from(materiaPrima).where(eq(materiaPrima.id, linea.materiaPrimaId));
  const traslado = await trasladarMp(tx, {
    desdeId: ub.pie,
    haciaId: ub.proceso,
    mpId: linea.materiaPrimaId,
    loteMpId: linea.loteMpId,
    kg: input.cantidadKg,
    origen: "CARGA_TOLVA",
    origenId: c.id,
    motivo: `Carga en tolva · producción #${c.id} · ${numeroRetiro(cab.id)}${input.motivoExcepcion ? ` · excepción: ${input.motivoExcepcion}` : ""}`,
    usuarioId: actor.id,
    nombreMp: mp.nombre,
    nombreDesde: "A pie de máquina",
  });
  const [m] = await tx
    .insert(movimientoMaquina)
    .values({
      retiroMaquinaId: cab.id,
      retiroMpId: linea.id,
      tipo: "CARGA_TOLVA",
      cantidad: String(input.cantidadKg),
      cicloId: c.id,
      movimientoId: traslado.entradaId,
      observaciones: input.observaciones?.trim() || null,
      turnoId: input.turnoId ?? null,
      planificadoKg: input.planificadoKg != null ? String(input.planificadoKg) : null,
      motivoExcepcion: input.motivoExcepcion?.trim() || null,
      usuarioId: actor.id,
      token: input.token || null,
    })
    .returning();
  // Eslabón de trazabilidad lote → producción → partida: lo que efectivamente entró a la máquina.
  await tx.insert(cicloMateriaPrima).values({
    cicloId: c.id,
    loteMpId: linea.loteMpId,
    materiaPrimaId: linea.materiaPrimaId,
    cantidadKg: String(input.cantidadKg),
    esMaster: mp.tipo === "MASTER",
    movimientoMaquinaId: m.id,
  });
  return { id: m.id };
}

/** Material sin mezclar que vuelve al depósito como reutilizable (cambio de
 *  producto, parada, bolsitas de master sin usar): traslado pie → depósito. */
export async function devolverADeposito(
  actor: Actor,
  input: { retiroMpId: number; cantidadKg: number; observaciones?: string | null; token?: string | null },
): Promise<Resultado & { id?: number; repetido?: boolean }> {
  if (!puedeRetirarMateriaPrima(actor.rol)) return { error: "No tenés permiso para devolver materia prima." };
  if (!Number.isFinite(input.cantidadKg) || input.cantidadKg <= 0) return { error: "La cantidad devuelta tiene que ser mayor que cero." };
  const ub = await ubicacionesMp();
  return db
    .transaction(async (tx) => {
      const ya = await porToken(tx, input.token);
      if (ya) return { id: ya.id, repetido: true };
      const b = await lineaBloqueada(tx, input.retiroMpId);
      if (!b) return { error: "Línea de retiro no encontrada en el circuito de pie de máquina." };
      const { linea, cab } = b;
      if (cab.estado !== "ABIERTO") return { error: `El retiro ${numeroRetiro(cab.id)} está cerrado.` };
      if (linea.anulado) return { error: "La línea de retiro está anulada." };
      const saldoLinea = (await saldosDeLineas(tx, [linea.id])).get(linea.id)!;
      if (input.cantidadKg > saldoLinea.pie + EPS) {
        return { error: `A pie de máquina quedan ${saldoLinea.pie} kg sin cargar de esta línea; lo cargado en tolva sólo vuelve como sobrante.` };
      }
      const [mp] = await tx.select({ nombre: materiaPrima.nombre }).from(materiaPrima).where(eq(materiaPrima.id, linea.materiaPrimaId));
      const traslado = await trasladarMp(tx, {
        desdeId: ub.pie,
        haciaId: ub.deposito,
        mpId: linea.materiaPrimaId,
        loteMpId: linea.loteMpId,
        kg: input.cantidadKg,
        origen: "DEVOLUCION",
        origenId: linea.id,
        motivo: `Devolución sin mezclar del retiro ${numeroRetiro(cab.id)} · ${mp.nombre}`,
        usuarioId: actor.id,
        nombreMp: mp.nombre,
        nombreDesde: "A pie de máquina",
      });
      const [m] = await tx
        .insert(movimientoMaquina)
        .values({
          retiroMaquinaId: cab.id,
          retiroMpId: linea.id,
          tipo: "DEVOLUCION",
          cantidad: String(input.cantidadKg),
          cicloId: cab.cicloId,
          movimientoId: traslado.entradaId,
          observaciones: input.observaciones?.trim() || null,
          usuarioId: actor.id,
          token: input.token || null,
        })
        .returning();
      return { id: m.id };
    })
    .catch((e) => {
      if (e instanceof ErrorStock) return { error: e.message };
      throw e;
    });
}

/** Códigos de depósito válidos para material mezclado que sale de la tolva. */
export async function codigosDeSobrante() {
  return db
    .select({ id: materiaPrima.id, codigo: materiaPrima.codigoInterno, nombre: materiaPrima.nombre, tipo: materiaPrima.tipo, composicion: materiaPrima.composicion })
    .from(materiaPrima)
    // Sólo códigos de sobrante: la molienda (reciclado de coladas y descartes)
    // entra por el Molino, no se mezcla con el sobrante (mejoras 22/10).
    .where(and(eq(materiaPrima.tipo, "SOBRANTE"), eq(materiaPrima.activo, true)))
    .then((filas) => filas.sort((a, b) => compararCodigoMp(a.codigo, b.codigo)));
}

/** «31-COPOLIMERO 2240 P» → «COPOLIMERO 2240 P». */
const sinCodigo = (nombre: string) => nombre.replace(/^\s*[A-Za-z]{0,2}\d+\s*[-–]\s*/, "").trim();

export type CodigoSobrante = { id: number | null; codigo: string; nombre: string; clave: string };

/**
 * Código de sobrante para lo que se cargó en la tolva (reunión 10/12/2026):
 * el operario no tiene que buscarlo. Si ya existe uno creado por el sistema
 * para esa mezcla, se reusa; si no, se propone el siguiente correlativo de
 * sobrantes y molienda («411-sobrante COPOLIMERO 2240 P c/ Master Amarillo»).
 */
export async function codigoSobranteSugerido(ex: Ejecutor, mpIds: number[]): Promise<CodigoSobrante | null> {
  const ids = [...new Set(mpIds)].sort((a, b) => a - b);
  if (ids.length === 0) return null;
  const clave = ids.join("+");
  const [ya] = await ex
    .select({ id: materiaPrima.id, codigo: materiaPrima.codigoInterno, nombre: materiaPrima.nombre })
    .from(materiaPrima)
    .where(and(eq(materiaPrima.tipo, "SOBRANTE"), eq(materiaPrima.activo, true), eq(materiaPrima.composicion, clave)));
  if (ya) return { ...ya, clave };
  const mps = await ex.select({ id: materiaPrima.id, nombre: materiaPrima.nombre, tipo: materiaPrima.tipo }).from(materiaPrima).where(inArray(materiaPrima.id, ids));
  const bases = mps.filter((m) => m.tipo !== "MASTER").map((m) => sinCodigo(m.nombre));
  const masters = mps.filter((m) => m.tipo === "MASTER").map((m) => sinCodigo(m.nombre));
  const codigos = await ex.select({ codigo: materiaPrima.codigoInterno }).from(materiaPrima).where(inArray(materiaPrima.tipo, ["SOBRANTE", "MOLIENDA"]));
  const max = Math.max(399, ...codigos.map((c) => (/^\d+$/.test(c.codigo.trim()) ? Number(c.codigo) : 0)));
  const codigo = String(max + 1);
  const nombre = `${codigo}-sobrante ${bases.join(" + ") || "mezcla"}${masters.length ? ` c/ ${masters.join(" + ")}` : ""}`;
  return { id: null, codigo, nombre, clave };
}

/** Materiales cargados en tolva en un retiro (lo que forma el sobrante). */
async function materialesCargados(ex: Ejecutor, retiroMaquinaIds: number[]): Promise<number[]> {
  if (retiroMaquinaIds.length === 0) return [];
  const filas = await ex
    .selectDistinct({ mp: retiroMp.materiaPrimaId })
    .from(movimientoMaquina)
    .innerJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
    .where(and(inArray(movimientoMaquina.retiroMaquinaId, retiroMaquinaIds), eq(movimientoMaquina.tipo, "CARGA_TOLVA"), eq(movimientoMaquina.anulado, false)));
  return filas.map((f) => f.mp);
}

/** Sugerencia de código de sobrante para un retiro (pantalla de Materia prima). */
export async function sugerenciaSobranteDeRetiro(retiroMaquinaId: number) {
  return codigoSobranteSugerido(db, await materialesCargados(db, [retiroMaquinaId]));
}

/** Sugerencia de código de sobrante para una producción (lo cargado en su tolva). */
export async function sugerenciaSobranteDeCiclo(cicloId: number) {
  const filas = await db
    .selectDistinct({ mp: retiroMp.materiaPrimaId })
    .from(movimientoMaquina)
    .innerJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
    .where(and(eq(movimientoMaquina.cicloId, cicloId), eq(movimientoMaquina.tipo, "CARGA_TOLVA"), eq(movimientoMaquina.anulado, false)));
  return codigoSobranteSugerido(db, filas.map((f) => f.mp));
}

/**
 * Material ya mezclado con master que se baja de la tolva: sale de "Tolva / en
 * proceso" (en la proporción de lo que se cargó) y queda A PIE DE MÁQUINA con
 * su código de sobrante — nunca como materia prima virgen — hasta que Materia
 * prima lo pesa y lo pasa al stock general (reunión 10/12/2026). Queda la
 * composición en el registro. Con `materiaPrimaDestinoId` null se usa el
 * código de esa mezcla, y si no existe se crea con el siguiente correlativo.
 */
export async function registrarSobrante(
  actor: Actor,
  input: {
    retiroMaquinaId: number;
    materiaPrimaDestinoId: number | null;
    cantidadKg: number;
    cicloId?: number | null;
    observaciones?: string | null;
    token?: string | null;
    /** El código automático sale de todo lo cargado en la producción (no sólo de este retiro). */
    composicionDeCiclo?: boolean;
  },
): Promise<Resultado & { id?: number; repetido?: boolean; codigo?: string; creado?: boolean }> {
  // También el operario, al finalizar la producción (el sobrante se registra al cierre).
  if (!puedeCargarTolva(actor.rol)) return { error: "No tenés permiso para registrar sobrantes." };
  if (!Number.isFinite(input.cantidadKg) || input.cantidadKg <= 0) return { error: "La cantidad tiene que ser mayor que cero." };
  const ub = await ubicacionesMp();
  const porCiclo = Boolean(input.composicionDeCiclo && input.cicloId);
  return db
    .transaction(async (tx) => {
      const ya = await porToken(tx, input.token);
      if (ya) return { id: ya.id, repetido: true };
      const [cab] = await tx.select().from(retiroMaquina).where(eq(retiroMaquina.id, input.retiroMaquinaId)).for("update");
      if (!cab) return { error: "Retiro no encontrado." };
      if (cab.estado !== "ABIERTO") return { error: `El retiro ${numeroRetiro(cab.id)} está cerrado.` };
      const movs = await tx
        .select({ id: movimientoMaquina.id, tipo: movimientoMaquina.tipo, cantidad: movimientoMaquina.cantidad, mpId: retiroMp.materiaPrimaId, mp: materiaPrima.nombre, movimientoId: movimientoMaquina.movimientoId })
        .from(movimientoMaquina)
        .leftJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
        .leftJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
        .where(
          and(
            // Al terminar la producción, lo cargado puede venir de varios retiros (el
            // copolímero de uno y el master de otro): cuenta todo lo de esa producción.
            porCiclo ? eq(movimientoMaquina.cicloId, input.cicloId!) : eq(movimientoMaquina.retiroMaquinaId, cab.id),
            eq(movimientoMaquina.anulado, false),
          ),
        );
      const cargas = movs.filter((m) => m.tipo === "CARGA_TOLVA");
      const cargado = cargas.reduce((t, m) => t + Number(m.cantidad), 0);
      const sobrantes = movs.filter((m) => m.tipo === "SOBRANTE").reduce((t, m) => t + Number(m.cantidad), 0);
      if (cargado <= EPS) return { error: "Este retiro no tiene material cargado en tolva: lo que está a pie de máquina se devuelve sin mezclar." };
      if (input.cantidadKg > cargado - sobrantes + EPS) {
        return { error: `${porCiclo ? "En esta producción" : "Del retiro"} se cargaron ${r3(cargado)} kg y ya se registraron ${r3(sobrantes)} kg de sobrante.` };
      }
      let destino: typeof materiaPrima.$inferSelect;
      let creado = false;
      if (input.materiaPrimaDestinoId != null) {
        const [d] = await tx.select().from(materiaPrima).where(eq(materiaPrima.id, input.materiaPrimaDestinoId));
        if (!d || d.tipo !== "SOBRANTE") return { error: "Elegí un código de sobrante: la molienda entra por el Molino y no se mezcla con el sobrante." };
        destino = d;
      } else {
        const mpIds = cargas.map((c) => c.mpId!).filter(Boolean);
        const sug = await codigoSobranteSugerido(tx, mpIds);
        if (!sug) return { error: "No se pudo armar el código del sobrante." };
        if (sug.id != null) {
          [destino] = await tx.select().from(materiaPrima).where(eq(materiaPrima.id, sug.id));
        } else {
          [destino] = await tx.insert(materiaPrima).values({ codigoInterno: sug.codigo, nombre: sug.nombre, tipo: "SOBRANTE", composicion: sug.clave, grupoCosto: grupoPorDefecto("SOBRANTE", sug.nombre) }).returning();
          creado = true;
          await registrarCambios(tx, actor.id, [{ entidad: "materia_prima", entidadId: destino.id, campo: "alta", anterior: null, nuevo: `${sug.codigo} · ${sug.nombre} (SOBRANTE, creado al registrar el sobrante)` }]);
        }
      }
      const composicion = [...new Set(cargas.filter((m) => m.mp).map((m) => m.mp))].join(" + ");
      // De qué producción sale: la indicada o la última que recibió cargas de este retiro.
      const [ultima] = await tx
        .select({ id: cicloProduccion.id, fechaFin: cicloProduccion.fechaFin })
        .from(movimientoMaquina)
        .innerJoin(cicloProduccion, eq(movimientoMaquina.cicloId, cicloProduccion.id))
        .where(and(eq(movimientoMaquina.retiroMaquinaId, cab.id), eq(movimientoMaquina.tipo, "CARGA_TOLVA"), eq(movimientoMaquina.anulado, false)))
        .orderBy(desc(cicloProduccion.id))
        .limit(1);
      const cicloId = input.cicloId ?? ultima?.id ?? cab.cicloId;
      const [destinoCiclo] = cicloId ? await tx.select({ fechaFin: cicloProduccion.fechaFin }).from(cicloProduccion).where(eq(cicloProduccion.id, cicloId)) : [];
      const enCurso = destinoCiclo != null && destinoCiclo.fechaFin == null;

      const [m] = await tx
        .insert(movimientoMaquina)
        .values({
          retiroMaquinaId: cab.id,
          tipo: "SOBRANTE",
          cantidad: String(input.cantidadKg),
          cicloId,
          materiaPrimaDestinoId: destino.id,
          observaciones: [`Composición: ${composicion}`, input.observaciones?.trim()].filter(Boolean).join(" · "),
          usuarioId: actor.id,
          token: input.token || null,
        })
        .returning();
      // Queda a pie de máquina con su código: Materia prima lo pesa y lo pasa al stock general.
      const entradaId = await moverEnUbicacion(tx, {
        depositoId: ub.pie,
        tipo: "TRANSFORMACION",
        mpId: destino.id,
        delta: input.cantidadKg,
        origen: "TRANSFORMACION",
        origenId: m.id,
        motivo: `Sobrante de tolva del retiro ${numeroRetiro(cab.id)} · inyectora ${cab.inyectora} · composición: ${composicion} · queda a pie de máquina para pesar`,
        usuarioId: actor.id,
      });
      // Si la producción sigue en curso, el material sale de la tolva en la
      // proporción de lo cargado. Si ya cerró, su consumo ya se registró: el
      // sobrante entra y corrige ese consumo (no hay nada en tolva).
      const cargasUbic = enCurso ? cargas.filter((c) => c.movimientoId != null) : [];
      if (cargasUbic.length) {
        const porMp = new Map<number, { kg: number; nombre: string }>();
        for (const c of cargasUbic) {
          const a = porMp.get(c.mpId!) ?? { kg: 0, nombre: c.mp ?? "" };
          a.kg += Number(c.cantidad);
          porMp.set(c.mpId!, a);
        }
        const ids = [...porMp.keys()];
        const partes = repartirProporcional(input.cantidadKg, ids.map((id) => porMp.get(id)!.kg));
        for (let i = 0; i < ids.length; i++) {
          if (partes[i] <= 0) continue;
          await moverEnUbicacion(tx, {
            depositoId: ub.proceso,
            tipo: "TRANSFORMACION",
            mpId: ids[i],
            delta: -partes[i],
            origen: "TRANSFORMACION",
            origenId: m.id,
            contrapartidaId: entradaId,
            motivo: `Sale de la tolva como sobrante (${destino.nombre}) · retiro ${numeroRetiro(cab.id)}`,
            usuarioId: actor.id,
            nombreMp: porMp.get(ids[i])!.nombre,
            nombreUbicacion: "En la tolva",
          });
        }
      }
      await tx.update(movimientoMaquina).set({ movimientoId: entradaId }).where(eq(movimientoMaquina.id, m.id));
      return { id: m.id, codigo: `${destino.codigoInterno} · ${destino.nombre}`, creado };
    })
    .catch((e) => {
      if (e instanceof ErrorStock) return { error: e.message };
      throw e;
    });
}

/** Sobrantes que esperan a pie de máquina que Materia prima los pese. */
export async function sobrantesAPie() {
  const filas = await db
    .select({
      id: movimientoMaquina.id,
      kg: movimientoMaquina.cantidad,
      fecha: movimientoMaquina.fecha,
      cicloId: movimientoMaquina.cicloId,
      observaciones: movimientoMaquina.observaciones,
      inyectora: retiroMaquina.inyectora,
      retiroMaquinaId: retiroMaquina.id,
      materiaPrimaId: materiaPrima.id,
      codigo: materiaPrima.codigoInterno,
      nombre: materiaPrima.nombre,
      usuarioNombre: usuario.nombre,
    })
    .from(movimientoMaquina)
    .innerJoin(retiroMaquina, eq(movimientoMaquina.retiroMaquinaId, retiroMaquina.id))
    .innerJoin(materiaPrima, eq(movimientoMaquina.materiaPrimaDestinoId, materiaPrima.id))
    .innerJoin(usuario, eq(movimientoMaquina.usuarioId, usuario.id))
    .where(and(eq(movimientoMaquina.tipo, "SOBRANTE"), eq(movimientoMaquina.anulado, false), isNull(movimientoMaquina.pasadoEn)))
    .orderBy(asc(movimientoMaquina.fecha));
  return filas.map((f) => ({ ...f, kg: Number(f.kg), retiro: numeroRetiro(f.retiroMaquinaId) }));
}

/**
 * Materia prima pesa el sobrante y lo pasa del pie de máquina al stock general
 * (reunión 10/12/2026). Si la balanza da distinto de lo que informó el
 * operario, la diferencia queda como ajuste con el motivo.
 */
export async function pasarSobranteAlStock(
  actor: Actor,
  input: { movimientoMaquinaId: number; kgPesado: number; motivo?: string | null },
): Promise<Resultado & { diferencia?: number }> {
  if (!puedeRetirarMateriaPrima(actor.rol)) return { error: "El sobrante lo pesa y lo pasa Materia prima." };
  if (!Number.isFinite(input.kgPesado) || input.kgPesado < 0) return { error: "Indicá los kg que dio la balanza." };
  const ub = await ubicacionesMp();
  return db
    .transaction(async (tx) => {
      const [m] = await tx.select().from(movimientoMaquina).where(eq(movimientoMaquina.id, input.movimientoMaquinaId)).for("update");
      if (!m || m.tipo !== "SOBRANTE" || m.anulado) return { error: "Sobrante no encontrado." };
      if (m.pasadoEn) return { error: "Ese sobrante ya se pasó al stock general." };
      const [mp] = await tx.select().from(materiaPrima).where(eq(materiaPrima.id, m.materiaPrimaDestinoId!));
      const declarado = Number(m.cantidad);
      const dif = r3(input.kgPesado - declarado);
      if (Math.abs(dif) > EPS && !input.motivo?.trim()) return { error: `La balanza da ${dif > 0 ? "más" : "menos"} de lo que informó el operario: indicá el motivo.` };
      // Del pie de máquina sale lo que se registró; al stock general entra lo pesado.
      const hayEnPie = await tx
        .select({ cantidad: saldo.cantidad })
        .from(saldo)
        .where(and(eq(saldo.depositoId, ub.pie), eq(saldo.materiaPrimaId, mp.id)))
        .then((r) => Number(r[0]?.cantidad ?? 0));
      const sale = Math.min(declarado, hayEnPie);
      if (sale > EPS) {
        await trasladarMp(tx, {
          desdeId: ub.pie,
          haciaId: ub.deposito,
          mpId: mp.id,
          kg: sale,
          origen: "TRANSFORMACION",
          origenId: m.id,
          motivo: `Sobrante pesado y pasado al stock general · retiro ${numeroRetiro(m.retiroMaquinaId)}`,
          usuarioId: actor.id,
          nombreMp: mp.nombre,
          nombreDesde: "A pie de máquina",
        });
      }
      const ajuste = r3(input.kgPesado - sale);
      if (Math.abs(ajuste) > EPS) {
        await moverEnUbicacion(tx, {
          depositoId: ub.deposito,
          tipo: "AJUSTE",
          mpId: mp.id,
          delta: ajuste,
          origen: "DIFERENCIA_BALANZA",
          origenId: m.id,
          motivo: `Pesada del sobrante (informado ${declarado} kg, balanza ${input.kgPesado} kg)${input.motivo?.trim() ? `: ${input.motivo.trim()}` : ""}`,
          usuarioId: actor.id,
          nombreMp: mp.nombre,
          nombreUbicacion: "En el stock general",
        });
      }
      await tx.update(movimientoMaquina).set({ pasadoEn: new Date(), pasadoPorId: actor.id, kgPesado: String(input.kgPesado) }).where(eq(movimientoMaquina.id, m.id));
      await registrarCambios(tx, actor.id, [
        { entidad: "movimiento_maquina", entidadId: m.id, campo: "sobrante pasado al stock general", anterior: `${declarado} kg a pie de máquina`, nuevo: `${input.kgPesado} kg en el stock general`, motivo: input.motivo },
      ]);
      return { diferencia: dif };
    })
    .catch((e) => {
      if (e instanceof ErrorStock) return { error: e.message };
      throw e;
    });
}

// ---------------------------------------------------------------------------
// Conciliación y cierre del retiro
// ---------------------------------------------------------------------------

/**
 * Cierre definitivo: el saldo a pie de máquina de cada línea tiene que ser
 * cero. Lo que no cierra se registra como DIFERENCIA con su justificación
 * (obligatoria); no se modifica ninguna cantidad ya registrada.
 */
export async function cerrarRetiro(
  actor: Actor,
  retiroMaquinaId: number,
  justificaciones: Record<number, string>,
): Promise<Resultado & { pendientes?: { retiroMpId: number; pie: number }[] }> {
  if (!puedeRetirarMateriaPrima(actor.rol)) return { error: "No tenés permiso para cerrar retiros." };
  const ub = await ubicacionesMp();
  return db.transaction(async (tx) => {
    const [cab] = await tx.select().from(retiroMaquina).where(eq(retiroMaquina.id, retiroMaquinaId)).for("update");
    if (!cab) return { error: "Retiro no encontrado." };
    if (cab.estado === "CERRADO") return { error: `El retiro ${numeroRetiro(cab.id)} ya está cerrado.` };
    const lineas = await tx.select().from(retiroMp).where(eq(retiroMp.retiroMaquinaId, cab.id)).for("update");
    const saldos = await saldosDeLineas(tx, lineas.map((l) => l.id));
    const pendientes = [...saldos.values()].filter((s) => Math.abs(s.pie) > EPS).map((s) => ({ retiroMpId: s.retiroMpId, pie: s.pie }));
    const sinJustificar = pendientes.filter((p) => !justificaciones[p.retiroMpId]?.trim());
    if (sinJustificar.length > 0) {
      return {
        error: `Quedan ${sinJustificar.length} material(es) a pie de máquina sin cargar ni devolver. Cargalos, devolvelos o justificá la diferencia para cerrar.`,
        pendientes: sinJustificar,
      };
    }
    for (const p of pendientes) {
      const l = lineas.find((x) => x.id === p.retiroMpId)!;
      // La diferencia de balanza ajusta el saldo de pie de máquina (no se
      // toca ninguna cantidad ya registrada).
      const movId = await moverEnUbicacion(tx, {
        depositoId: ub.pie,
        tipo: "AJUSTE",
        mpId: l.materiaPrimaId,
        loteMpId: l.loteMpId,
        delta: -p.pie,
        origen: "DIFERENCIA_BALANZA",
        origenId: l.id,
        motivo: `Diferencia al cerrar el retiro ${numeroRetiro(cab.id)}: ${justificaciones[p.retiroMpId].trim()}`,
        usuarioId: actor.id,
        nombreUbicacion: "A pie de máquina",
      }).catch((e) => {
        // Retiros anteriores al circuito de ubicaciones: su material ya se había
        // descontado del depósito y no figura a pie de máquina.
        if (e instanceof ErrorStock) return null;
        throw e;
      });
      await tx.insert(movimientoMaquina).values({
        retiroMaquinaId: cab.id,
        retiroMpId: p.retiroMpId,
        tipo: "DIFERENCIA",
        cantidad: String(p.pie),
        cicloId: cab.cicloId,
        movimientoId: movId,
        observaciones: justificaciones[p.retiroMpId].trim(),
        usuarioId: actor.id,
      });
    }
    await tx.update(retiroMaquina).set({ estado: "CERRADO", cerradoPorId: actor.id, cerradoEn: new Date() }).where(eq(retiroMaquina.id, cab.id));
    await registrarCambios(tx, actor.id, [
      {
        entidad: "retiro_maquina",
        entidadId: cab.id,
        campo: "estado",
        anterior: "ABIERTO",
        nuevo: "CERRADO",
        motivo: pendientes.length ? pendientes.map((p) => `línea ${p.retiroMpId}: ${p.pie} kg — ${justificaciones[p.retiroMpId].trim()}`).join(" · ") : "Conciliado sin diferencias",
      },
    ]);
    return {};
  });
}

// ---------------------------------------------------------------------------
// Lectura
// ---------------------------------------------------------------------------

export type RetiroDetalle = Awaited<ReturnType<typeof obtenerRetirosMaquina>>[number];

/** Retiros con sus líneas, saldos y movimientos (filtrables). */
export async function obtenerRetirosMaquina(filtro: { ids?: number[]; estado?: "ABIERTO" | "CERRADO"; cicloId?: number; inyectora?: string; limite?: number } = {}) {
  const operario = usuario;
  const cabeceras = await db
    .select({
      r: retiroMaquina,
      operarioNombre: operario.nombre,
      productoCodigo: producto.codigo,
      productoKg: producto.kgPorUnidad,
      partidaNumero: partidaNexaSql,
      partidaId: cicloProduccion.partidaId,
      cicloAbierto: sql<boolean>`${cicloProduccion.fechaFin} is null`,
    })
    .from(retiroMaquina)
    .leftJoin(operario, eq(retiroMaquina.operarioId, operario.id))
    .leftJoin(cicloProduccion, eq(retiroMaquina.cicloId, cicloProduccion.id))
    .leftJoin(producto, eq(retiroMaquina.productoPrevistoId, producto.id))
    .leftJoin(partida, eq(cicloProduccion.partidaId, partida.id))
    .where(
      and(
        filtro.ids ? inArray(retiroMaquina.id, filtro.ids.length ? filtro.ids : [-1]) : undefined,
        filtro.estado ? eq(retiroMaquina.estado, filtro.estado) : undefined,
        filtro.inyectora ? eq(retiroMaquina.inyectora, filtro.inyectora) : undefined,
        filtro.cicloId
          ? sql`(${retiroMaquina.cicloId} = ${filtro.cicloId} or exists (select 1 from ${movimientoMaquina} mm where mm.retiro_maquina_id = ${retiroMaquina.id} and mm.ciclo_id = ${filtro.cicloId}))`
          : undefined,
      ),
    )
    .orderBy(desc(retiroMaquina.id))
    .limit(filtro.limite ?? 100);
  if (cabeceras.length === 0) return [];
  const ids = cabeceras.map((c) => c.r.id);
  const lineas = await db
    .select({
      id: retiroMp.id,
      retiroMaquinaId: retiroMp.retiroMaquinaId,
      materiaPrimaId: retiroMp.materiaPrimaId,
      materiaPrimaNombre: materiaPrima.nombre,
      materiaPrimaTipo: materiaPrima.tipo,
      loteMpId: retiroMp.loteMpId,
      loteCodigo: loteMp.codigoBarra,
      numeroLote: loteMp.numeroLote,
      certificadoNumero: certificadoCalidad.numeroCorrelativo,
      codigoLeido: retiroMp.codigoLeido,
      cantidad: retiroMp.cantidad,
      presentacionId: retiroMp.presentacionId,
      presentacionNombre: presentacionMp.nombre,
      kgPresentacion: presentacionMp.kg,
      anulado: retiroMp.anulado,
      anuladoMotivo: retiroMp.anuladoMotivo,
    })
    .from(retiroMp)
    .innerJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
    .leftJoin(presentacionMp, eq(retiroMp.presentacionId, presentacionMp.id))
    .leftJoin(loteMp, eq(retiroMp.loteMpId, loteMp.id))
    .leftJoin(certificadoCalidad, eq(loteMp.certificadoId, certificadoCalidad.id))
    .where(inArray(retiroMp.retiroMaquinaId, ids))
    .orderBy(asc(retiroMp.id));
  const saldos = await saldosDeLineas(db, lineas.map((l) => l.id));
  const destino = materiaPrima;
  const movs = await db
    .select({
      id: movimientoMaquina.id,
      retiroMaquinaId: movimientoMaquina.retiroMaquinaId,
      retiroMpId: movimientoMaquina.retiroMpId,
      tipo: movimientoMaquina.tipo,
      cantidad: movimientoMaquina.cantidad,
      cicloId: movimientoMaquina.cicloId,
      destinoNombre: destino.nombre,
      observaciones: movimientoMaquina.observaciones,
      usuarioNombre: usuario.nombre,
      fecha: movimientoMaquina.fecha,
      anulado: movimientoMaquina.anulado,
      anuladoMotivo: movimientoMaquina.anuladoMotivo,
    })
    .from(movimientoMaquina)
    .innerJoin(usuario, eq(movimientoMaquina.usuarioId, usuario.id))
    .leftJoin(destino, eq(movimientoMaquina.materiaPrimaDestinoId, destino.id))
    .where(inArray(movimientoMaquina.retiroMaquinaId, ids))
    .orderBy(asc(movimientoMaquina.fecha), asc(movimientoMaquina.id));

  return cabeceras.map((c) => {
    const ls = lineas
      .filter((l) => l.retiroMaquinaId === c.r.id)
      .map((l) => ({ ...l, cantidad: Number(l.cantidad), kgPresentacion: l.kgPresentacion != null ? Number(l.kgPresentacion) : null, saldo: saldos.get(l.id)! }));
    const ms = movs.filter((m) => m.retiroMaquinaId === c.r.id).map((m) => ({ ...m, cantidad: Number(m.cantidad) }));
    const sobrante = ms.filter((m) => m.tipo === "SOBRANTE" && !m.anulado).reduce((t, m) => t + m.cantidad, 0);
    const tot = (k: keyof SaldoLinea) => r3(ls.reduce((t, l) => t + (l.saldo[k] as number), 0));
    return {
      ...c.r,
      numero: numeroRetiro(c.r.id),
      operarioNombre: c.operarioNombre,
      productoCodigo: c.productoCodigo,
      productoKgPorUnidad: c.productoKg != null ? Number(c.productoKg) : null,
      partidaNumero: c.partidaNumero,
      partidaId: c.partidaId,
      cicloAbierto: c.cicloAbierto,
      lineas: ls,
      movimientos: ms,
      totales: { retirado: tot("retirado"), cargado: tot("cargado"), devuelto: tot("devuelto"), diferencia: tot("diferencia"), pie: tot("pie"), sobrante: r3(sobrante) },
    };
  });
}

// ---------------------------------------------------------------------------
// Control de material por ciclo
// ---------------------------------------------------------------------------

export type ControlMaterial = Awaited<ReturnType<typeof controlMaterialCiclo>>;

/**
 * Retirado vs cargado vs producido para un ciclo. El rendimiento teórico usa el
 * peso por pieza del producto (kg_por_unidad); si falta, se informa como dato
 * faltante en vez de estimarlo.
 */
export async function controlMaterialCiclo(cicloId: number) {
  const [c] = await db
    .select({
      ciclo: cicloProduccion,
      kgPorUnidad: producto.kgPorUnidad,
      productoCodigo: producto.codigo,
    })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .where(eq(cicloProduccion.id, cicloId));
  if (!c) return null;
  const movs = await db
    .select({ tipo: movimientoMaquina.tipo, cantidad: movimientoMaquina.cantidad, mpTipo: materiaPrima.tipo })
    .from(movimientoMaquina)
    .leftJoin(retiroMp, eq(movimientoMaquina.retiroMpId, retiroMp.id))
    .leftJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
    .where(and(eq(movimientoMaquina.cicloId, cicloId), eq(movimientoMaquina.anulado, false)));
  const suma = (f: (m: (typeof movs)[number]) => boolean) => r3(movs.filter(f).reduce((t, m) => t + Number(m.cantidad), 0));
  const retirosDelCiclo = await db
    .select({ cantidad: retiroMp.cantidad, mpTipo: materiaPrima.tipo, enCircuito: sql<boolean>`${retiroMp.retiroMaquinaId} is not null` })
    .from(retiroMp)
    .innerJoin(materiaPrima, eq(retiroMp.materiaPrimaId, materiaPrima.id))
    .where(and(eq(retiroMp.cicloId, cicloId), eq(retiroMp.anulado, false)));
  // Retiros anteriores al circuito de pie de máquina: se consumieron directo.
  const legado = r3(retirosDelCiclo.filter((r) => !r.enCircuito).reduce((t, r) => t + Number(r.cantidad), 0));
  const retirado = r3(retirosDelCiclo.reduce((t, r) => t + Number(r.cantidad), 0));
  const cargadoVirgen = r3(suma((m) => m.tipo === "CARGA_TOLVA" && m.mpTipo !== "MASTER") + retirosDelCiclo.filter((r) => !r.enCircuito && r.mpTipo !== "MASTER").reduce((t, r) => t + Number(r.cantidad), 0));
  const masterIncorporado = r3(suma((m) => m.tipo === "CARGA_TOLVA" && m.mpTipo === "MASTER") + retirosDelCiclo.filter((r) => !r.enCircuito && r.mpTipo === "MASTER").reduce((t, r) => t + Number(r.cantidad), 0));
  const cargado = r3(cargadoVirgen + masterIncorporado);
  const devuelto = suma((m) => m.tipo === "DEVOLUCION");
  const sobrante = suma((m) => m.tipo === "SOBRANTE");
  const kg = c.kgPorUnidad != null && Number(c.kgPorUnidad) > 0 ? Number(c.kgPorUnidad) : null;
  const producidas = c.ciclo.piezasProducidas;
  const buenas = c.ciclo.piezasEntregadas;
  const descarte = c.ciclo.piezasDescartadas;
  const teoricas = kg ? Math.floor((cargado - sobrante) / kg) : null;
  const residuos = r3(Number(c.ciclo.coladaKg ?? 0) + Number(c.ciclo.rebarbaKg ?? 0) + Number(c.ciclo.scrapKg ?? 0));
  const consumoProducido = kg && producidas != null ? r3(producidas * kg) : null;
  const diferenciaKg = consumoProducido != null && c.ciclo.fechaFin ? r3(cargado - sobrante - consumoProducido - residuos) : null;
  return {
    cicloId,
    cerrado: c.ciclo.fechaFin != null,
    retirado,
    legado,
    cargado,
    cargadoVirgen,
    masterIncorporado,
    devuelto,
    sobrante,
    kgPorPieza: kg,
    faltaDato: kg == null ? `${c.productoCodigo ?? "El producto"} no tiene configurado el peso por pieza (Panel Admin → Productos).` : null,
    piezasTeoricas: teoricas,
    piezasProducidas: producidas,
    piezasBuenas: buenas,
    piezasDescartadas: descarte,
    residuosKg: residuos,
    consumoProducidoKg: consumoProducido,
    /** cargado − sobrante − (producidas × peso) − colada/rebarba/scrap. */
    diferenciaKg,
  };
}

/** Retiros abiertos por inyectora: lo que hay a pie de máquina ahora. */
export async function pieDeMaquina() {
  const abiertos = await obtenerRetirosMaquina({ estado: "ABIERTO" });
  return abiertos;
}

/** Ciclos abiertos de una inyectora (para cargar material). */
export async function ciclosAbiertos() {
  return db
    .select({ id: cicloProduccion.id, inyectora: cicloProduccion.inyectora, productoCodigo: producto.codigo, partidaNumero: partidaNexaSql, partidaId: cicloProduccion.partidaId, fechaInicio: cicloProduccion.fechaInicio })
    .from(cicloProduccion)
    .leftJoin(producto, eq(cicloProduccion.productoId, producto.id))
    .leftJoin(partida, eq(cicloProduccion.partidaId, partida.id))
    .where(isNull(cicloProduccion.fechaFin))
    .orderBy(desc(cicloProduccion.fechaInicio));
}

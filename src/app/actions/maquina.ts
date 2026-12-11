"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getUsuarioActual } from "@/lib/session";
import { parseCantidadAR } from "@/lib/presentaciones";
import {
  cargarEnTolva,
  cerrarRetiro,
  devolverADeposito,
  identificarCodigoMp, identificarCodigoRetiro,
  numeroRetiro,
  registrarRetiroMaquina,
  registrarSobrante,
  pasarSobranteAlStock,
  type LineaRetiroInput,
} from "@/lib/data/maquina";
import { anularLineaRetiro, anularMovimientoMaquina, corregirCierreCiclo, corregirIngresoLote, type CorreccionCierre } from "@/lib/data/correcciones";

export type EstadoMaquina = { error?: string; ok?: string };

function num(fd: FormData, k: string): number | null {
  const v = String(fd.get(k) ?? "").trim().replace(",", ".");
  return v === "" ? null : Number(v);
}
function txt(fd: FormData, k: string): string | null {
  return String(fd.get(k) ?? "").trim() || null;
}

function revalidar(cicloId?: number | null, retiroId?: number | null) {
  revalidatePath("/materia-prima");
  revalidatePath("/produccion");
  if (cicloId) revalidatePath(`/produccion/${cicloId}`);
  if (retiroId) revalidatePath(`/materia-prima/retiros/${retiroId}`);
}

export async function identificarCodigoAction(codigo: string, productoNumero: string | null) {
  await getUsuarioActual();
  return identificarCodigoMp(codigo, productoNumero);
}

/** Lectura del retiro a pie de máquina: lote (27 dígitos) o código de material. */
export async function identificarCodigoRetiroAction(codigo: string, productoNumero: string | null) {
  await getUsuarioActual();
  return identificarCodigoRetiro(codigo, productoNumero);
}

export async function registrarRetiroAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  let lineas: LineaRetiroInput[] = [];
  try {
    lineas = JSON.parse(String(fd.get("lineas") ?? "[]"));
  } catch {
    return { error: "No se pudieron leer los materiales del formulario." };
  }
  const cicloId = num(fd, "cicloId");
  const r = await registrarRetiroMaquina(usuario, {
    cicloId,
    tandaId: num(fd, "tandaId"),
    inyectora: txt(fd, "inyectora"),
    operarioId: num(fd, "operarioId"),
    entregaId: num(fd, "entregaId"),
    piezasPrevistas: num(fd, "piezasPrevistas"),
    observaciones: txt(fd, "observaciones"),
    lineas,
    token: txt(fd, "token"),
  });
  if (r.error) return { error: r.error };
  revalidar(cicloId, r.id);
  // Desde una producción se vuelve a la producción (bug de la demo: el "volver"
  // llevaba a Materia prima).
  // Materia prima no entra a Producción: vuelve a su lista (cambios del 23/11/2026).
  if (cicloId && usuario.rol !== "MATERIA_PRIMA" && usuario.rol !== "RETIROS_MP") redirect(`/produccion/${cicloId}?ok=${encodeURIComponent(`Retiro ${numeroRetiro(r.id!)} registrado: el material quedó a pie de máquina.`)}`);
  // Reunión 20/11/2026: ya no se pasa a la pantalla de conciliación del retiro
  // («no sabés qué hacer»): se vuelve a la lista de lo que hay que llevar.
  revalidatePath("/materia-prima/retiro");
  revalidatePath("/taller");
  redirect(`/materia-prima/retiro?ok=${encodeURIComponent(`Listo: el material quedó a pie de máquina (retiro ${numeroRetiro(r.id!)}). El operario lo ve en su pantalla.`)}`);
}

export async function cargarTolvaAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const cicloId = num(fd, "cicloId");
  const r = await cargarEnTolva(usuario, {
    retiroMpId: num(fd, "retiroMpId") ?? 0,
    cantidadKg: num(fd, "cantidadKg") ?? NaN,
    cicloId: cicloId ?? 0,
    observaciones: txt(fd, "observaciones"),
    token: txt(fd, "token"),
  });
  if (r.error) return { error: r.error };
  revalidar(cicloId, num(fd, "retiroMaquinaId"));
  return { ok: r.repetido ? "Esa carga ya estaba registrada." : "Carga en tolva registrada." };
}

export async function devolverAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const r = await devolverADeposito(usuario, {
    retiroMpId: num(fd, "retiroMpId") ?? 0,
    cantidadKg: num(fd, "cantidadKg") ?? NaN,
    observaciones: txt(fd, "observaciones"),
    token: txt(fd, "token"),
  });
  if (r.error) return { error: r.error };
  revalidar(num(fd, "cicloId"), num(fd, "retiroMaquinaId"));
  return { ok: r.repetido ? "Esa devolución ya estaba registrada." : "Devolución al depósito registrada." };
}

export async function sobranteAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const retiroMaquinaId = num(fd, "retiroMaquinaId") ?? 0;
  const r = await registrarSobrante(usuario, {
    retiroMaquinaId,
    // Vacío = el código de esa mezcla (se crea con el siguiente correlativo si no existe).
    materiaPrimaDestinoId: num(fd, "materiaPrimaDestinoId") || null,
    cantidadKg: num(fd, "cantidadKg") ?? NaN,
    observaciones: txt(fd, "observaciones"),
    token: txt(fd, "token"),
  });
  if (r.error) return { error: r.error };
  revalidar(num(fd, "cicloId"), retiroMaquinaId);
  return { ok: r.repetido ? "Ese sobrante ya estaba registrado." : `Sobrante registrado${r.creado ? " con un código nuevo" : ""} (${r.codigo}): queda a pie de máquina hasta que se pese y se pase al stock general.` };
}

export async function pasarSobranteAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const kg = parseCantidadAR(String(fd.get("kgPesado") ?? ""));
  if (kg == null) return { error: "No se entienden los kg: escribí, por ejemplo, 12,5." };
  const r = await pasarSobranteAlStock(usuario, { movimientoMaquinaId: num(fd, "movimientoMaquinaId") ?? 0, kgPesado: kg, motivo: txt(fd, "motivo") });
  if (r.error) return { error: r.error };
  revalidar(null, null);
  return { ok: r.diferencia ? `Sobrante pasado al stock general, con ${r.diferencia > 0 ? "+" : ""}${r.diferencia} kg de diferencia de balanza.` : "Sobrante pasado al stock general." };
}

export async function cerrarRetiroAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const retiroMaquinaId = num(fd, "retiroMaquinaId") ?? 0;
  const justificaciones: Record<number, string> = {};
  for (const [k, v] of fd.entries()) {
    const m = /^justificacion_(\d+)$/.exec(k);
    if (m && String(v).trim()) justificaciones[Number(m[1])] = String(v);
  }
  const r = await cerrarRetiro(usuario, retiroMaquinaId, justificaciones);
  if (r.error) return { error: r.error };
  revalidar(num(fd, "cicloId"), retiroMaquinaId);
  return { ok: "Retiro conciliado y cerrado." };
}

// --- Correcciones de Supervisión -------------------------------------------

export async function anularLineaAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const r = await anularLineaRetiro(usuario, num(fd, "retiroMpId") ?? 0, txt(fd, "motivo"));
  if (r.error) return { error: r.error };
  revalidar(num(fd, "cicloId"), num(fd, "retiroMaquinaId"));
  return { ok: "Línea anulada: el material volvió al depósito." };
}

export async function anularMovimientoAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const r = await anularMovimientoMaquina(usuario, num(fd, "movimientoId") ?? 0, txt(fd, "motivo"));
  if (r.error) return { error: r.error };
  revalidar(num(fd, "cicloId"), num(fd, "retiroMaquinaId"));
  return { ok: "Movimiento anulado y regularizado." };
}

export async function corregirCicloAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const cicloId = num(fd, "cicloId") ?? 0;
  const cambios: CorreccionCierre = {};
  const enteros = ["golpesFin", "piezasDescartadas", "piezasEntregadas"] as const;
  for (const k of enteros) if (fd.has(k)) cambios[k] = num(fd, k);
  for (const k of ["coladaKg", "rebarbaKg", "scrapKg", "observaciones"] as const) if (fd.has(k)) cambios[k] = txt(fd, k);
  const r = await corregirCierreCiclo(usuario, cicloId, cambios, txt(fd, "motivo"));
  if (r.error) return { error: r.error };
  revalidar(cicloId);
  return { ok: "Cierre corregido y auditado." };
}

export async function corregirLoteAction(_prev: EstadoMaquina, fd: FormData): Promise<EstadoMaquina> {
  const usuario = await getUsuarioActual();
  const r = await corregirIngresoLote(usuario, num(fd, "loteId") ?? 0, num(fd, "cantidadKg") ?? NaN, txt(fd, "motivo"));
  if (r.error) return { error: r.error };
  revalidar();
  return { ok: "Ingreso del lote corregido y auditado." };
}

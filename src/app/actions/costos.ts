"use server";

/**
 * Administración → Costos (docs/26). Permisos y auditoría en la capa de datos
 * (src/lib/data/costos.ts); acá se lee el formulario y se vuelve al mes.
 */
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getUsuarioActual } from "@/lib/session";
import type { Resultado } from "@/lib/data/auditoria";
import { agregarGasto, copiarGastos, editarGasto, guardarCostoMes, guardarGrupoCosto, guardarPrecioVenta, quitarGasto } from "@/lib/data/costos";
import { parseCantidadAR } from "@/lib/presentaciones";
import type { GrupoCosto } from "@/lib/costos-reglas";

function texto(fd: FormData, k: string): string | null {
  const v = String(fd.get(k) ?? "").trim();
  return v === "" ? null : v;
}

/** Montos con formato argentino («1.850,50») o con punto decimal. Vacío = null; inválido = NaN. */
function monto(fd: FormData, k: string): number | null {
  const v = texto(fd, k);
  if (v == null) return null;
  const n = parseCantidadAR(v.replace(/[$\s%]/g, ""));
  return n == null || !Number.isFinite(n) ? NaN : n;
}

function volver(fd: FormData, r: Resultado, ok: string): never {
  const mes = String(fd.get("mes") ?? "");
  const q = new URLSearchParams();
  if (/^\d{4}-\d{2}-01$/.test(mes)) q.set("mes", mes.slice(0, 7));
  q.set(r.error ? "error" : "ok", r.error ?? ok);
  revalidatePath("/", "layout");
  const ancla = String(fd.get("ancla") ?? "");
  redirect(`/admin/costos?${q.toString()}${ancla ? `#${ancla}` : ""}`);
}

export async function guardarCostoMesAction(fd: FormData) {
  const u = await getUsuarioActual();
  const r = await guardarCostoMes(
    u,
    String(fd.get("mes")),
    {
      precioCopolimero: monto(fd, "precioCopolimero"),
      precioPlastomer: monto(fd, "precioPlastomer"),
      precioMaster: monto(fd, "precioMaster"),
      costoHoraOperario: monto(fd, "costoHoraOperario"),
      horasMaquinaMes: monto(fd, "horasMaquinaMes"),
    },
    texto(fd, "motivo"),
  );
  volver(fd, r, "Valores del mes guardados.");
}

function leerGasto(fd: FormData) {
  const tipo = fd.get("tipo") === "ADMINISTRACION" ? ("ADMINISTRACION" as const) : ("FABRICA" as const);
  return { concepto: texto(fd, "concepto") ?? "", tipo, importe: monto(fd, "importe") ?? NaN, porcentajeNexa: monto(fd, "porcentajeNexa") ?? NaN };
}

export async function agregarGastoAction(fd: FormData) {
  const u = await getUsuarioActual();
  const r = await agregarGasto(u, { mes: String(fd.get("mes")), ...leerGasto(fd) });
  volver(fd, r, "Gasto agregado.");
}

export async function editarGastoAction(fd: FormData) {
  const u = await getUsuarioActual();
  const r = await editarGasto(u, Number(fd.get("id")), leerGasto(fd), texto(fd, "motivo"));
  volver(fd, r, "Gasto guardado.");
}

export async function quitarGastoAction(fd: FormData) {
  const u = await getUsuarioActual();
  const r = await quitarGasto(u, Number(fd.get("id")));
  volver(fd, r, "Gasto quitado.");
}

export async function copiarGastosAction(fd: FormData) {
  const u = await getUsuarioActual();
  const r = await copiarGastos(u, String(fd.get("mes")));
  volver(fd, r, "Gastos copiados: revisá los importes del mes.");
}

export async function guardarGrupoCostoAction(fd: FormData) {
  const u = await getUsuarioActual();
  const g = String(fd.get("grupo") ?? "");
  const grupo = g === "COPOLIMERO" || g === "PLASTOMER" || g === "MASTER" ? (g as GrupoCosto) : null;
  const r = await guardarGrupoCosto(u, Number(fd.get("id")), grupo);
  volver(fd, r, "Grupo de precio guardado.");
}

export async function guardarPrecioVentaAction(fd: FormData) {
  const u = await getUsuarioActual();
  const precio = monto(fd, "precio");
  const r =
    precio != null && Number.isNaN(precio)
      ? { error: "Precio inválido." }
      : await guardarPrecioVenta(u, Number(fd.get("id")), precio, fd.get("por") === "M2" ? "M2" : "PIEZA", texto(fd, "motivo"));
  volver(fd, r, "Precio de venta guardado.");
}

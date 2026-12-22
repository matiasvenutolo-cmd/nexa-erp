"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import {
  crearPedido,
  cancelarPedido,
  editarPedido,
  cambiarPrioridad,
  asignarProductoALinea,
  archivarPedido,
  editarLineasPedido,
  guardarPreciosPedido,
  type CambioLineaPedido,
} from "@/lib/data/pedidos";
import { resolverClienteDelPedido } from "@/lib/data/clientes";
import { crearProductoNuevo } from "@/lib/data/catalogo";
import { getUsuarioActual } from "@/lib/session";
import { puedeCrearPedido, puedeCrearProducto } from "@/lib/auth/permisos";
import { verPrecios as verPreciosDe } from "@/lib/vista";
import { parseCantidadAR } from "@/lib/presentaciones";
import type { FamiliaProducto, TipoProducto } from "@/lib/catalogo-normalizacion";

export type FormState = { error?: string; ok?: boolean };

type LineaEntrante = {
  productoId: number | null;
  colorTexto: string | null;
  cantidad: number;
  /** Precio sin IVA por pieza (22/12/2026); sólo lo manda quien ve precios. */
  precioUnitario?: number | null;
  // Presentes sólo cuando la línea pide dar de alta el color como producto
  // nuevo (docs/06-comentarios-produccion.md §5).
  crearProducto?: boolean;
  familia?: FamiliaProducto;
  tipo?: TipoProducto;
  proveedorMasterId?: number;
  masterNombre?: string;
  masterCodigo?: string;
};

/**
 * Alta de pedido. Replica el circuito real: el color sale de una lista del
 * catálogo, así que en el caso normal cada línea queda con su SKU resuelto
 * desde el momento en que se carga — regla 1 de docs/03-plan-release-1.md,
 * nada de re-tipear después.
 */
export async function crearPedidoAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const usuario = await getUsuarioActual();
  // Defensa en profundidad: src/proxy.ts ya bloquea la navegación a esta
  // ruta para quien no gestiona pedidos, pero una mutación no debe confiar
  // sólo en el middleware — ver AGENTS.md regla 2 y src/lib/auth/permisos.ts.
  if (!puedeCrearPedido(usuario.rol)) return { error: "No tenés permiso para cargar pedidos." };

  const fechaPedido = String(fd.get("fechaPedido") ?? "").trim();
  if (!fechaPedido) return { error: "Falta la fecha del pedido." };

  const contacto = String(fd.get("contacto") ?? "").trim() || null;
  const domicilioEntrega = String(fd.get("domicilio") ?? "").trim() || null;

  let lineas: LineaEntrante[];
  try {
    lineas = JSON.parse(String(fd.get("lineas") ?? "[]"));
  } catch {
    return { error: "No se pudieron leer los ítems del pedido." };
  }
  const lineasValidas = lineas.filter((l) => l.cantidad > 0);
  if (lineasValidas.length === 0) return { error: "Agregá al menos un ítem con cantidad." };

  // Cada renglón es UN producto del catálogo: un color de la lista o un color
  // especial que se registra (Definiciones pendientes, respuestas 1 y 6).
  // Nunca un texto libre sin producto.
  if (lineasValidas.some((l) => !l.productoId && !l.crearProducto)) {
    return { error: "Cada ítem tiene que ser un color de la lista o un color especial registrado — elegí el color de cada renglón." };
  }
  const algunaCreaProducto = lineasValidas.some((l) => l.crearProducto && !l.productoId);
  if (algunaCreaProducto && !puedeCrearProducto(usuario.rol)) {
    return { error: "No tenés permiso para registrar colores especiales." };
  }

  const clienteResuelto = await resolverClienteDelPedido({
    clienteId: Number(fd.get("clienteId")) || null,
    nombreNuevo: String(fd.get("clienteNuevo") ?? ""),
    telefono: contacto,
    domicilio: domicilioEntrega,
  });
  if ("error" in clienteResuelto) return { error: clienteResuelto.error };
  const cid = clienteResuelto.id;

  // Antes de crear el pedido: resolver los colores especiales en productos
  // reales del catálogo. Si alguno falla, se corta acá — no queda un pedido
  // a medio crear con una línea rota.
  for (const l of lineasValidas) {
    if (!l.crearProducto || l.productoId) continue;
    if (!l.familia || !l.tipo || !l.proveedorMasterId || !l.colorTexto?.trim()) {
      return { error: "Para un color especial hacen falta el nombre del color y el proveedor del master." };
    }
    const resultado = await crearProductoNuevo(usuario, {
      familia: l.familia,
      tipo: l.tipo,
      colorNombre: l.colorTexto,
      proveedorMasterId: l.proveedorMasterId,
      clienteId: cid,
      masterNombre: l.masterNombre ?? null,
      masterCodigo: l.masterCodigo ?? null,
    });
    if (!resultado.ok) return { error: resultado.error };
    l.productoId = resultado.id;
  }

  // El N° de orden lo carga Ventas: es el que da el sistema de pedidos en la
  // nube, para que coincidan (listado de mejoras durante el uso, nov. 2026).
  const numeroOrden = String(fd.get("numeroOrden") ?? "").trim();
  if (!numeroOrden) return { error: "Cargá el N° de orden del pedido." };
  // Cajas o pallet: obligatorio al cargar (pedido del cliente, 08/12/2026).
  const formaEntrega = fd.get("formaEntrega");
  if (formaEntrega !== "CAJA" && formaEntrega !== "PALLET") return { error: "Elegí cómo se entrega: en cajas o palletizado." };
  const prioridad = Number(fd.get("prioridad") ?? 0) || 0;
  // Igual que arriba: quien no ve precios en la UI tampoco puede fijarlos
  // mandando el campo a mano.
  const verPrecios = await verPreciosDe(usuario);
  const total = verPrecios ? String(fd.get("total") ?? "").trim() : "";
  const senia = verPrecios ? String(fd.get("senia") ?? "").trim() : "";
  const metodoPago = verPrecios ? String(fd.get("metodoPago") ?? "").trim() || null : null;
  const numeroComprobante = verPrecios ? String(fd.get("numeroComprobante") ?? "").trim() || null : null;
  const precioDe = (l: LineaEntrante) => (verPrecios && typeof l.precioUnitario === "number" && Number.isFinite(l.precioUnitario) && l.precioUnitario >= 0 ? l.precioUnitario.toFixed(2) : null);

  const creado = await crearPedido({
    clienteId: cid,
    fechaPedido,
    fechaEntregaPactada: String(fd.get("fechaEntregaPactada") ?? "").trim() || null,
    numeroOrden,
    contacto,
    domicilioEntrega,
    modoEntrega: String(fd.get("modoEntrega") ?? "").trim() || null,
    requiereColocacion: fd.get("requiereColocacion") === "1",
    formaEntrega,
    metodoPago,
    total: total || null,
    senia: senia || null,
    numeroComprobante,
    observaciones: String(fd.get("observaciones") ?? "").trim() || null,
    usuarioId: usuario.id,
    lineas: lineasValidas.map((l) => ({
      productoId: l.productoId,
      colorTexto: l.colorTexto,
      unidadesPedidas: Math.round(l.cantidad),
      precioUnitario: precioDe(l),
    })),
    prioridad,
    motivoPrioridad: String(fd.get("motivoPrioridad") ?? "").trim() || null,
    token: String(fd.get("token") ?? "").trim() || null,
  });

  if ("error" in creado) return { error: creado.error };

  revalidatePath("/pedidos");
  // Vuelve al listado general con el aviso temporal de éxito.
  redirect(`/pedidos?creado=${creado.id}`);
}

function revalidarPedido(id: number) {
  revalidatePath("/pedidos");
  revalidatePath(`/pedidos/${id}`);
}

export async function cancelarPedidoAction(pedidoId: number) {
  const usuario = await getUsuarioActual();
  const r = await cancelarPedido(usuario, pedidoId);
  revalidarPedido(pedidoId);
  return r;
}

export async function editarPedidoAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const usuario = await getUsuarioActual();
  if (!puedeCrearPedido(usuario.rol)) return { error: "No tenés permiso para modificar pedidos." };

  const pedidoId = Number(fd.get("pedidoId"));
  const verPrecios = await verPreciosDe(usuario);

  const r = await editarPedido(pedidoId, {
    fechaEntregaPactada: String(fd.get("fechaEntregaPactada") ?? "").trim() || null,
    numeroOrden: String(fd.get("numeroOrden") ?? "").trim() || undefined,
    contacto: String(fd.get("contacto") ?? "").trim() || null,
    domicilioEntrega: String(fd.get("domicilio") ?? "").trim() || null,
    modoEntrega: String(fd.get("modoEntrega") ?? "").trim() || null,
    requiereColocacion: fd.get("requiereColocacion") === "1",
    formaEntrega: fd.get("formaEntrega") === "PALLET" ? "PALLET" : fd.get("formaEntrega") === "CAJA" ? "CAJA" : undefined,
    metodoPago: verPrecios ? String(fd.get("metodoPago") ?? "").trim() || null : undefined,
    total: verPrecios ? String(fd.get("total") ?? "").trim() || null : undefined,
    senia: verPrecios ? String(fd.get("senia") ?? "").trim() || null : undefined,
    numeroComprobante: verPrecios ? String(fd.get("numeroComprobante") ?? "").trim() || null : undefined,
    observaciones: String(fd.get("observaciones") ?? "").trim() || null,
  });
  if (r.error) return r;

  revalidarPedido(pedidoId);
  redirect(`/pedidos/${pedidoId}`);
}

export async function cambiarPrioridadAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const usuario = await getUsuarioActual();
  const pedidoId = Number(fd.get("pedidoId"));
  const r = await cambiarPrioridad(
    usuario,
    pedidoId,
    Number(fd.get("prioridad")),
    String(fd.get("motivo") ?? "").trim() || null,
    String(fd.get("detalle") ?? "").trim() || null,
  );
  if (r.error) return r;
  revalidarPedido(pedidoId);
  revalidatePath("/produccion");
  return { ok: true };
}

export async function asignarProductoAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const usuario = await getUsuarioActual();
  const pedidoId = Number(fd.get("pedidoId"));
  const r = await asignarProductoALinea(
    usuario,
    Number(fd.get("lineaId")),
    Number(fd.get("productoId")),
    String(fd.get("confirmacion") ?? "").trim() || null,
  );
  if (r.error) return r;
  revalidarPedido(pedidoId);
  return { ok: true };
}

export async function archivarPedidoAction(_p: { error?: string; ok?: string }, fd: FormData): Promise<{ error?: string; ok?: string }> {
  const usuario = await getUsuarioActual();
  const pedidoId = Number(fd.get("pedidoId"));
  const desarchivar = fd.get("desarchivar") === "1";
  const r = await archivarPedido(usuario, pedidoId, String(fd.get("motivo") ?? "") || null, desarchivar);
  if (r.error) return { error: r.error };
  revalidatePath("/pedidos");
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath("/produccion");
  return { ok: desarchivar ? "El pedido vuelve a las vistas operativas." : "Pedido archivado: ya no aparece en las vistas operativas (se puede desarchivar)." };
}

/** Cambios en los productos del pedido (agregar, cambiar cantidad, quitar). */
export async function editarLineasPedidoAction(_p: { error?: string; ok?: string }, fd: FormData): Promise<{ error?: string; ok?: string }> {
  const u = await getUsuarioActual();
  const pedidoId = Number(fd.get("pedidoId"));
  let cambios: CambioLineaPedido[] = [];
  try {
    cambios = JSON.parse(String(fd.get("cambios") ?? "[]"));
  } catch {
    return { error: "No se pudieron leer los cambios." };
  }
  const r = await editarLineasPedido(u, pedidoId, cambios, String(fd.get("motivo") ?? "").trim() || null);
  if (r.error) return { error: r.error };
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath("/pedidos");
  revalidatePath("/produccion");
  return { ok: "Productos actualizados: Administración y el Encargado recibieron el aviso." };
}


/** Precios de venta de los renglones (22/12/2026): sólo quien ve precios. */
export async function guardarPreciosPedidoAction(_p: { error?: string; ok?: string }, fd: FormData): Promise<{ error?: string; ok?: string }> {
  const u = await getUsuarioActual();
  if (!(await verPreciosDe(u))) return { error: "Los precios los carga quien ve precios." };
  const pedidoId = Number(fd.get("pedidoId"));
  const precios: { lineaId: number; valor: number | null }[] = [];
  for (const [k, v] of fd.entries()) {
    if (!k.startsWith("precio_")) continue;
    const txt = String(v).trim();
    const valor = txt === "" ? null : parseCantidadAR(txt);
    if (txt !== "" && valor == null) return { error: `No se entiende el precio «${txt}».` };
    precios.push({ lineaId: Number(k.slice(7)), valor });
  }
  const r = await guardarPreciosPedido(u, pedidoId, precios);
  if (r.error) return { error: r.error };
  revalidatePath(`/pedidos/${pedidoId}`);
  revalidatePath("/indicadores");
  return { ok: "Precios guardados." };
}

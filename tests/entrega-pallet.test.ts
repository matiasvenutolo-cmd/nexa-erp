/**
 * Pedido del cliente (08/12/2026): cada pedido dice si se entrega en cajas o
 * palletizado. Lo palletizado se produce sin cajas: queda como un pallet del
 * pedido, con cantidad variable, sin etiqueta y con su partida (trazabilidad).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";

vi.mock("@/lib/db/client", async () => {
  const { holder } = await import("./helpers/db");
  return {
    get db() {
      return holder.db;
    },
  };
});

import { abrirBase, cerrarBase, holder, sembrar, type Semilla } from "./helpers/db";
import * as schema from "@/lib/db/schema";
import { coberturaPorLinea, crearPedido, editarPedido, palletsDelPedido } from "@/lib/data/pedidos";
import { crearTanda, iniciarProduccionDeTanda } from "@/lib/data/planificacion";
import { cerrarProduccionTaller, cerrarTurno, tomarTurno, vistaTaller } from "@/lib/data/taller";
import { etiquetasDe } from "@/lib/data/produccion";
import { iniciarDespacho, piquear } from "@/lib/data/despachos";
import { hoyISO } from "@/lib/format";

let s: Semilla;
const db = () => holder.db!;
const hoy = hoyISO();

async function pedido(productoId: number, unidades: number, formaEntrega: "CAJA" | "PALLET") {
  const r = await crearPedido({
    clienteId: s.cliente.id,
    numeroOrden: null,
    fechaPedido: hoy,
    fechaEntregaPactada: null,
    contacto: null,
    domicilioEntrega: null,
    modoEntrega: null,
    requiereColocacion: false,
    formaEntrega,
    metodoPago: null,
    total: null,
    senia: null,
    numeroComprobante: null,
    observaciones: null,
    usuarioId: s.usuarios.ADMINISTRACION.id,
    lineas: [{ productoId, colorTexto: null, unidadesPedidas: unidades }],
  });
  if (!("id" in r)) return { error: r.error };
  const [l] = await db().select().from(schema.pedidoLinea).where(eq(schema.pedidoLinea.pedidoId, r.id));
  return { id: r.id, lineaId: l.id };
}

beforeAll(async () => {
  s = await sembrar(await abrirBase());
});
afterAll(cerrarBase);

describe("Pedido en cajas o palletizado", () => {
  it("palletizado sólo desde 200 baldosas; los accesorios no cuentan", async () => {
    expect((await pedido(s.productos.rejNegro.id, 150, "PALLET")).error).toMatch(/al menos 200 baldosas \(este pedido tiene 150\)/);
    expect((await pedido(s.productos.esqNegro.id, 900, "PALLET")).error).toMatch(/tiene 0/);
    expect((await pedido(s.productos.rejNegro.id, 150, "CAJA")).error).toBeUndefined();
  });
});

describe("Producción: lo palletizado no se encaja", () => {
  let enPallet: { id: number; lineaId: number };
  let enCajas: { id: number; lineaId: number };
  let cicloId: number;

  it("la producción reparte: primero el pallet del pedido, el resto en cajas", async () => {
    enCajas = (await pedido(s.productos.rejNegro.id, 100, "CAJA")) as { id: number; lineaId: number };
    enPallet = (await pedido(s.productos.rejNegro.id, 280, "PALLET")) as { id: number; lineaId: number };
    const t = await crearTanda(s.usuarios.ENCARGADO, {
      productoId: s.productos.rejNegro.id,
      lineas: [
        { pedidoLineaId: enCajas.lineaId, cantidad: 100 },
        { pedidoLineaId: enPallet.lineaId, cantidad: 280 },
      ],
    });
    expect(t.error).toBeUndefined();
    cicloId = (await iniciarProduccionDeTanda(s.usuarios.ENCARGADO, t.id!, { golpesInicio: 0 })).cicloId!;
    expect((await tomarTurno(s.usuarios.OPERARIO, { cicloId, turno: "MANANA", operarioNombre: "Juan" })).error).toBeUndefined();
    // El operario ve cuántas van en pallet y para quién.
    expect((await vistaTaller("8")).produccion!.enPallet).toEqual([expect.objectContaining({ pedidoId: enPallet.id, piezas: 280 })]);
    // Primer turno: 250 piezas, todas al pallet (le faltan 280).
    const r1 = await cerrarTurno(s.usuarios.OPERARIO, { cicloId, golpesFin: 250 });
    expect(r1).toMatchObject({ piezas: 250, cajas: 0, enPallet: 250 });
    await tomarTurno(s.usuarios.OPERARIO, { cicloId, turno: "TARDE", operarioNombre: "Juan", recepcionOk: true });
    // Al terminar: 130 más → 30 completan el pallet y 100 van en 4 cajas.
    const r2 = await cerrarProduccionTaller(s.usuarios.OPERARIO, { cicloId, golpesFin: 380, descartePiezas: 0 });
    expect(r2).toMatchObject({ piezasAStock: 380, cajas: 4, enPallet: 280 });
    const pallets = await palletsDelPedido(enPallet.id);
    expect(pallets.map((p) => p.cantidad)).toEqual([250, 30]);
    expect(pallets.every((p) => p.partida != null)).toBe(true);
    const [sinEtiqueta] = await db().select().from(schema.caja).where(and(eq(schema.caja.cicloId, cicloId), eq(schema.caja.esPallet, true)));
    expect(sinEtiqueta.codigoEtiqueta).toBeNull();
    // Las etiquetas sólo son de las cajas.
    expect((await etiquetasDe({ cicloId })).reduce((t, e) => t + e.cantidad, 0)).toBe(100);
  });

  it("lo del pallet queda para su pedido al repartir el stock", async () => {
    const cob = await coberturaPorLinea([s.productos.rejNegro.id]);
    expect(cob.get(enPallet.lineaId)).toMatchObject({ cubierto: 280, faltaProducir: 0 });
    // Las 100 en cajas se reparten por prioridad entre los pedidos en cajas (hay uno anterior):
    // el pedido más viejo no se lleva las del pallet.
    expect([...cob.values()].reduce((t, c) => t + c.cubierto, 0)).toBe(380);
  });

  it("otro pedido no se puede llevar el pallet; el suyo lo arma con su código", async () => {
    const [pal] = await palletsDelPedido(enPallet.id);
    const dOtro = (await iniciarDespacho(s.usuarios.DESPACHO, enCajas.id)).id!;
    expect((await piquear(s.usuarios.DESPACHO, dOtro, { codigo: pal.codigo, cajaCompleta: true })).alerta).toMatch(/pallet producido para otro pedido/);
    const d = (await iniciarDespacho(s.usuarios.DESPACHO, enPallet.id)).id!;
    for (const p of await palletsDelPedido(enPallet.id)) {
      expect((await piquear(s.usuarios.DESPACHO, d, { codigo: p.codigo, cajaCompleta: true })).ok).toMatch(/unidades armadas/);
    }
  });

  it("con piezas en pallet ya no se puede pasar el pedido a cajas", async () => {
    expect((await editarPedido(enPallet.id, { fechaEntregaPactada: null, contacto: null, domicilioEntrega: null, modoEntrega: null, requiereColocacion: false, observaciones: null, formaEntrega: "CAJA" })).error).toMatch(/ya tiene piezas producidas en pallet/);
  });
});

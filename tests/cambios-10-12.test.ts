/**
 * Cambios de la reunión del 10/12/2026: retiro por bolsa exacta (master sólo
 * de bolsitas armadas), carga de la tolva con las bolsas reales y múltiplos de
 * la receta, sobrante con código automático que queda a pie de máquina,
 * conteo que ajusta siempre, materiales editables por Materia prima y
 * pedidos a Compras urgentes / en standby.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", async () => {
  const { holder } = await import("./helpers/db");
  return {
    get db() {
      return holder.db;
    },
  };
});

import { and, eq } from "drizzle-orm";
import { abrirBase, cerrarBase, holder, sembrar, type Semilla } from "./helpers/db";
import * as schema from "@/lib/db/schema";
import { crearTanda } from "@/lib/data/planificacion";
import { guardarReceta, listarPresentaciones } from "@/lib/data/recetas";
import { cargarReceta, cerrarProduccionTaller, iniciarTandaAsignada, vistaTaller } from "@/lib/data/taller";
import { bolsitasArmadas, pasarSobranteAlStock, registrarRetiroMaquina, sobrantesAPie, sugerenciaSobranteDeCiclo } from "@/lib/data/maquina";
import { editarMateriaPrima, fraccionarMaster } from "@/lib/data/stock-mp";
import { registrarConteoMp } from "@/lib/data/conteo-mp";
import { actualizarCompra, listarCompras, solicitarCompra } from "@/lib/data/compras";
import { ubicacionesMp } from "@/lib/data/depositos";
import { hoyISO, sumarDias } from "@/lib/format";
import { bolsasReales, fmtBolsasReales, multiploDeReceta } from "@/lib/presentaciones";

let s: Semilla;
const db = () => holder.db!;
const hoy = hoyISO();
let masterId: number;
let bolsa25: number;
let bolsita600: number;
let ub: { deposito: number; pie: number; proceso: number };
let cicloId: number;

async function saldo(mpId: number, dep: number) {
  const [f] = await db().select().from(schema.saldo).where(and(eq(schema.saldo.materiaPrimaId, mpId), eq(schema.saldo.depositoId, dep)));
  return f ? Number(f.cantidad) : 0;
}

beforeAll(async () => {
  s = await sembrar(await abrirBase());
  const [master] = await db().insert(schema.materiaPrima).values({ codigoInterno: "24", nombre: "24-Master negro 951", tipo: "MASTER" }).returning();
  masterId = master.id;
  await db().insert(schema.saldo).values({ depositoId: s.deposito.id, materiaPrimaId: masterId, cantidad: "10" });
  const pres = await listarPresentaciones();
  bolsa25 = pres.find((p) => p.nombre === "Bolsa 25 kg")!.id;
  bolsita600 = pres.find((p) => p.nombre === "Bolsita 600 g")!.id;
  // Receta de 1 y 1: cargar 2 y 2 es la receta repetida.
  await guardarReceta(s.usuarios.ENCARGADO, s.productos.rejNegro.id, "REGIMEN", {
    items: [
      { materiaPrimaId: s.materiaPrima.copo2240.id, presentacionId: bolsa25, cantidad: 1 },
      { materiaPrimaId: masterId, presentacionId: bolsita600, cantidad: 1 },
    ],
  });
  ub = await ubicacionesMp();
});
afterAll(cerrarBase);

describe("Funciones puras", () => {
  it("múltiplo de la receta comparando kilos por material", () => {
    const receta = new Map([
      [1, 25],
      [2, 0.6],
    ]);
    expect(multiploDeReceta(receta, new Map([[1, 25], [2, 0.6]]))).toBe(1);
    expect(multiploDeReceta(receta, new Map([[1, 100], [2, 2.4]]))).toBe(4);
    expect(multiploDeReceta(receta, new Map([[1, 50], [2, 0.6]]))).toBeNull();
    expect(multiploDeReceta(receta, new Map([[1, 25], [2, 0.6], [3, 1]]))).toBeNull();
    expect(multiploDeReceta(receta, new Map([[1, 0], [2, 0]]))).toBeNull();
  });

  it("bolsas reales: lo que se llevó en bolsas y lo suelto", () => {
    const r = bolsasReales([
      { kg: 3.6, presentacionId: 7, presentacion: "Bolsita 900 g", kgPres: 0.9 },
      { kg: 0.4, presentacionId: null, presentacion: null, kgPres: null },
    ]);
    expect(fmtBolsasReales(r)).toBe("4 bolsitas de 900 g + 400 g sueltos");
  });
});

describe("Retiro por bolsa exacta", () => {
  it("el master sólo sale en bolsitas ya armadas; lo que falta va en kilos", async () => {
    const t = (await crearTanda(s.usuarios.ENCARGADO, { productoId: s.productos.rejNegro.id, lineas: [], cantidadStock: 100, fecha: hoy, turno: "NOCHE" })).id!;
    const sinArmar = await registrarRetiroMaquina(s.usuarios.MATERIA_PRIMA, {
      cicloId: null,
      tandaId: t,
      lineas: [{ materiaPrimaId: masterId, loteMpId: null, cantidadKg: 0, presentacionId: bolsita600, bolsas: 4 }],
    });
    expect(sinArmar.error).toMatch(/armadas/);
    expect((await fraccionarMaster(s.usuarios.GERENCIA, { materiaPrimaId: masterId, presentacionId: bolsita600, cantidad: 5 })).error).toBeUndefined();
    expect((await bolsitasArmadas(db() as never)).get(`${masterId}:${bolsita600}`)).toBe(5);
    expect(
      (await registrarRetiroMaquina(s.usuarios.MATERIA_PRIMA, { cicloId: null, tandaId: t, lineas: [{ materiaPrimaId: masterId, loteMpId: null, cantidadKg: 0, presentacionId: bolsita600, bolsas: 1.5 }] })).error,
    ).toMatch(/enteras/);
    const r = await registrarRetiroMaquina(s.usuarios.MATERIA_PRIMA, {
      cicloId: null,
      tandaId: t,
      lineas: [
        { materiaPrimaId: s.materiaPrima.copo2240.id, loteMpId: null, cantidadKg: 0, presentacionId: bolsa25, bolsas: 4 },
        { materiaPrimaId: masterId, loteMpId: null, cantidadKg: 0, presentacionId: bolsita600, bolsas: 4 },
        { materiaPrimaId: masterId, loteMpId: null, cantidadKg: 0.062 },
      ],
    });
    expect(r.error).toBeUndefined();
    expect((await bolsitasArmadas(db() as never)).get(`${masterId}:${bolsita600}`)).toBe(1);
    expect(await saldo(masterId, ub.pie)).toBeCloseTo(2.462, 3);
    cicloId = (await iniciarTandaAsignada(s.usuarios.OPERARIO, { tandaId: t, golpesInicio: 0, turno: "NOCHE" })).cicloId!;
    const v = await vistaTaller("8");
    const m = v.pie.find((x) => x.materiaPrimaId === masterId)!;
    expect(m.bolsas).toMatch(/4 bolsitas de 600 g \+ 62 g sueltos/);
  });
});

describe("Carga de la tolva con las bolsas reales", () => {
  it("2 y 2 con una receta de 1 y 1 es la receta × 2: no pide motivo", async () => {
    const r = await cargarReceta(s.usuarios.OPERARIO, {
      cicloId,
      tipo: "REGIMEN",
      ajustes: [
        { materiaPrimaId: s.materiaPrima.copo2240.id, presentacionId: bolsa25, cantidad: 2 },
        { materiaPrimaId: masterId, presentacionId: bolsita600, cantidad: 2 },
      ],
    });
    expect(r.error).toBeUndefined();
    expect(r.cargas).toBe(2);
    expect(r.kg).toBeCloseTo(51.2, 3);
  });

  it("no se cargan más bolsas de las que hay; lo suelto (62 g) se carga en kilos con motivo", async () => {
    const mas = await cargarReceta(s.usuarios.OPERARIO, {
      cicloId,
      tipo: "REGIMEN",
      ajustes: [
        { materiaPrimaId: s.materiaPrima.copo2240.id, presentacionId: bolsa25, cantidad: 1 },
        { materiaPrimaId: masterId, presentacionId: bolsita600, cantidad: 3 },
      ],
      motivoExcepcion: "Ajuste de color",
    });
    expect(mas.error).toMatch(/hay 2 de bolsita 600 g/);
    const sinMotivo = await cargarReceta(s.usuarios.OPERARIO, {
      cicloId,
      tipo: "REGIMEN",
      ajustes: [
        { materiaPrimaId: s.materiaPrima.copo2240.id, presentacionId: bolsa25, cantidad: 1 },
        { materiaPrimaId: masterId, presentacionId: null, kg: 0.062 },
      ],
    });
    expect(sinMotivo.error).toMatch(/motivo/i);
    const r = await cargarReceta(s.usuarios.OPERARIO, {
      cicloId,
      tipo: "REGIMEN",
      ajustes: [
        { materiaPrimaId: s.materiaPrima.copo2240.id, presentacionId: bolsa25, cantidad: 1 },
        { materiaPrimaId: masterId, presentacionId: null, kg: 0.062 },
      ],
      motivoExcepcion: "Ajuste de color",
    });
    expect(r.error).toBeUndefined();
    expect(await saldo(masterId, ub.pie)).toBeCloseTo(1.2, 3);
  });
});

describe("Sobrante con código automático a pie de máquina", () => {
  let sobranteId: number;
  it("al terminar sin elegir código se crea el de la mezcla y queda a pie de máquina", async () => {
    const sug = await sugerenciaSobranteDeCiclo(cicloId);
    expect(sug).toMatchObject({ id: null }); // código nuevo: se crea al registrar
    const r = await cerrarProduccionTaller(s.usuarios.OPERARIO, { cicloId, golpesFin: 100, descartePiezas: 0, sobrante: { materiaPrimaDestinoId: null, kg: 3 } });
    expect(r.error).toBeUndefined();
    const [p] = await sobrantesAPie();
    expect(p.kg).toBe(3);
    sobranteId = p.materiaPrimaId;
    const [mp] = await db().select().from(schema.materiaPrima).where(eq(schema.materiaPrima.id, sobranteId));
    expect(mp).toMatchObject({ tipo: "SOBRANTE", composicion: [s.materiaPrima.copo2240.id, masterId].sort((a, b) => a - b).join("+") });
    expect(await saldo(sobranteId, ub.pie)).toBe(3);
    // La misma mezcla, la próxima vez, sugiere el mismo código.
    expect((await sugerenciaSobranteDeCiclo(cicloId))?.id).toBe(sobranteId);
  });

  it("Materia prima lo pesa y lo pasa al stock general", async () => {
    const [p] = await sobrantesAPie();
    expect((await pasarSobranteAlStock(s.usuarios.MATERIA_PRIMA, { movimientoMaquinaId: p.id, kgPesado: 3 })).error).toBeUndefined();
    expect(await saldo(sobranteId, ub.pie)).toBe(0);
    expect(await saldo(sobranteId, s.deposito.id)).toBe(3);
  });
});

describe("Conteo físico: ajusta siempre", () => {
  it("sin indicar nada, el stock del sistema queda como el contado", async () => {
    const r = await registrarConteoMp(s.usuarios.MATERIA_PRIMA, { fecha: hoy, lineas: [{ materiaPrimaId: s.materiaPrima.copo2630.id, contado: 150, motivo: "recuento" }] });
    expect(r.error).toBeUndefined();
    expect(await saldo(s.materiaPrima.copo2630.id, s.deposito.id)).toBe(150);
  });
});

describe("Materiales: Materia prima los agrega y edita", () => {
  it("un material reemplazado sigue activo mientras tenga stock", async () => {
    const nuevo = s.materiaPrima.copo2630.id;
    const viejo = s.materiaPrima.copo2240.id;
    expect((await editarMateriaPrima(s.usuarios.ENCARGADO, viejo, { codigoInterno: "31", nombre: "31-COPOLIMERO 2240 P" })).error).toMatch(/Materia prima/);
    expect((await editarMateriaPrima(s.usuarios.MATERIA_PRIMA, viejo, { codigoInterno: "31", nombre: "31-COPOLIMERO 2240 P", proveedor: "Petroquim", reemplazadoPorId: nuevo })).error).toBeUndefined();
    const [m] = await db().select().from(schema.materiaPrima).where(eq(schema.materiaPrima.id, viejo));
    expect(m).toMatchObject({ reemplazadoPorId: nuevo, activo: true, proveedor: "Petroquim" });
    expect((await editarMateriaPrima(s.usuarios.MATERIA_PRIMA, viejo, { codigoInterno: "31", nombre: "31-COPOLIMERO 2240 P", activo: false, motivo: "reemplazado" })).error).toMatch(/stock/);
  });
});

describe("Pedidos a Compras: urgente y en standby", () => {
  it("lo urgente queda marcado; Compras lo pone en standby con la fecha que promete el proveedor", async () => {
    const normal = await solicitarCompra(s.usuarios.MATERIA_PRIMA, { materiaPrimaId: s.materiaPrima.copo2630.id, cantidadKg: 500 });
    const urg = await solicitarCompra(s.usuarios.MATERIA_PRIMA, { materiaPrimaId: s.materiaPrima.copo2240.id, cantidadKg: 1000, urgente: true });
    expect(urg.error).toBeUndefined();
    // Sin RESEND_API_KEY no se manda el mail, pero el pedido se guarda igual.
    expect(urg.mail?.enviado).toBe(false);
    const abiertas = await listarCompras({ estados: ["SOLICITADA"] });
    expect(abiertas.find((c) => c.id === urg.id)?.urgente).toBe(true);
    expect(abiertas.find((c) => c.id === normal.id)?.urgente).toBe(false);
    const promesa = sumarDias(hoy, 10);
    expect((await actualizarCompra(s.usuarios.COMPRAS, urg.id!, { estado: "STANDBY", fechaEntregaEstimada: promesa })).error).toBeUndefined();
    // En standby sigue abierta (cuenta como material en camino).
    const c = (await listarCompras({ abiertas: true })).find((x) => x.id === urg.id)!;
    expect(c.estado).toBe("STANDBY");
    expect(c.fechaEntregaEstimada).toBe(promesa);
  });
});

describe("Sobrante cuando la producción cargó de dos retiros", () => {
  it("la cuenta es sobre todo lo cargado en la producción, no sobre un solo retiro", async () => {
    const t = (await crearTanda(s.usuarios.ENCARGADO, { productoId: s.productos.rejNegro.id, lineas: [], cantidadStock: 50, fecha: hoy, turno: "NOCHE" })).id!;
    // El copolímero llega en un retiro y el master en otro.
    await registrarRetiroMaquina(s.usuarios.MATERIA_PRIMA, { cicloId: null, tandaId: t, lineas: [{ materiaPrimaId: s.materiaPrima.copo2240.id, loteMpId: null, cantidadKg: 0, presentacionId: bolsa25, bolsas: 1 }] });
    await registrarRetiroMaquina(s.usuarios.MATERIA_PRIMA, { cicloId: null, tandaId: t, lineas: [{ materiaPrimaId: masterId, loteMpId: null, cantidadKg: 0, presentacionId: bolsita600, bolsas: 1 }] });
    const ciclo = (await iniciarTandaAsignada(s.usuarios.OPERARIO, { tandaId: t, golpesInicio: 0, turno: "NOCHE" })).cicloId!;
    expect((await cargarReceta(s.usuarios.OPERARIO, { cicloId: ciclo, tipo: "REGIMEN" })).error).toBeUndefined();
    const r = await cerrarProduccionTaller(s.usuarios.OPERARIO, { cicloId: ciclo, golpesFin: 50, descartePiezas: 0, sobrante: { materiaPrimaDestinoId: null, kg: 5 } });
    expect(r.error).toBeUndefined();
    expect(await saldo(s.materiaPrima.copo2240.id, ub.proceso)).toBe(0);
    expect(await saldo(masterId, ub.proceso)).toBe(0);
  });
});

describe("Indicadores", () => {
  it("producción, consumo real y costo con el último precio de Compras", async () => {
    const { indicadoresProduccion, indicadoresTurnos, indicadoresVentas, periodosRapidos } = await import("@/lib/data/indicadores");
    const periodo = { desde: hoy, hasta: hoy };
    let p = await indicadoresProduccion(periodo);
    expect(p.total.producciones).toBe(2);
    expect(p.total.piezas).toBe(150);
    expect(p.total.m2).toBeCloseTo(24, 3);
    const copo = p.consumo.find((c) => c.materiaPrimaId === s.materiaPrima.copo2240.id)!;
    expect(copo.kg).toBeGreaterThan(0);
    expect(copo.costo).toBeNull();
    expect(p.sinPrecio.length).toBeGreaterThan(0);
    // Con precio en Compras, el costo sale del último precio por kg.
    const [c] = await listarCompras({ estados: ["STANDBY"] });
    expect((await actualizarCompra(s.usuarios.COMPRAS, c.id, { precioKg: 1500 })).error).toBeUndefined();
    p = await indicadoresProduccion(periodo);
    expect(p.consumo.find((x) => x.materiaPrimaId === s.materiaPrima.copo2240.id)!.costo).toBeCloseTo(copo.kg * 1500, 2);
    expect((await indicadoresTurnos(periodo)).turnos).toBeGreaterThan(0);
    expect((await indicadoresVentas(periodo)).pedidos).toBe(0);
    expect((await indicadoresProduccion({ desde: sumarDias(hoy, 1), hasta: sumarDias(hoy, 2) })).total.producciones).toBe(0);
    expect(periodosRapidos("2026-01-15")[1]).toMatchObject({ desde: "2025-12-01", hasta: "2025-12-31" });
  });
});

describe("Costos y reportes (docs/26)", () => {
  it("carga de costos por mes, gastos, grupos y precio de venta; costo por pieza y margen", async () => {
    const c = await import("@/lib/data/costos");
    const { costosDelPeriodo } = await import("@/lib/data/indicadores");
    const mes = `${hoy.slice(0, 7)}-01`;
    const periodo = { desde: hoy, hasta: hoy };

    // Sin valores: incompleto, nunca $ 0.
    let k = await costosDelPeriodo(periodo);
    expect(k.producciones).toBe(2);
    expect(k.costo).toBeNull();
    expect(k.faltantes).toEqual(expect.arrayContaining(["gastos"]));

    // Sólo Gerencia y Administración cargan.
    const vals = { precioCopolimero: 3000, precioPlastomer: 2500, precioMaster: 9000, costoHoraOperario: 5000, horasMaquinaMes: 320 };
    expect((await c.guardarCostoMes(s.usuarios.ENCARGADO, mes, vals)).error).toBeTruthy();
    expect((await c.guardarCostoMes(s.usuarios.GERENCIA_CONSULTA, mes, vals)).error).toBeTruthy();
    expect((await c.guardarCostoMes(s.usuarios.GERENCIA, mes, { ...vals, horasMaquinaMes: 0 })).error).toBeTruthy();
    expect((await c.guardarCostoMes(s.usuarios.GERENCIA, mes, vals, "arranque")).error).toBeUndefined();
    expect((await c.guardarCostoMes(s.usuarios.ADMINISTRACION, mes, { ...vals, costoHoraOperario: 5200 })).error).toBeUndefined();
    const hist = await db().select().from(schema.auditoriaConfig).where(and(eq(schema.auditoriaConfig.entidad, "costo_mes"), eq(schema.auditoriaConfig.campo, "costoHoraOperario")));
    expect(hist.map((h) => h.valorNuevo)).toEqual(["5000", "5200"]);

    expect((await c.agregarGasto(s.usuarios.GERENCIA, { mes, concepto: "Energía", tipo: "FABRICA", importe: 3_200_000, porcentajeNexa: 40 })).error).toBeUndefined();
    expect((await c.agregarGasto(s.usuarios.GERENCIA, { mes, concepto: "Sueldos administrativos", tipo: "ADMINISTRACION", importe: 3_200_000, porcentajeNexa: 20 })).error).toBeUndefined();
    expect((await c.agregarGasto(s.usuarios.GERENCIA, { mes, concepto: "x", tipo: "FABRICA", importe: 1, porcentajeNexa: 120 })).error).toBeTruthy();
    // El mes siguiente propone los gastos del último mes cargado.
    const sig = `${sumarDias(`${mes}`, 40).slice(0, 7)}-01`;
    expect((await c.copiarGastos(s.usuarios.GERENCIA, sig)).error).toBeUndefined();
    expect((await c.copiarGastos(s.usuarios.GERENCIA, sig)).error).toMatch(/ya tiene/);
    const delMes = await c.costosDelMes(sig);
    expect(delMes.gastos).toHaveLength(2);
    expect(delMes.heredadoDe).toBe(mes);
    const g = delMes.gastos.find((x) => x.concepto === "Energía")!;
    expect((await c.editarGasto(s.usuarios.GERENCIA, g.id, { concepto: "Energía", tipo: "FABRICA", importe: 3_500_000, porcentajeNexa: 40 })).error).toBeUndefined();
    expect((await c.quitarGasto(s.usuarios.GERENCIA, g.id)).error).toBeUndefined();

    // Grupos: el copolímero de la semilla no tenía grupo (los tests no corren el backfill de la migración).
    expect((await c.guardarGrupoCosto(s.usuarios.GERENCIA, s.materiaPrima.copo2240.id, "COPOLIMERO")).error).toBeUndefined();
    expect((await c.guardarGrupoCosto(s.usuarios.GERENCIA, masterId, "MASTER")).error).toBeUndefined();

    k = await costosDelPeriodo(periodo);
    expect(k.faltantes).toEqual([]);
    expect(k.costo).not.toBeNull();
    expect(k.componentes.materiaPrima).toBeGreaterThan(0);
    expect(k.costoPorPieza).toBeCloseTo(k.costo! / k.piezasBuenas, 2);
    const prod = k.productos.find((x) => x.productoId === s.productos.rejNegro.id)!;
    expect(prod.margen).toBeNull();

    // Precio de venta por m² (la rejilla tiene 0,16 m²): margen por producto.
    expect((await c.guardarPrecioVenta(s.usuarios.ENCARGADO, s.productos.rejNegro.id, 20000, "M2")).error).toBeTruthy();
    expect((await c.guardarPrecioVenta(s.usuarios.GERENCIA, s.productos.rejNegro.id, 20000, "M2")).error).toBeUndefined();
    k = await costosDelPeriodo(periodo);
    const conPrecio = k.productos.find((x) => x.productoId === s.productos.rejNegro.id)!;
    expect(conPrecio.precioVentaPieza).toBeCloseTo(3200, 2);
    expect(conPrecio.margen!.monto).toBeCloseTo(3200 - conPrecio.costoPorPieza!, 2);
    expect(k.detalle).toHaveLength(2);

    // Sugerencia de precio: compras con precio del grupo (la del copolímero a $ 1.500 del test anterior).
    const sug = await c.preciosSugeridos(mes);
    expect(sug.COPOLIMERO?.precio).toBeCloseTo(1500, 2);
  });

  it("precio por renglón del pedido (22/12/2026): manda sobre el de lista en el margen", async () => {
    const { crearPedido, guardarPreciosPedido } = await import("@/lib/data/pedidos");
    const { costosDelPeriodo, indicadoresVentas } = await import("@/lib/data/indicadores");
    const periodo = { desde: hoy, hasta: hoy };
    const r = await crearPedido({
      clienteId: s.cliente.id, fechaPedido: hoy, fechaEntregaPactada: null, numeroOrden: "PRECIO-1", contacto: null, domicilioEntrega: null, modoEntrega: null,
      requiereColocacion: false, metodoPago: null, total: null, senia: null, numeroComprobante: null, observaciones: null, usuarioId: s.usuarios.ADMINISTRACION.id,
      // 22.500 $/m² de rejilla (0,16 m²) = 3.600 por baldosa.
      lineas: [{ productoId: s.productos.rejNegro.id, unidadesPedidas: 100, colorTexto: null, precioUnitario: "3600.00" }],
    });
    if (!("id" in r)) throw new Error(r.error);
    let k = await costosDelPeriodo(periodo);
    let x = k.productos.find((p) => p.productoId === s.productos.rejNegro.id)!;
    expect(x.precioVentaPieza).toBeCloseTo(3600, 2);
    expect(x.origenPrecio).toBe("pedidos");
    const v = await indicadoresVentas(periodo);
    expect(v.montoPedidos).toBeGreaterThanOrEqual(360000);

    // Se corrige desde «Editar pedido», por m²; queda en el historial. Quien no gestiona pedidos no puede.
    const [linea] = await db().select().from(schema.pedidoLinea).where(eq(schema.pedidoLinea.pedidoId, r.id));
    expect((await guardarPreciosPedido(s.usuarios.DESPACHO, r.id, [{ lineaId: linea.id, valor: 25000 }])).error).toBeTruthy();
    expect((await guardarPreciosPedido(s.usuarios.ADMINISTRACION, r.id, [{ lineaId: linea.id, valor: 25000 }])).error).toBeUndefined();
    const [l2] = await db().select().from(schema.pedidoLinea).where(eq(schema.pedidoLinea.id, linea.id));
    expect(Number(l2.precioUnitario)).toBe(4000);
    const hist = await db().select().from(schema.auditoriaConfig).where(and(eq(schema.auditoriaConfig.entidad, "pedido"), eq(schema.auditoriaConfig.entidadId, String(r.id))));
    expect(hist.some((h) => h.campo.startsWith("precio") && h.valorNuevo === "4000.00")).toBe(true);
    k = await costosDelPeriodo(periodo);
    x = k.productos.find((p) => p.productoId === s.productos.rejNegro.id)!;
    expect(x.precioVentaPieza).toBeCloseTo(4000, 2);

    // Sin precio en el renglón vuelve al de lista.
    expect((await guardarPreciosPedido(s.usuarios.ADMINISTRACION, r.id, [{ lineaId: linea.id, valor: null }])).error).toBeUndefined();
    k = await costosDelPeriodo(periodo);
    x = k.productos.find((p) => p.productoId === s.productos.rejNegro.id)!;
    expect(x.origenPrecio).toBe("lista");
    expect(x.precioVentaPieza).toBeCloseTo(3200, 2);
  });

  it("los reportes arman sus hojas y respetan precios", async () => {
    const r = await import("@/lib/data/reportes");
    const periodo = { desde: hoy, hasta: hoy };
    const conCostos = await r.reporteIndicadores(periodo, true);
    expect(conCostos.map((h) => h.nombre)).toContain("Costos por producto");
    const sinCostos = await r.reporteIndicadores(periodo, false);
    expect(sinCostos.map((h) => h.nombre)).not.toContain("Costos por producto");
    expect(JSON.stringify(sinCostos)).not.toMatch(/Costo total/);
    const [prod] = await r.reporteProduccion(periodo, false);
    expect(prod.filas).toHaveLength(2);
    expect(prod.columnas).not.toContain("Costo total ($)");
    expect((await r.reporteProduccion(periodo, true))[0].columnas).toContain("Costo total ($)");
    expect((await r.reporteStockProductos())[0].filas.length).toBeGreaterThan(0);
    const mp = await r.reporteMateriaPrima(false);
    expect(mp[0].columnas).toEqual(["Código", "Material", "Tipo", "Stock general (kg)"]);
    const ped = await r.reportePedidos(false, hoy);
    expect(ped[0].columnas).not.toContain("Total");
  });
});

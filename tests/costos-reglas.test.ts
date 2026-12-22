/**
 * Reglas del costo (docs/26) con el ejemplo de la propuesta de Gerencia:
 * 300 piezas de 0,16 m², 8 h de máquina, 320 h por mes. La versión recortada
 * no lleva embalaje (+$ 12.000) ni recupero de molienda (−$ 2.000): da
 * $ 772.000 en lugar de los $ 782.000 del ejemplo original.
 */
import { describe, expect, it, vi } from "vitest";

// Sólo funciones puras: la base no se usa (el mock evita que pida DATABASE_URL).
vi.mock("@/lib/db/client", () => ({ db: {} }));
import { PORCENTAJE_NEXA_POR_DEFECTO, calcularCosto, diasHabiles, grupoPorDefecto, horasMaquinaPorDefecto, margen, precioPorPieza, type ValoresMes } from "@/lib/costos-reglas";
import { precioMostrado, precioPorPieza as precioRenglon, unidadPrecio } from "@/lib/precio-linea";
import { resolverVigentes } from "@/lib/data/costos";
import { libroXlsx, soloFecha } from "@/lib/xlsx";

const ejemplo: ValoresMes = {
  mes: "2026-11-01",
  precio: { COPOLIMERO: 3000, PLASTOMER: null, MASTER: 9000 },
  costoHoraOperario: 5000,
  horasMaquinaMes: 320,
  mesGastos: "2026-11-01",
  // Energía 3.200.000 × 40 % + fabriles 9.600.000 × 40 % = 5.120.000; administración 3.200.000 × 20 %.
  gastosFabrica: 1_280_000 + 3_840_000,
  gastosAdministracion: 640_000,
};

describe("Costo de una producción", () => {
  it("el ejemplo de la propuesta, sin embalaje ni molienda", () => {
    const c = calcularCosto({ kgPorGrupo: { COPOLIMERO: 187, MASTER: 3 }, horas: 8 }, ejemplo);
    expect(c.faltantes).toEqual([]);
    expect(c.componentes).toEqual({ materiaPrima: 588_000, manoDeObra: 40_000, fabrica: 128_000, administracion: 16_000 });
    expect(c.sinAdministracion).toBe(756_000);
    expect(c.total).toBe(772_000);
    const porPieza = c.total / 300;
    expect(porPieza).toBeCloseTo(2573.33, 2);
    expect(porPieza / 0.16).toBeCloseTo(16083.33, 2);
  });

  it("lo que falta no se toma como cero: queda en faltantes", () => {
    const sinHora = calcularCosto({ kgPorGrupo: { PLASTOMER: 10 }, horas: 2 }, { ...ejemplo, costoHoraOperario: null });
    expect(sinHora.faltantes.sort()).toEqual(["costo_hora", "precio_plastomer"]);
    const sinGastos = calcularCosto({ kgPorGrupo: {}, horas: 2 }, { ...ejemplo, gastosFabrica: null, gastosAdministracion: null });
    expect(sinGastos.faltantes).toEqual(["gastos"]);
    const sinHoras = calcularCosto({ kgPorGrupo: {}, horas: 2 }, { ...ejemplo, horasMaquinaMes: null });
    expect(sinHoras.faltantes).toEqual(["horas_mes"]);
  });

  it("precio de venta y margen", () => {
    expect(precioPorPieza(20_000, "M2", 0.16)).toBeCloseTo(3200, 6);
    expect(precioPorPieza(500, "PIEZA", null)).toBe(500);
    expect(precioPorPieza(20_000, "M2", null)).toBeNull();
    expect(margen(3200, 2573.33)).toEqual({ monto: 626.67, pct: 19.58 });
    expect(margen(null, 100)).toBeNull();
  });

  it("grupo con el que nace cada material", () => {
    expect(grupoPorDefecto("MASTER", "A5- Master Amarillo")).toBe("MASTER");
    expect(grupoPorDefecto("VIRGEN", "19- PLASTOMER")).toBe("PLASTOMER");
    expect(grupoPorDefecto("SOBRANTE", "408-sobrante plastomer y copolimero")).toBe("COPOLIMERO");
    expect(grupoPorDefecto("VIRGEN", "04- polipropileno homopolimero")).toBe("COPOLIMERO");
    expect(grupoPorDefecto("MOLIENDA", "401- molienda")).toBeNull();
  });
});

describe("Valores vigentes por mes", () => {
  const fila = (mes: string, precio: string) => ({ mes, precioCopolimero: precio, precioPlastomer: null, precioMaster: null, costoHoraOperario: "5000", horasMaquinaMes: "320", actualizadoEn: new Date(), actualizadoPorId: null });
  const gasto = (id: number, mes: string, tipo: "FABRICA" | "ADMINISTRACION", importe: string, pct: string) => ({ id, mes, concepto: "x", tipo, importe, porcentajeNexa: pct, creadoEn: new Date(), usuarioId: null });
  const v = resolverVigentes([fila("2026-10-01", "2800"), fila("2026-12-01", "3100")], [gasto(1, "2026-10-01", "FABRICA", "1000", "50"), gasto(2, "2026-10-01", "ADMINISTRACION", "400", "25")]);

  it("un mes sin cargar usa el último mes cargado", () => {
    expect(v("2026-11-01")).toMatchObject({ mes: "2026-10-01", precio: { COPOLIMERO: 2800 }, mesGastos: "2026-10-01", gastosFabrica: 500, gastosAdministracion: 100 });
    expect(v("2026-12-01")).toMatchObject({ mes: "2026-12-01", precio: { COPOLIMERO: 3100 } });
    expect(v("2026-09-01")).toMatchObject({ mes: null, costoHoraOperario: null, mesGastos: null, gastosFabrica: null });
  });
});

describe("Respuestas del cliente (22/12/2026)", () => {
  it("horas de máquina: 16 por día hábil (lunes a viernes)", () => {
    expect(diasHabiles("2026-12-01")).toBe(23);
    expect(diasHabiles("2027-02-01")).toBe(20);
    expect(horasMaquinaPorDefecto("2026-12-01")).toBe(368);
  });
  it("las horas cargadas valen sólo para su mes; si no, las calculadas", () => {
    const fila = { mes: "2026-11-01", precioCopolimero: "2800", precioPlastomer: null, precioMaster: null, costoHoraOperario: "5000", horasMaquinaMes: "300", actualizadoEn: new Date(), actualizadoPorId: null };
    const v = resolverVigentes([fila], []);
    expect(v("2026-11-01")).toMatchObject({ horasMaquinaMes: 300, horasCalculadas: false });
    expect(v("2026-12-01")).toMatchObject({ costoHoraOperario: 5000, horasMaquinaMes: 368, horasCalculadas: true });
  });
  it("gasto nuevo: 50 % para NEXA por defecto", () => {
    expect(PORCENTAJE_NEXA_POR_DEFECTO).toBe(50);
  });
  it("precio del renglón: pisos por m², accesorios por unidad, guardado por pieza", () => {
    const piso = { esAccesorio: false, m2PorUnidad: 0.16 };
    const accesorio = { esAccesorio: true, m2PorUnidad: null };
    expect(precioRenglon(20000, piso)).toBe(3200);
    expect(precioMostrado(3200, piso)).toBe(20000);
    expect(unidadPrecio(piso)).toBe("m²");
    expect(precioRenglon(1500, accesorio)).toBe(1500);
    expect(unidadPrecio(accesorio)).toBe("unidad");
    // Sin m² cargado se usa 0,16 (igual que el formulario del pedido).
    expect(precioRenglon(20000, { esAccesorio: false, m2PorUnidad: null })).toBe(3200);
  });
});

describe("Excel", () => {
  it("arma un .xlsx (zip) con una hoja por tabla", () => {
    const x = libroXlsx([
      { nombre: "Producciones", columnas: ["Fecha", "Piezas", "Producto"], filas: [[soloFecha("2026-11-05"), 300, "Rejilla <negro> & co"]] },
      { nombre: "Hoja/con:nombre*raro", columnas: ["A"], filas: [] },
    ]);
    expect(x[0]).toBe(0x50);
    expect(x[1]).toBe(0x4b);
    const texto = new TextDecoder().decode(x);
    expect(texto).toContain('<sheet name="Producciones"');
    expect(texto).toContain('<sheet name="Hoja con nombre raro"');
    expect(texto).toContain("Rejilla &lt;negro&gt; &amp; co");
    // 05/11/2026 como número de serie entero de Excel, con formato de fecha.
    expect(texto).toContain('<c r="A2" s="2"><v>46331</v></c>');
    expect(texto).toContain('<c r="B2"><v>300</v></c>');
  });
});

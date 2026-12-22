/**
 * Reglas puras del costo (docs/26). Sin base de datos: las usa la capa de
 * datos y las prueban los tests con el ejemplo de la propuesta.
 */
export type GrupoCosto = "COPOLIMERO" | "PLASTOMER" | "MASTER";
export type TipoMp = "VIRGEN" | "MASTER" | "MOLIENDA" | "SOBRANTE" | "MUESTRA";

export const GRUPO_LABEL: Record<GrupoCosto, string> = {
  COPOLIMERO: "Copolímero",
  PLASTOMER: "Plastomer",
  MASTER: "Master",
};

/** Grupo con el que nace un material: master con master, plastomer con
 *  plastomer, el resto de los vírgenes y los sobrantes con el copolímero; la
 *  molienda y las muestras sin costo. Gerencia lo puede cambiar. */
export function grupoPorDefecto(tipo: TipoMp, nombre: string): GrupoCosto | null {
  if (tipo === "MASTER") return "MASTER";
  if (tipo !== "VIRGEN" && tipo !== "SOBRANTE") return null;
  const n = nombre.toLowerCase();
  return n.includes("plastomer") && !n.includes("copolimero") && !n.includes("copolímero") ? "PLASTOMER" : "COPOLIMERO";
}

/** Horas de máquina por día hábil para repartir los gastos (respuesta del cliente, 22/12/2026). */
export const HORAS_POR_DIA_HABIL = 16;

/** Días hábiles de un mes «AAAA-MM-01»: lunes a viernes (los feriados no se descuentan; ver docs/26). */
export function diasHabiles(mes: string): number {
  const [y, m] = mes.split("-").map(Number);
  const dias = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let n = 0;
  for (let d = 1; d <= dias; d++) {
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (dow !== 0 && dow !== 6) n++;
  }
  return n;
}

/** Horas de máquina del mes si no se cargaron a mano: 16 por día hábil. */
export function horasMaquinaPorDefecto(mes: string): number {
  return HORAS_POR_DIA_HABIL * diasHabiles(mes);
}

/** % de cada gasto que se lleva NEXA cuando se agrega uno nuevo (respuesta del cliente, 22/12/2026). */
export const PORCENTAJE_NEXA_POR_DEFECTO = 50;

/** Valores vigentes para un mes: los del mes o los del último mes cargado. */
export type ValoresMes = {
  mes: string | null;
  precio: Record<GrupoCosto, number | null>;
  costoHoraOperario: number | null;
  /** Las cargadas para ESE mes o, si no, 16 por día hábil. */
  horasMaquinaMes: number | null;
  /** true si las horas son las calculadas (16 por día hábil), no las cargadas. */
  horasCalculadas?: boolean;
  /** Mes del que salen los gastos (el último con gastos cargados). */
  mesGastos: string | null;
  /** Gastos del mes ya multiplicados por el % de NEXA. */
  gastosFabrica: number | null;
  gastosAdministracion: number | null;
};

export type Faltante = "precio_copolimero" | "precio_plastomer" | "precio_master" | "costo_hora" | "horas_mes" | "gastos";

export const FALTANTE_LABEL: Record<Faltante, string> = {
  precio_copolimero: "precio del copolímero",
  precio_plastomer: "precio del plastomer",
  precio_master: "precio del master",
  costo_hora: "costo de la hora de operario",
  horas_mes: "horas de máquina por mes",
  gastos: "gastos del mes",
};

const FALTA_PRECIO: Record<GrupoCosto, Faltante> = {
  COPOLIMERO: "precio_copolimero",
  PLASTOMER: "precio_plastomer",
  MASTER: "precio_master",
};

export type Componentes = {
  materiaPrima: number;
  manoDeObra: number;
  fabrica: number;
  administracion: number;
};

export type CostoCalculado = {
  componentes: Componentes;
  sinAdministracion: number;
  total: number;
  faltantes: Faltante[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Costo de una producción con los valores de su mes:
 *  materia prima = kg de cada grupo × su precio;
 *  mano de obra = horas de máquina × costo de la hora (un operario por máquina);
 *  fábrica / administración = horas × (gastos del mes × % NEXA ÷ horas por mes).
 * Lo que falta no suma (no se inventa un cero): queda en `faltantes`.
 */
export function calcularCosto(
  p: { kgPorGrupo: Partial<Record<GrupoCosto, number>>; horas: number },
  v: ValoresMes,
): CostoCalculado {
  const faltantes = new Set<Faltante>();
  let materiaPrima = 0;
  for (const [g, kg] of Object.entries(p.kgPorGrupo) as [GrupoCosto, number][]) {
    if (!(kg > 0)) continue;
    const precio = v.precio[g];
    if (precio == null) faltantes.add(FALTA_PRECIO[g]);
    else materiaPrima += kg * precio;
  }
  let manoDeObra = 0;
  if (p.horas > 0) {
    if (v.costoHoraOperario == null) faltantes.add("costo_hora");
    else manoDeObra = p.horas * v.costoHoraOperario;
  }
  let fabrica = 0;
  let administracion = 0;
  if (p.horas > 0) {
    if (v.gastosFabrica == null && v.gastosAdministracion == null) faltantes.add("gastos");
    else if (!(v.horasMaquinaMes && v.horasMaquinaMes > 0)) faltantes.add("horas_mes");
    else {
      fabrica = (p.horas * (v.gastosFabrica ?? 0)) / v.horasMaquinaMes;
      administracion = (p.horas * (v.gastosAdministracion ?? 0)) / v.horasMaquinaMes;
    }
  }
  const componentes = { materiaPrima: r2(materiaPrima), manoDeObra: r2(manoDeObra), fabrica: r2(fabrica), administracion: r2(administracion) };
  const sinAdministracion = r2(materiaPrima + manoDeObra + fabrica);
  return { componentes, sinAdministracion, total: r2(sinAdministracion + administracion), faltantes: [...faltantes] };
}

/** Precio de venta por pieza (sin IVA): el de lista, o el del m² por los m² de la pieza. */
export function precioPorPieza(precio: number | null, por: "PIEZA" | "M2", m2PorUnidad: number | null): number | null {
  if (precio == null) return null;
  if (por === "PIEZA") return precio;
  return m2PorUnidad != null && m2PorUnidad > 0 ? precio * m2PorUnidad : null;
}

/** Margen sobre el precio: (precio − costo) y su % del precio. */
export function margen(precio: number | null, costo: number | null): { monto: number; pct: number } | null {
  if (precio == null || costo == null || !(precio > 0)) return null;
  return { monto: r2(precio - costo), pct: r2(((precio - costo) / precio) * 100) };
}

/** «2026-11-15» → «2026-11-01». */
export function inicioDeMes(fecha: string): string {
  return `${fecha.slice(0, 7)}-01`;
}

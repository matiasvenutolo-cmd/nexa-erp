/**
 * Precio de venta de cada renglón del pedido (respuesta del cliente,
 * 22/12/2026: «lo deberían poder incluir en cada pedido que cargan»).
 *
 * Se guarda por pieza, la unidad canónica del renglón (baldosa o unidad de
 * accesorio), y se muestra como lo piensa Ventas: los pisos por m² y los
 * accesorios por unidad. Siempre sin IVA.
 */

/** m² por baldosa cuando el producto no lo tiene cargado (igual que el formulario del pedido). */
export const M2_POR_BALDOSA = 0.16;

export type ProductoDelRenglon = { esAccesorio: boolean | null; m2PorUnidad: number | null };

const esPiso = (p: ProductoDelRenglon) => p.esAccesorio === false;
const m2De = (p: ProductoDelRenglon) => (p.m2PorUnidad != null && p.m2PorUnidad > 0 ? p.m2PorUnidad : M2_POR_BALDOSA);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Unidad en la que se carga y se muestra el precio del renglón. */
export function unidadPrecio(p: ProductoDelRenglon): "m²" | "unidad" {
  return esPiso(p) ? "m²" : "unidad";
}

/** Lo que carga Ventas (por m² o por unidad) → precio por pieza para guardar. */
export function precioPorPieza(valor: number, p: ProductoDelRenglon): number {
  return r2(esPiso(p) ? valor * m2De(p) : valor);
}

/** Precio por pieza guardado → lo que se muestra (por m² o por unidad). */
export function precioMostrado(porPieza: number, p: ProductoDelRenglon): number {
  return r2(esPiso(p) ? porPieza / m2De(p) : porPieza);
}

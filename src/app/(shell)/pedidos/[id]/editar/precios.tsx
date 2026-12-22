import { FormAccion } from "@/components/form-accion";
import { guardarPreciosPedidoAction } from "@/app/actions/pedidos";
import { precioMostrado, unidadPrecio, type ProductoDelRenglon } from "@/lib/precio-linea";

type Renglon = { lineaId: number; codigo: string; descripcion: string; precioPieza: number | null } & ProductoDelRenglon;

/**
 * Precios de venta de los renglones (22/12/2026), sin IVA: pisos por m²,
 * accesorios por unidad. Se puede cargar o corregir en cualquier estado.
 */
export function EditorPrecios({ pedidoId, renglones }: { pedidoId: number; renglones: Renglon[] }) {
  return (
    <FormAccion accion={guardarPreciosPedidoAction} ocultos={{ pedidoId }} boton="Guardar precios" className="space-y-2">
      <ul className="space-y-2">
        {renglones.map((r) => (
          <li key={r.lineaId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2">
            <span className="min-w-0 text-sm">
              <b>{r.codigo}</b> · {r.descripcion}
            </span>
            <label className="flex items-center gap-2 text-sm text-foreground-muted">
              $
              <input
                name={`precio_${r.lineaId}`}
                inputMode="decimal"
                defaultValue={r.precioPieza != null ? String(precioMostrado(r.precioPieza, r)).replace(".", ",") : ""}
                className="input w-32 text-right"
                aria-label={`Precio de ${r.codigo} por ${unidadPrecio(r)}`}
              />
              por {unidadPrecio(r)}
            </label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-foreground-muted">Sin IVA. Vacío deja el renglón sin precio.</p>
    </FormAccion>
  );
}

"use client";

import { useActionState, useMemo, useState } from "react";
import { crearPedidoAction, type FormState } from "@/app/actions/pedidos";
import { GRUPOS, coloresDeGrupo } from "@/lib/pedido-grupos";
import type { FilaProducto } from "@/lib/data/catalogo";
import { fmtMoneda, fmtNumero, hoyISO } from "@/lib/format";
import { claveColor } from "@/lib/catalogo-normalizacion";
import { resumirPedido } from "@/lib/resumen-pedido";
import { ResumenPedido } from "@/components/resumen-pedido";
import { SelectorVisual } from "@/components/selector-visual";

/** Foto de cada tipo de piso (imagen de referencia del cliente). Los accesorios
 *  no tienen foto provista: se muestran sin imagen. */
/** Dibujitos del selector. Esquineros y bordes: fotos del cliente (22/10;
 *  los de volumen son de rejilla, los chatos de ciego). Las fotos de bordes
 *  van al tipo Borde del catálogo, no a Rampa: no está confirmado que sean lo
 *  mismo. */
const IMAGEN_GRUPO: Record<string, string> = {
  "REJILLA-UNICO": "/pisos/rejilla.png",
  "CIEGO-TRAMA": "/pisos/trama.png",
  "CIEGO-MONEDA": "/pisos/moneda.png",
  "REJILLA-ESQUINERO": "/pisos/esquinero-rejilla.jpg",
  "CIEGO-ESQUINERO": "/pisos/esquinero-ciego.jpg",
  "REJILLA-BORDE": "/pisos/borde-rejilla.jpg",
  "CIEGO-BORDE": "/pisos/borde-ciego.jpg",
};

/** Entrega por defecto: una semana después del pedido. */
function masSieteDias(fecha: string): string {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}
const nuevoToken = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

const LIBRE = "LIBRE";
const METODOS_PAGO = [
  "Efectivo",
  "Transferencia",
  "Contado / transferencia",
  "Tarjeta de crédito",
  "Cheque",
  "Mercado Pago",
];

type Fila = {
  key: number;
  grupo: string;
  productoId: string;
  colorLibre: string;
  cantidad: string;
  /** Pisos: la cantidad se puede cargar en baldosas o en m² (listado del 7/11). */
  unidad: "baldosas" | "m2";
  /** Precio sin IVA (respuesta del cliente, 22/12/2026): pisos por m², accesorios por unidad. */
  precio: string;
  proveedorMasterId: string;
  masterNombre: string;
  masterCodigo: string;
};

type ColorRegistrado = {
  id: number;
  nombre: string;
  especial: boolean;
  oficial: boolean;
  proveedorMasterId: number | null;
  clienteNombre: string | null;
  masterNombre: string | null;
  masterCodigo: string | null;
};

const filaVacia = (): Fila => ({
  key: siguienteKey++,
  grupo: GRUPOS[0].key,
  productoId: "",
  colorLibre: "",
  cantidad: "",
  unidad: "baldosas",
  precio: "",
  proveedorMasterId: "",
  masterNombre: "",
  masterCodigo: "",
});

const clave = claveColor;
/** m² por baldosa cuando el producto no lo tiene cargado (planilla de cálculo por m² de NEXA). */
const M2_POR_BALDOSA = 0.16;

let siguienteKey = 1;

export function FormularioPedido({
  clientes,
  colores: coloresRegistrados,
  productos,
  proveedores,
  puedeVerPrecios,
  puedeCrearProducto,
  niveles,
  motivos,
  palletMinimo,
}: {
  clientes: { id: number; nombre: string; telefono: string | null; domicilio: string | null }[];
  colores: ColorRegistrado[];
  productos: FilaProducto[];
  proveedores: { id: number; nombre: string }[];
  puedeVerPrecios: boolean;
  puedeCrearProducto: boolean;
  niveles: readonly { valor: number; etiqueta: string }[];
  motivos: readonly string[];
  /** Mínimo de baldosas para palletizar (parámetro). */
  palletMinimo: number;
}) {
  const [state, formAction, pendiente] = useActionState<FormState, FormData>(crearPedidoAction, {});
  const hoy = hoyISO();
  const [token] = useState(nuevoToken);
  const [fechaPedido, setFechaPedido] = useState(hoy);
  const [entrega, setEntrega] = useState(masSieteDias(hoy));
  const [entregaEditada, setEntregaEditada] = useState(false);
  const [prioridad, setPrioridad] = useState("0");

  const [clienteModo, setClienteModo] = useState<"existente" | "nuevo">("existente");
  const [contacto, setContacto] = useState("");
  const [domicilio, setDomicilio] = useState("");
  // Sólo grupos con productos reales: un renglón tiene que ser un producto
  // del catálogo (Definiciones pendientes, respuesta 6).
  const grupos = useMemo(() => GRUPOS.filter((g) => coloresDeGrupo(productos, g).length > 0), [productos]);
  const especialPorClave = useMemo(
    () => new Map(coloresRegistrados.map((c) => [clave(c.nombre), c])),
    [coloresRegistrados],
  );

  const elegirCliente = (id: string) => {
    const c = clientes.find((x) => String(x.id) === id);
    // Levanta los datos del cliente si ya compró antes; no pisa lo que se tipeó.
    if (c?.telefono && !contacto) setContacto(c.telefono);
    if (c?.domicilio && !domicilio) setDomicilio(c.domicilio);
  };
  const [filas, setFilas] = useState<Fila[]>([filaVacia()]);
  const [requiereColocacion, setRequiereColocacion] = useState(false);
  // En cajas o palletizado: obligatorio (pedido del cliente, 08/12/2026).
  const [formaEntrega, setFormaEntrega] = useState<"" | "CAJA" | "PALLET">("");

  const upd = (key: number, patch: Partial<Fila>) =>
    setFilas((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));

  const filasResueltas = useMemo(
    () =>
      filas.map((f) => {
        const grupo = GRUPOS.find((g) => g.key === f.grupo)!;
        const colores = coloresDeGrupo(productos, grupo);
        const prod = f.productoId && f.productoId !== LIBRE ? colores.find((p) => String(p.id) === f.productoId) : undefined;
        // En m²: baldosas = m² ÷ m² por baldosa (0,16 → 6,25 por m²), hacia arriba.
        const valor = Number(String(f.cantidad).replace(",", ".")) || 0;
        const m2Baldosa = prod?.m2PorUnidad ?? M2_POR_BALDOSA;
        const cantidad = grupo.esPiso && f.unidad === "m2" ? Math.ceil(valor / m2Baldosa - 1e-9) : Math.floor(valor);
        // El precio se guarda por pieza (unidad canónica del renglón): el de m² × m² por baldosa.
        const precio = f.precio.trim() ? Number(f.precio.replace(",", ".")) : null;
        const precioPieza = precio != null && Number.isFinite(precio) && precio >= 0 ? Math.round((grupo.esPiso ? precio * m2Baldosa : precio) * 100) / 100 : null;
        return { fila: f, grupo, colores, prod, cantidad, precioPieza, subtotal: precioPieza != null ? precioPieza * cantidad : null };
      }),
    [filas, productos],
  );

  const sumaItems = filasResueltas.reduce((t, r) => t + (r.cantidad > 0 && r.subtotal != null ? r.subtotal : 0), 0);
  const baldosas = filasResueltas.reduce((t, r) => t + (r.grupo.esPiso ? r.cantidad : 0), 0);
  const palletPosible = baldosas >= palletMinimo;

  const lineasJson = JSON.stringify(
    filasResueltas
      .filter((r) => r.cantidad > 0)
      .map((r) => ({
        productoId: r.prod?.id ?? null,
        colorTexto: r.prod?.colorNombre ?? r.fila.colorLibre.trim(),
        cantidad: r.cantidad,
        ...(puedeVerPrecios && r.precioPieza != null ? { precioUnitario: r.precioPieza } : {}),
        ...(!r.prod && r.fila.productoId === LIBRE
          ? {
              crearProducto: true,
              familia: r.grupo.familia,
              tipo: r.grupo.tipo,
              proveedorMasterId: r.fila.proveedorMasterId ? Number(r.fila.proveedorMasterId) : undefined,
              masterNombre: r.fila.masterNombre.trim() || undefined,
              masterCodigo: r.fila.masterCodigo.trim() || undefined,
            }
          : {}),
      })),
  );

  const resumen = resumirPedido(
    filasResueltas
      .filter((r) => r.cantidad > 0 && (r.prod || (r.fila.productoId === LIBRE && r.fila.colorLibre.trim())))
      .map((r) => ({
        productoId: r.prod?.id ?? -1,
        codigo: r.prod?.codigo ?? null,
        familia: r.grupo.familia,
        tipo: r.grupo.tipo,
        esAccesorio: !r.grupo.esPiso,
        colorNombre: r.prod?.colorNombre ?? r.fila.colorLibre.trim(),
        unidades: r.cantidad,
        m2PorUnidad: r.prod?.m2PorUnidad ?? null,
      })),
  );

  return (
    <form action={formAction} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <input type="hidden" name="lineas" value={lineasJson} />
      <input type="hidden" name="token" value={token} />

      <div className="space-y-5">
        {state.error && (
          <div className="aviso aviso-error">{state.error}</div>
        )}

        <Bloque titulo="Cliente">
          <div className="mb-2 flex gap-4 text-sm">
            {(["existente", "nuevo"] as const).map((m) => (
              <label key={m} className="flex items-center gap-1.5">
                <input type="radio" checked={clienteModo === m} onChange={() => setClienteModo(m)} />
                {m === "existente" ? "Cliente existente" : "Cliente nuevo"}
              </label>
            ))}
          </div>
          {clienteModo === "existente" ? (
            <select name="clienteId" className="input" defaultValue="" onChange={(e) => elegirCliente(e.target.value)}>
              <option value="">Elegí un cliente…</option>
              {clientes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}
                </option>
              ))}
            </select>
          ) : (
            <input name="clienteNuevo" placeholder="Nombre del cliente nuevo" className="input" />
          )}
          {clienteModo === "nuevo" && (
            <p className="mt-1 text-xs text-foreground-muted">
              Si ya existe un cliente con ese nombre, se usa el existente. El teléfono y el domicilio quedan guardados
              para la próxima compra.
            </p>
          )}
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Campo label="Contacto (teléfono)">
              <input name="contacto" value={contacto} onChange={(e) => setContacto(e.target.value)} className="input" placeholder="11 5555 5555" />
            </Campo>
            <Campo label="Domicilio de entrega">
              <input name="domicilio" value={domicilio} onChange={(e) => setDomicilio(e.target.value)} className="input" placeholder="Calle, localidad, provincia" />
            </Campo>
          </div>
        </Bloque>

        <Bloque titulo="Datos del pedido">
          <div className="grid gap-3 sm:grid-cols-3">
            <Campo label="N° de orden" requerido>
              <input name="numeroOrden" required className="input" placeholder="El del sistema de pedidos" />
            </Campo>
            <Campo label="Fecha del pedido" requerido>
              <input
                type="date"
                name="fechaPedido"
                value={fechaPedido}
                onChange={(e) => {
                  setFechaPedido(e.target.value);
                  if (!entregaEditada && e.target.value) setEntrega(masSieteDias(e.target.value));
                }}
                required
                className="input"
              />
            </Campo>
            <Campo label="Fecha de entrega comprometida">
              <input
                type="date"
                name="fechaEntregaPactada"
                value={entrega}
                min={fechaPedido}
                onChange={(e) => {
                  setEntrega(e.target.value);
                  setEntregaEditada(true);
                }}
                className="input"
              />
            </Campo>
          </div>
          <p className="mt-1 text-xs text-foreground-muted">
            Si no se cambia, la entrega queda una semana después del pedido. Se puede modificar antes de confirmar.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Campo label="Prioridad">
              <select name="prioridad" value={prioridad} onChange={(e) => setPrioridad(e.target.value)} className="input">
                {niveles.map((n) => (
                  <option key={n.valor} value={n.valor}>
                    {n.etiqueta}
                  </option>
                ))}
              </select>
            </Campo>
            {prioridad !== "0" && (
              <Campo label="Motivo de la prioridad" requerido>
                <select name="motivoPrioridad" required defaultValue="" className="input">
                  <option value="" disabled>
                    Elegí el motivo…
                  </option>
                  {motivos.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </Campo>
            )}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Campo label="Modo de entrega">
              <select name="modoEntrega" className="input" defaultValue="">
                <option value="">—</option>
                <option value="Retiro en fábrica">Retiro en fábrica</option>
                <option value="Flete">Flete</option>
              </select>
            </Campo>
            <label className="mt-6 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={requiereColocacion}
                onChange={(e) => setRequiereColocacion(e.target.checked)}
              />
              Requiere servicio de colocación
              <input type="hidden" name="requiereColocacion" value={requiereColocacion ? "1" : "0"} />
            </label>
          </div>
          <div className="mt-3">
            <span className="mb-1 block text-sm text-foreground-muted">¿Cómo se entrega? *</span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { valor: "CAJA", label: "En cajas", ayuda: "Cajas cerradas con etiqueta" },
                  { valor: "PALLET", label: "Palletizado", ayuda: palletPosible ? "Baldosas sueltas en pallet, sin cajas" : `Desde ${palletMinimo} baldosas` },
                ] as const
              ).map((o) => (
                <label
                  key={o.valor}
                  className={`flex cursor-pointer flex-col rounded-lg border px-4 py-2 text-sm ${formaEntrega === o.valor ? "border-accent bg-accent-soft" : "border-border"} ${o.valor === "PALLET" && !palletPosible ? "cursor-not-allowed opacity-50" : ""}`}
                >
                  <span className="flex items-center gap-2 font-semibold">
                    <input type="radio" name="formaEntrega" value={o.valor} required checked={formaEntrega === o.valor} disabled={o.valor === "PALLET" && !palletPosible} onChange={() => setFormaEntrega(o.valor)} />
                    {o.label}
                  </span>
                  <span className="text-xs text-foreground-muted">{o.ayuda}</span>
                </label>
              ))}
            </div>
            {formaEntrega === "PALLET" && !palletPosible && (
              <p className="mt-1 text-xs font-semibold text-[var(--estado-critico-fg)]">Con {baldosas} baldosas no se puede palletizar (mínimo {palletMinimo}): elegí «En cajas».</p>
            )}
          </div>
        </Bloque>

        <Bloque titulo="Pisos y accesorios">
          <div className="space-y-2">
            {filasResueltas.map(({ fila: f, grupo, colores, prod }) => (
              <div key={f.key} className="flex flex-wrap items-center gap-2">
                <SelectorVisual
                  etiqueta="Tipo de piso o accesorio"
                  placeholder="Tipo…"
                  value={f.grupo}
                  onChange={(v) => upd(f.key, { grupo: v, productoId: "", colorLibre: "" })}
                  className="w-full min-w-[200px] flex-1 sm:w-auto"
                  opciones={grupos.map((g) => ({ value: g.key, label: g.label, imagen: IMAGEN_GRUPO[g.key] ?? null, grupo: g.esPiso ? "Pisos" : "Accesorios" }))}
                />

                <SelectorVisual
                  etiqueta="Color"
                  placeholder="Color…"
                  value={f.productoId}
                  onChange={(v) => upd(f.key, { productoId: v })}
                  className="w-full min-w-[200px] flex-1 sm:w-auto"
                  opciones={[
                    ...colores.map((p) => ({
                      value: String(p.id),
                      label: `${p.colorNombre}${p.colorEspecial ? " (especial)" : ""}`,
                      detalle: `${p.codigo} · stock ${fmtNumero(p.stock, 0)}`,
                      hex: p.colorHex,
                    })),
                    ...(puedeCrearProducto ? [{ value: LIBRE, label: "Otro (color especial)…", detalle: "Registrar un color nuevo" }] : []),
                  ]}
                />

                {f.productoId === LIBRE && (
                  <ColorEspecial
                    fila={f}
                    proveedores={proveedores}
                    registrados={coloresRegistrados}
                    especialPorClave={especialPorClave}
                    onChange={(patch) => upd(f.key, patch)}
                  />
                )}

                <input
                  type="number"
                  min={grupo.esPiso && f.unidad === "m2" ? 0.01 : 1}
                  step={grupo.esPiso && f.unidad === "m2" ? 0.01 : 1}
                  value={f.cantidad}
                  onChange={(e) => upd(f.key, { cantidad: e.target.value })}
                  placeholder={grupo.esPiso ? (f.unidad === "m2" ? "m²" : "baldosas") : "unidades"}
                  className="input w-28"
                />
                {grupo.esPiso && (
                  <select value={f.unidad} onChange={(e) => upd(f.key, { unidad: e.target.value as Fila["unidad"] })} className="input w-28" aria-label="Unidad de la cantidad">
                    <option value="baldosas">baldosas</option>
                    <option value="m2">m²</option>
                  </select>
                )}
                {grupo.esPiso && f.unidad === "m2" && Number(f.cantidad) > 0 && (
                  <span className="text-xs font-semibold text-brand-azul">= {fmtNumero(filasResueltas.find((r) => r.fila.key === f.key)?.cantidad ?? 0, 0)} baldosas</span>
                )}
                {puedeVerPrecios && (
                  <label className="flex w-full items-center gap-2 text-sm text-foreground-muted">
                    <span className="whitespace-nowrap">Precio sin IVA $</span>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={f.precio}
                      onChange={(e) => upd(f.key, { precio: e.target.value })}
                      placeholder="opcional"
                      className="input"
                      aria-label={grupo.esPiso ? "Precio por m² sin IVA" : "Precio por unidad sin IVA"}
                    />
                    <span className="whitespace-nowrap">por {grupo.esPiso ? "m²" : "unidad"}</span>
                  </label>
                )}
                {grupo.esPiso && prod?.stock != null && Number(f.cantidad) > 0 && (
                  <span className="text-xs text-foreground-muted">
                    stock {fmtNumero(prod.stock, 0)}
                  </span>
                )}

                {filas.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setFilas((xs) => xs.filter((x) => x.key !== f.key))}
                    className="text-sm text-[var(--estado-critico-fg)] hover:underline"
                  >
                    Quitar
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setFilas((xs) => [...xs, filaVacia()])}
            className="mt-3 text-sm font-medium text-accent hover:underline"
          >
            + Agregar ítem
          </button>
        </Bloque>

        {puedeVerPrecios && (
          <Bloque titulo="Pago">
            <div className="grid gap-3 sm:grid-cols-3">
              <Campo label="Método de pago">
                <select name="metodoPago" className="input" defaultValue="">
                  <option value="">—</option>
                  {METODOS_PAGO.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </Campo>
              <Campo label="Total">
                <input name="total" type="number" min={0} step="0.01" className="input" />
                {sumaItems > 0 && <span className="text-xs text-foreground-muted">Suma de los ítems sin IVA: {fmtMoneda(sumaItems)}</span>}
              </Campo>
              <Campo label="Seña">
                <input name="senia" type="number" min={0} step="0.01" className="input" />
              </Campo>
              <Campo label="N° de comprobante de pago">
                <input name="numeroComprobante" className="input" />
              </Campo>
            </div>
          </Bloque>
        )}

        <Bloque titulo="Observaciones">
          <textarea name="observaciones" rows={2} className="input" />
        </Bloque>

        <button type="submit" disabled={pendiente} className="btn btn-primary btn-lg w-full sm:w-auto">
          {pendiente ? "Creando el pedido…" : "Crear pedido"}
        </button>
      </div>

      <aside className="panel h-fit space-y-3 text-sm lg:sticky lg:top-4">
        <div className="panel-titulo">Resumen</div>
        <ResumenPedido r={resumen} />
      </aside>
    </form>
  );
}

/**
 * Color especial: se elige uno ya registrado (para repetirlo) o se registra
 * uno nuevo con su proveedor y master. Nunca queda como texto suelto.
 */
function ColorEspecial({
  fila,
  proveedores,
  registrados,
  especialPorClave,
  onChange,
}: {
  fila: Fila;
  proveedores: { id: number; nombre: string }[];
  registrados: ColorRegistrado[];
  especialPorClave: Map<string, ColorRegistrado>;
  onChange: (patch: Partial<Fila>) => void;
}) {
  const existente = fila.colorLibre.trim() ? especialPorClave.get(clave(fila.colorLibre)) : undefined;
  const listaId = `colores-registrados-${fila.key}`;
  return (
    <div className="flex w-full flex-wrap items-center gap-2 rounded-md bg-surface-muted p-2">
      <input
        value={fila.colorLibre}
        list={listaId}
        onChange={(e) => {
          const nombre = e.target.value;
          const reg = especialPorClave.get(clave(nombre));
          onChange({
            colorLibre: nombre,
            ...(reg?.proveedorMasterId ? { proveedorMasterId: String(reg.proveedorMasterId) } : {}),
          });
        }}
        placeholder="Nombre del color (uno solo)"
        className="input w-auto min-w-[180px] flex-1"
      />
      <datalist id={listaId}>
        {registrados
          .filter((c) => c.especial || !c.oficial)
          .map((c) => (
            <option key={c.id} value={c.nombre}>
              {[c.clienteNombre, c.masterCodigo].filter(Boolean).join(" · ")}
            </option>
          ))}
      </datalist>
      <select
        value={fila.proveedorMasterId}
        onChange={(e) => onChange({ proveedorMasterId: e.target.value })}
        className="input w-auto min-w-[150px]"
        required
      >
        <option value="">Proveedor de master…</option>
        {proveedores.map((p) => (
          <option key={p.id} value={p.id}>
            {p.nombre}
          </option>
        ))}
      </select>
      {existente ? (
        <span className="text-xs text-foreground-muted">
          Color ya registrado{existente.clienteNombre ? ` (pedido por ${existente.clienteNombre})` : ""}
          {existente.masterNombre || existente.masterCodigo
            ? ` · master ${[existente.masterNombre, existente.masterCodigo].filter(Boolean).join(" ")}`
            : ""}
          — se reutiliza.
        </span>
      ) : (
        <>
          <input
            value={fila.masterNombre}
            onChange={(e) => onChange({ masterNombre: e.target.value })}
            placeholder="Nombre del master (opcional)"
            className="input w-auto min-w-[170px]"
          />
          <input
            value={fila.masterCodigo}
            onChange={(e) => onChange({ masterCodigo: e.target.value })}
            placeholder="Código del master (opcional)"
            className="input w-auto min-w-[150px]"
          />
        </>
      )}
    </div>
  );
}

function Bloque({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="panel">
      <h2 className="panel-titulo">{titulo}</h2>
      {children}
    </div>
  );
}

function Campo({ label, requerido, children }: { label: string; requerido?: boolean; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-foreground-muted">
        {label}
        {requerido && " *"}
      </span>
      {children}
    </label>
  );
}

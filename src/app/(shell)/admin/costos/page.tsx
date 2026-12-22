import Link from "next/link";
import { costosDelMes, materialesConGrupo, productosConPrecio } from "@/lib/data/costos";
import { puedeEditarCostos } from "@/lib/auth/permisos";
import { GRUPO_LABEL, HORAS_POR_DIA_HABIL, PORCENTAJE_NEXA_POR_DEFECTO, diasHabiles, horasMaquinaPorDefecto, type GrupoCosto } from "@/lib/costos-reglas";
import {
  agregarGastoAction,
  copiarGastosAction,
  editarGastoAction,
  guardarCostoMesAction,
  guardarGrupoCostoAction,
  guardarPrecioVentaAction,
  quitarGastoAction,
} from "@/app/actions/costos";
import { fmtMoneda, fmtNumero, hoyISO } from "@/lib/format";
import { Aviso, BOTON, exigirSeccion } from "../comunes";

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nombreMes = (mes: string) => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;
const valorInput = (v: string | null | undefined) => (v == null ? "" : fmtNumero(Number(v), 2));

/**
 * Administración → Costos (docs/26, versión recortada): lo que Indicadores
 * necesita para el costo por pieza y el margen. Todo por mes; un mes sin
 * cargar usa el último mes cargado.
 */
export default async function CostosPage({ searchParams }: { searchParams: Promise<{ mes?: string; ok?: string; error?: string }> }) {
  const usuario = await exigirSeccion("/admin/costos");
  const edita = puedeEditarCostos(usuario.rol);
  const sp = await searchParams;
  const mes = sp.mes && /^\d{4}-\d{2}$/.test(sp.mes) ? `${sp.mes}-01` : `${hoyISO().slice(0, 7)}-01`;
  const [c, materiales, productos] = await Promise.all([costosDelMes(mes), materialesConGrupo(), productosConPrecio()]);
  const v = c.valores;
  const totalGastos = (tipo: "FABRICA" | "ADMINISTRACION") => c.gastos.filter((g) => g.tipo === tipo).reduce((t, g) => t + (Number(g.importe) * Number(g.porcentajeNexa)) / 100, 0);
  // Horas: las cargadas para este mes o 16 por día hábil (no se heredan de otro mes).
  const horasMes = c.vigente.horasMaquinaMes;
  const horasPropias = c.heredadoDe ? null : v?.horasMaquinaMes;
  const sinGrupo = materiales.filter((m) => m.grupo == null && m.tipo !== "MOLIENDA" && m.tipo !== "MUESTRA").length;
  const sinPrecio = productos.filter((p) => p.precio == null).length;
  const ocultos = <input type="hidden" name="mes" value={mes} />;

  return (
    <div className="space-y-5">
      <Aviso ok={sp.ok} error={sp.error} />

      <form className="flex flex-wrap items-end gap-2" action="/admin/costos">
        <label className="campo">
          <span>Mes</span>
          <input type="month" name="mes" defaultValue={mes.slice(0, 7)} className="input" />
        </label>
        <button className="btn btn-outline btn-sm">Ver</button>
        <p className="pb-1 text-sm text-foreground-muted">
          Los valores se cargan por mes. Un mes sin cargar usa el último mes cargado. Cada cambio queda en el Historial de cambios.
        </p>
      </form>

      <section className="panel space-y-4" id="valores">
        <div>
          <h2 className="panel-titulo">Valores de {nombreMes(mes)}</h2>
          {c.heredadoDe && (
            <p className="text-sm text-[var(--estado-bajo-fg)]">
              Todavía no se cargaron valores para este mes: se usan los de {nombreMes(c.heredadoDe)}. Al guardar quedan como propios de {nombreMes(mes)}.
            </p>
          )}
          {!v && <p className="text-sm text-foreground-muted">No hay valores cargados todavía: sin esto, el costo en Indicadores figura como incompleto.</p>}
        </div>
        <form action={guardarCostoMesAction} className="space-y-4">
          {ocultos}
          <input type="hidden" name="ancla" value="valores" />
          <div>
            <h3 className="text-sm font-semibold">Materia prima: precio promedio por kg (en pesos)</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-3">
              {(["COPOLIMERO", "PLASTOMER", "MASTER"] as GrupoCosto[]).map((g) => {
                const campo = g === "COPOLIMERO" ? "precioCopolimero" : g === "PLASTOMER" ? "precioPlastomer" : "precioMaster";
                const sug = c.sugeridos[g];
                return (
                  <label key={g} className="campo">
                    <span>{GRUPO_LABEL[g]}</span>
                    <input name={campo} inputMode="decimal" defaultValue={valorInput(v?.[campo])} disabled={!edita} className="input" placeholder={sug ? fmtNumero(sug.precio, 2) : "—"} />
                    <span className="text-xs font-normal text-foreground-muted">
                      {sug
                        ? `Sugerido: ${fmtMoneda(sug.precio)} (promedio de ${sug.compras} ${sug.compras === 1 ? "compra" : "compras"}, ${fmtNumero(sug.kg, 0)} kg, últimos 6 meses)`
                        : "Sin compras con precio en los últimos 6 meses."}
                    </span>
                  </label>
                );
              })}
            </div>
            {c.sugeridos.enDolares > 0 && (
              <p className="mt-1 text-xs text-foreground-muted">Hay {c.sugeridos.enDolares} compras en dólares que no entran en la sugerencia: convertilas al cargar el precio.</p>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="campo">
              <span>Costo de la hora de operario (con cargas)</span>
              <input name="costoHoraOperario" inputMode="decimal" defaultValue={valorInput(v?.costoHoraOperario)} disabled={!edita} className="input" />
            </label>
            <label className="campo">
              <span>Horas de máquina por mes</span>
              <input name="horasMaquinaMes" inputMode="decimal" defaultValue={valorInput(horasPropias)} disabled={!edita} className="input" placeholder={fmtNumero(horasMaquinaPorDefecto(mes), 0)} />
              <span className="text-xs font-normal text-foreground-muted">
                Vacío: {HORAS_POR_DIA_HABIL} h por día hábil ({diasHabiles(mes)} de lunes a viernes = {fmtNumero(horasMaquinaPorDefecto(mes), 0)} h). Cargalo a mano para descontar feriados.
              </span>
            </label>
            {edita && (
              <label className="campo">
                <span>Motivo del cambio</span>
                <input name="motivo" className="input" placeholder="opcional" />
              </label>
            )}
          </div>
          {edita && (
            <button type="submit" className={BOTON}>
              Guardar valores de {nombreMes(mes)}
            </button>
          )}
        </form>
      </section>

      <section className="panel space-y-3" id="gastos">
        <div>
          <h2 className="panel-titulo">Gastos de {nombreMes(mes)}</h2>
          <p className="text-sm text-foreground-muted">
            Importe total de cada gasto y el % que se lleva NEXA. La energía es un concepto más. Los de administración se muestran aparte en Indicadores (costo sin administración).
          </p>
        </div>
        {c.gastos.length === 0 && (
          <div className="rounded-md bg-surface-muted px-3 py-2 text-sm">
            {c.mesGastosAnterior ? (
              <div className="flex flex-wrap items-center gap-3">
                <span>Sin gastos cargados para este mes: Indicadores usa los de {nombreMes(c.mesGastosAnterior)}.</span>
                {edita && (
                  <form action={copiarGastosAction}>
                    {ocultos}
                    <input type="hidden" name="ancla" value="gastos" />
                    <button className="btn btn-outline btn-sm">Copiar los gastos de {nombreMes(c.mesGastosAnterior)} para editarlos</button>
                  </form>
                )}
              </div>
            ) : (
              <span>Todavía no hay gastos cargados.</span>
            )}
          </div>
        )}
        {c.gastos.length > 0 && (
          <div className="overflow-x-auto">
            <table className="tabla">
              <thead>
                <tr>
                  <th>Concepto</th>
                  <th>Tipo</th>
                  <th className="text-right">Importe</th>
                  <th className="text-right">% NEXA</th>
                  <th className="text-right">Toma NEXA</th>
                  {edita && <th></th>}
                </tr>
              </thead>
              <tbody>
                {c.gastos.map((g) =>
                  edita ? (
                    <tr key={g.id}>
                      <td colSpan={6} className="p-0">
                        <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                          <form action={editarGastoAction} className="flex flex-1 flex-wrap items-center gap-2">
                            {ocultos}
                            <input type="hidden" name="id" value={g.id} />
                            <input type="hidden" name="ancla" value="gastos" />
                            <input name="concepto" defaultValue={g.concepto} className="input w-48" aria-label="Concepto" />
                            <select name="tipo" defaultValue={g.tipo} className="input w-40" aria-label="Tipo">
                              <option value="FABRICA">Fábrica</option>
                              <option value="ADMINISTRACION">Administración</option>
                            </select>
                            <input name="importe" defaultValue={valorInput(g.importe)} inputMode="decimal" className="input w-36 text-right" aria-label="Importe" />
                            <input name="porcentajeNexa" defaultValue={valorInput(g.porcentajeNexa)} inputMode="decimal" className="input w-20 text-right" aria-label="% NEXA" />
                            <span className="w-32 text-right text-sm tabular-nums">{fmtMoneda((Number(g.importe) * Number(g.porcentajeNexa)) / 100)}</span>
                            <button className="btn btn-outline btn-sm">Guardar</button>
                          </form>
                          <form action={quitarGastoAction}>
                            {ocultos}
                            <input type="hidden" name="id" value={g.id} />
                            <input type="hidden" name="ancla" value="gastos" />
                            <button className="text-sm text-[var(--estado-critico-fg)] hover:underline">Quitar</button>
                          </form>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <tr key={g.id}>
                      <td>{g.concepto}</td>
                      <td>{g.tipo === "FABRICA" ? "Fábrica" : "Administración"}</td>
                      <td className="text-right tabular-nums">{fmtMoneda(g.importe)}</td>
                      <td className="text-right tabular-nums">{fmtNumero(Number(g.porcentajeNexa), 2)} %</td>
                      <td className="text-right tabular-nums">{fmtMoneda((Number(g.importe) * Number(g.porcentajeNexa)) / 100)}</td>
                    </tr>
                  ),
                )}
              </tbody>
            </table>
            <p className="mt-2 text-sm text-foreground-muted">
              Toma NEXA: fábrica {fmtMoneda(totalGastos("FABRICA"))} · administración {fmtMoneda(totalGastos("ADMINISTRACION"))}.
              {horasMes
                ? ` Por hora de máquina (÷ ${fmtNumero(horasMes, 0)} h): fábrica ${fmtMoneda(totalGastos("FABRICA") / horasMes)} · administración ${fmtMoneda(totalGastos("ADMINISTRACION") / horasMes)}.`
                : " Falta cargar las horas de máquina por mes para repartirlos."}
            </p>
          </div>
        )}
        {edita && (
          <form action={agregarGastoAction} className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
            {ocultos}
            <input type="hidden" name="ancla" value="gastos" />
            <label className="campo">
              <span>Concepto</span>
              <input name="concepto" required className="input w-48" placeholder="Ej.: Energía, Alquiler" />
            </label>
            <label className="campo">
              <span>Tipo</span>
              <select name="tipo" className="input w-40">
                <option value="FABRICA">Fábrica</option>
                <option value="ADMINISTRACION">Administración</option>
              </select>
            </label>
            <label className="campo">
              <span>Importe del mes</span>
              <input name="importe" required inputMode="decimal" className="input w-36" />
            </label>
            <label className="campo">
              <span>% para NEXA</span>
              <input name="porcentajeNexa" required inputMode="decimal" className="input w-24" defaultValue={PORCENTAJE_NEXA_POR_DEFECTO} />
            </label>
            <button className={BOTON}>Agregar gasto</button>
          </form>
        )}
      </section>

      <details className="panel" id="grupos">
        <summary className="cursor-pointer font-semibold text-brand-azul">
          Grupo de precio de cada material{sinGrupo > 0 ? ` · ${sinGrupo} sin grupo` : ""}
        </summary>
        <p className="mt-2 text-sm text-foreground-muted">
          Cada material toma el precio de su grupo. Homopolímero, polietileno y los sobrantes van con el copolímero salvo que se cambie. La molienda no tiene costo: el ahorro ya aparece como menos material virgen.
        </p>
        <div className="mt-2 overflow-x-auto">
          <table className="tabla">
            <tbody>
              {materiales.map((m) => (
                <tr key={m.id}>
                  <td className="w-16 font-mono text-xs">{m.codigo}</td>
                  <td>{m.nombre}</td>
                  <td className="w-72">
                    {edita ? (
                      <form action={guardarGrupoCostoAction} className="flex gap-2">
                        {ocultos}
                        <input type="hidden" name="id" value={m.id} />
                        <input type="hidden" name="ancla" value="grupos" />
                        <select name="grupo" defaultValue={m.grupo ?? ""} className="input">
                          <option value="">Sin costo</option>
                          <option value="COPOLIMERO">Copolímero</option>
                          <option value="PLASTOMER">Plastomer</option>
                          <option value="MASTER">Master</option>
                        </select>
                        <button className="btn btn-outline btn-sm">Guardar</button>
                      </form>
                    ) : (
                      (m.grupo ? GRUPO_LABEL[m.grupo] : "Sin costo")
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="panel" id="precios">
        <summary className="cursor-pointer font-semibold text-brand-azul">
          Precios de venta (sin IVA){sinPrecio > 0 ? ` · ${sinPrecio} de ${productos.length} productos sin precio` : ""}
        </summary>
        <p className="mt-2 text-sm text-foreground-muted">Precio de lista sin IVA, por pieza o por m². Con esto Indicadores calcula el margen de cada producto.</p>
        <div className="mt-2 overflow-x-auto">
          <table className="tabla">
            <tbody>
              {productos.map((p) => (
                <tr key={p.id}>
                  <td className="w-32 font-mono text-xs">{p.codigo}</td>
                  <td>
                    {p.descripcion}
                    <span className="block text-xs text-foreground-muted">{p.color}</span>
                  </td>
                  <td className="w-[26rem]">
                    {edita ? (
                      <form action={guardarPrecioVentaAction} className="flex flex-wrap items-center gap-2">
                        {ocultos}
                        <input type="hidden" name="id" value={p.id} />
                        <input type="hidden" name="ancla" value="precios" />
                        <input name="precio" defaultValue={valorInput(p.precio)} inputMode="decimal" className="input w-32 text-right" aria-label="Precio" />
                        <select name="por" defaultValue={p.por} className="input w-28" aria-label="Por">
                          <option value="PIEZA">por pieza</option>
                          {Number(p.m2) > 0 && <option value="M2">por m²</option>}
                        </select>
                        <button className="btn btn-outline btn-sm">Guardar</button>
                      </form>
                    ) : p.precio != null ? (
                      `${fmtMoneda(p.precio)} ${p.por === "M2" ? "por m²" : "por pieza"}`
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <p className="text-sm text-foreground-muted">
        El costo por pieza y el margen se ven en{" "}
        <Link href="/indicadores" className="font-medium text-accent hover:underline">
          Indicadores
        </Link>
        .
      </p>
    </div>
  );
}

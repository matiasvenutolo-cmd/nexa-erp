import Link from "next/link";
import { redirect } from "next/navigation";
import { getUsuarioActual } from "@/lib/session";
import { puedeVerIndicadores, puedeVerPrecios } from "@/lib/auth/permisos";
import { indicadoresProduccion, indicadoresTurnos, indicadoresVentas, periodosRapidos } from "@/lib/data/indicadores";
import { fmtFecha, fmtMoneda, fmtNumero, hoyISO } from "@/lib/format";
import { fmtPeso } from "@/lib/presentaciones";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Indicadores (reunión 10/12/2026), primera versión: producción, consumo y
 * costo de materia prima, turnos y ventas del período. Los montos sólo para
 * quien ve precios. Lo que el sistema todavía no registra (costo de la hora,
 * precios por renglón) se dice en pantalla en lugar de mostrar ceros.
 */
export default async function IndicadoresPage({ searchParams }: { searchParams: Promise<{ desde?: string; hasta?: string }> }) {
  const usuario = await getUsuarioActual();
  if (!puedeVerIndicadores(usuario.rol)) redirect("/tablero");
  const precios = puedeVerPrecios(usuario.rol);
  const sp = await searchParams;
  const hoy = hoyISO();
  const rapidos = periodosRapidos(hoy);
  let desde = sp.desde && FECHA.test(sp.desde) ? sp.desde : rapidos[0].desde;
  let hasta = sp.hasta && FECHA.test(sp.hasta) ? sp.hasta : hoy;
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  const periodo = { desde, hasta };
  const [p, t, v] = await Promise.all([indicadoresProduccion(periodo), indicadoresTurnos(periodo), indicadoresVentas(periodo)]);

  return (
    <div className="space-y-6">
      <div className="encabezado mb-0">
        <div>
          <h1>Indicadores</h1>
          <p>
            Del {fmtFecha(`${desde}T12:00:00`)} al {fmtFecha(`${hasta}T12:00:00`)}: producciones terminadas, materia prima consumida, turnos y pedidos del período.
          </p>
        </div>
      </div>

      <form className="flex flex-wrap items-end gap-2" action="/indicadores">
        {rapidos.map((r) => (
          <Link
            key={r.id}
            href={`/indicadores?desde=${r.desde}&hasta=${r.hasta}`}
            className={`btn btn-sm ${r.desde === desde && r.hasta === hasta ? "btn-primary" : "btn-outline"}`}
          >
            {r.label}
          </Link>
        ))}
        <label className="campo">
          <span>Desde</span>
          <input type="date" name="desde" defaultValue={desde} className="input" />
        </label>
        <label className="campo">
          <span>Hasta</span>
          <input type="date" name="hasta" defaultValue={hasta} className="input" />
        </label>
        <button className="btn btn-outline btn-sm">Ver</button>
      </form>

      <section>
        <h2 className="panel-titulo">Producción</h2>
        {p.total.producciones === 0 ? (
          <p className="panel text-sm text-foreground-muted">No hay producciones terminadas en el período.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <Dato valor={fmtNumero(p.total.piezas, 0)} label="Piezas producidas" />
            <Dato valor={fmtNumero(p.total.m2, 1)} label="m² producidos" />
            <Dato valor={p.total.descartePct != null ? `${fmtNumero(p.total.descartePct, 1)} %` : "—"} label={`Descarte (${fmtNumero(p.total.descartadas, 0)} piezas)`} />
            <Dato valor={fmtNumero(p.total.horas, 1)} label="Horas de máquina" />
            <Dato valor={p.total.piezasHora != null ? fmtNumero(p.total.piezasHora, 0) : "—"} label="Piezas por hora de máquina" />
            <Dato valor={fmtNumero(p.total.producciones, 0)} label="Producciones terminadas" />
          </div>
        )}
      </section>

      {p.total.producciones > 0 && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="panel overflow-x-auto p-0">
            <h2 className="panel-titulo px-5 pt-4">Por producto</h2>
            <table className="tabla">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th className="text-right">Piezas</th>
                  <th className="text-right">m²</th>
                  <th className="text-right">Descarte</th>
                  <th className="text-right">Piezas/h</th>
                </tr>
              </thead>
              <tbody>
                {p.porProducto.map((x) => (
                  <tr key={x.codigo}>
                    <td>
                      <span className="font-mono text-xs">{x.codigo}</span>
                      <span className="block text-xs text-foreground-muted">{x.nombre}</span>
                    </td>
                    <td className="text-right tabular-nums">{fmtNumero(x.piezas, 0)}</td>
                    <td className="text-right tabular-nums">{x.m2 ? fmtNumero(x.m2, 1) : "—"}</td>
                    <td className="text-right tabular-nums">{x.descartePct != null ? `${fmtNumero(x.descartePct, 1)} %` : "—"}</td>
                    <td className="text-right tabular-nums">{x.piezasHora ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className="panel overflow-x-auto p-0">
            <h2 className="panel-titulo px-5 pt-4">Por inyectora</h2>
            <table className="tabla">
              <thead>
                <tr>
                  <th>Inyectora</th>
                  <th className="text-right">Producciones</th>
                  <th className="text-right">Horas</th>
                  <th className="text-right">Piezas</th>
                  <th className="text-right">Piezas/h</th>
                </tr>
              </thead>
              <tbody>
                {p.porInyectora.map((x) => (
                  <tr key={x.inyectora}>
                    <td>Inyectora {x.inyectora}</td>
                    <td className="text-right tabular-nums">{x.producciones}</td>
                    <td className="text-right tabular-nums">{fmtNumero(x.horas, 1)}</td>
                    <td className="text-right tabular-nums">{fmtNumero(x.piezas, 0)}</td>
                    <td className="text-right tabular-nums">{x.piezasHora ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-5 pb-4 pt-2 text-xs text-foreground-muted">
              Horas de máquina: del inicio al fin de cada producción (incluye pausas). Rebarba {fmtPeso(p.rebarbaKg)} · scrap {fmtPeso(p.scrapKg)} · descarte{" "}
              {fmtPeso(p.descarteKg)}.
            </p>
          </section>
        </div>
      )}

      {p.consumo.length > 0 && (
        <section className="panel overflow-x-auto p-0">
          <h2 className="panel-titulo px-5 pt-4">Materia prima consumida{precios ? " y su costo" : ""}</h2>
          <table className="tabla">
            <thead>
              <tr>
                <th>Material</th>
                <th className="text-right">Consumido</th>
                {precios && <th className="text-right">Precio por kg</th>}
                {precios && <th className="text-right">Costo</th>}
              </tr>
            </thead>
            <tbody>
              {p.consumo.map((c) => (
                <tr key={c.materiaPrimaId}>
                  <td>{c.nombre}</td>
                  <td className="text-right tabular-nums">{fmtPeso(c.kg, { gramos: c.esMaster })}</td>
                  {precios && (
                    <td className="text-right tabular-nums">
                      {c.precioKg != null ? (
                        <>
                          {c.moneda === "USD" ? `US$ ${fmtNumero(c.precioKg, 2)}` : fmtMoneda(c.precioKg)}
                          <span className="block text-xs text-foreground-muted">compra del {fmtFecha(`${c.precioDel}T12:00:00`)}</span>
                        </>
                      ) : (
                        <span className="text-xs text-foreground-muted">sin precio en Compras</span>
                      )}
                    </td>
                  )}
                  {precios && <td className="text-right font-semibold tabular-nums">{c.costo != null ? (c.moneda === "USD" ? `US$ ${fmtNumero(c.costo, 2)}` : fmtMoneda(c.costo)) : "—"}</td>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="font-semibold">Total</td>
                <td className="text-right font-semibold tabular-nums">{fmtPeso(p.kgConsumidos)}</td>
                {precios && <td></td>}
                {precios && (
                  <td className="text-right font-semibold tabular-nums">
                    {fmtMoneda(p.costoArs)}
                    {p.costoUsd > 0 && <span className="block">+ US$ {fmtNumero(p.costoUsd, 2)}</span>}
                  </td>
                )}
              </tr>
            </tfoot>
          </table>
          <div className="space-y-1 px-5 pb-4 pt-2 text-xs text-foreground-muted">
            <p>
              Consumo real: lo que salió de la tolva en cada producción terminada (lo cargado menos el sobrante).
              {p.total.kgTeoricos > 0 && ` Según el peso por pieza deberían ser ${fmtPeso(p.total.kgTeoricos)}.`}
            </p>
            {precios && (
              <p>
                Costo estimado con el último precio por kg cargado en Compras.
                {p.costoPorPieza != null && ` Materia prima por pieza: ${fmtMoneda(p.costoPorPieza)}`}
                {p.costoPorM2 != null && ` · por m²: ${fmtMoneda(p.costoPorM2)}.`}
                {p.sinPrecio.length > 0 && ` Falta el precio de ${p.sinPrecio.length === 1 ? "1 material" : `${p.sinPrecio.length} materiales`}: el total no está completo hasta que Compras lo cargue.`}
              </p>
            )}
          </div>
        </section>
      )}

      <section className="panel overflow-x-auto p-0">
        <h2 className="panel-titulo px-5 pt-4">Mano de obra (turnos cerrados)</h2>
        {t.turnos === 0 ? (
          <p className="px-5 pb-4 text-sm text-foreground-muted">No hay turnos cerrados en el período.</p>
        ) : (
          <>
            <table className="tabla">
              <thead>
                <tr>
                  <th>Operario</th>
                  <th className="text-right">Turnos</th>
                  <th className="text-right">Horas</th>
                  <th className="text-right">Piezas</th>
                  <th className="text-right">Piezas/h</th>
                </tr>
              </thead>
              <tbody>
                {t.operarios.map((o) => (
                  <tr key={o.nombre}>
                    <td>{o.nombre}</td>
                    <td className="text-right tabular-nums">{o.turnos}</td>
                    <td className="text-right tabular-nums">{fmtNumero(o.horas, 1)}</td>
                    <td className="text-right tabular-nums">{fmtNumero(o.piezas, 0)}</td>
                    <td className="text-right tabular-nums">{o.piezasHora ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="px-5 pb-4 pt-2 text-xs text-foreground-muted">
              {fmtNumero(t.turnos, 0)} turnos · {fmtNumero(t.horas, 1)} horas · {fmtNumero(t.piezas, 0)} piezas. El costo de mano de obra se calcula cuando se defina el costo de
              la hora (todavía no está en el sistema).
            </p>
          </>
        )}
      </section>

      <section>
        <h2 className="panel-titulo">Pedidos</h2>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Dato valor={fmtNumero(v.pedidos, 0)} label="Pedidos ingresados" />
          <Dato valor={fmtNumero(v.m2Pedidos, 1)} label="m² pedidos" />
          <Dato valor={fmtNumero(v.unidadesPedidas, 0)} label="Unidades pedidas" />
          <Dato valor={fmtNumero(v.unidadesDespachadas, 0)} label={`Unidades despachadas (${v.despachos} ${v.despachos === 1 ? "despacho" : "despachos"})`} />
          {precios && <Dato valor={v.pedidosConTotal ? fmtMoneda(v.montoPedidos) : "—"} label={`Monto de pedidos (${v.pedidosConTotal} de ${v.pedidos} con total cargado)`} />}
        </div>
      </section>
    </div>
  );
}

function Dato({ valor, label }: { valor: string; label: string }) {
  return (
    <div className="stat-card">
      <div className="stat-valor">{valor}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

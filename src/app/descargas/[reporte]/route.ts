/**
 * Descargas en Excel (docs/26). GET /descargas/<reporte>?desde=&hasta=
 * Cada reporte exige el permiso de su pantalla; costos y precios sólo para
 * quien los ve en el sistema.
 */
import { getUsuarioActual } from "@/lib/session";
import { puedeVerIndicadores, puedeVerMateriaPrima, puedeVerPrecios } from "@/lib/auth/permisos";
import { rutaPermitida } from "@/lib/nav";
import { verPrecios } from "@/lib/vista";
import { hoyISO } from "@/lib/format";
import { periodosRapidos } from "@/lib/data/indicadores";
import { reporteIndicadores, reporteMateriaPrima, reportePedidos, reporteProduccion, reporteStockProductos } from "@/lib/data/reportes";
import { libroXlsx, type Hoja } from "@/lib/xlsx";

const FECHA = /^\d{4}-\d{2}-\d{2}$/;

function periodo(url: URL) {
  const hoy = hoyISO();
  const mes = periodosRapidos(hoy)[0];
  let desde = url.searchParams.get("desde") ?? "";
  let hasta = url.searchParams.get("hasta") ?? "";
  if (!FECHA.test(desde)) desde = mes.desde;
  if (!FECHA.test(hasta)) hasta = hoy;
  if (desde > hasta) [desde, hasta] = [hasta, desde];
  return { desde, hasta };
}

/** «2026-11» si es un mes entero; si no, «2026-11-03_a_2026-11-20». */
function etiquetaPeriodo({ desde, hasta }: { desde: string; hasta: string }) {
  const [y, m] = desde.split("-").map(Number);
  const ultimo = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  if (desde.endsWith("-01") && (hasta === ultimo || (hasta.slice(0, 7) === desde.slice(0, 7) && hasta === hoyISO()))) return desde.slice(0, 7);
  return `${desde}_a_${hasta}`;
}

export async function GET(request: Request, { params }: { params: Promise<{ reporte: string }> }) {
  const usuario = await getUsuarioActual();
  const { reporte } = await params;
  const url = new URL(request.url);
  const rol = usuario.rol;
  const prohibido = () => new Response("No tenés permiso para este reporte.", { status: 403 });

  let hojas: Hoja[];
  let nombre: string;
  switch (reporte) {
    case "indicadores": {
      if (!puedeVerIndicadores(rol)) return prohibido();
      const p = periodo(url);
      hojas = await reporteIndicadores(p, puedeVerPrecios(rol));
      nombre = `NEXA_Indicadores_${etiquetaPeriodo(p)}`;
      break;
    }
    case "produccion": {
      if (!rutaPermitida(rol, "/produccion")) return prohibido();
      const p = periodo(url);
      hojas = await reporteProduccion(p, puedeVerPrecios(rol));
      nombre = `NEXA_Produccion_${etiquetaPeriodo(p)}`;
      break;
    }
    case "stock-productos": {
      if (!rutaPermitida(rol, "/catalogo")) return prohibido();
      hojas = await reporteStockProductos();
      nombre = `NEXA_Stock-productos_${hoyISO()}`;
      break;
    }
    case "materia-prima": {
      if (!puedeVerMateriaPrima(rol)) return prohibido();
      hojas = await reporteMateriaPrima(rol !== "COMPRAS");
      nombre = `NEXA_Materia-prima_${hoyISO()}`;
      break;
    }
    case "pedidos": {
      if (!rutaPermitida(rol, "/pedidos")) return prohibido();
      hojas = await reportePedidos(await verPrecios(usuario), hoyISO());
      nombre = `NEXA_Pedidos_${hoyISO()}`;
      break;
    }
    default:
      return new Response("Reporte desconocido.", { status: 404 });
  }

  const datos = libroXlsx(hojas);
  return new Response(new Blob([datos as BlobPart]), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${nombre}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}

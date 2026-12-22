/**
 * Borrado de los datos de prueba antes del uso real (pedido del cliente,
 * 22/12/2026, docs/26): pedidos, clientes, producciones, tandas, compras,
 * molino y todos los movimientos de prueba de materia prima y de productos.
 * Después el cliente manda el stock actualizado de pisos y de materia prima,
 * que se carga aparte.
 *
 * SEGURO POR DISEÑO (como scripts/poner-en-cero.ts):
 *  1. Respaldo: exporta TODAS las tablas a respaldos/<fecha>/*.json antes de
 *     cualquier cambio.
 *  2. Simulación (por defecto): cuenta lo que se borraría. No escribe nada.
 *  3. Ejecución: sólo con --ejecutar --confirmar=PRUEBA-<AAAA-MM-DD de hoy>,
 *     en UNA transacción (si algo falla, no cambia nada).
 *
 * Qué hace la ejecución:
 *  - Borra pedidos (renglones, despachos, piqueos, reservas), reclamos, avisos
 *    y clientes; producciones, tandas, partidas, cajas y pallets, turnos,
 *    eventos, novedades, retiros a pie de máquina y sus movimientos, trabajos
 *    de mantenimiento, descartes y entregas del molino, compras y sus
 *    entregas, conteos físicos, fraccionamientos, lotes y certificados.
 *  - Ledger: borra todos los movimientos menos la carga inicial
 *    (origen IMPORTACION, 25/09/2026); recalcula cada saldo con lo que queda y
 *    lo lleva a 0 con un AJUSTE de INVENTARIO. Resultado: stock 0 de pisos y de
 *    materia prima en todos los depósitos, con el ledger cuadrado (regla 2 de
 *    AGENTS.md: ningún saldo sin su movimiento).
 *  - Numeración: pedidos, despachos, remitos internos, producciones, tandas,
 *    partidas, retiros y compras vuelven a empezar en 1.
 *  - Deja constancia en la auditoría.
 *
 * No toca: materiales, presentaciones, productos, colores, recetas,
 * dosificación, proveedores, usuarios, parámetros, turnos, costos ni el
 * historial de cambios.
 *
 * Uso:
 *   npx tsx scripts/borrar-datos-de-prueba.ts
 *   npx tsx scripts/borrar-datos-de-prueba.ts --ejecutar --confirmar=PRUEBA-2026-12-22
 */
if (!process.env.DATABASE_URL_UNPOOLED) {
  process.loadEnvFile(".env.local");
}

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";

const args = process.argv.slice(2);
const confirmar = args.find((a) => a.startsWith("--confirmar="))?.split("=")[1];
const ejecutar = args.includes("--ejecutar");
const hoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const frase = `PRUEBA-${hoy}`;
if (ejecutar && confirmar !== frase) {
  console.error(`Para ejecutar hace falta --confirmar=${frase} (confirmación explícita).`);
  process.exit(1);
}
const MOTIVO = `Borrado de datos de prueba pedido por el cliente (${hoy})`;
const sql = postgres(process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL!, { max: 1 });

/** De las hojas a la raíz: las claves foráneas no borran en cascada. */
const BORRAR: [tabla: string, detalle: string][] = [
  ["aviso", "avisos"],
  ["reclamo_evento", "historial de reclamos"],
  ["reclamo", "reclamos"],
  ["piqueo", "lecturas de armado"],
  ["despacho_linea", "renglones de despacho"],
  ["despacho", "despachos"],
  ["reserva", "reservas de stock"],
  ["tanda_pedido", "vínculos tanda ↔ pedido"],
  ["ciclo_pedido", "vínculos producción ↔ pedido"],
  ["intervencion_matriz", "trabajos de mantenimiento y matrices"],
  ["descarte_molino", "descartes del molino"],
  ["molienda_entrega", "entregas de molienda"],
  ["movimiento_maquina", "movimientos a pie de máquina"],
  ["retiro_mp", "renglones de retiro de MP"],
  ["retiro_maquina", "retiros a pie de máquina"],
  ["novedad_maquina", "novedades de máquina"],
  ["caja", "cajas y pallets"],
  ["turno_produccion", "turnos y relevos"],
  ["evento_produccion", "pausas y eventos"],
  ["ciclo_materia_prima", "material usado por producción"],
  ["tanda", "tandas (órdenes de producción)"],
  ["ciclo_produccion", "producciones"],
  ["partida", "partidas"],
  ["fraccionamiento_mp", "fraccionamientos de master"],
  ["compra_entrega", "entregas de compras"],
  ["compra_mp", "compras"],
  ["inventario_linea", "renglones de conteo físico"],
  ["inventario_fisico", "conteos físicos"],
  ["pedido_linea", "renglones de pedido"],
  ["pedido", "pedidos"],
  ["cliente", "clientes"],
];
const MOV_PRUEBA = "origen <> 'IMPORTACION'";
const LOTES_Y_CERTIFICADOS: [string, string][] = [
  ["lote_mp", "lotes de MP"],
  ["certificado_calidad", "certificados de calidad"],
];
/** Secuencias que vuelven a 1 (las tablas quedan vacías). */
const NUMERACION = ["pedido", "pedido_linea", "despacho", "despacho_linea", "piqueo", "reserva", "reclamo", "reclamo_evento", "cliente", "aviso", "ciclo_produccion", "tanda", "partida", "caja", "turno_produccion", "retiro_maquina", "retiro_mp", "movimiento_maquina", "compra_mp", "compra_entrega", "molienda_entrega", "descarte_molino", "intervencion_matriz", "inventario_fisico", "lote_mp", "certificado_calidad", "fraccionamiento_mp"];

const n = async (q: string) => Number((await sql.unsafe(q))[0].n);

async function main() {
  console.log(`\nBorrado de datos de prueba · ${ejecutar ? "EJECUCIÓN" : "SIMULACIÓN (no se escribe nada)"}\n`);
  const dir = path.join("respaldos", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const tablas = await sql<{ t: string }[]>`select table_name t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`;
  for (const { t } of tablas) writeFileSync(path.join(dir, `${t}.json`), JSON.stringify(await sql.unsafe(`select * from "${t}"`), null, 1));
  console.log(`1) Respaldo completo en ${dir}/ (una planilla JSON por tabla).\n`);

  console.log("2) Se borraría:");
  for (const [t, d] of [...BORRAR, ...LOTES_Y_CERTIFICADOS]) {
    const c = await n(`select count(*)::int n from "${t}"`);
    if (c) console.log(`   · ${d}: ${c}`);
  }
  const movPrueba = await n(`select count(*)::int n from movimiento where ${MOV_PRUEBA}`);
  const movCarga = await n(`select count(*)::int n from movimiento where not (${MOV_PRUEBA})`);
  console.log(`   · movimientos de prueba del ledger: ${movPrueba} (se conservan los ${movCarga} de la carga inicial del 25/09)`);
  const colores = await n(`select count(*)::int n from color where cliente_id is not null`);
  if (colores) console.log(`   · ${colores} colores especiales quedan sin cliente (el color y sus productos no se tocan)`);

  const [stock] = await sql<{ pt: string; mp: string; filas: number }[]>`
    select coalesce(sum(cantidad) filter (where producto_id is not null), 0) pt,
           coalesce(sum(cantidad) filter (where materia_prima_id is not null), 0) mp,
           count(*) filter (where cantidad <> 0)::int filas
    from saldo`;
  console.log(`\n3) Stock a 0: hoy hay ${Number(stock.pt)} unidades de productos y ${Number(stock.mp).toLocaleString("es-AR")} kg de materia prima (${stock.filas} saldos con cantidad).`);
  console.log("   Queda en 0 en todos los depósitos, con un ajuste de inventario por saldo de la carga inicial.");
  console.log("\n4) Numeración: pedidos, remitos internos, producciones, tandas, partidas, retiros y compras vuelven a 1.");

  if (!ejecutar) {
    console.log(`\nSimulación terminada. Para aplicar: --ejecutar --confirmar=${frase}\n`);
    await sql.end();
    return;
  }

  const [sistema] = await sql<{ id: number }[]>`select id from usuario where nombre = 'Importación (sistema)' order by id limit 1`;
  if (!sistema) throw new Error('Falta el usuario técnico "Importación (sistema)".');
  const conteos: Record<string, number> = {};
  await sql.begin(async (tx) => {
    await tx`update color set cliente_id = null where cliente_id is not null`;
    for (const [t] of BORRAR) conteos[t] = (await tx.unsafe(`delete from "${t}"`)).count;
    conteos.movimiento = (await tx.unsafe(`delete from movimiento where ${MOV_PRUEBA}`)).count;
    // Lo que queda de la carga inicial no apunta a lotes, partidas ni cajas borrados.
    await tx`update movimiento set lote_mp_id = null, partida_id = null, caja_id = null, contrapartida_id = null`;
    for (const [t] of LOTES_Y_CERTIFICADOS) conteos[t] = (await tx.unsafe(`delete from "${t}"`)).count;

    // Saldos = suma de lo que queda en el ledger; después, ajuste a 0.
    await tx`update saldo s set cantidad = coalesce((
               select sum(m.cantidad) from movimiento m
               where m.deposito_id = s.deposito_id
                 and m.producto_id is not distinct from s.producto_id
                 and m.materia_prima_id is not distinct from s.materia_prima_id), 0),
             actualizado_en = now()`;
    const saldos = await tx<{ id: number; deposito_id: number; producto_id: number | null; materia_prima_id: number | null; cantidad: string }[]>`
      select id, deposito_id, producto_id, materia_prima_id, cantidad from saldo where cantidad <> 0`;
    for (const s of saldos) {
      await tx`insert into movimiento (tipo, deposito_id, producto_id, materia_prima_id, cantidad, origen, motivo, usuario_id)
               values ('AJUSTE', ${s.deposito_id}, ${s.producto_id}, ${s.materia_prima_id}, ${String(-Number(s.cantidad))}, 'INVENTARIO', ${MOTIVO}, ${sistema.id})`;
    }
    await tx`update saldo set cantidad = 0, actualizado_en = now() where cantidad <> 0`;
    conteos.ajustes = saldos.length;

    for (const t of NUMERACION) {
      const [{ c }] = await tx.unsafe(`select count(*)::int c from "${t}"`);
      if (c === 0) await tx.unsafe(`select setval(pg_get_serial_sequence('${t}', 'id'), 1, false)`);
    }
    await tx`select setval('remito_interno_seq', 1, false)`;

    const filas = Object.entries(conteos).map(([entidad, cant]) => ({
      entidad,
      entidad_id: "todos",
      campo: "borrado de datos de prueba",
      valor_anterior: String(cant),
      valor_nuevo: "0",
      motivo: MOTIVO,
      usuario_id: sistema.id,
    }));
    await tx`insert into auditoria_config ${tx(filas)}`;
  });
  console.log("\nListo:", Object.entries(conteos).map(([t, c]) => `${t}=${c}`).join("  "));
  console.log(`Respaldo en ${dir}/. Verificar con: npx tsx scripts/verificar-saldos.ts\n`);
  await sql.end();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await sql.end();
  process.exit(1);
});

// Capturas para los instructivos por usuario. SÓLO contra la copia local
// (http://localhost:3019 sobre PGlite), nunca producción. Uso:
//   CAP_DAVID=… CAP_DANIELA=… CAP_CAROLINA=… node capturas.mjs <archivo-con-la-clave-de-prueba>
// (emails de cada usuario en la copia; no se guardan en el repo)
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
const OUT = new URL("./img/", import.meta.url).pathname;
const clave = readFileSync(process.argv[2], "utf8").trim();
const BASE = "http://localhost:3019";
const b = await chromium.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });

async function como(email, fn, viewport = { width: 1280, height: 860 }) {
  const c = await b.newContext({ viewport, deviceScaleFactor: 2 });
  const p = await c.newPage();
  await p.goto(`${BASE}/login`);
  await p.fill('input[name="email"]', email);
  await p.fill('input[name="password"]', clave);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/login")), p.click('form:has(input[name="email"]) button[type="submit"]')]);
  const ir = async (url) => {
    await p.goto(BASE + url, { waitUntil: "networkidle" });
    await p.evaluate(() => document.querySelectorAll("nextjs-portal").forEach((e) => e.remove()));
  };
  const shot = async (n, sel, opts = {}) => {
    const el = p.locator(sel).first();
    await el.scrollIntoViewIfNeeded();
    await el.screenshot({ path: `${OUT}${n}.png`, ...opts });
    console.log("✓", n);
  };
  await fn(p, ir, shot);
  await c.close();
}

// David (Encargado)
await como(process.env.CAP_DAVID, async (p, ir, shot) => {
  await ir("/produccion");
  await p.locator("summary:has-text('Planificar tanda')").first().click();
  await shot("david-planificar", "article:has(summary:has-text('Planificar tanda'))");
  await ir("/produccion?vista=relevos");
  await shot("david-relevos", "main table");
  await ir("/produccion?vista=turnos");
  await shot("david-turnos", "main section:has-text('Esquema para toda la semana')");
});

// Daniela (Materia prima)
await como(process.env.CAP_DANIELA, async (p, ir, shot) => {
  await ir("/materia-prima?vista=pie");
  await shot("daniela-sobrante", "section:has(h2:has-text('Sobrantes a pie de máquina'))");
  await shot("daniela-pie", "section:has(h2:has-text('debería haber junto a la máquina'))");
  await ir("/materia-prima/retiro");
  await p.locator('select:has(option:text-is("31-COPOLIMERO 2240 P"))').last().selectOption({ label: "31-COPOLIMERO 2240 P" });
  await shot("daniela-retiro", "form:has(h2:has-text('Registrar lo que se llevó')), section:has(h2:has-text('Registrar lo que se llevó'))");
  await ir("/materia-prima");
  await shot("daniela-stock", "main table", { clip: undefined });
});

// Carolina (Compras)
await como(process.env.CAP_CAROLINA, async (p, ir, shot) => {
  await ir("/compras");
  await shot("carolina-pedidos", "main");
  await ir("/compras?vista=estado");
  await shot("carolina-estado", "main");
  await ir("/materia-prima");
  await shot("carolina-stock", "main");
});
await b.close();

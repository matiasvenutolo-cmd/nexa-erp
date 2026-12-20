/**
 * Excel (.xlsx) mínimo para los reportes descargables (docs/26), sin
 * dependencias: una hoja por tabla, encabezado en negrita y fijo, números como
 * números y fechas como fechas (dd/mm/aaaa). El .xlsx es un ZIP de XML; se
 * arma sin comprimir (método «stored»), que Excel, LibreOffice y Google Sheets
 * abren igual.
 */

export type Celda = string | number | Date | null | undefined;
export type Hoja = { nombre: string; columnas: string[]; filas: Celda[][]; anchos?: number[] };

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // Caracteres de control que el XML no admite.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

function letra(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** Fecha → número de serie de Excel (días desde 30/12/1899), en hora local argentina. */
function serial(d: Date): number {
  const local = new Date(d.toLocaleString("en-US", { timeZone: "America/Argentina/Buenos_Aires" }));
  const utc = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(), local.getHours(), local.getMinutes(), local.getSeconds());
  return utc / 86_400_000 + 25569;
}

function celda(v: Celda, ref: string, estiloFecha: number, estiloFechaHora: number): string {
  if (v == null || v === "") return "";
  if (typeof v === "number") return Number.isFinite(v) ? `<c r="${ref}"><v>${v}</v></c>` : "";
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return "";
    // Las fechas sin hora se pasan a las 12:00 UTC (ver `soloFecha`): van como día entero.
    const soloDia = v.getUTCHours() === 12 && v.getUTCMinutes() === 0 && v.getUTCSeconds() === 0 && v.getUTCMilliseconds() === 0;
    const s = soloDia ? Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()) / 86_400_000 + 25569 : serial(v);
    return `<c r="${ref}" s="${soloDia ? estiloFecha : estiloFechaHora}"><v>${s}</v></c>`;
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function hojaXml(h: Hoja): string {
  const filas = [h.columnas, ...h.filas];
  const anchos = h.columnas.map((c, i) => h.anchos?.[i] ?? Math.min(50, Math.max(10, c.length + 2, ...h.filas.slice(0, 200).map((f) => (typeof f[i] === "string" ? (f[i] as string).length + 2 : 12)))));
  const cols = `<cols>${anchos.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
  const datos = filas
    .map((f, r) => {
      const celdas = f.map((v, c) => (r === 0 ? `<c r="${letra(c)}1" s="1" t="inlineStr"><is><t>${esc(String(v ?? ""))}</t></is></c>` : celda(v, `${letra(c)}${r + 1}`, 2, 3))).join("");
      return `<row r="${r + 1}">${celdas}</row>`;
    })
    .join("");
  const ultima = `${letra(Math.max(0, h.columnas.length - 1))}${filas.length}`;
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `${cols}<sheetData>${datos}</sheetData>` +
    (h.filas.length > 0 ? `<autoFilter ref="A1:${ultima}"/>` : "") +
    `</worksheet>`
  );
}

/** Nombre de hoja válido para Excel: sin []:*?/\ y hasta 31 caracteres, sin repetir. */
function nombresHojas(hojas: Hoja[]): string[] {
  const usados = new Set<string>();
  return hojas.map((h) => {
    const base = h.nombre.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Hoja";
    let n = base;
    for (let i = 2; usados.has(n.toLowerCase()); i++) n = `${base.slice(0, 28)} ${i}`;
    usados.add(n.toLowerCase());
    return n;
  });
}

/** «2026-11-05» (fecha sin hora) → Date que el Excel muestra como ese día. */
export function soloFecha(iso: string | null | undefined): Date | null {
  return iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? new Date(`${iso.slice(0, 10)}T12:00:00Z`) : null;
}

export function libroXlsx(hojas: Hoja[]): Uint8Array {
  const nombres = nombresHojas(hojas);
  const archivos: [string, string][] = [
    [
      "[Content_Types].xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
    ],
    [
      "_rels/.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      "xl/workbook.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${nombres.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${hojas
        .map((h, i) => (h.filas.length > 0 ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${esc(nombres[i]).replace(/'/g, "''")}'!$A$1:$${letra(h.columnas.length - 1)}$${h.filas.length + 1}</definedName></definedNames>` : ""))
        .join("")
        .replace(/<\/definedNames><definedNames>/g, "")}</workbook>`,
    ],
    [
      "xl/_rels/workbook.xml.rels",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ],
    [
      "xl/styles.xml",
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy hh:mm"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    ],
    ...hojas.map((h, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, hojaXml(h)]),
  ];
  return zipSinComprimir(archivos.map(([n, c]) => [n, new TextEncoder().encode(c)]));
}

// ---------------------------------------------------------------- ZIP «stored»

const TABLA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(d: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = TABLA_CRC[(c ^ d[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipSinComprimir(archivos: [string, Uint8Array][]): Uint8Array {
  const partes: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [nombre, datos] of archivos) {
    const n = new TextEncoder().encode(nombre);
    const crc = crc32(datos);
    const local = new Uint8Array(30 + n.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x0800, true); // nombres en UTF-8
    dv.setUint16(8, 0, true); // stored
    dv.setUint32(14, crc, true);
    dv.setUint32(18, datos.length, true);
    dv.setUint32(22, datos.length, true);
    dv.setUint16(26, n.length, true);
    local.set(n, 30);
    const cen = new Uint8Array(46 + n.length);
    const dc = new DataView(cen.buffer);
    dc.setUint32(0, 0x02014b50, true);
    dc.setUint16(4, 20, true);
    dc.setUint16(6, 20, true);
    dc.setUint16(8, 0x0800, true);
    dc.setUint16(10, 0, true);
    dc.setUint32(16, crc, true);
    dc.setUint32(20, datos.length, true);
    dc.setUint32(24, datos.length, true);
    dc.setUint16(28, n.length, true);
    dc.setUint32(42, offset, true);
    cen.set(n, 46);
    partes.push(local, datos);
    central.push(cen);
    offset += local.length + datos.length;
  }
  const tamCentral = central.reduce((t, c) => t + c.length, 0);
  const fin = new Uint8Array(22);
  const df = new DataView(fin.buffer);
  df.setUint32(0, 0x06054b50, true);
  df.setUint16(8, archivos.length, true);
  df.setUint16(10, archivos.length, true);
  df.setUint32(12, tamCentral, true);
  df.setUint32(16, offset, true);
  const total = new Uint8Array(offset + tamCentral + 22);
  let p = 0;
  for (const x of [...partes, ...central, fin]) {
    total.set(x, p);
    p += x.length;
  }
  return total;
}

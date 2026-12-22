/**
 * Mails del sistema (reunión 10/12/2026: Compras entra cada 15 o 20 días y
 * tiene que enterarse por mail de los pedidos de Materia prima).
 *
 * Usa la API HTTP de Resend si está configurada (`RESEND_API_KEY` y
 * `MAIL_FROM`, ej. «NEXA <avisos@dominio>»). Opción B de docs/26 (elegida el
 * 22/12/2026): `MAIL_FROM` con el nombre de Eduardo («Eduardo González (NEXA)
 * <avisos@dominio>») y `MAIL_REPLY_TO` con su casilla real, así las respuestas
 * le llegan a él sin tocar el dominio de la empresa. Sin configurar no manda nada y no
 * falla: el aviso dentro del sistema queda igual. Un mail que no sale nunca
 * revierte la operación que lo originó.
 */
export type ResultadoMail = { enviado: boolean; motivo?: string };

export function mailConfigurado(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

/** Direcciones a las que van las respuestas (`MAIL_REPLY_TO`, separadas por coma). */
export function responderA(): string[] {
  return (process.env.MAIL_REPLY_TO ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
}

export async function enviarMail(m: { para: string[]; asunto: string; texto: string }): Promise<ResultadoMail> {
  const para = [...new Set(m.para.map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
  if (para.length === 0) return { enviado: false, motivo: "sin destinatarios con mail" };
  if (!mailConfigurado()) return { enviado: false, motivo: "mail sin configurar" };
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.MAIL_FROM, to: para, subject: m.asunto, text: m.texto, ...(responderA().length ? { reply_to: responderA() } : {}) }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.error("[mail] Resend respondió", r.status, (await r.text()).slice(0, 300));
      return { enviado: false, motivo: `el servicio de mail respondió ${r.status}` };
    }
    return { enviado: true };
  } catch (e) {
    console.error("[mail] no se pudo enviar", e);
    return { enviado: false, motivo: "no se pudo conectar con el servicio de mail" };
  }
}

/** Dirección pública del sistema, para el link del mail. */
export function urlSistema(ruta = ""): string {
  const base = process.env.APP_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "https://nexa-erp-two.vercel.app");
  return `${base.replace(/\/$/, "")}${ruta}`;
}

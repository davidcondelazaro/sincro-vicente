// Correos internos con Resend (API REST, sin SDK), igual que chatbot-vicente (`src/email/send.ts`): mismo servicio y
// mismo remitente del equipo, del dominio ya verificado. Variables en Vercel: RESEND_API_KEY (obligatoria),
// EMAIL_FROM_TEAM (opcional). Los destinatarios se eligen en utils › Catálogo › Configuración (store_settings:
// alert_emails y report_emails); si no hay, ALERT_EMAILS o David. Sin clave no envía y devuelve { skipped: true }.
const TEAM_FROM = "Electrónica Vicente <utils@mail.electronicavicente.com>";
const DEFAULT_TO = "david@aligeria.com";

// Delante de todos los asuntos (David, 2026-10-29).
export const EMAIL_PREFIX = "[Electrónica Vicente Utils]";

export type SendResult = { ok: true; id: string } | { ok: false; skipped?: boolean; error: string };

export const alertRecipients = () => (process.env.ALERT_EMAILS || DEFAULT_TO).split(",").map((item) => item.trim()).filter(Boolean);

// Destinatarios guardados en la configuración («alert_emails», «report_emails» y los de pedidos).
// «margin_emails» (freno de margen, 2026-12-10): si está vacío, los de los avisos.
export type RecipientsKey = "alert_emails" | "report_emails" | "pedidos_avisos_emails" | "pedidos_informe_emails" | "margin_emails";
export async function settingRecipients(db: { from: (table: string) => any }, key: RecipientsKey): Promise<string[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const { data } = await db.from("store_settings").select("value").eq("key", key).maybeSingle();
  const list = Array.isArray(data?.value) ? (data.value as unknown[]).map(String).map((item) => item.trim()).filter(Boolean) : [];
  if (!list.length && key === "margin_emails") return settingRecipients(db, "alert_emails");
  return list.length ? list : alertRecipients();
}
export const emailConfigured = () => Boolean(process.env.RESEND_API_KEY);

// `from` y `replyTo` solo para los correos a clientes (src/lib/mhd-invoices.ts); los internos salen de utils@.
export async function sendEmail(email: { to?: string[]; cc?: string[]; subject: string; html: string; text: string; idempotencyKey?: string; attachments?: { filename: string; content: string }[]; from?: string; replyTo?: string }): Promise<SendResult> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, skipped: true, error: "Correo sin configurar (falta RESEND_API_KEY en Vercel)" };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(email.idempotencyKey && { "Idempotency-Key": email.idempotencyKey }) },
      body: JSON.stringify({ from: email.from || process.env.EMAIL_FROM_TEAM || TEAM_FROM, to: email.to ?? alertRecipients(), ...(email.cc?.length && { cc: email.cc }), subject: email.subject, html: email.html, text: email.text, ...(email.attachments && { attachments: email.attachments }), ...(email.replyTo && { reply_to: email.replyTo }) }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!response.ok || !body.id) return { ok: false, error: body.message ?? `Resend respondió ${response.status}` };
    return { ok: true, id: body.id };
  } catch (caught) {
    return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
  }
}

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]!);

/*
 * Patient emails. Templates are plain text (the same ones staff edit for
 * reminders and follow-ups); this turns them into a simple branded HTML email
 * plus the plain-text part, with the practice's details and an unsubscribe
 * link in the footer. Client-safe: no server imports.
 */

export type EmailPractice = {
  name: string;
  address1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
};

export type RenderedEmail = { html: string; text: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const URL_RE = /\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;

/** A line that ends in a link ("Please confirm here: https://…") gets a button; this picks its words. */
export function buttonLabel(lead: string, url: string) {
  const t = `${lead} ${url}`.toLowerCase();
  if (/\/c\/|confirm/.test(t)) return "Confirm my visit";
  if (/\/forms\/|\bforms?\b/.test(t)) return "Fill in my forms";
  if (/\/s\/|statement/.test(t)) return "View my statement";
  if (/\/book\b|book/.test(t)) return "Book a visit";
  if (/manage|change|reschedul/.test(t)) return "Manage my visit";
  return "Open";
}

function linkify(line: string) {
  let out = "";
  let last = 0;
  for (const m of line.matchAll(URL_RE)) {
    out += esc(line.slice(last, m.index));
    out += `<a href="${esc(m[0])}" style="color:#5b45c7">${esc(m[0])}</a>`;
    last = m.index! + m[0].length;
  }
  return out + esc(line.slice(last));
}

function button(label: string, url: string) {
  return (
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:14px 0"><tr>` +
    `<td style="border-radius:8px;background:#5b45c7"><a href="${esc(url)}" style="display:inline-block;padding:11px 20px;font-weight:600;font-size:15px;color:#ffffff;text-decoration:none;border-radius:8px">${esc(label)}</a></td>` +
    `</tr></table>`
  );
}

/** The body's paragraphs as HTML: blank lines split paragraphs, a line ending in a link becomes words + a button. */
export function bodyHtml(body: string) {
  const paras = body.replace(/\r\n?/g, "\n").trim().split(/\n{2,}/);
  return paras
    .map((p) => {
      const lines = p.split("\n");
      const parts: string[] = [];
      let run: string[] = [];
      const flush = () => {
        if (run.length) parts.push(`<p style="margin:0 0 14px">${run.map(linkify).join("<br>")}</p>`);
        run = [];
      };
      for (const line of lines) {
        const m = line.match(/^(.*?)\s*(https?:\/\/\S+?)[.,;:!?)]*$/);
        // only a link at the END of a short line, with nothing linky before it, becomes a button
        if (m && m[1].length <= 80 && !m[1].includes("http://") && !m[1].includes("https://")) {
          const lead = m[1].replace(/[:\-–—]\s*$/, "").trim();
          if (lead) run.push(lead.endsWith(".") || lead.endsWith("?") || lead.endsWith("!") ? lead : `${lead}:`);
          flush();
          parts.push(button(buttonLabel(lead, m[2]), m[2]));
        } else {
          run.push(line);
        }
      }
      flush();
      return parts.join("");
    })
    .join("");
}

export function practiceAddress(p: EmailPractice) {
  return [p.address1, [[p.city, p.state].filter(Boolean).join(", "), p.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

export function renderEmail(input: { practice: EmailPractice; subject: string; body: string; unsubscribeUrl?: string | null }): RenderedEmail {
  const { practice: p, subject, body } = input;
  const addr = practiceAddress(p);
  const contact = [addr, p.phone].filter(Boolean).join(" · ");
  const why = `You're getting this because you're a patient of ${p.name}.`;
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>` +
    `<body style="margin:0;padding:0;background:#f4f3f8">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f3f8"><tr><td align="center" style="padding:24px 12px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e2ee;border-radius:12px">` +
    `<tr><td style="padding:18px 24px;border-bottom:1px solid #eceaf3;font:600 16px/1.3 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#040214">${esc(p.name)}</td></tr>` +
    `<tr><td style="padding:22px 24px 10px;font:15px/1.55 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d1b29">${bodyHtml(body)}</td></tr>` +
    `</table>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px"><tr><td style="padding:14px 24px;font:12px/1.5 -apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#6b6880;text-align:center">` +
    `${esc(p.name)}${contact ? `<br>${esc(contact)}` : ""}<br>${esc(why)}` +
    (input.unsubscribeUrl ? `<br><a href="${esc(input.unsubscribeUrl)}" style="color:#6b6880">Unsubscribe</a>` : "") +
    `</td></tr></table>` +
    `</td></tr></table></body></html>`;
  const text = [body.replace(/\r\n?/g, "\n").trim(), "", "--", p.name, contact, why, input.unsubscribeUrl ? `Unsubscribe: ${input.unsubscribeUrl}` : ""].filter((l, i, a) => l !== "" || (i > 0 && a[i - 1] !== "")).join("\n").trim();
  return { html, text };
}

/** "Name <address>", quoting the name when it has characters that need it. */
export function formatFrom(name: string | null | undefined, address: string) {
  const n = (name ?? "").replace(/[\r\n"]/g, "").trim();
  if (!n) return address;
  return /^[\w .'-]+$/.test(n) ? `${n} <${address}>` : `"${n.replace(/\\/g, "")}" <${address}>`;
}

export const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;
export const normalEmail = (e: string) => e.trim().toLowerCase();

/** j***@gmail.com — for public pages that must not show the whole address. */
export function maskEmail(e: string) {
  const [user, domain] = e.split("@");
  if (!domain) return "your address";
  return `${user.slice(0, 1)}${"*".repeat(Math.max(2, Math.min(6, user.length - 1)))}@${domain}`;
}

export const SUPPRESSION_LABEL: Record<"unsubscribe" | "bounce" | "complaint" | "manual", string> = {
  unsubscribe: "unsubscribed",
  bounce: "bounced",
  complaint: "marked an email as spam",
  manual: "was blocked by staff",
};

/** Why a patient can't be texted (null = they can). `mobile` is their number in E.164, if valid. */
export function textBlocker(p: { textOk: boolean }, mobile: string | null, optedOut: boolean) {
  if (!mobile) return "no mobile number";
  if (optedOut) return "texted STOP";
  if (!p.textOk) return "hasn't agreed to texts";
  return null;
}

/** How a statement went out: print, email, text or email+text. */
export function statementMethodLabel(method: string) {
  return method === "email+text" ? "emailed and texted" : method === "email" ? "emailed" : method === "text" ? "texted" : "printed";
}

/** Why a patient can't be emailed (null = they can). */
export function emailBlocker(p: { email: string | null; emailOk: boolean }, suppressed: { reason: keyof typeof SUPPRESSION_LABEL } | null) {
  if (!p.email?.trim()) return "no email on file";
  if (suppressed) return `email ${SUPPRESSION_LABEL[suppressed.reason]}`;
  if (!p.emailOk) return "opted out of email";
  return null;
}

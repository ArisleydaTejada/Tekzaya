import { CARD_BRAND_LABELS, formatUsd, INVOICE_STATUS_LABELS, type InvoiceView } from "@tekzaya/shared";

/**
 * PDF de una factura de demostración (plan SaaS §7.5), escrito a mano: una sola
 * página con las fuentes estándar de PDF, sin dependencias. Solo en modo prueba
 * (empresa en su prueba gratis) lleva la leyenda "Documento de demostración sin
 * validez fiscal"; con un plan pagado se presenta como una factura normal.
 */

export const INVOICE_DISCLAIMER = "Documento de demostración sin validez fiscal";

// Las fuentes estándar usan WinAnsi: Latin-1 más algunos signos en 0x80–0x9F.
const WIN_ANSI_EXTRA: Record<string, number> = { "•": 0x95, "—": 0x97, "–": 0x96, "…": 0x85, "€": 0x80, "“": 0x93, "”": 0x94, "’": 0x92 };

function encode(text: string): Buffer {
  const bytes = [...text].map((char) => {
    const code = char.codePointAt(0)!;
    if (WIN_ANSI_EXTRA[char] !== undefined) return WIN_ANSI_EXTRA[char]!;
    return code <= 0xff ? code : 0x3f; // "?"
  });
  return Buffer.from(bytes);
}

/** Texto dentro de `( )`: barra invertida y paréntesis se escapan. */
function pdfString(text: string): string {
  return encode(text)
    .toString("latin1")
    .replace(/[\\()]/g, (char) => `\\${char}`);
}

type Font = "F1" | "F2" | "F3";

class Page {
  private ops: string[] = [];

  text(x: number, y: number, value: string, { font = "F1" as Font, size = 10, color = "0.13 0.12 0.17" } = {}): void {
    this.ops.push(`BT ${color} rg /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${pdfString(value)}) Tj ET`);
  }

  /** Courier mide 0,6 em por carácter: alinear a la derecha es aritmética. */
  textRight(right: number, y: number, value: string, size = 10, font: Font = "F3"): void {
    this.text(right - value.length * 0.6 * size, y, value, { font, size });
  }

  rect(x: number, y: number, w: number, h: number, color: string): void {
    this.ops.push(`${color} rg ${x} ${y} ${w} ${h} re f`);
  }

  line(x1: number, y: number, x2: number): void {
    this.ops.push(`0.85 0.84 0.88 RG 0.8 w ${x1} ${y} m ${x2} ${y} l S`);
  }

  content(): Buffer {
    return Buffer.from(this.ops.join("\n"), "latin1");
  }
}

function assemble(content: Buffer): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
  ];
  const chunks: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets: number[] = [];
  let length = chunks[0]!.length;
  const push = (buffer: Buffer) => {
    chunks.push(buffer);
    length += buffer.length;
  };

  objects.forEach((body, i) => {
    offsets.push(length);
    push(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`, "latin1"));
  });
  offsets.push(length);
  push(Buffer.from(`7 0 obj\n<< /Length ${content.length} >>\nstream\n`, "latin1"));
  push(content);
  push(Buffer.from("\nendstream\nendobj\n", "latin1"));

  const xrefAt = length;
  const xref = ["xref", "0 8", "0000000000 65535 f ", ...offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n `)];
  push(Buffer.from(`${xref.join("\n")}\ntrailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`, "latin1"));
  return Buffer.concat(chunks);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export interface InvoicePdfInput {
  invoice: InvoiceView;
  company: { name: string; slug: string };
  timeZone: string;
  /** Modo prueba: título, franja y notas de demostración. */
  demo?: boolean;
}

export function invoicePdf({ invoice, company, timeZone, demo = false }: InvoicePdfInput): Buffer {
  const date = new Intl.DateTimeFormat("es", { day: "numeric", month: "long", year: "numeric", timeZone });
  const page = new Page();
  const left = 56;
  const right = 539;
  let y = 790;

  page.text(left, y, "Tekzaya", { font: "F2", size: 22, color: "0.35 0.28 0.62" });
  page.text(demo ? 330 : 470, y + 4, demo ? "FACTURA DE DEMOSTRACIÓN" : "FACTURA", { font: "F2", size: 12 });
  y -= 34;

  if (demo) {
    // La leyenda va arriba y en una franja: no hay forma de confundir el documento.
    page.rect(left, y - 8, right - left, 26, "1 0.93 0.8");
    page.text(left + 12, y, INVOICE_DISCLAIMER, { font: "F2", size: 12, color: "0.55 0.3 0" });
    y -= 44;
  } else {
    y -= 10;
  }

  const facts: [string, string][] = [
    ["Número", invoice.number],
    ["Fecha", date.format(new Date(invoice.issuedAt))],
    ["Estado", INVOICE_STATUS_LABELS[invoice.status]],
    ...(invoice.periodStart && invoice.periodEnd
      ? ([["Período", `${date.format(new Date(invoice.periodStart))} al ${date.format(new Date(invoice.periodEnd))}`]] as [string, string][])
      : []),
    ...(invoice.card
      ? ([["Tarjeta", `${CARD_BRAND_LABELS[invoice.card.brand as "visa"] ?? invoice.card.brand} •••• ${invoice.card.last4}`]] as [string, string][])
      : []),
    ...(invoice.failureReason ? ([["Motivo del rechazo", invoice.failureReason]] as [string, string][]) : []),
  ];
  page.text(left, y, "Cliente", { font: "F2", size: 10 });
  page.text(left, y - 15, clip(company.name, 40), { size: 10 });
  page.text(left, y - 29, `${company.slug}.tekzaya.com`, { size: 9, color: "0.42 0.4 0.47" });
  facts.forEach(([label, value], i) => {
    page.text(300, y - i * 15, `${label}:`, { font: "F2", size: 9 });
    page.text(390, y - i * 15, clip(value, 32), { size: 9 });
  });
  y -= Math.max(3, facts.length) * 15 + 30;

  page.text(left, y, "Concepto", { font: "F2", size: 10 });
  page.textRight(right, y, "Importe (USD)", 10, "F2");
  y -= 8;
  page.line(left, y, right);
  y -= 18;
  for (const line of invoice.lines) {
    page.text(left, y, clip(line.description, 78), { size: 9 });
    page.textRight(right, y, line.amount < 0 ? `-${formatUsd(-line.amount)}` : formatUsd(line.amount), 9);
    y -= 18;
  }
  page.line(left, y + 6, right);
  y -= 14;
  page.text(330, y, "Total", { font: "F2", size: 12 });
  page.textRight(right, y, formatUsd(invoice.total), 12);
  y -= 50;

  if (demo) {
    page.text(left, y, "Modo demostración: no se realizan cobros reales.", { size: 9, color: "0.42 0.4 0.47" });
    page.text(left, y - 13, "Tekzaya es un proyecto académico; este documento no es una factura legal.", { size: 9, color: "0.42 0.4 0.47" });
    page.text(left, 40, INVOICE_DISCLAIMER, { size: 8, color: "0.55 0.3 0" });
  } else {
    page.text(left, y, "Gracias por confiar en Tekzaya.", { size: 9, color: "0.42 0.4 0.47" });
  }

  return assemble(page.content());
}

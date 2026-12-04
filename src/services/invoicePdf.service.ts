import PDFDocument from "pdfkit";
import { formatDateOnly } from "../utils/dates";
import { formatMoney } from "../utils/money";
import { getInvoice } from "./invoices.service";
import { BusinessSettings, getBusinessSettings } from "./settings.service";
import { loadLogoForPdf } from "./settingsLogo.service";

type InvoiceDetail = Awaited<ReturnType<typeof getInvoice>>;

const STATUS_LABEL: Record<string, string> = {
  draft: "DRAFT",
  sent: "SENT",
  paid: "PAID",
  overdue: "OVERDUE",
  cancelled: "CANCELLED",
};

/**
 * Our business name, address, email and phone, from the business
 * settings. Shared by the invoice and the report PDFs.
 */
export function drawBusinessHeader(
  doc: PDFKit.PDFDocument,
  settings: BusinessSettings,
  x: number,
  y: number,
  width: number,
  logo: Buffer | null = null
) {
  let top = y;
  if (logo) {
    try {
      doc.image(logo, x, top, { fit: [160, 56] });
      top += 64;
    } catch (err) {
      console.error("The company logo could not be drawn on the PDF:", err);
    }
  }
  doc.fillColor("#111827").font("Helvetica-Bold").fontSize(16).text(settings.companyName, x, top, { width });
  doc.font("Helvetica").fontSize(9).fillColor("#4b5563");
  for (const line of [settings.companyAddress, settings.companyEmail, settings.companyPhone]) {
    if (line) doc.text(line, { width });
  }
}

/** `<number>.pdf`, or `draft-<id>.pdf` before the invoice is issued. */
export function invoiceFileName(invoice: { id: number; number: string | null }) {
  return `${invoice.number ?? `draft-${invoice.id}`}.pdf`;
}

/**
 * The invoice as a one-or-more page A4 PDF. Drafts carry a DRAFT watermark.
 * Amounts are in the invoice's own currency; `logo` (PNG/JPEG) goes above
 * the company name.
 */
export function renderInvoicePdf(invoice: InvoiceDetail, settings: BusinessSettings, logo: Buffer | null = null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 50, info: { Title: invoice.number ?? `Draft #${invoice.id}` } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;

    const watermark = () => {
      if (invoice.status !== "draft") return;
      doc.save();
      doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
      doc.fontSize(110).fillColor("#e5e7eb").font("Helvetica-Bold");
      doc.text("DRAFT", 0, doc.page.height / 2 - 60, { width: doc.page.width, align: "center", lineBreak: false });
      doc.restore();
      doc.fillColor("#111827");
    };
    watermark();
    doc.on("pageAdded", watermark);

    const money = (value: Parameters<typeof formatMoney>[0]) => formatMoney(value, invoice.currency);

    // Header: our business (logo, name, contact lines) on the left, the invoice on the right.
    drawBusinessHeader(doc, settings, left, 50, width / 2, logo);

    doc.font("Helvetica-Bold").fontSize(20).fillColor("#111827").text("INVOICE", left + width / 2, 50, { width: width / 2, align: "right" });
    doc.font("Helvetica").fontSize(10);
    const meta = [
      invoice.number ?? `Draft #${invoice.id}`,
      `Status: ${STATUS_LABEL[invoice.status] ?? invoice.status}`,
      `Issue date: ${formatDateOnly(invoice.issueDate)}`,
      `Due date: ${formatDateOnly(invoice.dueDate)}`,
      ...(invoice.order ? [`Order: ${invoice.order.orderNumber}`] : []),
    ];
    for (const line of meta) doc.text(line, left + width / 2, undefined, { width: width / 2, align: "right" });

    // Bill to.
    let y = Math.max(doc.y, 150) + 20;
    doc.font("Helvetica-Bold").fontSize(10).text("Bill to", left, y);
    doc.font("Helvetica").fontSize(10).text(invoice.company.name);
    doc.fontSize(9).fillColor("#4b5563");
    for (const line of [invoice.company.address, invoice.company.email, invoice.company.phone]) {
      if (line) doc.text(line);
    }
    if (invoice.contact) doc.text(`Attn: ${invoice.contact.fullName}${invoice.contact.email ? ` <${invoice.contact.email}>` : ""}`);
    doc.fillColor("#111827");

    // Lines.
    const cols = { description: left, quantity: left + width * 0.55, unitPrice: left + width * 0.68, total: left + width * 0.84 };
    const colWidth = { description: width * 0.53, quantity: width * 0.12, unitPrice: width * 0.15, total: width * 0.16 };
    const row = (cells: [string, string, string, string], bold = false) => {
      const top = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      doc.text(cells[0], cols.description, top, { width: colWidth.description });
      const bottom = doc.y;
      doc.text(cells[1], cols.quantity, top, { width: colWidth.quantity, align: "right" });
      doc.text(cells[2], cols.unitPrice, top, { width: colWidth.unitPrice, align: "right" });
      doc.text(cells[3], cols.total, top, { width: colWidth.total, align: "right" });
      doc.y = Math.max(bottom, doc.y) + 4;
      doc.x = left;
    };

    y = doc.y + 20;
    doc.y = y;
    row(["Description", "Qty", "Unit price", "Amount"], true);
    doc.moveTo(left, doc.y - 2).lineTo(right, doc.y - 2).strokeColor("#d1d5db").stroke();
    for (const line of invoice.lines) {
      if (doc.y > doc.page.height - 150) doc.addPage();
      row([line.description, String(line.quantity), money(line.unitPrice), money(line.lineTotal)]);
    }
    if (!invoice.lines.length) row(["No lines yet", "", "", ""]);
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#d1d5db").stroke();

    // Totals.
    if (doc.y > doc.page.height - 160) doc.addPage();
    doc.y += 8;
    const totals: [string, string, boolean][] = [
      ["Subtotal", money(invoice.subtotal), false],
      [`Tax (${invoice.taxRate}%)`, money(invoice.tax), false],
      ["Total", money(invoice.total), true],
      ["Paid", money(invoice.amountPaid), false],
      [`Amount due (${invoice.currency})`, money(invoice.amountDue), true],
    ];
    for (const [label, value, bold] of totals) {
      const top = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(10);
      doc.text(label, cols.unitPrice - width * 0.2, top, { width: width * 0.33, align: "right" });
      doc.text(value, cols.total, top, { width: colWidth.total, align: "right" });
      doc.y += 2;
    }

    if (invoice.notes) {
      doc.moveDown(2).font("Helvetica-Bold").fontSize(10).text("Notes", left, undefined, { width });
      doc.font("Helvetica").fontSize(9).text(invoice.notes, { width });
    }

    doc.end();
  });
}

/** Loads the invoice and the business header, and renders the PDF. */
export async function buildInvoicePdf(id: number) {
  const [invoice, settings] = await Promise.all([getInvoice(id), getBusinessSettings()]);
  const logo = await loadLogoForPdf(settings.logoUrl);
  return { invoice, fileName: invoiceFileName(invoice), pdf: await renderInvoicePdf(invoice, settings, logo) };
}

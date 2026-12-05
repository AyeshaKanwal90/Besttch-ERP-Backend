import PDFDocument from "pdfkit";
import { drawBusinessHeader } from "../invoicePdf.service";
import { BusinessSettings } from "../settings.service";
import { ExportColumn, ExportDocument, ExportTable, formatCell, formatLocalDateTime } from "./exportDocument";

/**
 * Renders an export as a PDF: the business header and logo (as on
 * invoices), the title, range and filters, a totals block, then each
 * table with its header row repeated on every page, and "Page x of y" in
 * the footer.
 */

const MARGIN = 40;
const ROW_HEIGHT = 15;
const FONT_SIZE = 8;
const TEXT = "#111827";
const MUTED = "#4b5563";
const RULE = "#d1d5db";

const NUMERIC = new Set(["number", "money", "percent"]);

/** Cuts text to fit the width, ending with an ellipsis. */
function fit(doc: PDFKit.PDFDocument, text: string, width: number) {
  if (doc.widthOfString(text) <= width) return text;
  let end = text.length;
  while (end > 0 && doc.widthOfString(`${text.slice(0, end)}...`) > width) end -= 1;
  return `${text.slice(0, end)}...`;
}

function columnWidths(columns: ExportColumn[], total: number) {
  const weights = columns.map((column) => column.width ?? (NUMERIC.has(column.type ?? "text") ? 12 : 18));
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map((weight) => (weight / sum) * total);
}

function drawTable(doc: PDFKit.PDFDocument, table: ExportTable, currency: string) {
  const left = MARGIN;
  const width = doc.page.width - MARGIN * 2;
  const widths = columnWidths(table.columns, width);
  const bottom = () => doc.page.height - MARGIN - 20;

  const drawRow = (cells: string[], options: { header?: boolean; shade?: boolean } = {}) => {
    const top = doc.y;
    if (options.header) doc.rect(left, top - 3, width, ROW_HEIGHT).fill("#e5e7eb");
    else if (options.shade) doc.rect(left, top - 3, width, ROW_HEIGHT).fill("#f9fafb");
    doc.fillColor(TEXT).font(options.header ? "Helvetica-Bold" : "Helvetica").fontSize(FONT_SIZE);
    let x = left;
    table.columns.forEach((column, index) => {
      const cellWidth = widths[index] - 6;
      const align = NUMERIC.has(column.type ?? "text") ? "right" : "left";
      doc.text(fit(doc, cells[index], cellWidth), x + 3, top, { width: cellWidth, align, lineBreak: false });
      x += widths[index];
    });
    doc.x = left;
    doc.y = top + ROW_HEIGHT;
  };

  const header = table.columns.map((column) => column.header);
  if (doc.y + ROW_HEIGHT * 3 > bottom()) doc.addPage();
  doc.font("Helvetica-Bold").fontSize(11).fillColor(TEXT).text(table.name, left, doc.y, { width });
  doc.moveDown(0.4);
  drawRow(header, { header: true });

  if (!table.rows.length) {
    doc.font("Helvetica-Oblique").fontSize(FONT_SIZE).fillColor(MUTED).text("No rows", left + 3, doc.y, { width });
    doc.y += 4;
  }
  table.rows.forEach((row, index) => {
    if (doc.y + ROW_HEIGHT > bottom()) {
      doc.addPage();
      doc.y = MARGIN;
      drawRow(header, { header: true });
    }
    drawRow(
      table.columns.map((column) => formatCell(row[column.key], column.type, currency)),
      { shade: index % 2 === 1 }
    );
  });
  doc.moveTo(left, doc.y - 3).lineTo(left + width, doc.y - 3).strokeColor(RULE).stroke();
  doc.y += 14;
}

function drawIntro(doc: PDFKit.PDFDocument, report: ExportDocument, settings: BusinessSettings, logo: Buffer | null) {
  const left = MARGIN;
  const width = doc.page.width - MARGIN * 2;

  drawBusinessHeader(doc, settings, left, MARGIN, width / 2, logo);
  const headerBottom = doc.y;
  doc.font("Helvetica-Bold").fontSize(16).fillColor(TEXT).text(report.title, left + width / 2, MARGIN, { width: width / 2, align: "right" });
  doc.font("Helvetica").fontSize(9).fillColor(MUTED);
  doc.text(`Generated ${formatLocalDateTime(report.generatedAt)} by ${report.generatedBy}`, left + width / 2, undefined, {
    width: width / 2,
    align: "right",
  });

  doc.y = Math.max(doc.y, headerBottom) + 14;
  doc.x = left;
  doc.fontSize(9).fillColor(TEXT);
  if (report.range) doc.font("Helvetica-Bold").text("Range: ", { continued: true }).font("Helvetica").text(report.range);
  const filters = report.filters.length ? report.filters.map((f) => `${f.label}: ${f.value}`).join("; ") : "None";
  doc.font("Helvetica-Bold").text("Filters: ", { continued: true }).font("Helvetica").text(filters, { width });
  doc.moveDown(0.8);

  if (report.totals?.length) {
    // Totals as a grid of label / value boxes, four per row.
    const perRow = 4;
    const boxWidth = width / perRow;
    report.totals.forEach((total, index) => {
      const column = index % perRow;
      if (column === 0 && index > 0) doc.y += 34;
      const x = left + column * boxWidth;
      const top = doc.y;
      doc.rect(x + 2, top, boxWidth - 4, 30).strokeColor(RULE).stroke();
      doc.font("Helvetica").fontSize(7).fillColor(MUTED).text(total.label, x + 7, top + 4, { width: boxWidth - 14, lineBreak: false });
      doc.font("Helvetica-Bold").fontSize(11).fillColor(TEXT);
      doc.text(fit(doc, formatCell(total.value, total.type, report.currency), boxWidth - 14), x + 7, top + 14, { width: boxWidth - 14, lineBreak: false });
      doc.y = top;
    });
    doc.y += 46;
    doc.x = left;
  }
}

function drawPageNumbers(doc: PDFKit.PDFDocument) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // Writing inside the bottom margin would otherwise start a new page.
    const bottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("Helvetica").fontSize(8).fillColor(MUTED);
    doc.text(`Page ${i + 1} of ${range.count}`, MARGIN, doc.page.height - MARGIN + 10, {
      width: doc.page.width - MARGIN * 2,
      align: "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = bottomMargin;
  }
}

/** `logo` is the company logo (PNG/JPEG, from loadLogoForPdf), drawn above the business header. */
export function renderPdf(report: ExportDocument, settings: BusinessSettings, logo: Buffer | null = null): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: report.landscape ? "landscape" : "portrait",
      margin: MARGIN,
      bufferPages: true,
      info: { Title: report.title, Author: settings.companyName },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    try {
      drawIntro(doc, report, settings, logo);
      for (const table of report.tables) {
        drawTable(doc, { ...table, columns: table.columns.filter((column) => !column.xlsxOnly) }, report.currency);
      }
      drawPageNumbers(doc);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

import ExcelJS from "exceljs";
import { AuthError } from "../auth/errors.js";

export const reportExportFormats = ["csv", "pdf", "xlsx"];
export const reportExportMime = {
  csv: "text/csv; charset=utf-8",
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

// Excel supports 15 significant digits. Preserve more precise decimals as
// text so exporting does not silently change an amount or quantity.
export function workbookNumber(value) {
  const text = String(value ?? "");
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return value ?? null;
  const digits = text.replace(/[-.]/g, "").replace(/^0+|0+$/g, "");
  const number = Number(text);
  return digits.length <= 15 && Math.abs(number) < 1e15 && (number !== 0 || !digits) ? number : text;
}

export async function writeReportWorkbook(summary, tables) {
  const workbook = new ExcelJS.Workbook();
  const overview = workbook.addWorksheet("Summary");
  const details = workbook.addWorksheet("Details");
  overview.columns = [{ width: 30 }, { width: 64 }, { width: 18 }, { width: 18 }];
  const values = row => row.map(value => typeof value === "number" && Number.isFinite(value) ? value : value == null ? null : String(value));
  for (const row of summary) overview.addRow(values(row));
  overview.getRow(1).font = { bold: true, size: 14 };

  for (const { title, headings, rows } of tables) {
    if (details.rowCount) details.addRow([]);
    if (title) details.addRow([title]).font = { bold: true, size: 12 };
    const header = details.addRow(headings);
    header.font = { bold: true };
    headings.forEach((heading, index) => {
      const column = details.getColumn(index + 1);
      column.width = Math.max(column.width || 0, Math.min(38, Math.max(16, heading.length + 3)));
    });
    for (const row of rows) details.addRow(values(row));
  }
  if (!tables.length) details.addRow(["No detail rows"]);
  try {
    return Buffer.from(await workbook.xlsx.writeBuffer());
  } catch {
    throw new AuthError(503, "REPORT_XLSX_UNAVAILABLE", "Excel export is unavailable. Try again later.");
  }
}

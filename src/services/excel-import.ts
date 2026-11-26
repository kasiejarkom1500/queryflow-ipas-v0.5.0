import ExcelJS from "exceljs";

/** Placeholder inside the pasted SQL that gets replaced with the Excel value list, e.g. `WHERE kode IN ({{LIST}})`. */
export const LIST_PLACEHOLDER = "{{LIST}}";

export interface ExcelListData {
  sheetName: string;
  headers: string[];
  rows: unknown[][];
}

export type ListValueKind = "string" | "number";

/** Reads the first worksheet of an .xlsx file. The first row is treated as the header row. */
export async function parseExcelList(file: Blob): Promise<ExcelListData> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error("File Excel tidak memiliki sheet.");

  const columnCount = worksheet.columnCount;
  if (columnCount < 1) throw new Error("Sheet pertama Excel kosong.");
  const headers: string[] = [];
  for (let col = 1; col <= columnCount; col++) {
    headers.push(cellText(worksheet.getRow(1).getCell(col).value));
  }

  const rows: unknown[][] = [];
  for (let row = 2; row <= worksheet.rowCount; row++) {
    const values: unknown[] = [];
    let hasValue = false;
    for (let col = 1; col <= columnCount; col++) {
      const value = worksheet.getRow(row).getCell(col).value;
      values.push(value);
      if (!isEmptyCell(value)) hasValue = true;
    }
    if (hasValue) rows.push(values);
  }
  if (rows.length === 0) throw new Error("Tidak ada data di bawah baris header.");
  return { sheetName: worksheet.name, headers, rows };
}

function isEmptyCell(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

function cellText(value: unknown): string {
  if (isEmptyCell(value)) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object" && value !== null) {
    const candidate = value as {
      richText?: { text: string }[];
      result?: unknown;
      text?: unknown;
    };
    if (Array.isArray(candidate.richText)) return candidate.richText.map((part) => part.text).join("").trim();
    if (candidate.result !== undefined) return cellText(candidate.result);
    if (candidate.text !== undefined) return cellText(candidate.text);
  }
  return String(value).trim();
}

/**
 * Collects non-empty values of one column as strings, in sheet order.
 * Duplicates and surrounding whitespace are removed by default.
 */
export function extractColumnValues(data: ExcelListData, columnIndex: number, dedupe = true): string[] {
  if (columnIndex < 0 || columnIndex >= data.headers.length) {
    throw new Error("Kolom yang dipilih tidak valid.");
  }
  const seen = new Set<string>();
  const values: string[] = [];
  for (const row of data.rows) {
    const text = cellText(row[columnIndex]);
    if (!text) continue;
    if (dedupe && seen.has(text)) continue;
    seen.add(text);
    values.push(text);
  }
  return values;
}

/** Formats a single value for SQL: quoted with single-quote escaping, or raw for numbers. */
function formatSingleValue(value: string, kind: ListValueKind): string {
  if (kind === "number") {
    if (!/^-?\d+(\.\d+)?$/.test(value)) {
      throw new Error(`Nilai "${value}" bukan angka. Ubah tipe nilai ke Teks atau perbaiki data Excel.`);
    }
    return value;
  }
  return `'${value.replace(/'/g, "''")}'`;
}

/** Formats values as a SQL IN-list fragment. Strings are quoted with single-quote escaping. */
export function formatInList(values: string[], kind: ListValueKind): string {
  if (values.length === 0) throw new Error("Daftar nilai kosong.");
  return values.map((value) => formatSingleValue(value, kind)).join(",");
}

/** Splits the value list into batches so no single query carries an oversized IN clause. */
export function chunkValues<T>(values: T[], size: number): T[][] {
  const batchSize = Math.floor(size);
  if (!Number.isFinite(batchSize) || batchSize < 1) throw new Error("Ukuran batch harus minimal 1.");
  const batches: T[][] = [];
  for (let index = 0; index < values.length; index += batchSize) {
    batches.push(values.slice(index, index + batchSize));
  }
  return batches;
}

/** Replaces every {{LIST}} placeholder in the SQL with the formatted value list. */
export function applyListToSql(sql: string, inList: string): string {
  if (!sql.includes(LIST_PLACEHOLDER)) {
    throw new Error(`Query SQL harus mengandung placeholder ${LIST_PLACEHOLDER}, misalnya: WHERE kode IN (${LIST_PLACEHOLDER})`);
  }
  return sql.split(LIST_PLACEHOLDER).join(inList);
}

/** A selected Excel column with its SQL placeholder and value type. */
export interface ExcelColumnSelection {
  index: number;
  header: string;
  placeholder: string;
  kind: ListValueKind;
}

/** Derives a SQL placeholder name from a column header, e.g. "kode wilayah" -> "KODE_WILAYAH". */
export function sanitizePlaceholderName(header: string, fallback: string, used: Set<string>): string {
  let base = header.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!base) base = fallback;
  let name = base;
  let suffix = 2;
  while (used.has(name)) name = `${base}_${suffix++}`;
  used.add(name);
  return name;
}

/** Builds placeholder names for all headers, in sheet order. */
export function derivePlaceholders(headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((header, index) => sanitizePlaceholderName(header, `KOLOM_${index + 1}`, used));
}

/**
 * Builds unique value rows for the selected columns, in sheet order.
 * Rows where every selected cell is empty are dropped; identical rows are deduplicated.
 * A row with some empty cells is kept: per-column lists skip empties, tuple lists skip the row.
 */
export function buildValueRows(data: ExcelListData, columnIndexes: number[]): string[][] {
  for (const index of columnIndexes) {
    if (index < 0 || index >= data.headers.length) throw new Error("Kolom yang dipilih tidak valid.");
  }
  const seen = new Set<string>();
  const rows: string[][] = [];
  for (const row of data.rows) {
    const tuple = columnIndexes.map((index) => cellText(row[index]));
    if (tuple.every((value) => value === "")) continue;
    const key = JSON.stringify(tuple);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(tuple);
  }
  return rows;
}

/** Unique non-empty values of one column position within a batch of value rows, in order. */
export function columnValuesForBatch(batchRows: string[][], columnPosition: number): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const row of batchRows) {
    const value = row[columnPosition] ?? "";
    if (!value || seen.has(value)) continue;
    seen.add(value);
    values.push(value);
  }
  return values;
}

/**
 * Formats complete rows as a SQL tuple list, e.g. ('a',2024),('b',2025).
 * Rows with any empty cell are skipped; throws when no complete row remains.
 */
export function formatTupleList(batchRows: string[][], kinds: ListValueKind[]): string {
  const tuples: string[] = [];
  for (const row of batchRows) {
    if (row.some((value) => value === "")) continue;
    tuples.push(`(${row.map((value, position) => formatSingleValue(value, kinds[position] ?? "string")).join(",")})`);
  }
  if (tuples.length === 0) {
    throw new Error("Tidak ada baris lengkap untuk {{TUPLES}}: setiap baris harus terisi di semua kolom terpilih.");
  }
  return tuples.join(",");
}

export interface ColumnSubstitution {
  placeholder: string;
  listSql: string;
}

const PLACEHOLDER_PATTERN = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

/**
 * Replaces column placeholders in the SQL. {{LIST}} is an alias for the first
 * selected column (backward compatible); {{TUPLES}} expands to a tuple list and
 * needs at least 2 selected columns. Unknown placeholders throw so typos surface
 * before anything is sent to SQL Lab.
 */
export function applyMultiListToSql(sql: string, substitutions: ColumnSubstitution[], tuplesSql?: string): string {
  const found = new Set<string>();
  for (const match of sql.matchAll(PLACEHOLDER_PATTERN)) {
    if (match[1]) found.add(match[1].toUpperCase());
  }
  if (found.size === 0) {
    const available = substitutions.map((entry) => `{{${entry.placeholder}}}`).join(", ") || "{{LIST}}";
    throw new Error(`Query SQL harus mengandung placeholder kolom, misalnya: ${available}`);
  }
  const byName = new Map(substitutions.map((entry) => [entry.placeholder.toUpperCase(), entry.listSql]));
  for (const name of found) {
    if (name === "LIST") {
      if (substitutions.length === 0) throw new Error("Placeholder {{LIST}} butuh minimal 1 kolom terpilih.");
      continue;
    }
    if (name === "TUPLES") {
      if (tuplesSql === undefined) throw new Error("Placeholder {{TUPLES}} butuh minimal 2 kolom terpilih.");
      continue;
    }
    if (!byName.has(name)) {
      const available = substitutions.map((entry) => `{{${entry.placeholder}}}`).join(", ");
      throw new Error(`Placeholder {{${name}}} tidak cocok dengan kolom terpilih (tersedia: ${available}).`);
    }
  }
  return sql.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    const upper = name.toUpperCase();
    if (upper === "LIST") return substitutions[0]?.listSql ?? "";
    if (upper === "TUPLES") return tuplesSql ?? "";
    return byName.get(upper) ?? _match;
  });
}

/**
 * Waits for the given milliseconds, resolving early if the AbortSignal fires.
 * Used for the pause between Excel batches so the run rhythm stays human-like.
 */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  const delay = Math.max(0, ms);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

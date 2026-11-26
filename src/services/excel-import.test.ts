import { expect, it } from "vitest";
import ExcelJS from "exceljs";
import {
  applyListToSql,
  applyMultiListToSql,
  buildValueRows,
  chunkValues,
  columnValuesForBatch,
  derivePlaceholders,
  extractColumnValues,
  formatInList,
  formatTupleList,
  LIST_PLACEHOLDER,
  parseExcelList,
  sanitizePlaceholderName,
  sleepAbortable,
} from "./excel-import";

async function buildListFile(rows: unknown[][]): Promise<File> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Daftar");
  for (const row of rows) sheet.addRow(row);
  const buffer = await workbook.xlsx.writeBuffer();
  return new File([buffer], "daftar.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
}

it("parses headers and data rows from the first sheet", async () => {
  const file = await buildListFile([
    ["kode", "nama"],
    ["3507", "Bondowoso"],
    ["3510", "Banyuwangi"],
    [],
  ]);
  const data = await parseExcelList(file);
  expect(data.sheetName).toBe("Daftar");
  expect(data.headers).toEqual(["kode", "nama"]);
  expect(data.rows).toHaveLength(2);
});

it("extracts unique trimmed column values and skips empty cells", async () => {
  const file = await buildListFile([
    ["kode"],
    ["3507"],
    [" 3510 "],
    ["3507"],
    [""],
    [null],
  ]);
  const data = await parseExcelList(file);
  expect(extractColumnValues(data, 0)).toEqual(["3507", "3510"]);
});

it("rejects an out-of-range column index", async () => {
  const file = await buildListFile([["kode"], ["1"]]);
  const data = await parseExcelList(file);
  expect(() => extractColumnValues(data, 5)).toThrow("Kolom yang dipilih tidak valid.");
});

it("quotes strings with escaped single quotes and validates numbers", () => {
  expect(formatInList(["a", "O'Brien"], "string")).toBe("'a','O''Brien'");
  expect(formatInList(["1", "-2", "3.5"], "number")).toBe("1,-2,3.5");
  expect(() => formatInList(["12a"], "number")).toThrow("bukan angka");
  expect(() => formatInList([], "string")).toThrow("Daftar nilai kosong");
});

it("chunks values into batches", () => {
  expect(chunkValues([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(() => chunkValues([1], 0)).toThrow("Ukuran batch");
});

it("replaces every placeholder and rejects SQL without one", () => {
  const sql = `SELECT * FROM t WHERE a IN (${LIST_PLACEHOLDER}) OR b IN (${LIST_PLACEHOLDER})`;
  expect(applyListToSql(sql, "'1','2'")).toBe("SELECT * FROM t WHERE a IN ('1','2') OR b IN ('1','2')");
  expect(() => applyListToSql("SELECT 1", "'1'")).toThrow(LIST_PLACEHOLDER);
});

it("sleepAbortable waits and resolves early on abort", async () => {  const start = Date.now();
  await sleepAbortable(30);
  expect(Date.now() - start).toBeGreaterThanOrEqual(25);

  const controller = new AbortController();
  const pending = sleepAbortable(10_000, controller.signal);
  controller.abort();
  await pending; // resolves early instead of waiting 10s

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await sleepAbortable(10_000, alreadyAborted.signal);

  await sleepAbortable(-5); // negative delay resolves immediately
});

it("derives unique placeholder names from headers", () => {
  expect(derivePlaceholders(["kode", "kode wilayah", "kode-wilayah", "", "Tahun!"])).toEqual([
    "KODE",
    "KODE_WILAYAH",
    "KODE_WILAYAH_2",
    "KOLOM_4",
    "TAHUN",
  ]);
  const used = new Set<string>(["KODE"]);
  expect(sanitizePlaceholderName("kode", "KOLOM_1", used)).toBe("KODE_2");
});

it("builds deduplicated value rows and drops all-empty rows", async () => {
  const file = await buildListFile([
    ["kode", "tahun"],
    ["3507", "2024"],
    ["3507", "2024"],
    ["3510", "2024"],
    ["", ""],
    ["3510", ""],
  ]);
  const data = await parseExcelList(file);
  expect(buildValueRows(data, [0, 1])).toEqual([
    ["3507", "2024"],
    ["3510", "2024"],
    ["3510", ""],
  ]);
  expect(() => buildValueRows(data, [9])).toThrow("Kolom yang dipilih tidak valid.");
});

it("extracts per-batch column values and formats tuple lists", () => {
  const batch = [["3507", "2024"], ["3510", "2024"], ["3507", ""]];
  expect(columnValuesForBatch(batch, 0)).toEqual(["3507", "3510"]);
  expect(columnValuesForBatch(batch, 1)).toEqual(["2024"]);
  expect(formatTupleList(batch, ["string", "number"])).toBe("('3507',2024),('3510',2024)");
  expect(() => formatTupleList([["a", ""]], ["string", "string"])).toThrow("{{TUPLES}}");
  expect(() => formatTupleList([["a", "x"]], ["string", "number"])).toThrow("bukan angka");
});

it("substitutes multiple placeholders, LIST alias and TUPLES", () => {
  const subs = [
    { placeholder: "KODE", listSql: "'3507','3510'" },
    { placeholder: "TAHUN", listSql: "2024" },
  ];
  const sql = "SELECT * FROM t WHERE kode IN ({{KODE}}) AND tahun IN ({{TAHUN}})";
  expect(applyMultiListToSql(sql, subs)).toBe("SELECT * FROM t WHERE kode IN ('3507','3510') AND tahun IN (2024)");
  expect(applyMultiListToSql("SELECT * FROM t WHERE kode IN ({{LIST}})", subs)).toBe("SELECT * FROM t WHERE kode IN ('3507','3510')");
  expect(applyMultiListToSql("SELECT * FROM t WHERE (kode, tahun) IN ({{TUPLES}})", subs, "('3507',2024)")).toBe(
    "SELECT * FROM t WHERE (kode, tahun) IN (('3507',2024))",
  );
  expect(() => applyMultiListToSql("SELECT 1", subs)).toThrow("placeholder kolom");
  expect(() => applyMultiListToSql("SELECT * FROM t WHERE x IN ({{SALAH}})", subs)).toThrow("{{SALAH}}");
  expect(() => applyMultiListToSql("SELECT * FROM t WHERE (a, b) IN ({{TUPLES}})", subs)).toThrow("{{TUPLES}}");
});

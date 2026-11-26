import { describe, expect, it } from "vitest";
import {
  IPAS_PAGE_SIZE,
  buildPagedSql,
  ensureOrderBy,
  extractJobId,
  hasTopLevelOrderBy,
  isIpasCompleted,
  isIpasWorkspaceUrl,
  parseResultRowCount,
} from "./ipas-paging";

describe("buildPagedSql (IPAS 5.000-row paging)", () => {
  it("adds ORDER BY 1 and LIMIT/OFFSET when the query has none", () => {
    expect(buildPagedSql("SELECT * FROM Import_Data_1", 0)).toBe(
      "SELECT * FROM Import_Data_1 ORDER BY 1 ASC LIMIT 5000 OFFSET 0;",
    );
    expect(buildPagedSql("SELECT * FROM t;", 5000)).toBe(
      "SELECT * FROM t ORDER BY 1 ASC LIMIT 5000 OFFSET 5000;",
    );
  });

  it("keeps an existing top-level ORDER BY and does not add another", () => {
    expect(buildPagedSql("SELECT * FROM t ORDER BY kode DESC", 10000)).toBe(
      "SELECT * FROM t ORDER BY kode DESC LIMIT 5000 OFFSET 10000;",
    );
  });

  it("does not mistake an ORDER BY inside a subquery for a top-level one", () => {
    expect(hasTopLevelOrderBy("SELECT * FROM (SELECT * FROM t ORDER BY x) s")).toBe(false);
    expect(buildPagedSql("SELECT * FROM (SELECT * FROM t ORDER BY x) s", 0)).toContain("ORDER BY 1 ASC");
    expect(hasTopLevelOrderBy("SELECT * FROM t ORDER BY x")).toBe(true);
    expect(ensureOrderBy("SELECT * FROM t ORDER BY x")).toBe("SELECT * FROM t ORDER BY x");
  });

  it("rejects offsets and limits IPAS cannot run", () => {
    expect(() => buildPagedSql("SELECT 1", -1)).toThrow("Offset halaman IPAS");
    expect(() => buildPagedSql("SELECT 1", 0, 5001)).toThrow("maksimal 5000");
    expect(() => buildPagedSql("SELECT 1", 0, 0)).toThrow("Limit halaman IPAS");
    expect(() => buildPagedSql("  ;  ", 0)).toThrow("Query SQL kosong.");
    expect(buildPagedSql("SELECT 1", 0, 1000)).toBe("SELECT 1 ORDER BY 1 ASC LIMIT 1000 OFFSET 0;");
  });

  it("exposes the 5.000-row page size", () => {
    expect(IPAS_PAGE_SIZE).toBe(5000);
  });
});

describe("parseResultRowCount", () => {
  it("reads Indonesian thousand separators from the pagination footer", () => {
    expect(parseResultRowCount("Menampilkan 1 - 50 dari 1.000 baris")).toBe(1000);
    expect(parseResultRowCount("Menampilkan 1 - 50 dari 12.345 baris")).toBe(12345);
    expect(parseResultRowCount("Menampilkan 1 - 50 dari 5.000 baris")).toBe(5000);
  });

  it("reads the English 'rows' form from the status footer", () => {
    expect(parseResultRowCount("✓ COMPLETED 3.8s 1.000 rows Job ID: ea45da38-bfe1-4e45-8593-b31c92793150 Data berhasil dimuat.")).toBe(1000);
    expect(parseResultRowCount("COMPLETED 12.1s 5,000 rows")).toBe(5000);
  });

  it("reads the BARIS badge", () => {
    expect(parseResultRowCount("1000 BARIS")).toBe(1000);
  });

  it("returns null when no count is present", () => {
    expect(parseResultRowCount("EXECUTING... Memuat data hasil eksekusi...")).toBeNull();
    expect(parseResultRowCount("")).toBeNull();
  });
});

describe("isIpasCompleted", () => {
  it("needs BOTH COMPLETED and 'Data berhasil dimuat.'", () => {
    expect(isIpasCompleted("✓ COMPLETED 3.8s 1.000 rows Data berhasil dimuat.")).toBe(true);
    expect(isIpasCompleted("✓ COMPLETED 3.8s 1.000 rows")).toBe(false);
    expect(isIpasCompleted("Data berhasil dimuat.")).toBe(false);
    expect(isIpasCompleted("EXECUTING... Memuat data hasil eksekusi...")).toBe(false);
  });
});

describe("extractJobId", () => {
  it("extracts the UUID job id", () => {
    expect(extractJobId("Job ID: ea45da38-bfe1-4e45-8593-b31c92793150")).toBe("ea45da38-bfe1-4e45-8593-b31c92793150");
    expect(extractJobId("tidak ada job di sini")).toBeUndefined();
  });
});

describe("isIpasWorkspaceUrl", () => {
  it("matches only the IPAS workspace page", () => {
    expect(isIpasWorkspaceUrl("https://ipas.bps.go.id/workspace?project=00e56860-7f74-43a1-ac0b-1bf558453f60&flow=c3bc3280-6175-4b15-bbcb-b100f1390ea1")).toBe(true);
    expect(isIpasWorkspaceUrl("https://ipas.bps.go.id/workspace")).toBe(true);
    expect(isIpasWorkspaceUrl("https://ipas.bps.go.id/")).toBe(false);
    expect(isIpasWorkspaceUrl("https://fasih-dashboard.bps.go.id/superset/sqllab/")).toBe(false);
    expect(isIpasWorkspaceUrl(undefined)).toBe(false);
  });
});

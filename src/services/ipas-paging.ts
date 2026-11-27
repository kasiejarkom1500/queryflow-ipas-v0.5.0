/** Pure helpers for the IPAS adapter (v0.5.0). No DOM, no chrome APIs: unit-testable in node. */

export const IPAS_ORIGIN = "https://ipas.bps.go.id";
export const IPAS_PAGE_SIZE = 5000;

/** IPAS caps one run at 5.000 rows (Limit selector max), so paging goes in 5.000-row pages. */
export function isIpasWorkspaceUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const target = new URL(url);
    return target.origin === IPAS_ORIGIN && target.pathname === "/workspace";
  } catch {
    return false;
  }
}

/** True only when ORDER BY appears at the top level (depth 0, outside subqueries/CTEs). */
export function hasTopLevelOrderBy(sql: string): boolean {
  let depth = 0;
  const upper = sql.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const char = upper[i];
    if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0 && upper.substring(i, i + 8) === "ORDER BY") {
      return true;
    }
  }
  return false;
}

/** Adds `ORDER BY 1 ASC` when the query has no top-level ORDER BY, so LIMIT/OFFSET paging is stable. */
export function ensureOrderBy(sql: string): string {
  if (hasTopLevelOrderBy(sql)) return sql;
  const modified = sql.trim().replace(/;$/, "");
  return `${modified} ORDER BY 1 ASC`;
}

/**
 * Builds one page of a query for IPAS: ORDER BY (if missing) + LIMIT/OFFSET.
 * The IPAS Limit control is set to the same limit separately by the runner.
 */
export function buildPagedSql(sql: string, offset: number, limit: number = IPAS_PAGE_SIZE): string {
  if (!Number.isInteger(offset) || offset < 0) throw new Error("Offset halaman IPAS harus bilangan bulat >= 0.");
  if (!Number.isInteger(limit) || limit < 1) throw new Error("Limit halaman IPAS harus bilangan bulat >= 1.");
  if (limit > IPAS_PAGE_SIZE) throw new Error(`Limit IPAS maksimal ${IPAS_PAGE_SIZE} baris per run.`);
  if (!sql.trim().replace(/;$/, "").trim()) throw new Error("Query SQL kosong.");
  const clean = ensureOrderBy(sql).trim().replace(/;$/, "");
  return `${clean} LIMIT ${limit} OFFSET ${offset};`;
}

/** Parses an Indonesian/English thousand-separated integer, e.g. "1.000" -> 1000, "1,000" -> 1000. */
function parseSeparatedInt(text: string): number | null {
  const digits = text.replace(/[.,\s]/g, "");
  if (!/^\d+$/.test(digits)) return null;
  const value = Number(digits);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Reads the row count of a completed IPAS run from visible status text, e.g.
 * "Menampilkan 1 - 50 dari 1.000 baris" or "✓ COMPLETED 3.8s 1.000 rows".
 * Returns null when no count can be found.
 */
export function parseResultRowCount(text: string): number | null {
  const fromMatch = text.match(/dari\s+([\d.,]+)\s+baris/i);
  if (fromMatch?.[1]) {
    const value = parseSeparatedInt(fromMatch[1]);
    if (value !== null) return value;
  }
  const rowsMatch = text.match(/([\d.,]+)\s+rows\b/i);
  if (rowsMatch?.[1]) {
    const value = parseSeparatedInt(rowsMatch[1]);
    if (value !== null) return value;
  }
  const barisMatch = text.match(/([\d.,]+)\s+BARIS\b/);
  if (barisMatch?.[1]) {
    const value = parseSeparatedInt(barisMatch[1]);
    if (value !== null) return value;
  }
  return null;
}

/**
 * A page is COMPLETED when the status shows COMPLETED. The phrase
 * "Data berhasil dimuat." is NOT required: on 2026-11-26 a real IPAS run
 * finished with footer "Completed / 15.7s / 5 rows / Job ID: 625be1d0-… /
 * Submit: 16:14:25 WIB / Start: 16:14:25 WIB / Finish: 16:14:41 WIB" and
 * results already displayed, but no "Data berhasil dimuat." line — the old
 * gate (COMPLETED AND that phrase) stalled until the 4-minute timeout while
 * the Stop button stayed active. The runner additionally guards against a
 * stale COMPLETED from a previous job via isIpasNewJobCompleted().
 */
export function isIpasCompleted(statusText: string): boolean {
  return /COMPLETED/i.test(statusText);
}

/**
 * True when the status shows COMPLETED for a NEW job, not the previous run's
 * COMPLETED still on screen. A new Job ID proves it; having seen the job go
 * through Running/EXECUTING proves it too; with no previous Job ID to compare
 * against, COMPLETED alone is accepted (the runner then still verifies the
 * results table is populated and the row count parses).
 */
export function isIpasNewJobCompleted(statusText: string, prevJobId: string | undefined, seenExecuting: boolean): boolean {
  if (!isIpasCompleted(statusText)) return false;
  const jobId = extractJobId(statusText);
  if (jobId && prevJobId && jobId === prevJobId && !seenExecuting) return false;
  return true;
}

/** Returns the first status line mentioning FAILED or ERROR, if any. */
export function extractIpasErrorLine(text: string): string | undefined {
  const logStart = text.search(/Execution Log/i);
  const searchable = logStart >= 0 ? text.slice(logStart) : text;
  const line = searchable.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => /\b(FAILED|ERROR)\b/i.test(entry));
  return line || undefined;
}

/** Extracts the Job ID from status text, e.g. "Job ID: ea45da38-bfe1-4e45-8593-b31c92793150". */
export function extractJobId(text: string): string | undefined {
  return text.match(/Job ID:\s*([0-9a-fA-F-]{8,})/)?.[1];
}

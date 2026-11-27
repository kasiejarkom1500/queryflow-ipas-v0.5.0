import type { IpasPageResponse } from "../types";

/**
 * IPAS runner (v0.5.0, DRAFT — never tested against the real IPAS site).
 *
 * Unlike the FASIH adapter (src/background/sql-lab.ts), IPAS results are NOT
 * read from the DOM: after a page COMPLETES, the runner clicks IPAS's own XLS
 * export button and the browser downloads one XLS file per page. Each page is
 * at most 5.000 rows (the IPAS Limit selector max).
 *
 * These functions run in the MAIN world via chrome.scripting.executeScript,
 * so every runtime helper must remain inside the function body — no imports,
 * no closures over module scope. Only verified facts about the IPAS DOM are
 * used (see README "Mode IPAS"): accessible names/texts, never invented
 * class names. The SQL Agent panel is assumed to be already open; the flow
 * canvas is GoJS, so canvas nodes cannot be clicked from here.
 */

/** Runs one paged query in IPAS and exports its result as XLS. `pagedSql` is already built by buildPagedSql. */
export async function runIpasPageExport(
  pagedSql: string,
  runId: string,
  label: string,
  offset: number,
  limit: number,
): Promise<IpasPageResponse> {
  const runtimeWindow = window as typeof window & {
    __queryFlowCancelledRuns?: Record<string, boolean>;
  };
  runtimeWindow.__queryFlowCancelledRuns ??= {};

  function throwIfCancelled(): void {
    if (runtimeWindow.__queryFlowCancelledRuns?.[runId]) {
      throw new Error("Run dihentikan oleh pengguna.");
    }
  }

  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function visible(element: HTMLElement): boolean {
    return element.getClientRects().length > 0;
  }

  function parseSeparatedInt(text: string): number | null {
    const digits = text.replace(/[.,\s]/g, "");
    if (!/^\d+$/.test(digits)) return null;
    const value = Number(digits);
    return Number.isSafeInteger(value) ? value : null;
  }

  function parseRowCount(text: string): number | null {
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

  function extractJobId(text: string): string | undefined {
    return text.match(/Job ID:\s*([0-9a-fA-F-]{8,})/)?.[1];
  }

  function findButtonByText(root: ParentNode, pattern: RegExp): HTMLButtonElement | undefined {
    return [...root.querySelectorAll("button")]
      .filter((button) => visible(button as HTMLElement))
      .find((button) => pattern.test(button.textContent?.trim() ?? ""));
  }

  function clickCancelJob(root: ParentNode): void {
    findButtonByText(root, /^Cancel Job$/i)?.click();
  }

  try {
    throwIfCancelled();

    // Scope to the SQL Agent dialog when present ("Node SQL Agent SQL Agent 1").
    // Fall back to the whole document if the dialog is not found.
    const dialogs = [...document.querySelectorAll('[role="dialog"]')].filter((dialog) =>
      (dialog.textContent ?? "").includes("SQL Agent"),
    );
    const scope: ParentNode = dialogs[0] ?? document;

    // --- 1. Set the SQL in the Monaco-style editor ("Editor content" textbox) ---
    let editorSet = false;
    const monacoWindow = window as typeof window & {
      monaco?: { editor?: { getModels?: () => { setValue: (value: string) => void; getValue: () => string }[] } };
    };
    try {
      const models = monacoWindow.monaco?.editor?.getModels?.() ?? [];
      const model = models[0];
      if (model) {
        model.setValue(pagedSql);
        if (model.getValue() === pagedSql) editorSet = true;
      }
    } catch {
      // Fall through to the textbox fallback below.
    }
    if (!editorSet) {
      const textbox = (scope.querySelector('[aria-label="Editor content"]')
        ?? document.querySelector('[aria-label="Editor content"]')) as HTMLElement | null;
      if (!textbox) throw new Error("Editor IPAS tidak ditemukan (textbox 'Editor content'). Buka panel SQL Agent 1 terlebih dahulu.");
      textbox.focus();
      // Typing into Monaco goes through its hidden input: select-all, then insert.
      document.execCommand("selectAll", false);
      const inserted = document.execCommand("insertText", false, pagedSql);
      if (!inserted) {
        // Last resort: native value setter + input event (works only if it is a real textarea/input).
        const nativeSetter = textbox instanceof HTMLTextAreaElement || textbox instanceof HTMLInputElement
          ? Object.getOwnPropertyDescriptor(
              textbox instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype,
              "value",
            )?.set
          : undefined;
        if (nativeSetter) {
          nativeSetter.call(textbox, pagedSql);
          textbox.dispatchEvent(new Event("input", { bubbles: true }));
          editorSet = true;
        }
      } else {
        editorSet = true;
      }
      if (!editorSet) throw new Error("Editor IPAS (Monaco) belum dapat diisi: setValue Monaco dan insertText sama-sama gagal.");
      // Verify via the Monaco model when one exists.
      const models = monacoWindow.monaco?.editor?.getModels?.() ?? [];
      if (models[0] && models[0].getValue() !== pagedSql) {
        throw new Error("Editor IPAS tidak berisi SQL yang dikirim (verifikasi Monaco gagal).");
      }
    }

    // --- 2. Set the Limit control to `limit` (max 5000). It is a readonly textbox with haspopup=listbox, NOT a plain number input. ---
    const limitControl = ((): HTMLElement | null => {
      const candidates = [...scope.querySelectorAll<HTMLElement>("input, select, button, [role='combobox']")];
      const byAria = candidates.find((el) => /limit/i.test(el.getAttribute("aria-label") ?? ""));
      if (byAria) return byAria;
      const byListbox = candidates.find((el) => el.getAttribute("aria-haspopup") === "listbox");
      if (byListbox) return byListbox;
      for (const el of candidates) {
        const container = el.closest("div");
        if (container && /^Limit\s*:/i.test((container.textContent ?? "").trim())) return el;
      }
      return null;
    })();
    const readLimit = (): number | null => {
      if (!limitControl) return null;
      const raw = limitControl instanceof HTMLInputElement || limitControl instanceof HTMLSelectElement
        ? limitControl.value
        : (limitControl.textContent ?? "");
      const match = raw.match(/([\d][\d.,]*)/);
      return match?.[1] ? parseSeparatedInt(match[1]) : null;
    };
    if (limitControl) {
      if (readLimit() !== limit) {
        // Try the dropdown: open it, then click the option whose text is the limit.
        limitControl.click();
        await sleep(500);
        const options = [...document.querySelectorAll<HTMLElement>('[role="option"], [role="listbox"] *')].filter(
          (el) => visible(el) && el.textContent?.trim() === String(limit),
        );
        options[0]?.click();
        await sleep(400);
        if (readLimit() !== limit && limitControl instanceof HTMLInputElement) {
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
          setter?.call(limitControl, String(limit));
          limitControl.dispatchEvent(new Event("input", { bubbles: true }));
          limitControl.dispatchEvent(new Event("change", { bubbles: true }));
          await sleep(300);
        }
        if (readLimit() !== limit) {
          throw new Error(
            `Limit IPAS tidak bisa diatur ke ${limit} (terbaca: ${readLimit() ?? "tidak terbaca"}). Atur manual ke ${limit} di panel SQL Agent lalu jalankan lagi — kalau Limit tetap 1.000, halaman akan terpotong.`,
          );
        }
      }
    }
    // No Limit control found at all: continue, but the run may be capped by whatever IPAS defaults to.
    // The row-count check below will surface a truncation as a short page.

    // --- 3. Click Run ---
    const runButton = findButtonByText(scope, /^Run$/);
    if (!runButton) {
      if (findButtonByText(scope, /^Running\.\.\.$/)) throw new Error("Query IPAS masih berjalan. Tunggu selesai atau klik Cancel Job.");
      throw new Error("Tombol Run IPAS tidak ditemukan. Buka panel SQL Agent 1 terlebih dahulu.");
    }
    throwIfCancelled();
    // Job ID of the previous run, if any: a stale COMPLETED from that run
    // must not be mistaken for this run finishing (see polling below).
    const prevJobId = extractJobId((scope as HTMLElement).innerText ?? document.body.innerText ?? "");
    runButton.click();

    // --- 4. Poll until COMPLETED for THIS job ---
    // Gate is COMPLETED alone, NOT "Data berhasil dimuat.": a real run on
    // 2026-11-26 finished with footer "Completed / 15.7s / 5 rows /
    // Job ID: 625be1d0-… / Submit: 16:14:25 WIB / Start: 16:14:25 WIB /
    // Finish: 16:14:41 WIB" and results displayed, with NO
    // "Data berhasil dimuat." line anywhere — the old two-phrase gate stalled
    // until the 4-minute timeout with Stop still active. A stale COMPLETED
    // is guarded against by requiring a new Job ID, or having seen the job
    // pass through Running/EXECUTING. Progress is reported so the panel does
    // not sit silent while polling.
    const deadline = Date.now() + 240_000;
    let statusText = "";
    let completed = false;
    let seenExecuting = false;
    let lastProgressAt = 0;
    while (Date.now() < deadline) {
      await sleep(500);
      throwIfCancelled();
      statusText = (scope as HTMLElement).innerText ?? document.body.innerText ?? "";
      if (/Running|EXECUTING/i.test(statusText)) seenExecuting = true;
      if (Date.now() - lastProgressAt >= 5000) {
        lastProgressAt = Date.now();
        window.postMessage({
          source: "queryflow-sql-run-progress",
          progress: { runId, path: label, iteration: 1, state: "running", rowsCollected: offset },
        }, window.location.origin);
      }
      const logStart = statusText.search(/Execution Log/i);
      const searchable = logStart >= 0 ? statusText.slice(logStart) : statusText;
      const errorLine = searchable.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => /\b(FAILED|ERROR)\b/i.test(entry));
      if (errorLine && !/COMPLETED/i.test(statusText)) {
        throw new Error(`Query IPAS gagal: ${errorLine}`);
      }
      const jobIdNow = extractJobId(statusText);
      if (/COMPLETED/i.test(statusText) && (jobIdNow === undefined || prevJobId === undefined || jobIdNow !== prevJobId || seenExecuting)) {
        completed = true;
        break;
      }
    }
    if (!completed) {
      clickCancelJob(scope);
      const tail = statusText.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean).slice(-5).join(" | ");
      throw new Error(`Batas tunggu 4 menit tercapai; hasil IPAS belum COMPLETED. Status terakhir: ${tail || "(tidak terbaca)"}`);
    }

    // --- 5. Read the row count and Job ID from the status footer ---
    const rows = parseRowCount(statusText);
    if (rows === null) {
      throw new Error("Jumlah baris hasil IPAS tidak terbaca dari status (cari 'dari N baris' / 'N rows').");
    }
    const jobId = extractJobId(statusText);

    // A page that returns 0 rows has nothing to export: no results table
    // to check and no XLS to click. This is the normal end of paging when
    // a file's total is an exact multiple of 5.000 (the last full page is
    // followed by one empty page), and also a genuinely empty result.
    // Returning ok here lets the caller stop cleanly instead of failing
    // with "Tabel hasil IPAS belum termuat" after every page downloaded.
    if (rows === 0) {
      return {
        ok: true,
        message: `${label}: 0 baris — tidak ada file XLS.`,
        rows: 0,
        jobId,
        hasMore: false,
        offset,
        limit,
      };
    }

    // The results table must be populated before export is meaningful.
    const table = scope.querySelector("table") ?? document.querySelector("table");
    if (!table || (table.textContent ?? "").trim().length === 0) {
      throw new Error("Tabel hasil IPAS belum termuat, padahal status sudah COMPLETED.");
    }

    // --- 6. Click the XLS export button ---
    // In the Execution Log & Results header, after the "Cari data..." textbox,
    // there are two icon-only buttons with NO name/text/class verified: CSV is
    // the first, XLS is the second, immediately left of the blue "—" collapse
    // button. Text selectors will NOT match them. Take the SECOND button after
    // the search box in DOM order, and verify it by hover before clicking.
    const searchBox = (scope.querySelector('input[placeholder*="Cari data"]')
      ?? document.querySelector('input[placeholder*="Cari data"]')) as HTMLElement | null;
    if (!searchBox) throw new Error("Kotak 'Cari data...' di header hasil IPAS tidak ditemukan; tombol XLS tidak bisa dilokalisasi.");
    const buttonsAfter = [...scope.querySelectorAll("button")]
      .filter((button) => visible(button as HTMLElement))
      .filter((button) => Boolean(searchBox.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING));
    const xlsButton = buttonsAfter[1] as HTMLElement | undefined;
    if (!xlsButton) throw new Error("Tombol XLS tidak ditemukan: hanya ada tombol sebelum/setelah 'Cari data...' yang tidak lengkap.");
    xlsButton.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    xlsButton.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    xlsButton.focus();
    await sleep(500);
    const tooltipFound =
      [...document.querySelectorAll("*")].some(
        (el) => el !== xlsButton && !xlsButton.contains(el) && visible(el as HTMLElement) && (el.textContent ?? "").trim() === "Ekspor ke Excel",
      )
      || (xlsButton.getAttribute("title") ?? "") === "Ekspor ke Excel"
      || (xlsButton.getAttribute("aria-label") ?? "") === "Ekspor ke Excel";
    if (!tooltipFound) {
      throw new Error("Tombol XLS belum terverifikasi: tooltip 'Ekspor ke Excel' tidak muncul saat hover. Tombol tidak diklik supaya tidak salah mengklik CSV.");
    }
    xlsButton.click();

    return {
      ok: true,
      message: `${label}: diekspor ke XLS (${rows.toLocaleString("id-ID")} baris).`,
      rows,
      jobId,
      hasMore: rows >= limit,
      offset,
      limit,
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Run IPAS gagal." };
  }
}

/** Marks an IPAS run as cancelled and presses the visible "Cancel Job" button when available. */
export function stopIpasRun(runId: string): { ok: true; message: string } {
  const runtimeWindow = window as typeof window & {
    __queryFlowCancelledRuns?: Record<string, boolean>;
  };
  runtimeWindow.__queryFlowCancelledRuns ??= {};
  runtimeWindow.__queryFlowCancelledRuns[runId] = true;

  const visible = (element: HTMLElement): boolean => element.getClientRects().length > 0;
  const cancelButton = [...document.querySelectorAll<HTMLButtonElement>("button")]
    .filter(visible)
    .find((button) => /^Cancel Job$/i.test(button.textContent?.trim() ?? ""));
  cancelButton?.click();

  return {
    ok: true,
    message: cancelButton ? "Membatalkan job IPAS…" : "Permintaan stop dikirim…",
  };
}

/** Release cancellation state after the panel has finished a run. */
export function clearIpasRun(runId: string): void {
  const runtimeWindow = window as typeof window & {
    __queryFlowCancelledRuns?: Record<string, boolean>;
  };
  delete runtimeWindow.__queryFlowCancelledRuns?.[runId];
}

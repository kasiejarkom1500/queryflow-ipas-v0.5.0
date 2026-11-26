import { saveSnapshot } from "../services/storage";
import { loadSnapshot, loadWilayah } from "../services/storage";
import { applyWilayahConfig } from "../services/sql";
import { IPAS_PAGE_SIZE, buildPagedSql, isIpasWorkspaceUrl } from "../services/ipas-paging";
import { runInSqlLabChunk, stopSqlLabRun, clearSqlLabRun } from "./sql-lab";
import { clearIpasRun, runIpasPageExport, stopIpasRun } from "./ipas";
import { TARGET, type ExtensionMessage, type IpasPageResponse, type ScanResult, type SqlChunkResponse } from "../types";

const activeActionIcons = {
  16: "icons/queryflow-active-16.png",
  32: "icons/queryflow-active-32.png",
};

const idleActionIcons = {
  16: "icons/queryflow-idle-16.png",
  32: "icons/queryflow-idle-32.png",
};

const openedPanelWindows = new Set<number>();

function isContextInvalidated(error: unknown): boolean {
  return error instanceof Error && /extension context invalidated/i.test(error.message);
}

function reportLifecycleError(message: string, error: unknown): void {
  if (!isContextInvalidated(error)) console.warn(message, error);
}

function updateActionIcon(path: Record<number, string>): void {
  try {
    void chrome.action.setIcon({ path }).catch((error: unknown) => reportLifecycleError("QueryFlow could not update its action icon.", error));
  } catch (error) {
    reportLifecycleError("QueryFlow could not update its action icon.", error);
  }
}

function configureSidePanel(): void {
  try {
    void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error: unknown) => reportLifecycleError("QueryFlow could not configure its side panel.", error));
  } catch (error) {
    reportLifecycleError("QueryFlow could not configure its side panel.", error);
  }
}

chrome.sidePanel.onOpened?.addListener(({ windowId }) => {
  openedPanelWindows.add(windowId);
  updateActionIcon(activeActionIcons);
});

chrome.sidePanel.onClosed?.addListener(({ windowId }) => {
  openedPanelWindows.delete(windowId);
  if (openedPanelWindows.size === 0) updateActionIcon(idleActionIcons);
});

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (message.type === "STOP_SQL_RUN" || message.type === "CLEAR_SQL_RUN") {
    void (async () => {
      try {
        // Route by tab: IPAS workspace tabs use the IPAS stop/clear (Cancel Job),
        // FASIH SQL Lab tabs keep the existing Superset stop/clear untouched.
        const tab = await chrome.tabs.get(message.tabId).catch(() => undefined);
        const isIpas = isIpasWorkspaceUrl(tab?.url);
        const func = message.type === "STOP_SQL_RUN"
          ? (isIpas ? stopIpasRun : stopSqlLabRun)
          : (isIpas ? clearIpasRun : clearSqlLabRun);
        const result = await chrome.scripting.executeScript({
          target: { tabId: message.tabId },
          world: "MAIN",
          func,
          args: [message.runId],
        });
        sendResponse(result[0]?.result ?? { ok: true, message: "Permintaan stop dikirim…" });
      } catch (error) {
        sendResponse({ ok: false, message: error instanceof Error ? error.message : "Query gagal dihentikan." });
      }
    })();
    return true;
  }
  if (message.type === "IPAS_RUN_EXPORT") {
    void (async () => {
      try {
        if (!message.sql.trim()) throw new Error("Query SQL kosong.");
        sendResponse(await executeIpasPageExport(message.sql, message.label, message.tabId, message.runId, message.offset, message.limit));
      } catch (error) {
        sendResponse({ ok: false, message: error instanceof Error ? error.message : "Run IPAS gagal." } satisfies IpasPageResponse);
      }
    })();
    return true;
  }
  if (message.type === "RUN_SQL_FILE" || message.type === "RUN_SQL_TEXT") {
    void (async () => {
      try {
        let sql: string;
        let label: string;
        if (message.type === "RUN_SQL_FILE") {
          const snapshot = await loadSnapshot();
          const file = snapshot?.groups.flatMap((group) => group.files).find((file) => file.path === message.path);
          if (!file) throw new Error("File SQL tidak ditemukan dalam cache.");
          sql = applyWilayahConfig(file.content, await loadWilayah());
          label = file.path;
        } else {
          if (!message.sql.trim()) throw new Error("Query SQL kosong.");
          sql = applyWilayahConfig(message.sql, await loadWilayah());
          label = message.label || "SQL";
        }
        sendResponse(await executeSqlChunk(sql, label, message.tabId, message.runId, message.offset, message.limit, message.iteration));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Run gagal.";
        sendResponse({ ok: false, message: /Cannot access|permission to access/i.test(message)
          ? "Akses FASIH belum diizinkan. Reload extension versi 0.1.1 di chrome://extensions, lalu periksa Details → Site access untuk https://fasih-dashboard.bps.go.id/."
          : message });
      }
    })();
    return true;
  }
  if (message.type !== "SYNC_REPOSITORY") return false;
  void syncFromOpenTab().then(sendResponse);
  return true;
});

async function executeSqlChunk(
  sql: string,
  label: string,
  tabId: number | undefined,
  runId: string,
  offset: number,
  limit: number,
  iteration: number,
): Promise<SqlChunkResponse> {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (tab?.id === undefined) throw new Error("Buka tab SQL Lab terlebih dahulu.");
  const targetUrl = new URL(tab.url ?? "about:blank");
  if (targetUrl.origin !== "https://fasih-dashboard.bps.go.id" || !/^\/superset\/sqllab\/?$/.test(targetUrl.pathname)) {
    throw new Error("Aktifkan tab FASIH SQL Lab (/superset/sqllab/) lalu pilih Run kembali.");
  }
  const result = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: runInSqlLabChunk,
    args: [sql, runId, label, offset, limit, iteration],
  });
  if (!result[0]?.result) throw new Error("Tidak ada respons dari SQL Lab. Periksa editor dan tombol RUN.");
  return result[0].result as SqlChunkResponse;
}

async function executeIpasPageExport(
  sql: string,
  label: string,
  tabId: number | undefined,
  runId: string,
  offset: number,
  limit: number,
): Promise<IpasPageResponse> {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId) : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (tab?.id === undefined) throw new Error("Buka tab IPAS Workspace terlebih dahulu.");
  if (!isIpasWorkspaceUrl(tab.url)) {
    throw new Error("Aktifkan tab IPAS Workspace (/workspace) lalu pilih Run kembali.");
  }
  const pageLimit = limit > IPAS_PAGE_SIZE ? IPAS_PAGE_SIZE : limit;
  // Paging is built here (pure helper): ORDER BY if missing + LIMIT/OFFSET.
  // Wilayah parameters are applied first, exactly like the FASIH text path.
  const pagedSql = buildPagedSql(applyWilayahConfig(sql, await loadWilayah()), offset, pageLimit);
  const startedAt = Date.now();
  const result = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: runIpasPageExport,
    args: [pagedSql, runId, label, offset, pageLimit],
  });
  const page = result[0]?.result as IpasPageResponse | undefined;
  if (!page) throw new Error("Tidak ada respons dari IPAS. Periksa panel SQL Agent 1 dan tombol Run.");
  if (!page.ok) return page;
  // The XLS click happened in the page; confirm a real download started.
  // Export filename/mechanism was never observed, so watch for ANY new
  // download after the click instead of assuming a name.
  const download = await waitForNewDownload(startedAt, 30_000);
  if (!download) {
    return {
      ok: false,
      message: `Tombol XLS sudah diklik untuk halaman offset ${offset}, tapi tidak ada unduhan baru yang terdeteksi dalam 30 detik. Periksa folder Downloads / apakah unduhan diblokir Chrome, lalu jalankan lagi.`,
    };
  }
  return { ...page, downloadObserved: true, downloadFilename: download.filename };
}

/** Polls chrome.downloads for a download that started after `startedAt`. Returns null on timeout. */
async function waitForNewDownload(
  startedAt: number,
  timeoutMs: number,
): Promise<{ filename: string } | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const downloads = await chrome.downloads.search({ orderBy: ["-startTime"], limit: 10 });
      const fresh = downloads.find((item) => {
        const start = new Date(item.startTime).getTime();
        if (Number.isNaN(start) || start < startedAt - 1000) return false;
        const name = item.filename.toLowerCase();
        return name.endsWith(".xls") || name.endsWith(".xlsx") || name.endsWith(".csv")
          || (item.mime ?? "").includes("spreadsheet") || (item.mime ?? "").includes("excel");
      });
      if (fresh) return { filename: fresh.filename.split(/[\\/]/).pop() ?? fresh.filename };
    } catch {
      // chrome.downloads unavailable in this context: treat as not observed.
      return null;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

async function syncFromOpenTab(): Promise<ScanResult> {
  const tabs = await chrome.tabs.query({ url: `${TARGET.origin}/${TARGET.namespace}/${TARGET.repository}/*` });
  const tab = tabs.find((candidate) => candidate.id !== undefined);
  if (!tab?.id) return { ok: false, error: "Buka repository GitLab terlebih dahulu." };

  try {
    const result = await sendScanMessage(tab.id);
    if (!result.ok) return result;
    await chrome.runtime.sendMessage({
      type: "SYNC_PROGRESS",
      progress: { phase: "saving", message: "Saving snapshot..." },
    } satisfies ExtensionMessage).catch(() => undefined);
    await saveSnapshot(result.snapshot);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Tidak dapat terhubung ke tab GitLab.";
    return { ok: false, error: message };
  }
}

async function sendScanMessage(tabId: number): Promise<ScanResult> {
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: "GITLAB_SCAN" } satisfies ExtensionMessage)) as ScanResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!message.includes("Receiving end does not exist")) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["assets/content.js"] });
    return (await chrome.tabs.sendMessage(tabId, { type: "GITLAB_SCAN" } satisfies ExtensionMessage)) as ScanResult;
  }
}

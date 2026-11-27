// Client-side discovery reads metadata. Full PDFs are only loaded on demand,
// and merges are built in a module worker with a main-thread fallback.

import { DOWNLOAD_CONFIG } from "@/config/download.config";
import { ROUTES_CONFIG } from "@/config/routes.config";
import { chronoKey, sortChronological } from "@/lib/sessions";
import { formatDuration } from "@/utils/format";
import type {
  ArchivePaper,
  DownloadEvent,
  DownloadFileItem,
  DownloadRequest,
} from "@/types/download.types";

const store = new Map<string, { blob: Blob; expiry: ReturnType<typeof setTimeout> }>();
const building = new Map<string, Promise<Blob>>();
const MAX_CACHE_BYTES = 32 * 1024 * 1024;
const CACHE_TTL_MS = 5 * 60_000;
let cachedBytes = 0;

function cacheGet(name: string): Blob | undefined {
  const entry = store.get(name);
  if (!entry) return undefined;
  // Refresh insertion order for LRU eviction.
  store.delete(name);
  store.set(name, entry);
  return entry.blob;
}

function cacheDelete(name: string): void {
  const entry = store.get(name);
  if (!entry) return;
  clearTimeout(entry.expiry);
  cachedBytes -= entry.blob.size;
  store.delete(name);
}

function cacheSet(name: string, blob: Blob): void {
  cacheDelete(name);
  if (blob.size > MAX_CACHE_BYTES) return;
  for (const oldest of store.keys()) {
    if (cachedBytes + blob.size <= MAX_CACHE_BYTES) break;
    cacheDelete(oldest);
  }
  const expiry = setTimeout(() => cacheDelete(name), CACHE_TTL_MS);
  store.set(name, { blob, expiry });
  cachedBytes += blob.size;
}

function paperFilename(course: string, subject: string, session: string): string {
  return `${course}_${subject}_${session}.pdf`;
}

function mergeDetail(sessions: string[]): string {
  if (sessions.length === 0) return "";
  const first = sessions[0];
  const last = sessions[sessions.length - 1];
  const n = sessions.length;
  const range = n === 1 ? first : `${first} → ${last}`;
  return `${range} · ${n} paper${n === 1 ? "" : "s"}`;
}

function mergedItems(course: string, subject: string, papers: ArchivePaper[]): DownloadFileItem[] {
  const sizes = new Map(papers.map((paper) => [paper.session, paper.sizeBytes ?? 0]));
  const chrono = sortChronological([...sizes.keys()]);
  const summer = chrono.filter((s) => s.startsWith("S"));
  const winter = chrono.filter((s) => s.startsWith("W"));
  const groups = [
    { format: "merge-summer" as const, suffix: "MERGE_SUMMER", sessions: summer },
    { format: "merge-winter" as const, suffix: "MERGE_WINTER", sessions: winter },
    { format: "merge-all" as const, suffix: "MERGE_ALL", sessions: chrono },
  ];
  return groups
    .filter((g) => g.sessions.length > 0)
    .map((g) => {
      const sources = g.sessions.map((s) => paperFilename(course, subject, s));
      return {
        filename: `${course}_${subject}_${g.suffix}.pdf`,
        format: g.format,
        course,
        subject,
        sources,
        sizeBytes: g.sessions.reduce((sum, session) => sum + (sizes.get(session) ?? 0), 0),
        detail: mergeDetail(g.sessions),
      };
    });
}

// Each subject's archive and syllabus requests settle independently.
export async function discover(
  request: DownloadRequest,
  onEvent: (event: DownloadEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const started = performance.now();
  const { course, subjects } = request;
  onEvent({ type: "start", pendingCount: subjects.length * 2 });
  let foundFiles = false;
  let failedLookups = false;

  async function lookup(label: string, load: (signal: AbortSignal) => Promise<DownloadFileItem[]>) {
    const timeout = AbortSignal.timeout(DOWNLOAD_CONFIG.lookupTimeoutMs + 4_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const files = await load(combined);
      if (signal?.aborted) return;
      if (files.length > 0) foundFiles = true;
      for (const file of files) onEvent({ type: "file", file });
      onEvent({ type: "settled" });
    } catch {
      if (signal?.aborted) return;
      failedLookups = true;
      onEvent({ type: "settled", failed: label });
    }
  }

  await Promise.all(subjects.flatMap((subject) => [
    lookup(`${subject} syllabus`, async (signal) => {
      const session = "SYLLABUS";
      const url = ROUTES_CONFIG.api.pdf(course, subject, session);
      const response = await fetch(url, { method: "HEAD", signal });
      if (response.status === 404) return [];
      if (!response.ok) throw new Error("Syllabus lookup failed");
      return [{
        filename: paperFilename(course, subject, session),
        format: "syllabus",
        course,
        subject,
        session,
        url,
        sizeBytes: Number(response.headers.get("content-length")) || undefined,
      }];
    }),
    lookup(`${subject} papers`, async (signal) => {
      const response = await fetch(ROUTES_CONFIG.api.papers(course, subject), { signal });
      if (!response.ok) throw new Error("Paper lookup failed");
      const papers: ArchivePaper[] = await response.json();
      const singleFiles: DownloadFileItem[] = papers.map(({ session, sizeBytes }) => ({
        filename: paperFilename(course, subject, session),
        format: "single",
        course,
        subject,
        session,
        url: `${DOWNLOAD_CONFIG.archiveBaseUrl}/file/${session}/${course}/${subject}.pdf`,
        sizeBytes,
      }));
      return [...singleFiles, ...mergedItems(course, subject, papers)];
    }),
  ]));
  if (signal?.aborted) return;
  onEvent({ type: "done", processingTime: formatDuration(performance.now() - started) });
  if (!foundFiles && failedLookups) {
    throw new Error("Could not complete the GTU search. Please retry.");
  }
}

// ── Lazy full-file loading ────────────────────────────────────────────────

async function loadSource(course: string, subject: string, name: string): Promise<Blob> {
  const cached = cacheGet(name);
  if (cached) return cached;

  const session = name.replace(/\.pdf$/i, "").split("_").pop();
  if (!session) throw new Error(`Invalid file: ${name}`);
  return buildOnce(name, async () => {
    try {
      const response = await fetch(ROUTES_CONFIG.api.pdf(course, subject, session), {
        signal: AbortSignal.timeout(DOWNLOAD_CONFIG.fetchTimeoutMs + 4_000),
      });
      if (response.ok && response.headers.get("content-type") === "application/pdf") {
        return await response.blob();
      }
      await response.body?.cancel();
    } catch {
      // Report timeouts and interrupted transfers with the affected filename.
    }
    throw new Error(`${name} could not be downloaded. Retry.`);
  });
}

async function loadSources(course: string, entries: { subject: string; name: string }[]) {
  const blobs: Blob[] = [];
  const batchSize = DOWNLOAD_CONFIG.mergeFetchConcurrency;
  // Fetch in small batches, retaining the caller's chronological order.
  for (let index = 0; index < entries.length; index += batchSize) {
    const batch = entries.slice(index, index + batchSize);
    blobs.push(...await Promise.all(batch.map(({ subject, name }) => loadSource(course, subject, name))));
  }
  return blobs;
}

// ── Merging (module worker, main-thread fallback) ─────────────────────────

interface PendingMerge {
  resolve: (bytes: Uint8Array) => void;
  reject: (error: Error) => void;
}

type MergeResponse =
  | { id: string; ok: true; bytes: Uint8Array }
  | { id: string; ok: false; error: string };

const pendingMerges = new Map<string, PendingMerge>();
let mergeWorker: Worker | null = null;
let mergeWorkerBroken = false;
let nextMergeId = 0;

function getMergeWorker(): Worker | null {
  if (mergeWorkerBroken || typeof Worker === "undefined") return null;
  if (mergeWorker) return mergeWorker;

  try {
    const worker = new Worker(new URL("./merge-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.addEventListener("message", (event: MessageEvent<MergeResponse>) => {
      const data = event.data;
      const entry = pendingMerges.get(data.id);
      if (!entry) return;
      pendingMerges.delete(data.id);
      if (data.ok) entry.resolve(data.bytes);
      else entry.reject(new Error(data.error));
    });
    worker.addEventListener("error", (event) => {
      mergeWorkerBroken = true;
      const error = new Error(event.message || "Merge worker failed.");
      for (const entry of pendingMerges.values()) entry.reject(error);
      pendingMerges.clear();
      worker.terminate();
      mergeWorker = null;
    });
    mergeWorker = worker;
    return worker;
  } catch {
    mergeWorkerBroken = true;
    return null;
  }
}

function mergeInWorker(parts: ArrayBuffer[]): Promise<Uint8Array> {
  const worker = getMergeWorker();
  if (!worker) return mergeOnMainThread(parts);

  return new Promise((resolve, reject) => {
    const id = `merge-${nextMergeId++}`;
    pendingMerges.set(id, { resolve, reject });
    try {
      // Transfer ownership: the caller only needs the merged result.
      worker.postMessage({ id, parts }, parts);
    } catch (error) {
      pendingMerges.delete(id);
      reject(error instanceof Error ? error : new Error("Merge worker failed."));
    }
  });
}

async function mergeOnMainThread(parts: ArrayBuffer[]): Promise<Uint8Array> {
  const { mergePdfParts } = await import("./pdf-merge");
  return mergePdfParts(parts);
}

async function mergeBlobs(blobs: Blob[]): Promise<Blob> {
  if (blobs.length === 0) throw new Error("None of these PDFs could be merged.");
  const parts = await Promise.all(blobs.map((blob) => blob.arrayBuffer()));

  let bytes: Uint8Array;
  try {
    bytes = await mergeInWorker(parts);
  } catch {
    // postMessage transfers (detaches) the buffers. If the worker failed
    // before using them, re-read the Blobs for the main-thread retry.
    const usable = parts.some((part) => part.byteLength > 0)
      ? parts
      : await Promise.all(blobs.map((blob) => blob.arrayBuffer()));
    bytes = await mergeOnMainThread(usable);
  }

  return new Blob([bytes as BlobPart], { type: "application/pdf" });
}

// ── Public API ────────────────────────────────────────────────────────────

// Bytes for any result row: cached full file, re-fetched if evicted, or a
// merged PDF built on first use (then cached for this tab).
export async function getFileBytes(file: DownloadFileItem): Promise<Blob> {
  if (file.sources) {
    const entries = file.sources.map((name) => ({ subject: file.subject, name }));
    const key = `${file.filename}:${file.sources.join(",")}`;
    const cached = cacheGet(key);
    if (cached) return cached;
    return buildOnce(key, async () => {
      return mergeBlobs(await loadSources(file.course, entries));
    });
  }

  return loadSource(file.course, file.subject, file.filename);
}

function buildOnce(key: string, build: () => Promise<Blob>): Promise<Blob> {
  const existing = building.get(key);
  if (existing) return existing;
  const promise = build()
    .then((blob) => {
      cacheSet(key, blob);
      return blob;
    })
    .finally(() => building.delete(key));
  building.set(key, promise);
  return promise;
}

interface SelectionEntry {
  name: string;
  subject: string;
  session: string;
  file?: DownloadFileItem;
}

// Pure ordering rule for "Merge in order": every selected row expanded to its
// source papers, de-duplicated, then per subject: syllabus first, papers
// oldest → newest. Exported so the ordering is unit-testable without pdf-lib.
export function orderSelection(
  files: DownloadFileItem[],
  subjectsOrder: string[],
): SelectionEntry[] {
  const byName = new Map<string, SelectionEntry>();
  for (const file of files) {
    if (file.sources) {
      for (const name of file.sources) {
        const session = name.replace(/\.pdf$/i, "").split("_").pop();
        if (!session) continue;
        byName.set(name, { name, subject: file.subject, session });
      }
    } else if (file.session) {
      byName.set(file.filename, {
        name: file.filename,
        subject: file.subject,
        session: file.session,
        file,
      });
    }
  }

  const rank = (subject: string) => {
    const index = subjectsOrder.indexOf(subject);
    return index === -1 ? 999 : index;
  };

  return [...byName.values()].sort((a, b) => {
    if (a.subject !== b.subject) return rank(a.subject) - rank(b.subject);
    if (a.session === b.session) return 0;
    if (a.session === "SYLLABUS") return -1;
    if (b.session === "SYLLABUS") return 1;
    return chronoKey(a.session) - chronoKey(b.session);
  });
}

// "Merge in order": every selected row expanded to its source papers,
// de-duplicated, then per subject: syllabus first, papers oldest → newest.
export async function mergeSelection(
  files: DownloadFileItem[],
  subjectsOrder: string[],
): Promise<{ blob: Blob; filename: string; parts: number }> {
  const ordered = orderSelection(files, subjectsOrder);
  const course = files[0]?.course ?? "GTU";
  const blobs = await loadSources(course, ordered);

  const subjects = [...new Set(ordered.map((entry) => entry.subject))];
  const filename =
    subjects.length === 1
      ? `${course}_${subjects[0] ?? "PAPERS"}_SELECTED_${blobs.length}.pdf`
      : `${course}_SELECTED_${blobs.length}_PAPERS.pdf`;
  return { blob: await mergeBlobs(blobs), filename, parts: blobs.length };
}

// Saves bytes as a file: same-origin blob URL + download attribute, so the
// browser saves it with this exact filename and stays on the page.
export function saveBytes(bytes: Uint8Array | Blob, filename: string, type = "application/pdf"): void {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// "View": opens the PDF in a new tab (the only action that opens a tab).
export async function viewFile(file: DownloadFileItem): Promise<void> {
  const tab = window.open("", "_blank");
  try {
    const blob = await getFileBytes(file);
    const url = URL.createObjectURL(
      blob.type ? blob : new Blob([blob], { type: "application/pdf" }),
    );
    if (tab) tab.location.href = url;
    else window.open(url, "_blank");
    window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

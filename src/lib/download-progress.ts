// Progressive download state: folds engine events into a response.
// Pure functions, so the accumulation logic is unit-testable on its own.

import type { DownloadEvent, DownloadResponse } from "@/types/download.types";

export const EMPTY_DOWNLOAD_RESPONSE: DownloadResponse = {
  pendingCount: 0,
  files: [],
  failed: [],
  processingTime: "",
};

export function applyDownloadEvent(
  prev: DownloadResponse,
  event: DownloadEvent,
): DownloadResponse {
  switch (event.type) {
    case "start":
      return { ...EMPTY_DOWNLOAD_RESPONSE, pendingCount: event.pendingCount };
    case "file":
      return {
        ...prev,
        files: [...prev.files, event.file],
      };
    case "settled":
      return {
        ...prev,
        pendingCount: Math.max(0, prev.pendingCount - 1),
        failed: event.failed ? [...prev.failed, event.failed] : prev.failed,
      };
    case "done":
      return {
        ...prev,
        pendingCount: 0,
        processingTime: event.processingTime,
      };
  }
}

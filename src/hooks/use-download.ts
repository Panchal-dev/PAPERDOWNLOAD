"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DOWNLOAD_STATUS } from "@/constants/download.constants";
import { downloadRequestSchema } from "@/schemas/download.schema";
import { discover } from "@/lib/paper-engine";
import { applyDownloadEvent, EMPTY_DOWNLOAD_RESPONSE } from "@/lib/download-progress";
import type {
  DownloadEvent,
  DownloadRequest,
  DownloadState,
} from "@/types/download.types";

const INITIAL_STATE: DownloadState = {
  status: DOWNLOAD_STATUS.idle,
  data: null,
  error: null,
};

export function useDownload() {
  const [state, setState] = useState<DownloadState>(INITIAL_STATE);
  const inFlight = useRef<AbortController | null>(null);

  const download = useCallback(
    async (payload: DownloadRequest) => {
      if (inFlight.current) return;
      const parsed = downloadRequestSchema.safeParse(payload);
      if (!parsed.success) {
        setState((prev) => ({
          ...prev,
          status: DOWNLOAD_STATUS.error,
          error: parsed.error.issues[0]?.message ?? "Check your input.",
        }));
        return;
      }
      const controller = new AbortController();
      inFlight.current = controller;
      setState({
        status: DOWNLOAD_STATUS.loading,
        data: EMPTY_DOWNLOAD_RESPONSE,
        error: null,
      });
      // React batches a lookup's result rows together. Apply them immediately
      // so rendering never depends on the browser scheduling an animation frame.
      const onEvent = (event: DownloadEvent) => {
        if (inFlight.current !== controller) return;
        setState((prev) => ({
          ...prev,
          data: applyDownloadEvent(prev.data ?? EMPTY_DOWNLOAD_RESPONSE, event),
        }));
      };
      try {
        await discover(parsed.data, onEvent, controller.signal);
        if (controller.signal.aborted) return;
        setState((prev) => ({
          status: DOWNLOAD_STATUS.success,
          data: prev.data,
          error: null,
        }));
      } catch (error) {
        if (controller.signal.aborted) return;
        setState((prev) => ({
          status: DOWNLOAD_STATUS.error,
          data: prev.data,
          error: error instanceof Error ? error.message : "Download failed. Retry.",
        }));
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
      }
    },
    [],
  );

  const pendingCount =
    state.status === DOWNLOAD_STATUS.loading ? (state.data?.pendingCount ?? 0) : 0;

  const stop = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  const reset = useCallback(() => {
    stop();
    setState(INITIAL_STATE);
  }, [stop]);

  return { ...state, pendingCount, download, reset };
}

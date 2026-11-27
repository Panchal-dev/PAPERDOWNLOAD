// Primary download action: spinner, elapsed timer, and progress bar.
// The label always states what happens next — no ambiguous buttons.
// Remounted per run (via key) so the elapsed timer restarts cleanly.

"use client";

import { useEffect, useState } from "react";
import { Download, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CircularLoader } from "@/components/ui/circular-loader";
import { celebrate } from "@/lib/celebrate";

const ELAPSED_VISIBLE_AFTER_SECS = 2;

export function DownloadButton({
  loading,
  disabled,
}: {
  loading: boolean;
  disabled: boolean;
}) {
  // Seconds since this run started; updated from the interval callback
  // so the effect body itself never sets state.
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!loading) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [loading]);

  return (
    // A tiny sparkle at the pointer makes the click itself feel responsive.
    // Guarded so the burst never fires from a disabled/busy submit.
    <Button
      type="submit"
      disabled={disabled || loading}
      aria-busy={loading}
      onPointerDown={(event) => {
        if (disabled || loading) return;
        celebrate({
          intensity: "tiny",
          x: event.clientX,
          y: event.clientY,
        });
      }}
      className="gtu-btn-cta relative w-full overflow-hidden py-3 text-[15px]"
    >
      {loading ? (
        <>
          <CircularLoader size={20} label="Fetching papers" />
          <span>
            Fetching papers…
            {elapsed > ELAPSED_VISIBLE_AFTER_SECS && ` ${elapsed}s`}
          </span>
          <span aria-hidden="true" className="gtu-progress-bar" />
        </>
      ) : (
        <>
          <Download className="h-4.5 w-4.5" aria-hidden="true" />
          Fetch papers
          <Sparkles
            className="gtu-sparkle h-4 w-4 opacity-80"
            aria-hidden="true"
          />
        </>
      )}
    </Button>
  );
}

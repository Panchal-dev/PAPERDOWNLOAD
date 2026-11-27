import { describe, expect, it } from "vitest";
import { chronoKey, sortChronological } from "@/lib/sessions";
import { applyDownloadEvent, EMPTY_DOWNLOAD_RESPONSE } from "@/lib/download-progress";

describe("sessions", () => {
  it("orders chronologically: summer before winter in a year", () => {
    expect(sortChronological(["W2024", "S2025", "S2024", "W2018"])).toEqual(["W2018", "S2024", "W2024", "S2025"]);
    expect(chronoKey("S2024")).toBeLessThan(chronoKey("W2024"));
  });
});

describe("progress", () => {
  it("counts lookups independently of how many files they return", () => {
    let data = applyDownloadEvent(EMPTY_DOWNLOAD_RESPONSE, { type: "start", pendingCount: 2 });
    const file = { filename: "a", format: "single" as const, course: "BE", subject: "X", session: "S2024" };
    data = applyDownloadEvent(data, { type: "file", file });
    expect(data.pendingCount).toBe(2);
    data = applyDownloadEvent(data, { type: "settled" });
    expect(data.pendingCount).toBe(1);
    data = applyDownloadEvent(data, { type: "settled", failed: "X syllabus" });
    data = applyDownloadEvent(data, { type: "done", processingTime: "1.2s" });
    expect(data).toEqual({ pendingCount: 0, failed: ["X syllabus"], files: [file], processingTime: "1.2s" });
    expect(applyDownloadEvent(data, { type: "start", pendingCount: 2 })).toEqual({
      ...EMPTY_DOWNLOAD_RESPONSE,
      pendingCount: 2,
    });
  });
});

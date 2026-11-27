import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as search } from "@/app/api/papers/[course]/[subject]/route";
import { GET as download, HEAD as head } from "@/app/api/pdf/[course]/[subject]/[session]/route";
import { discover, getFileBytes } from "@/lib/paper-engine";
import type { DownloadEvent } from "@/types/download.types";

const course = "DI";
const subject = "DI03000041";
const path = "http://localhost/api";
const pdfContext = (session: string) => ({ params: Promise.resolve({ course, subject, session }) });
const searchContext = { params: Promise.resolve({ course, subject }) };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("GTU archive proxy", () => {
  it("queries the official archive across pages and returns only exact, unique matches", async () => {
    const paper = { session: "W2025", course, subject_code: subject, file_size: 87653 };
    const upstream = vi.fn()
      .mockResolvedValueOnce(Response.json({
        success: true,
        data: { page: 1, total_pages: 2, papers: [paper, { ...paper, session: "S2025", subject_code: `${subject}1` }] },
      }))
      .mockResolvedValueOnce(Response.json({
        success: true,
        data: { page: 2, total_pages: 2, papers: [paper, { ...paper, session: "S2026", file_size: 62702 }] },
      }));
    vi.stubGlobal("fetch", upstream);
    const result = await search(new NextRequest(`${path}/papers/${course}/${subject}`), searchContext);
    expect(await result.json()).toEqual([
      { session: "W2025", sizeBytes: 87653 },
      { session: "S2026", sizeBytes: 62702 },
    ]);
    expect(result.headers.get("cache-control")).toContain("s-maxage=300");
    expect(upstream.mock.calls.map(([url]) => [url.origin + url.pathname, url.searchParams.get("course"), url.searchParams.get("subject_code")])).toEqual(
      Array.from({ length: 2 }, () => ["https://www.gtu.ac.in/api/v1/question-papers/archive/search/", course, subject]),
    );
  });

  it("does not treat a failed upstream search as a cacheable empty result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Forbidden", { status: 403 })));
    const result = await search(new NextRequest(`${path}/papers/${course}/${subject}`), searchContext);
    expect(result.status).toBe(502);
    expect(result.headers.get("cache-control")).toBeNull();
  });

  it("streams a paper from the new file API with the correct filename", async () => {
    const chunks = ["%P", "DF-1.4\n", "paper"];
    const upstream = vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    })));
    vi.stubGlobal("fetch", upstream);
    const result = await download(new NextRequest(`${path}/pdf/${course}/${subject}/W2025`), pdfContext("W2025"));
    expect(upstream).toHaveBeenCalledWith(
      `https://www.gtu.ac.in/api/v1/question-papers/archive/file/W2025/${course}/${subject}.pdf`,
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
    expect(result.headers.get("content-disposition")).toBe(`attachment; filename="${course}_${subject}_W2025.pdf"`);
    expect(await result.text()).toBe(chunks.join(""));
  });

  it("checks syllabus metadata with HEAD and returns no body", async () => {
    const upstream = vi.fn().mockResolvedValue(new Response(null, {
      headers: { "Content-Type": "application/pdf", "Content-Length": "366627" },
    }));
    vi.stubGlobal("fetch", upstream);
    const result = await head(new NextRequest(`${path}/pdf/${course}/${subject}/SYLLABUS`, { method: "HEAD" }), pdfContext("SYLLABUS"));
    expect(upstream).toHaveBeenCalledWith(
      `https://s3-ap-southeast-1.amazonaws.com/gtusitecirculars/Syallbus/${subject}.pdf`,
      expect.objectContaining({ method: "HEAD" }),
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("content-length")).toBe("366627");
    expect(result.body).toBeNull();
  });
});

describe("progressive discovery", () => {
  it.each(["syllabus", "archive"])("renders %s without waiting for the other lookup", async (first) => {
    const syllabus = Promise.withResolvers<Response>();
    const archive = Promise.withResolvers<Response>();
    const onFirst = Promise.withResolvers<void>();
    const events: DownloadEvent[] = [];
    const upstream = vi.fn((url: string) => url.includes("/api/pdf/") ? syllabus.promise : archive.promise);
    vi.stubGlobal("fetch", upstream);
    const finished = discover({ course, subjects: [subject] }, (event) => {
      events.push(event);
      if (event.type === "settled") onFirst.resolve();
    });

    const syllabusResponse = new Response(null, { headers: { "Content-Length": "366627" } });
    const archiveResponse = Response.json([{ session: "W2025", sizeBytes: 87653 }, { session: "S2026", sizeBytes: 62702 }]);
    if (first === "syllabus") syllabus.resolve(syllabusResponse);
    else archive.resolve(archiveResponse);
    await onFirst.promise;
    expect(events.find((event) => event.type === "file")?.file.format).toBe(first === "syllabus" ? "syllabus" : "single");
    expect(events.some((event) => event.type === "done")).toBe(false);

    if (first === "syllabus") archive.resolve(archiveResponse);
    else syllabus.resolve(syllabusResponse);
    await finished;
    expect(events.filter((event) => event.type === "file")).toHaveLength(6);
    expect(events.at(-1)?.type).toBe("done");
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(upstream).toHaveBeenCalledWith(expect.stringContaining("/SYLLABUS"), expect.objectContaining({ method: "HEAD" }));
  });

  it("keeps syllabus results when the paper archive fails", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(
      url.includes("/api/pdf/") ? new Response(null) : new Response(null, { status: 502 }),
    )));
    const events: DownloadEvent[] = [];
    await discover({ course, subjects: [subject] }, (event) => events.push(event));
    expect(events).toContainEqual({ type: "settled", failed: `${subject} papers` });
    expect(events).toContainEqual({ type: "file", file: expect.objectContaining({ format: "syllabus" }) });
    expect(events.at(-1)?.type).toBe("done");
  });
});

describe("temporary file cache", () => {
  it("shares pending downloads and fetches the PDF again after the entry expires", async () => {
    vi.useFakeTimers();
    const upstream = vi.fn(() => Promise.resolve(
      new Response("%PDF-1.4", { headers: { "Content-Type": "application/pdf" } }),
    ));
    vi.stubGlobal("fetch", upstream);
    const file = {
      course,
      subject,
      session: "S2026",
      format: "single" as const,
      filename: `${course}_${subject}_S2026.pdf`,
    };
    await Promise.all([getFileBytes(file), getFileBytes(file)]);
    await getFileBytes(file);
    expect(upstream).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5 * 60_000);
    await getFileBytes(file);
    expect(upstream).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(5 * 60_000);
  });
});

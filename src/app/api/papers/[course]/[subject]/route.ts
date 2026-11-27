import { NextRequest, NextResponse } from "next/server";
import * as z from "zod/mini";
import { DOWNLOAD_CONFIG } from "@/config/download.config";
import { GTU_USER_AGENT, parsePaperRef, SESSION_PATTERN } from "@/server/gtu-urls";
import { checkRateLimit, clientKey } from "@/server/rate-limit";
import type { ArchivePaper } from "@/types/download.types";

const archivePage = z.object({
  success: z.literal(true),
  data: z.object({
    page: z.int(),
    total_pages: z.int().check(z.gte(0), z.lte(10)),
    papers: z.array(z.object({
      session: z.string().check(z.regex(SESSION_PATTERN)),
      subject_code: z.string(),
      course: z.string(),
      file_size: z.nullable(z.int().check(z.gte(0))),
    })),
  }),
});

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ course: string; subject: string }> },
) {
  const { course, subject } = await params;
  const ref = parsePaperRef(course, subject, "SYLLABUS");
  if (!ref) {
    return NextResponse.json({ error: "Invalid course or subject." }, { status: 400 });
  }
  if (!checkRateLimit(clientKey(request.headers, "papers"), 60, 60_000)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }

  const url = new URL(`${DOWNLOAD_CONFIG.archiveBaseUrl}/search/`);
  url.search = new URLSearchParams({
    page_size: "100",
    course: ref.course,
    subject_code: ref.subject,
  }).toString();
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(DOWNLOAD_CONFIG.lookupTimeoutMs),
  ]);
  const papers = new Map<string, ArchivePaper>();

  try {
    let totalPages = 1;
    for (let page = 1; page <= totalPages; page += 1) {
      url.searchParams.set("page", String(page));
      const response = await fetch(url, {
        headers: { "User-Agent": GTU_USER_AGENT, Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`GTU archive returned ${response.status}`);
      }
      const { data } = archivePage.parse(await response.json());
      if (data.page !== page) throw new Error("Unexpected GTU archive page");
      totalPages = data.total_pages;

      for (const paper of data.papers) {
        if (paper.course === ref.course && paper.subject_code === ref.subject) {
          papers.set(paper.session, { session: paper.session, sizeBytes: paper.file_size ?? undefined });
        }
      }
    }
  } catch {
    return NextResponse.json(
      { error: "Could not check the GTU paper archive. Retry." },
      { status: signal.aborted ? 504 : 502 },
    );
  }

  return NextResponse.json([...papers.values()], {
    headers: { "Cache-Control": "public, max-age=30, s-maxage=300" },
  });
}

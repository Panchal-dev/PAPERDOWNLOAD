import { NextRequest, NextResponse } from "next/server";
import { DOWNLOAD_CONFIG } from "@/config/download.config";
import { GTU_USER_AGENT, parsePaperRef, upstreamUrl, outputFilename } from "@/server/gtu-urls";
import { checkRateLimit, clientKey } from "@/server/rate-limit";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ course: string; subject: string; session: string }> },
) {
  if (!checkRateLimit(clientKey(request.headers, "pdf"), 120, 60_000)) {
    return NextResponse.json({ error: "Too many requests." }, { status: 429 });
  }
  const p = await context.params;
  const ref = parsePaperRef(p.course, p.subject, p.session);
  if (!ref) {
    return NextResponse.json({ error: "Invalid paper reference." }, { status: 400 });
  }

  const headOnly = request.method === "HEAD";
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(headOnly ? DOWNLOAD_CONFIG.lookupTimeoutMs : DOWNLOAD_CONFIG.fetchTimeoutMs),
  ]);
  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl(ref), {
      method: headOnly ? "HEAD" : "GET",
      headers: { "User-Agent": GTU_USER_AGENT, Accept: "application/pdf", "Accept-Encoding": "identity" },
      signal,
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    return NextResponse.json(
      { error: "GTU server did not respond. Retry." },
      { status: signal.aborted ? 504 : 502 },
    );
  }
  // S3 reports a missing syllabus as 403 when listing the bucket is denied.
  if (upstream.status === 404 || (ref.session === "SYLLABUS" && upstream.status === 403)) {
    await upstream.body?.cancel().catch(() => undefined);
    return NextResponse.json(
      { error: "Paper not found on GTU." },
      { status: 404, headers: { "Cache-Control": "public, max-age=30, s-maxage=300" } },
    );
  }
  if (upstream.status !== 200) {
    await upstream.body?.cancel().catch(() => undefined);
    return NextResponse.json({ error: `GTU error ${upstream.status}. Retry.` }, { status: 502 });
  }

  const inline = request.nextUrl.searchParams.get("inline") === "1";
  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${outputFilename(ref)}"`,
    "Cache-Control": "public, max-age=300, s-maxage=3600",
    "X-Content-Type-Options": "nosniff",
  });
  const len = upstream.headers.get("content-length");
  if (len && !upstream.headers.has("content-encoding")) headers.set("Content-Length", len);

  if (headOnly && upstream.headers.get("content-type")?.split(";")[0] === "application/pdf") {
    return new Response(null, { headers });
  }
  if (!upstream.body) {
    return NextResponse.json({ error: "GTU returned no PDF." }, { status: 502 });
  }

  // Validate the PDF signature even if it spans more than one stream chunk.
  const reader = upstream.body.getReader();
  const signature = new Uint8Array(5);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  try {
    while (offset < signature.length) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length === 0) continue;
      chunks.push(value);
      const prefix = value.subarray(0, signature.length - offset);
      signature.set(prefix, offset);
      offset += prefix.length;
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return NextResponse.json(
      { error: "GTU interrupted the PDF response. Retry." },
      { status: signal.aborted ? 504 : 502 },
    );
  }
  if (new TextDecoder().decode(signature) !== "%PDF-") {
    await reader.cancel().catch(() => undefined);
    return NextResponse.json({ error: "GTU returned a non-PDF file." }, { status: 502 });
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
    },
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });

  return new Response(body, { headers });
}

export const HEAD = GET;

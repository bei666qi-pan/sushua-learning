"use client";
import {localizedFetch as fetch} from '@/i18n/browser';
import {useUiText} from '@/i18n/text';


import React, { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";

import { STUDY_DOCUMENT_MAX_BYTES } from "@/features/uploads/file-policy";

const MAX_BYTES = STUDY_DOCUMENT_MAX_BYTES;

/** Canvas-only rendering: no PDF scripting manager, forms, links or annotation layer. */
export function PdfSourcePreview({ sourceUrl, pageNumber, bbox }: {
  sourceUrl: string;
  pageNumber: number;
  bbox: [number, number, number, number];
}) {
 const uiText = useUiText();

  const canvas = useRef<HTMLCanvasElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const controller = new AbortController();
    let documentTask: PDFDocumentLoadingTask | undefined;
    let renderTask: RenderTask | undefined;
    setState("loading");
    setZoom(1);
    scrollArea.current?.scrollTo({ left: 0, top: 0 });
    async function render() {
      try {
        const [pdfjs, bytes] = await Promise.all([import("pdfjs-dist"), readPdf(sourceUrl, controller.signal)]);
        if (controller.signal.aborted || !canvas.current) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        // PDF.js 6 removed isEvalSupported; scripting belongs to its viewer layer,
        // which is deliberately not imported or instantiated here.
        documentTask = pdfjs.getDocument({ data: bytes, enableXfa: false, useSystemFonts: true, disableAutoFetch: true, stopAtErrors: true });
        const document = await documentTask.promise;
        if (controller.signal.aborted) return;
        if (!Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > document.numPages) throw new Error("invalid_pdf_page");
        const page = await document.getPage(pageNumber);
        if (controller.signal.aborted || !canvas.current) return;
        const native = page.getViewport({ scale: 1 });
        if (!(native.width > 0 && native.height > 0)) throw new Error("invalid_pdf_dimensions");
        // Bound memory independently of untrusted page dimensions and device pixel ratio.
        const scale = Math.min(1.5, 1600 / Math.max(native.width, native.height));
        const viewport = page.getViewport({ scale });
        const target = canvas.current;
        target.width = Math.max(1, Math.ceil(viewport.width));
        target.height = Math.max(1, Math.ceil(viewport.height));
        renderTask = page.render({ canvas: target, viewport });
        await renderTask.promise;
        if (!controller.signal.aborted) setState("ready");
      } catch {
        if (!controller.signal.aborted) setState("failed");
      }
    }
    void render();
    return () => {
      controller.abort();
      renderTask?.cancel();
      void documentTask?.destroy().catch(() => undefined);
    };
  }, [sourceUrl, pageNumber]);
  return <div className="min-w-0 bg-paper p-2" aria-busy={state === "loading"}>
    <div className="mb-2 flex flex-wrap items-center gap-2" role="group" aria-label={uiText("原文缩放")}>
      <button type="button" aria-label={uiText("缩小原文")} disabled={state !== "ready" || zoom <= 1} onClick={() => setZoom(value => Math.max(1, value - 0.5))} className="min-h-11 min-w-11 rounded-lg border border-line-strong px-3 text-pine disabled:opacity-40">−</button>
      <output aria-live="polite" aria-label={uiText("原文缩放比例")} className="min-w-12 text-center text-sm text-ink-soft">{Math.round(zoom * 100)}%</output>
      <button type="button" aria-label={uiText("放大原文")} disabled={state !== "ready" || zoom >= 3} onClick={() => setZoom(value => Math.min(3, value + 0.5))} className="min-h-11 min-w-11 rounded-lg border border-line-strong px-3 text-pine disabled:opacity-40">＋</button>
      <button type="button" disabled={state !== "ready" || zoom === 1} onClick={() => { setZoom(1); scrollArea.current?.scrollTo({ left: 0, top: 0 }); }} className="min-h-11 rounded-lg border border-line-strong px-3 text-sm text-pine disabled:opacity-40">{uiText("适合宽度")}</button>
    </div>
    {state === "loading" ? <p role="status" className="p-4 text-sm text-ink-soft">{uiText("正在绘制原文页面…")}</p> : null}
    {state === "failed" ? <p role="alert" className="p-4 text-sm text-red-800">{uiText("原文预览失败。目前仅支持 PDF 页面预览；请重新读取来源，或使用“打开原件”核对。")}</p> : null}
    <div ref={scrollArea} role="region" aria-label={uiText("可滚动原文页面")} tabIndex={state === "ready" ? 0 : -1} className="max-h-[65vh] overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-pine">
    <div className={`relative ${state === "ready" ? "" : "hidden"}`} style={{ width: `${zoom * 100}%` }}>
      <canvas ref={canvas} aria-label={uiText("原文第 {v0} 页", {v0: String(pageNumber)})} className="block h-auto w-full bg-white" />
      {state === "ready" ? <div aria-label={uiText("来源区域")} className="pointer-events-none absolute border-2 border-pine bg-pine/10" style={{ left: `${bbox[0] * 100}%`, top: `${bbox[1] * 100}%`, width: `${bbox[2] * 100}%`, height: `${bbox[3] * 100}%` }} /> : null}
    </div>
    </div>
  </div>;
}

async function readPdf(sourceUrl: string, signal: AbortSignal): Promise<Uint8Array> {
  const url = new URL(sourceUrl);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("invalid_source_url");
  const response = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("source_unavailable");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("source_too_large");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("not_pdf");
  return bytes;
}

#!/usr/bin/env python3
"""Convert a local document with MarkItDown. Plugins/OCR/Azure/LLM are never enabled."""
from __future__ import annotations

import argparse
import io
import json
import multiprocessing
import os
import re
import sys
import time
import threading
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path

STUBS = Path(__file__).resolve().parents[1] / "stubs"
sys.path.insert(0, str(STUBS))

# 星平面数学字母（U+1D400–U+1D7FF，Word 公式用的 CambriaMath 字形）。
# 实测同一字形会被写成 2 份或 4 份，所以按"连续重复"整体折叠。
ASTRAL_MATH = r"\U0001D400-\U0001D7FF"
# PowerPoint/Word 导出公式时，会把单个字形在字体 ToUnicode 里映射成两份同一个
# 代理对（如 <0736> <D835DC47D835DC47>），解析器只能照单全收，正文里每个数学
# 斜体字母都变成两个。这里把"同一星平面字符紧邻重复"折叠回一份。
# 依据：这些字符是变量/数学符号，正文中不会出现两个相同字符紧邻。
DUPLICATED_ASTRAL = re.compile(rf"([{ASTRAL_MATH}])\1+")


def normalize_duplicated_astral(value: str) -> str:
    """折叠 PDF 生成器写坏 ToUnicode 造成的星平面字符重复。"""
    if not value:
        return value
    return DUPLICATED_ASTRAL.sub(lambda match: match.group(1), value)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("probe", "convert"))
    parser.add_argument("--mime")
    parser.add_argument("--file")
    parser.add_argument("--serve", action="store_true", help="常驻模式：预加载依赖后循环处理 stdin NDJSON 请求")
    args = parser.parse_args()
    if args.serve:
        return serve()
    if not args.mode or not args.mime or not args.file:
        parser.error("--mode/--mime/--file are required unless --serve is used")
    path = Path(args.file)
    if not path.is_file():
        emit({"ok": False, "error_code": "markitdown_unavailable"})
        return 0
    try:
        data = path.read_bytes()
        if args.mode == "probe":
            emit({"ok": True, **probe(args.mime, data)})
            return 0
        started = time.perf_counter()
        first_page_ms = 0

        def on_meta(info: dict[str, object]) -> None:
            emit({"event": "meta", **info})

        def on_page(page: dict[str, object]) -> None:
            nonlocal first_page_ms
            page["markdown"] = normalize_duplicated_astral(str(page["markdown"]))
            if first_page_ms == 0:
                first_page_ms = int((time.perf_counter() - started) * 1000)
            emit({"event": "page", "pageNumber": page["pageNumber"], "markdown": page["markdown"]})

        pages, converter, version = convert(args.mime, path, data, on_page, on_meta)
        duration_ms = int((time.perf_counter() - started) * 1000)
        markdown = "\n\n".join(str(page["markdown"]) for page in pages)
        emit({
            "event": "done",
            "ok": True,
            "version": version,
            "converter": converter,
            "pages": pages,
            "markdown": markdown,
            "duration_ms": duration_ms,
            "first_page_ms": first_page_ms or duration_ms,
        })
        return 0
    except Exception as error:  # noqa: BLE001
        emit({"ok": False, "error_code": "markitdown_unavailable", "error": type(error).__name__})
        return 0


def preload_modules() -> dict[str, bool]:
    """常驻启动时一次性加载重依赖（pdfminer/pdfplumber 是冷启动大头），
    让首个真实任务只付转换本身的成本。任一依赖缺失都不致命：
    对应格式的真实请求仍走懒加载路径，由既有错误处理兜底。"""
    loaded: dict[str, bool] = {}
    for name, module in (
        ("markitdown", "markitdown"),
        ("pypdf", "pypdf"),
        ("pdfplumber", "pdfplumber"),
        ("pdfminer", "pdfminer.high_level"),
        ("python-docx", "docx"),
        ("python-pptx", "pptx"),
        ("openpyxl", "openpyxl"),
    ):
        try:
            __import__(module)
            loaded[name] = True
        except Exception:  # noqa: BLE001
            loaded[name] = False
    return loaded


def serve() -> int:
    """常驻模式：一次启动、预加载重依赖，之后循环处理 stdin 上的 NDJSON 请求。

    请求（每行一个 JSON）：
        {"id": "1", "mode": "probe|convert", "mime": "...", "file": "/abs/path"}
    输出（每行一个 JSON，均带回请求 id）：
        probe   -> {"id": "1", "ok": true, "pages": ..., "chars": ..., "kind": ...}
        convert -> {"id": "1", "event": "meta|page|done", ...}
        失败    -> {"id": "1", "ok": false, "error_code": "...", "error": "..."}
    启动完成先输出一行 {"event": "ready"}；单请求失败只回错误事件，进程继续服务；
    stdin EOF（父进程关闭管道）时退出。请求在单线程内串行处理。
    """
    loaded = preload_modules()
    emit({"event": "ready", "preloaded": loaded})
    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        request_id: object = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            mode = str(request["mode"])
            mime = str(request["mime"])
            file_name = str(request["file"])
        except Exception:  # noqa: BLE001
            emit({"id": request_id, "ok": False, "error_code": "markitdown_unavailable", "error": "bad_request"})
            continue

        def reply(payload: dict[str, object]) -> None:
            emit({"id": request_id, **payload})

        try:
            path = Path(file_name)
            if not path.is_file():
                reply({"ok": False, "error_code": "markitdown_unavailable", "error": "file_missing"})
                continue
            data = path.read_bytes()
            if mode == "probe":
                reply({"ok": True, **probe(mime, data)})
                continue
            if mode != "convert":
                reply({"ok": False, "error_code": "markitdown_unavailable", "error": "bad_mode"})
                continue
            started = time.perf_counter()
            first_page_ms = 0

            def on_meta(info: dict[str, object]) -> None:
                reply({"event": "meta", **info})

            def on_page(page: dict[str, object]) -> None:
                nonlocal first_page_ms
                page["markdown"] = normalize_duplicated_astral(str(page["markdown"]))
                if first_page_ms == 0:
                    first_page_ms = int((time.perf_counter() - started) * 1000)
                reply({"event": "page", "pageNumber": page["pageNumber"], "markdown": page["markdown"]})

            pages, converter, version = convert(mime, path, data, on_page, on_meta)
            duration_ms = int((time.perf_counter() - started) * 1000)
            markdown = "\n\n".join(str(page["markdown"]) for page in pages)
            reply({
                "event": "done",
                "ok": True,
                "version": version,
                "converter": converter,
                "pages": pages,
                "markdown": markdown,
                "duration_ms": duration_ms,
                "first_page_ms": first_page_ms or duration_ms,
            })
        except Exception as error:  # noqa: BLE001
            # 常驻进程不能被单个坏文件拖死：回错误事件后继续服务下一个请求。
            reply({"ok": False, "error_code": "markitdown_unavailable", "error": type(error).__name__})
    return 0


def probe(mime: str, data: bytes) -> dict[str, object]:
    if mime != "application/pdf":
        return {"pages": 1, "chars": 0, "kind": "unknown"}
    pages, sampled_chars, sampled = sample_pdf_text(data)
    if pages < 1:
        return {"pages": 1, "chars": 0, "kind": "unknown"}
    kind = "scanned" if sampled_chars < max(20, sampled * 12) else "digital"
    estimated = int(sampled_chars * pages / sampled) if sampled else 0
    return {"pages": pages, "chars": estimated, "kind": kind}


def convert(
    mime: str,
    path: Path,
    data: bytes,
    on_page: object | None = None,
    on_meta: object | None = None,
) -> tuple[list[dict[str, object]], str, str]:
    version = markitdown_version()
    notify = on_page if callable(on_page) else None
    meta = on_meta if callable(on_meta) else None
    if mime == "application/pdf":
        if meta is not None:
            meta({"version": version, "converter": "markitdown-pdf"})
        return convert_pdf_pages(data, path=path, on_page=notify), "markitdown-pdf", version
    if mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
        # 不用 markitdown 的 XlsxConverter（它依赖 pandas，镜像体积大）：
        # openpyxl 只读模式逐单元格取值；公式无缓存时保留原式，每个 sheet 一页。
        if meta is not None:
            meta({"version": version, "converter": "markitdown-xlsx"})
        return convert_xlsx_sheets(data, on_page=notify), "markitdown-xlsx", version
    if meta is not None:
        meta({"version": version, "converter": "markitdown-office"})
    md = markitdown_client()
    markdown = convert_file(md, path, mime)
    pages = split_logical_pages(markdown)
    if notify is not None:
        for page in pages:
            notify(page)
    return pages, "markitdown-office", version


XLSX_MAX_ROWS_PER_SHEET = 1000000
XLSX_MAX_CHARACTERS = 50000000


def convert_xlsx_sheets(
    data: bytes,
    on_page: object | None = None,
) -> list[dict[str, object]]:
    """XLSX → 每 sheet 一页的 Markdown 表格。逐单元格读值，不做任何 OCR 式猜测。"""
    import openpyxl

    notify = on_page if callable(on_page) else None
    workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=False)
    values_workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    pages: list[dict[str, object]] = []
    try:
        for index, name in enumerate(workbook.sheetnames, start=1):
            sheet = workbook[name]
            rows: list[list[str]] = []
            characters = 0
            cached_rows = values_workbook[name].iter_rows(values_only=True)
            for row, cached in zip(sheet.iter_rows(), cached_rows):
                cells = []
                for cell, cached_value in zip(row, cached):
                    value = cell.value
                    if cell.data_type == "f":
                        value = cached_value if cached_value is not None else getattr(value, "text", value)
                    cells.append("" if value is None else str(value))
                while cells and cells[-1] == "":
                    cells.pop()
                rows.append(cells)
                characters += sum(len(cell) for cell in cells)
                if len(rows) > XLSX_MAX_ROWS_PER_SHEET or characters > XLSX_MAX_CHARACTERS:
                    raise RuntimeError("native_parse_resource_limit")
            while rows and not rows[-1]:
                rows.pop()
            page = {"pageNumber": index, "markdown": sheet_to_markdown(name, rows)}
            pages.append(page)
            if notify is not None:
                notify(page)
    finally:
        workbook.close()
        values_workbook.close()
    if not pages:
        return [{"pageNumber": 1, "markdown": ""}]
    return pages


def sheet_to_markdown(name: str, rows: list[list[str]]) -> str:
    def esc(value: str) -> str:
        return value.replace("|", "\\|").replace("\r", " ").replace("\n", " ").strip()

    title = name.strip() or "Sheet"
    if not rows:
        return f"## {title}"
    width = max(len(row) for row in rows)
    lines: list[str] = []
    for index, row in enumerate(rows):
        padded = row + [""] * (width - len(row))
        lines.append("| " + " | ".join(esc(cell) for cell in padded) + " |")
        if index == 0:
            lines.append("|" + "|".join([" --- "] * width) + "|")
    return f"## {title}\n\n" + "\n".join(lines)


def convert_file(md: object, path: Path, mime: str) -> str:
    if mime == 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
        try:
            from .office_math import preserve_docx_math
        except ImportError:
            from office_math import preserve_docx_math
        original = path.read_bytes()
        prepared = preserve_docx_math(original)
        if prepared != original:
            result = call_convert_stream(md, io.BytesIO(prepared), '.docx', mime)
            if result is None:
                raise RuntimeError('office_math_conversion_unavailable')
            return result
    extension = path.suffix
    convert_stream = getattr(md, "convert_stream", None)
    if convert_stream is not None:
        with path.open("rb") as handle:
            result = call_convert_stream(md, handle, extension, mime)
            if result is not None:
                return result
    result = md.convert(str(path))
    return getattr(result, "text_content", None) or ""


def call_convert_stream(md: object, handle: io.BufferedReader | io.BytesIO, extension: str, mime: str) -> str | None:
    try:
        from markitdown import StreamInfo
        result = md.convert_stream(
            handle,
            stream_info=StreamInfo(extension=extension, mimetype=mime),
        )
        return getattr(result, "text_content", None) or ""
    except TypeError:
        handle.seek(0)
        try:
            result = md.convert_stream(handle, file_extension=extension)
            return getattr(result, "text_content", None) or ""
        except TypeError:
            return None


def sample_pdf_text(data: bytes) -> tuple[int, int, int]:
    pages = 0
    chars = 0
    try:
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(data), strict=False)
        pages = len(reader.pages)
        indexes = sample_page_indexes(pages)
        for index in indexes:
            text = reader.pages[index].extract_text() or ""
            chars += len("".join(text.split()))
        if pages and chars:
            return pages, chars, max(len(indexes), 0)
    except Exception:
        pages = 0
        chars = 0
    fallback_pages, fallback_chars, sampled = sample_pdf_text_pdfminer(data)
    return (pages or fallback_pages), (chars or fallback_chars), sampled


def sample_pdf_text_pdfminer(data: bytes) -> tuple[int, int, int]:
    try:
        from pdfminer.high_level import extract_text
        from pdfminer.pdfpage import PDFPage
    except Exception:
        return 0, 0, 0
    with io.BytesIO(data) as handle:
        pages = sum(1 for _ in PDFPage.get_pages(handle))
        if pages < 1:
            return 0, 0, 0
        handle.seek(0)
        indexes = sample_page_indexes(pages)
        text = extract_text(handle, page_numbers=indexes) or ""
    return pages, len("".join(text.split())), len(indexes)


def sample_page_indexes(pages: int) -> list[int]:
    if pages <= 0:
        return []
    if pages <= 3:
        return list(range(pages))
    return [0, 1, pages - 1]


def convert_pdf_pages(
    data: bytes,
    path: Path | None = None,
    on_page: object | None = None,
) -> list[dict[str, object]]:
    total = pdf_page_count(data)
    notify = on_page if callable(on_page) else None
    source: bytes | str = str(path) if path is not None and Path(path).is_file() else data
    if total < 1:
        page = {"pageNumber": 1, "markdown": ""}
        if notify is not None:
            notify(page)
        return [page]
    first = extract_page_range((source, 0, 1))
    if notify is not None:
        notify(first[0])
    if total == 1:
        return first
    remaining = total - 1
    workers = pdf_worker_count(remaining)
    if workers <= 1:
        rest = extract_page_range((source, 1, total))
        if notify is not None:
            for page in rest:
                notify(page)
        return first + rest
    spans = split_page_spans(remaining, workers)
    jobs = [(source, start + 1, end + 1) for start, end in spans]
    with create_pdf_worker_pool(len(jobs)) as pool:
        if notify is None:
            pages = list(first)
            for part in pool.map(extract_page_range, jobs):
                pages.extend(part)
            return pages
        ordered: dict[int, dict[str, object]] = {int(first[0]["pageNumber"]): first[0]}
        futures = [pool.submit(extract_page_range, job) for job in jobs]
        for future in as_completed(futures):
            for page in future.result():
                notify(page)
                ordered[int(page["pageNumber"])] = page
        return [ordered[number] for number in range(1, total + 1)]


def _watch_conversion_parent(parent_pid: int) -> None:
    """A cancelled/crashed converter must not leave its fork pool consuming CPU."""
    def watch() -> None:
        while os.getppid() == parent_pid:
            time.sleep(0.5)
        os._exit(1)
    threading.Thread(target=watch, name="pdf-parent-lifetime", daemon=True).start()


def create_pdf_worker_pool(workers: int) -> ProcessPoolExecutor:
    return ProcessPoolExecutor(
        max_workers=workers,
        mp_context=multiprocessing.get_context("fork"),
        initializer=_watch_conversion_parent,
        initargs=(os.getpid(),),
    )


def pdf_page_count(data: bytes) -> int:
    try:
        from pypdf import PdfReader
        return len(PdfReader(io.BytesIO(data), strict=False).pages)
    except Exception:
        try:
            import pdfplumber
            with pdfplumber.open(io.BytesIO(data)) as pdf:
                return len(pdf.pages)
        except Exception:
            return 0


def pdf_worker_count(pages: int) -> int:
    if pages < 4:
        return 1
    cpu = os.cpu_count() or 1
    return max(1, min(8, cpu, pages))


def split_page_spans(pages: int, workers: int) -> list[tuple[int, int]]:
    size = max(1, (pages + workers - 1) // workers)
    return [(start, min(start + size, pages)) for start in range(0, pages, size)]


def extract_page_range(payload: tuple[bytes | str, int, int]) -> list[dict[str, object]]:
    source, start, end = payload
    try:
        import pdfplumber
    except Exception as error:  # noqa: BLE001
        raise RuntimeError("pdfplumber_unavailable") from error
    pages: list[dict[str, object]] = []
    opener: str | io.BytesIO = source if isinstance(source, str) else io.BytesIO(source)
    with pdfplumber.open(opener) as pdf:
        for index in range(start, end):
            pages.append({"pageNumber": index + 1, "markdown": pdf_page_markdown(
                pdf.pages[index], lambda: repair_pdf_font_metrics(source, index))})
    return pages


def repair_pdf_font_metrics(source: bytes | str, index: int) -> str | None:
    import pypdfium2 as pdfium
    try:
        from .page_analysis import positioned_native_text
    except ImportError:
        from page_analysis import positioned_native_text
    pdf = pdfium.PdfDocument(source)
    try:
        page = pdf[index]
        try:
            textpage = page.get_textpage()
            try:
                return positioned_native_text(textpage, *page.get_size(), textpage.get_text_bounded(),
                                              require_metric_repair=True)
            finally:
                textpage.close()
        finally:
            page.close()
    finally:
        pdf.close()


def pdf_page_markdown(page: object, metric_repair: object | None = None) -> str:
    try:
        from .column_layout import prose_column_text
    except ImportError:
        from column_layout import prose_column_text
    chars = getattr(page, "chars", [])
    text = ""
    # Only inspect font origins when visible box heights are inconsistent.
    # Ordinary pages retain their existing table and column extraction path.
    heights = sorted(c['bottom']-c['top'] for c in chars if c['text'].strip())
    # pdfminer may report a normal box height but shift the box more than
    # two glyph heights away from its actual unrotated text origin.
    origin_mismatch = any(c['text'].strip() and isinstance(c.get('matrix'), (tuple, list))
        and len(c['matrix']) == 6 and c['matrix'][1] == c['matrix'][2] == 0
        and c['bottom'] > c['top']
        and abs(c['bottom']-(getattr(page, 'height', 0)-c['matrix'][5])) > 2*(c['bottom']-c['top'])
        for c in chars)
    if heights and (heights[-1] > 3*heights[len(heights)//2] or origin_mismatch) and callable(metric_repair):
        text = metric_repair() or ""
    if not text:
        text = prose_column_text(chars, getattr(page, "width", 0), getattr(page, "height", 0)) or ""
    extract_text = getattr(page, "extract_text", None)
    if not text and callable(extract_text):
        try:
            text = (extract_text() or "").strip()
        except Exception:
            text = ""
    significant = len("".join(text.split()))
    # Dense digital pages already carry table cells in extract_text; table detection is the slow path.
    if significant >= 80:
        return text
    tables: list[str] = []
    extract_tables = getattr(page, "extract_tables", None)
    if callable(extract_tables):
        try:
            raw_tables = extract_tables() or []
        except Exception:
            raw_tables = []
        for table in raw_tables:
            markdown = table_to_markdown(table)
            if markdown and not table_already_in_text(markdown, text):
                tables.append(markdown)
    return "\n\n".join(part for part in [text, *tables] if part).strip()


def table_to_markdown(table: object) -> str:
    if not isinstance(table, (list, tuple)) or not table:
        return ""
    rows: list[list[str]] = []
    width = 0
    for raw in table:
        if not isinstance(raw, (list, tuple)):
            continue
        cells = [" " if cell is None else str(cell).replace("\n", " ").strip() or " " for cell in raw]
        width = max(width, len(cells))
        rows.append(cells)
    if width < 2 or len(rows) < 2:
        return ""
    normalized = [row + [" "] * (width - len(row)) for row in rows]
    header = normalized[0]
    lines = [
        "| " + " | ".join(header) + " |",
        "| " + " | ".join("---" for _ in header) + " |",
    ]
    for row in normalized[1:]:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def table_already_in_text(markdown: str, text: str) -> bool:
    if not text:
        return False
    cells = [cell.strip() for cell in markdown.split("|") if cell.strip() and set(cell.strip()) != {"-"}]
    if len(cells) < 2:
        return True
    sample = cells[:12]
    hits = sum(1 for cell in sample if cell in text)
    return hits >= max(2, int(len(sample) * 0.6))


def split_logical_pages(markdown: str) -> list[dict[str, object]]:
    text = (markdown or "").replace("\r\n", "\n")
    chunks = [chunk.strip() for chunk in split_keep(text) if chunk.strip()]
    if not chunks:
        return [{"pageNumber": 1, "markdown": markdown or ""}]
    return [{"pageNumber": index, "markdown": chunk} for index, chunk in enumerate(chunks, start=1)]


def split_keep(text: str) -> list[str]:
    import re
    parts = re.split(r"\f|(?:^|\n)<!--\s*(?:page|slide)[^>]*-->", text, flags=re.I)
    return parts or [text]


def markitdown_client():
    from markitdown import MarkItDown
    try:
        return MarkItDown(enable_plugins=False)
    except TypeError:
        return MarkItDown()


def markitdown_version() -> str:
    try:
        from importlib.metadata import version
        return version("markitdown")
    except Exception:
        return "unknown"


def emit(payload: dict[str, object]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.write("\n")
    sys.stdout.flush()


if __name__ == "__main__":
    raise SystemExit(main())

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from sushua_markitdown.convert import (  # noqa: E402
    convert,
    normalize_duplicated_astral,
    pdf_worker_count,
    probe,
)
from sushua_markitdown.pdf_fixtures import write_image_only_pdf  # noqa: E402


def simple_multipage_pdf(texts: list[str]) -> bytes:
    bodies: dict[int, str] = {
        1: "<< /Type /Catalog /Pages 2 0 R >>",
        2: f"<< /Type /Pages /Count {len(texts)} /Kids [{' '.join(f'{4 + 2 * i} 0 R' for i in range(len(texts)))}] >>",
        3: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    }
    for index, text in enumerate(texts):
        page_num = 4 + 2 * index
        content_num = 5 + 2 * index
        safe = "".join(ch if ch.isascii() and ch.isalnum() else " " for ch in text)
        stream = f"BT /F1 12 Tf 36 140 Td ({safe}) Tj ET"
        bodies[page_num] = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] "
            f"/Contents {content_num} 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
        )
        payload = stream.encode("latin-1")
        bodies[content_num] = f"<< /Length {len(payload)} >>\nstream\n{stream}\nendstream"

    chunks = [b"%PDF-1.4\n"]
    offsets = {0: 0}
    for number in sorted(bodies):
        offsets[number] = sum(len(chunk) for chunk in chunks)
        body = bodies[number].encode("latin-1")
        chunks.append(f"{number} 0 obj\n".encode("latin-1") + body + b"\nendobj\n")
    xref_pos = sum(len(chunk) for chunk in chunks)
    size = max(bodies) + 1
    xref = [f"xref\n0 {size}\n".encode("latin-1"), b"0000000000 65535 f \n"]
    for number in range(1, size):
        xref.append(f"{offsets[number]:010d} 00000 n \n".encode("latin-1"))
    chunks.extend(xref)
    chunks.append(
        f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1")
    )
    return b"".join(chunks)


class PdfPageTests(unittest.TestCase):
    def test_convert_keeps_one_page_per_physical_page(self) -> None:
        data = simple_multipage_pdf([
            "PageOneAlphaContent",
            "PageTwoBetaContent",
            "PageThreeGammaContent",
        ])
        pages, converter, _version = convert("application/pdf", Path("sample.pdf"), data)
        self.assertEqual(converter, "markitdown-pdf")
        self.assertEqual(len(pages), 3)
        self.assertIn("PageOneAlphaContent", str(pages[0]["markdown"]))
        self.assertIn("PageTwoBetaContent", str(pages[1]["markdown"]))
        self.assertIn("PageThreeGammaContent", str(pages[2]["markdown"]))

    def test_probe_reports_digital_page_count(self) -> None:
        data = simple_multipage_pdf([
            "PageOneAlphaContent",
            "PageTwoBetaContent",
            "PageThreeGammaContent",
        ])
        result = probe("application/pdf", data)
        self.assertEqual(result["pages"], 3)
        self.assertEqual(result["kind"], "digital")
        self.assertGreater(int(result["chars"]), 10)

    def test_pdf_worker_count_scales_up_to_eight(self) -> None:
        self.assertEqual(pdf_worker_count(3), 1)
        self.assertEqual(pdf_worker_count(65), min(8, __import__("os").cpu_count() or 1))

    def test_convert_reports_first_page_before_the_rest(self) -> None:
        data = simple_multipage_pdf([
            "PageOneAlphaContent",
            "PageTwoBetaContent",
            "PageThreeGammaContent",
            "PageFourDeltaContent",
            "PageFiveEpsilonContent",
        ])
        seen: list[int] = []

        def on_page(page: dict[str, object]) -> None:
            seen.append(int(page["pageNumber"]))

        pages, converter, _version = convert("application/pdf", Path("sample.pdf"), data, on_page)
        self.assertEqual(converter, "markitdown-pdf")
        self.assertEqual(len(pages), 5)
        self.assertEqual(seen[0], 1)
        self.assertEqual(sorted(seen), [1, 2, 3, 4, 5])
        self.assertIn("PageOneAlphaContent", str(pages[0]["markdown"]))

    def test_image_only_pdf_is_probed_as_scanned(self) -> None:
        from PIL import Image
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            png = Path(tmp) / "scan.png"
            Image.new("RGB", (240, 160), (30, 30, 30)).save(png)
            output = Path(tmp) / "scan.pdf"
            write_image_only_pdf(png, output)
            result = probe("application/pdf", output.read_bytes())
        self.assertEqual(result["pages"], 1)
        self.assertEqual(result["kind"], "scanned")


if __name__ == "__main__":
    raise SystemExit(unittest.main())


class DuplicatedAstralTests(unittest.TestCase):
    """PowerPoint 导出的公式 PDF 会把单个字形在 ToUnicode 里写成多份。

    例：<0736> <D835DC47D835DC47> 让 𝑇 变成 𝑇𝑇。适配器输出前必须折叠回一份。
    """

    def test_collapses_doubled_and_quadrupled_math_letters(self) -> None:
        self.assertEqual(normalize_duplicated_astral("\U0001D447\U0001D447 = 1"), "\U0001D447 = 1")
        self.assertEqual(
            normalize_duplicated_astral("\U0001D44D\U0001D44D\U0001D44D\U0001D44D = 0"),
            "\U0001D44D = 0",
        )

    def test_keeps_untouched_when_no_duplication(self) -> None:
        for value in ("\U0001D44E + \U0001D44F = 1", "普通中文与 ascii", "", "AA BB"):
            self.assertEqual(normalize_duplicated_astral(value), value)

    def test_only_affects_astral_math_range(self) -> None:
        # BMP 里的重复字母（真实文本可能出现）不能被折叠。
        self.assertEqual(normalize_duplicated_astral("mm 与 TT"), "mm 与 TT")

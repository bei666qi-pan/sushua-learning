"""Regression: a visual page must not force a whole long PDF through the 40-page gate."""

import unittest
from hashlib import sha256
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image

from document_worker.parsers import ParserContext, ParserError
from document_worker.vision import VisualFallback


def text_pdf(count=65, underline=False):
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    kids = []
    for number in range(1, count + 1):
        page_id = len(objects) + 1
        kids.append(f"{page_id} 0 R")
        stream = (
            f"BT /F1 12 Tf 20 100 Td (Question page {number}. Preserve this original.) Tj ET"
        ).encode()
        if underline:
            stream += b" 60 85 m 180 85 l S"
        objects.extend(
            [
                (
                    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] "
                    f"/Resources << /Font << /F1 3 0 R >> >> /Contents {page_id + 1} 0 R >>"
                ).encode(),
                b"<< /Length "
                + str(len(stream)).encode()
                + b" >>\nstream\n"
                + stream
                + b"\nendstream",
            ]
        )
    objects[1] = f"<< /Type /Pages /Count {count} /Kids [{' '.join(kids)}] >>".encode()
    data = b"%PDF-1.4\n"
    offsets = [0]
    for i, obj in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(data)
    data += f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode()
    data += b"".join(f"{o:010d} 00000 n \n".encode() for o in offsets[1:])
    return (
        data + f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    )


class Storage:
    def __init__(self):
        self.objects = {}

    def read(self, key):
        if key not in self.objects:
            raise FileNotFoundError(key)
        return self.objects[key]

    def write(self, key, value):
        self.objects[key] = value


def context(source):
    return ParserContext(
        "trace",
        "workspace",
        "document",
        "version",
        SimpleNamespace(sha256=sha256(source).hexdigest()),
        {},
    )


def recognition():
    return {
        "kind": "text",
        "title": "Scanned exercise",
        "text": "The cell membrane is selectively permeable.",
        "readable": True,
        "confidence": 0.95,
        "uncertainties": [],
        "elements": [],
        "relations": [],
    }, {"provider": "fixture", "model": "fixture"}


class LongPdfTests(unittest.TestCase):
    def test_readable_visual_uncertainty_is_retained_for_review_not_whole_document_failure(self):
        stream = BytesIO()
        Image.new("RGB", (100, 100), "white").save(stream, format="PNG")
        source = stream.getvalue()
        value, invocation = recognition()
        value["uncertainties"] = ["Screenshot detail is unclear; code continues on the next page."]
        with patch.object(VisualFallback, "recognize", return_value=(value, invocation)):
            parsed = VisualFallback(storage=Storage(), providers=[]).parse(
                source, "image/png", context(source)
            )
        self.assertEqual(parsed.routing["reviewPages"][0]["pageNumber"], 1)
        self.assertEqual(parsed.routing["reviewPages"][0]["uncertainties"], value["uncertainties"])
        self.assertIn("待核对", parsed.pages[0]["blocks"][0]["text"])
        self.assertIn("selectively permeable", parsed.pages[0]["blocks"][0]["text"])

    def test_all_65_native_pages_survive_without_paid_recognition(self):
        source = text_pdf()
        with patch.object(
            VisualFallback,
            "recognize",
            side_effect=AssertionError("native text must survive without vision"),
        ):
            parsed = VisualFallback(storage=Storage(), providers=[]).parse(
                source, "application/pdf", context(source)
            )
        self.assertEqual(len(parsed.pages), 65)
        self.assertIn("Question page 65.", parsed.pages[-1]["blocks"][0]["text"])
        self.assertEqual([p["pageNumber"] for p in parsed.pages], list(range(1, 66)))

    def test_fill_blank_underlines_do_not_require_vision(self):
        source = text_pdf(1, underline=True)
        with patch.object(
            VisualFallback, "recognize", side_effect=AssertionError("underline is not a diagram")
        ):
            parsed = VisualFallback(storage=Storage(), providers=[]).parse(
                source, "application/pdf", context(source)
            )
        self.assertIn("Question page 1.", parsed.pages[0]["blocks"][0]["text"])

    def test_41_scanned_pages_resume_after_provider_failure_without_losing_pages(self):
        stream = BytesIO()
        Image.new("RGB", (100, 100), "white").save(
            stream,
            format="PDF",
            save_all=True,
            append_images=[Image.new("RGB", (100, 100), "white") for _ in range(40)],
        )
        source = stream.getvalue()
        storage = Storage()
        service = VisualFallback(storage=storage, providers=[])
        replies = [recognition() for _ in range(3)] + [
            ParserError("vision_provider_unavailable", 503)
        ]
        with (
            patch.object(service, "recognize", side_effect=replies),
            self.assertRaisesRegex(ParserError, "vision_provider_unavailable"),
        ):
            service.parse(source, "application/pdf", context(source))
        with patch.object(service, "recognize", side_effect=[recognition() for _ in range(38)]):
            parsed = service.parse(source, "application/pdf", context(source))
        self.assertEqual(len(parsed.pages), 41)
        self.assertEqual(parsed.pages[-1]["pageNumber"], 41)
        self.assertIn("selectively permeable", parsed.pages[-1]["blocks"][0]["text"])

    def test_mixed_page_keeps_native_question_once_and_retains_diagram(self):
        source = b"mixed fixture"
        value, invocation = recognition()
        native = "1. Original question?\nA. first\nB. second"
        value["text"] = native + "\nDiagram: input flows to output."
        with (
            patch(
                "document_worker.vision.iter_pdf_pages",
                return_value=iter([(native, b"image", 100, 100)]),
            ),
            patch.object(VisualFallback, "recognize", return_value=(value, invocation)),
        ):
            parsed = VisualFallback(storage=Storage(), providers=[]).parse(
                source, "application/pdf", context(source)
            )
        text = parsed.pages[0]["blocks"][0]["text"]
        self.assertEqual(text.count("1. Original question?"), 1)
        self.assertEqual(text.count("A. first"), 1)
        self.assertIn("Diagram: input flows to output.", text)

    def test_long_office_conversion_uses_the_same_complete_page_pipeline(self):
        source = b"office fixture"
        with (
            patch(
                "document_worker.vision.convert_office_pdf", return_value=text_pdf(45), create=True
            ),
            patch.object(
                VisualFallback,
                "recognize",
                side_effect=AssertionError("native pages need no vision"),
            ),
        ):
            parsed = VisualFallback(storage=Storage(), providers=[]).parse(
                source,
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                context(source),
            )
        self.assertEqual(len(parsed.pages), 45)
        self.assertIn("Question page 45.", parsed.pages[-1]["blocks"][0]["text"])

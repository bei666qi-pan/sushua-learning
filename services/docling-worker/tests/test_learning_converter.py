import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from docling.datamodel.base_models import ConversionStatus
from docling_core.types.doc import BoundingBox, DocItemLabel, DoclingDocument, ProvenanceItem, Size
from test_pdf_page_routing import pdf_with_pages

from docling_service.learning_converter import LearningDoclingConverter


class Storage:
    def __init__(self):
        self.values = {}

    def read(self, key):
        if key not in self.values:
            raise FileNotFoundError(key)
        return self.values[key]

    def write(self, key, content):
        self.values[key] = content


class Converter:
    def __init__(self, fail_page=None):
        self.calls = []
        self.fail_page = fail_page

    def convert(self, path, *, page_range):
        number = page_range[0]
        self.calls.append(number)
        if number == self.fail_page:
            self.fail_page = None
            raise TimeoutError("model_timeout")
        doc = DoclingDocument(name="fixture")
        doc.add_page(page_no=number, size=Size(width=612, height=792))
        text = f"Complete source on page {number}"
        doc.add_text(
            label=DocItemLabel.TEXT,
            text=text,
            prov=ProvenanceItem(
                page_no=number,
                charspan=(0, len(text)),
                bbox=BoundingBox(l=0, t=0, r=612, b=792, coord_origin="TOPLEFT"),
            ),
        )
        return SimpleNamespace(status=ConversionStatus.SUCCESS, document=doc)


class LearningConverterTests(unittest.TestCase):
    def test_powerpoint_regions_match_original_top_left_coordinates_including_zero_x(self):
        from pptx import Presentation
        from pptx.util import Inches

        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        slide.shapes.add_textbox(0, Inches(1), Inches(3), Inches(0.5)).text = "Top title"
        converter = LearningDoclingConverter(None, {})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "position.pptx"
            deck.save(str(path))
            content = converter.convert(
                path,
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                authorized=False,
                storage=Storage(),
                prefix="test/",
            )
        bbox = content["texts"][0]["prov"][0]["bbox"]
        self.assertEqual(
            bbox, {"l": 0, "t": 914400, "r": 2743200, "b": 1371600, "coord_origin": "TOPLEFT"}
        )

    def test_retained_image_evidence_keeps_full_resolution_for_small_text_verification(self):
        from io import BytesIO

        from PIL import Image

        storage = Storage()
        original = Image.new("RGB", (3000, 100), "white")
        original.putpixel((2999, 99), (0, 0, 0))
        key = LearningDoclingConverter._save_evidence(
            original, storage, "tenant/w/d/v/conversion/cache/"
        )
        with Image.open(BytesIO(storage.values[key])) as evidence:
            self.assertEqual(evidence.size, (3000, 100))
            self.assertEqual(evidence.getpixel((2999, 99)), (0, 0, 0))
        self.assertTrue(key.startswith("tenant/w/d/v/visual/"))

    def test_scanned_41_pages_resume_only_unfinished_pages_and_keep_last_page(self):
        converter = LearningDoclingConverter(None, {})
        converter.vlm = Converter(fail_page=4)
        storage = Storage()
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "scanned.pdf"
            path.write_bytes(pdf_with_pages([""] * 41))
            with self.assertRaisesRegex(TimeoutError, "model_timeout"):
                converter.convert(
                    path, "application/pdf", authorized=True, storage=storage, prefix="test/"
                )
            result = converter.convert(
                path, "application/pdf", authorized=True, storage=storage, prefix="test/"
            )
        self.assertEqual(converter.vlm.calls, [1, 2, 3, 4] + list(range(4, 42)))
        self.assertEqual(len(result["pages"]), 41)
        self.assertEqual(result["texts"][-1]["text"], "Complete source on page 41")
        self.assertEqual(result["texts"][-1]["prov"][0]["page_no"], 41)

    def test_native_page_preserves_original_code_instead_of_layout_reconstruction(self):
        native = Converter()
        converter = LearningDoclingConverter(native, {})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "original.pdf"
            path.write_bytes(pdf_with_pages(['1. Original code: String s="a"; Which value?']))
            result = converter.convert(
                path, "application/pdf", authorized=False, storage=Storage(), prefix="test/"
            )
        self.assertIn('String s="a";', result["texts"][0]["text"])
        self.assertNotIn("Complete source", result["texts"][0]["text"])
        self.assertEqual(native.calls, [], "plain text pages do not need a layout model")

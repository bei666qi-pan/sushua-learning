import unittest

from docling_core.types.doc import DocItemLabel, DoclingDocument, TableCell, TableData
from docling_core.types.doc.document import PictureDescriptionData

from docling_service.learning_content import learning_content


class LearningContentTests(unittest.TestCase):
    def test_visual_content_preserves_structured_regions_independent_of_markdown(self):
        from docling_core.types.doc import BoundingBox, ProvenanceItem, Size

        from docling_service.learning_content import visual_page_content

        for origin, top, bottom in [("TOPLEFT", 100, 300), ("BOTTOMLEFT", 700, 500)]:
            with self.subTest(origin=origin):
                doc = DoclingDocument(name="structured")
                doc.add_page(page_no=65, size=Size(width=1200, height=800))
                doc.add_text(label=DocItemLabel.TEXT, text="**正文**", prov=ProvenanceItem(
                    page_no=65, charspan=(0, 6),
                    bbox=BoundingBox(l=50, t=top, r=400, b=bottom, coord_origin=origin),
                ))
                entry = visual_page_content(doc)["texts"][0]
                self.assertEqual(entry["text"], "**正文**")
                self.assertEqual(entry["prov"][0]["bbox"], {
                    "l": 50, "t": top, "r": 400, "b": bottom, "coord_origin": origin,
                })

    def test_visual_content_falls_back_only_for_missing_or_invalid_regions(self):
        from docling_core.types.doc import BoundingBox, ProvenanceItem, Size

        from docling_service.learning_content import visual_page_content

        doc = DoclingDocument(name="fallback")
        doc.add_page(page_no=65, size=Size(width=1200, height=800))
        doc.add_text(label=DocItemLabel.TEXT, text="没有坐标")
        doc.add_text(label=DocItemLabel.TEXT, text="越界坐标", prov=ProvenanceItem(
            page_no=65, charspan=(0, 4),
            bbox=BoundingBox(l=50, t=0, r=1400, b=900, coord_origin="TOPLEFT"),
        ))
        for entry in visual_page_content(doc)["texts"]:
            self.assertEqual(entry["prov"][0]["page_no"], 65)
            self.assertEqual(entry["prov"][0]["bbox"], {
                "l": 0, "t": 0, "r": 1200, "b": 800, "coord_origin": "TOPLEFT",
            })

    def test_markdown_vlm_without_spatial_boxes_uses_honest_whole_page_provenance(self):
        from docling_core.types.doc import BoundingBox, ProvenanceItem, Size

        from docling_service.learning_content import visual_page_content

        doc = DoclingDocument(name="image")
        doc.add_page(page_no=65, size=Size(width=1200, height=800))
        doc.add_text(
            label=DocItemLabel.TEXT,
            text="末页正文",
            prov=ProvenanceItem(
                page_no=65,
                charspan=(0, 4),
                bbox=BoundingBox(l=0, t=0, r=0, b=0, coord_origin="TOPLEFT"),
            ),
        )
        result = visual_page_content(doc)
        self.assertEqual(
            result["texts"][0]["prov"][0]["bbox"],
            {"l": 0, "t": 0, "r": 1200, "b": 800, "coord_origin": "TOPLEFT"},
        )
        self.assertEqual(result["texts"][0]["prov"][0]["page_no"], 65)
        self.assertEqual(result["texts"][0]["confidence"], 0)

    def test_picture_evidence_survives_as_a_learning_resource_after_original_expiry(self):
        doc = DoclingDocument(name="figure")
        picture = doc.add_picture(
            annotations=[PictureDescriptionData(text="图内数据：甲为3", provenance="minimax")]
        )
        key = "tenant/w/d/v/visual/" + "a" * 64 + ".png"
        result = learning_content(doc, picture_keys={picture.self_ref: key})
        self.assertEqual(result["texts"][0]["imageObjectKey"], key)
        self.assertEqual(result["texts"][0]["confidence"], 0)

    def test_retains_order_numbered_questions_tables_and_cloud_picture_text(self):
        doc = DoclingDocument(name="material")
        doc.add_list_item(text="原题是什么？", marker="143.", enumerated=True)
        doc.add_table(
            data=TableData(
                num_rows=1,
                num_cols=1,
                table_cells=[
                    TableCell(
                        text="表内证据",
                        start_row_offset_idx=0,
                        end_row_offset_idx=1,
                        start_col_offset_idx=0,
                        end_col_offset_idx=1,
                    )
                ],
            )
        )
        doc.add_picture(
            annotations=[
                PictureDescriptionData(text="图表：甲为 3，乙为 5。", provenance="minimax")
            ]
        )
        doc.add_text(label=DocItemLabel.CODE, text="if (ok) {\n    run();\n}")
        result = learning_content(doc)
        texts = [item["text"] for item in result["texts"]]
        self.assertEqual(texts[0], "143. 原题是什么？")
        self.assertIn("表内证据", texts[1])
        self.assertEqual(texts[2], "图表：甲为 3，乙为 5。")
        self.assertIn("\n    run();", texts[3])
        self.assertEqual(result["pictures"], [])
        self.assertEqual(result["tables"], [])

    def test_unrecognized_picture_is_never_silently_discarded(self):
        doc = DoclingDocument(name="unread")
        doc.add_text(label=DocItemLabel.TEXT, text="可读正文")
        doc.add_picture()
        with self.assertRaisesRegex(ValueError, "docling_picture_unresolved"):
            learning_content(doc)

    def test_completed_units_resume_without_reconverting_and_corrupt_cache_is_rejected(self):
        from docling_service.learning_content import resume_conversion

        store = {}

        class Storage:
            def read(self, key):
                if key not in store:
                    raise FileNotFoundError(key)
                return store[key]

            def write(self, key, value):
                store[key] = value

        calls = []

        def convert():
            calls.append(1)
            return {"texts": [{"text": "末页内容"}], "pages": {"65": {}}}

        value = resume_conversion(Storage(), "source-page-65", convert)
        self.assertEqual(resume_conversion(Storage(), "source-page-65", convert), value)
        self.assertEqual(len(calls), 1)
        store["source-page-65"] = b'{"result": {"texts": []}, "sha256": "bad"}'
        with self.assertRaisesRegex(ValueError, "docling_checkpoint_invalid"):
            resume_conversion(Storage(), "source-page-65", convert)

    def test_pdf_backend_restores_literal_code_characters_lost_by_layout_spacing(self):
        import pypdfium2 as pdfium
        from docling.backend.pypdfium2_backend import PyPdfiumPageBackend
        from docling_core.types.doc import BoundingBox, ProvenanceItem
        from test_pdf_page_routing import pdf_with_pages

        from docling_service.learning_content import restore_native_text

        doc = DoclingDocument(name="original")
        item = doc.add_text(
            label=DocItemLabel.TEXT,
            text='String s=" a ";',
            prov=ProvenanceItem(
                page_no=1,
                charspan=(0, 15),
                bbox=BoundingBox(l=0, t=0, r=612, b=792, coord_origin="TOPLEFT"),
            ),
        )
        pdf = pdfium.PdfDocument(pdf_with_pages(['String s="a";']))
        backend = PyPdfiumPageBackend(pdf, "fixture", 0)
        try:
            restore_native_text(doc, backend)
            self.assertEqual(item.text.strip(), 'String s="a";')
            self.assertEqual(item.prov[0].charspan, (0, len(item.text)))
        finally:
            backend.unload()
            pdf.close()

    def test_native_page_uses_complete_original_text_once_even_if_layout_regions_overlap(self):
        from docling_core.types.doc import Size

        from docling_service.learning_content import native_page_content

        doc = DoclingDocument(name="native")
        doc.add_page(page_no=1, size=Size(width=600, height=800))
        doc.add_text(label=DocItemLabel.TEXT, text="87. duplicated region")
        doc.add_text(label=DocItemLabel.TEXT, text="86. grouped region 87. duplicated region")
        raw = "86. Original one?\nA) one B) two\n87. Original two?\nA) two B) three"
        content = native_page_content(doc, raw, 1)
        text = "\n".join(item["text"] for item in content["texts"])
        self.assertEqual(text, raw)
        self.assertEqual(text.count("87."), 1)

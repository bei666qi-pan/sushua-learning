"""Docling native structure plus its remote VLM, with durable page/image units."""

from __future__ import annotations

from collections.abc import Mapping
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium  # type: ignore[import-untyped]
from docling.backend.pypdfium2_backend import PyPdfiumPageBackend
from docling.datamodel.base_models import ConversionStatus, DocumentStream, InputFormat
from docling.datamodel.pipeline_options import VlmPipelineOptions
from docling.document_converter import (
    DocumentConverter,
    ImageFormatOption,
    PdfFormatOption,
    PowerpointFormatOption,
)
from docling.pipeline.vlm_pipeline import VlmPipeline
from docling_core.types.doc import (
    BoundingBox,
    CoordOrigin,
    DescriptionMetaField,
    DoclingDocument,
    PictureMeta,
)
from PIL import Image

from .cloud import cloud_options
from .learning_content import (
    learning_content,
    native_page_content,
    resume_conversion,
    visual_page_content,
)
from .powerpoint_backend import TopLeftPowerpointBackend


class LearningDoclingConverter:
    def __init__(self, native: DocumentConverter | None, environment: Mapping[str, str]):
        self.native = native
        self.office = DocumentConverter(
            format_options={
                InputFormat.PPTX: PowerpointFormatOption(backend=TopLeftPowerpointBackend)
            }
        )
        self.options = cloud_options(environment, authorized=True)
        self.vlm: DocumentConverter | None = None
        if self.options:
            options = VlmPipelineOptions(enable_remote_services=True, vlm_options=self.options[1])
            self.vlm = DocumentConverter(
                format_options={
                    InputFormat.PDF: PdfFormatOption(
                        pipeline_cls=VlmPipeline, pipeline_options=options
                    ),
                    InputFormat.IMAGE: ImageFormatOption(
                        pipeline_cls=VlmPipeline, pipeline_options=options
                    ),
                }
            )
        model = self.options[1].params["model"] if self.options else "local"
        self.version = sha256(f"docling-learning-v7:{model}".encode()).hexdigest()[:16]

    def convert(
        self, path: Path, mime: str, *, authorized: bool, storage: Any, prefix: str
    ) -> dict[str, Any]:
        prefix = f"{prefix}conversion/{self.version}/"
        if mime == "application/pdf":
            pdf = pdfium.PdfDocument(path)
            try:
                count = len(pdf)
                if count < 1 or count > 200:
                    raise ValueError("docling_page_limit")
                pages: dict[str, Any] = {}
                texts: list[dict[str, Any]] = []
                for number in range(1, count + 1):

                    def convert_page(number: int = number) -> dict[str, Any]:
                        backend = PyPdfiumPageBackend(pdf, path.name, number - 1)
                        try:
                            size = backend.get_size()
                            bounds = BoundingBox(
                                l=0,
                                t=0,
                                r=size.width,
                                b=size.height,
                                coord_origin=CoordOrigin.TOPLEFT,
                            )
                            native_text = backend.get_text_in_rect(bounds).replace("\r\n", "\n")
                            has_visual = backend.has_content_in(
                                bbox=bounds, chars=False, shapes=True, bitmaps=True
                            )
                        finally:
                            backend.unload()
                        if len(native_text.strip()) < 24:
                            self._require_vision(authorized)
                            assert self.vlm is not None
                            result = self.vlm.convert(path, page_range=(number, number))
                            document = self._successful(result)
                        elif has_visual is False:
                            # Docling's backend has proven this page contains only
                            # native text; layout inference cannot add evidence.
                            document = DoclingDocument(name=path.name)
                            document.add_page(page_no=number, size=size)
                        else:
                            if self.native is None:
                                raise ValueError("pdf_models_unavailable")
                            result = self.native.convert(path, page_range=(number, number))
                            document = self._successful(result)
                        keys = self._pictures(
                            document, authorized, storage, f"{prefix}page-{number}-"
                        )
                        content = (
                            native_page_content(document, native_text, number, picture_keys=keys)
                            if len(native_text.strip()) >= 24
                            else visual_page_content(document)
                        )
                        if len(native_text.strip()) < 24:
                            page = pdf[number - 1]
                            try:
                                bitmap = page.render(scale=2)
                                try:
                                    key = self._save_evidence(bitmap.to_pil(), storage, prefix)
                                finally:
                                    bitmap.close()
                            finally:
                                page.close()
                            for item in content["texts"]:
                                item.update(imageObjectKey=key, confidence=0)
                        return content

                    part = resume_conversion(storage, f"{prefix}page-{number}.json", convert_page)
                    if str(number) not in part["pages"]:
                        raise ValueError("docling_invalid_provenance")
                    pages[str(number)] = part["pages"][str(number)]
                    texts.extend(part["texts"])
                return {
                    "schema_name": "DoclingDocument",
                    "pages": pages,
                    "texts": texts,
                    "pictures": [],
                    "tables": [],
                    "key_value_items": [],
                    "form_items": [],
                }
            finally:
                pdf.close()
        if mime.startswith("image/"):
            self._require_vision(authorized)
            assert self.vlm is not None
            content = resume_conversion(
                storage,
                f"{prefix}image.json",
                lambda: visual_page_content(self._successful(self.vlm.convert(path))),
            )
            with Image.open(path) as original:
                key = self._save_evidence(original, storage, prefix)
            for item in content["texts"]:
                item.update(imageObjectKey=key, confidence=0)
            return content
        # Preserve Office's native tree (including its tables and slide provenance).
        native = resume_conversion(
            storage,
            f"{prefix}native.json",
            lambda: self._successful(self.office.convert(path)).export_to_dict(),
        )
        document = DoclingDocument.model_validate(native)
        keys = self._pictures(document, authorized, storage, prefix)
        return learning_content(document, picture_keys=keys)

    def _pictures(
        self, document: DoclingDocument, authorized: bool, storage: Any, prefix: str
    ) -> dict[str, str]:
        keys: dict[str, str] = {}
        for index, picture in enumerate(document.pictures):
            self._require_vision(authorized)
            image = picture.get_image(document)
            if image is None:
                raise ValueError("docling_picture_unresolved")
            data = BytesIO()
            image.save(data, format="PNG")
            encoded = data.getvalue()

            def describe(encoded: bytes = encoded) -> dict[str, Any]:
                assert self.vlm is not None
                result = self._successful(
                    self.vlm.convert(DocumentStream(name="picture.png", stream=BytesIO(encoded)))
                )
                text = result.export_to_markdown()
                if not text.strip():
                    raise ValueError("docling_picture_unresolved")
                return {"text": text}

            result = resume_conversion(
                storage, f"{prefix}picture-{index}-{sha256(encoded).hexdigest()}.json", describe
            )
            if picture.meta is None:
                picture.meta = PictureMeta()
            picture.meta.description = DescriptionMetaField(text=result["text"])
            keys[picture.self_ref] = self._save_evidence(image, storage, prefix)
        return keys

    @staticmethod
    def _save_evidence(image: Any, storage: Any, prefix: str) -> str:
        preview = image.copy()
        try:
            data = BytesIO()
            preview.save(data, format="PNG", optimize=True)
            encoded = data.getvalue()
        finally:
            preview.close()
        key = f"{prefix.split('conversion/', 1)[0]}visual/{sha256(encoded).hexdigest()}.png"
        storage.write(key, encoded)
        return key

    def _require_vision(self, authorized: bool) -> None:
        if not authorized:
            raise ValueError("vision_consent_required")
        if self.vlm is None:
            raise ValueError("docling_cloud_unavailable")

    @staticmethod
    def _successful(result: Any) -> DoclingDocument:
        if result.status != ConversionStatus.SUCCESS:
            raise ValueError("document_conversion_partial")
        return result.document

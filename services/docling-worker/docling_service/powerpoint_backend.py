"""Compatibility boundary for Docling 2.124's PowerPoint coordinate origin.

PowerPoint positions use a top-left origin. The upstream backend currently labels
those same values BOTTOMLEFT, which mirrors source regions vertically. Keep the
native parser and correct only its provenance construction from the same shape.
"""

from typing import Any

from docling.backend.mspowerpoint_backend import MsPowerpointDocumentBackend
from docling_core.types.doc import BoundingBox, CoordOrigin, ProvenanceItem, Size

_DEFAULT_SLIDE_SIZE = Size(width=1, height=1)


class TopLeftPowerpointBackend(MsPowerpointDocumentBackend):
    def _generate_prov(
        self, shape: Any, slide_ind: int, text: str = "", slide_size: Size = _DEFAULT_SLIDE_SIZE
    ) -> ProvenanceItem:
        if None not in (shape.left, shape.top, shape.width, shape.height):
            left, top, width, height = shape.left, shape.top, shape.width, shape.height
        else:
            left, top, width, height = 0, 0, slide_size.width, slide_size.height
        return ProvenanceItem(
            page_no=slide_ind + 1,
            charspan=(0, len(text)),
            bbox=BoundingBox(
                l=left, t=top, r=left + width, b=top + height, coord_origin=CoordOrigin.TOPLEFT
            ),
        )

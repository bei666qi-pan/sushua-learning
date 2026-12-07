"""Translate Docling's document tree to the portable, source-located learning IR.

Parsing, table serialization and image recognition remain Docling responsibilities.
This bridge preserves reading order, original numbering and multiline code.
"""

from __future__ import annotations

from typing import Any

from docling_core.types.doc import DoclingDocument, ListItem, PictureItem, TableItem, TextItem


def learning_content(
    document: DoclingDocument, *, picture_keys: dict[str, str] | None = None
) -> dict[str, Any]:
    output = document.export_to_dict()
    texts: list[dict[str, Any]] = []
    for item, _level in document.iterate_items(with_groups=False, traverse_pictures=False):
        label = "text"
        if isinstance(item, TableItem):
            text = item.export_to_markdown(doc=document)
            label = "table"
        elif isinstance(item, PictureItem):
            description = item.meta.description if item.meta else None
            text = (
                description.text
                if description
                else "\n".join(
                    str(getattr(a, "text", ""))
                    for a in item.annotations
                    if getattr(a, "kind", None) == "description"
                )
            )
            if not text.strip():
                raise ValueError("docling_picture_unresolved")
            label = "picture"
        elif isinstance(item, TextItem):
            text = item.text
            label = item.label.value
            if (
                isinstance(item, ListItem)
                and item.enumerated
                and item.marker
                and not text.lstrip().startswith(item.marker)
            ):
                text = f"{item.marker} {text}"
        else:
            raise ValueError("docling_unsupported_structure")
        if not text.strip():
            continue
        evidence: dict[str, Any] = {}
        if isinstance(item, PictureItem):
            evidence = {"confidence": 0}
            if picture_keys and item.self_ref in picture_keys:
                evidence["imageObjectKey"] = picture_keys[item.self_ref]
        # A Docling paragraph can span pages. Keep the exact page-local text and bounds.
        provenance = item.prov
        if len(provenance) > 1:
            for prov in provenance:
                start, end = prov.charspan
                if not 0 <= start < end <= len(text):
                    raise ValueError("docling_invalid_provenance")
                part = text[start:end]
                entry = prov.model_dump(mode="json")
                entry["charspan"] = [0, len(part)]
                texts.append({"text": part, "label": label, "prov": [entry], **evidence})
        else:
            entries = [p.model_dump(mode="json") for p in provenance]
            for entry in entries:
                entry["charspan"] = [0, len(text)]
            texts.append(
                {
                    "text": text,
                    "label": label,
                    "prov": entries,
                    **evidence,
                    **({"level": item.level} if hasattr(item, "level") else {}),
                }
            )
    output["texts"] = texts
    # These collections are represented in full in the ordered text entries above.
    for collection in ("tables", "pictures", "key_value_items", "form_items"):
        output[collection] = []
    return output


def resume_conversion(storage: Any, key: str, convert: Any) -> dict[str, Any]:
    """Only a complete, integrity-checked unit can be reused after worker recovery."""
    import json
    from hashlib import sha256

    def encoded(value: Any) -> bytes:
        return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()

    try:
        raw = storage.read(key)
    except FileNotFoundError:
        raw = None
    if raw is not None:
        try:
            cached = json.loads(raw)
            result = cached["result"]
            if (
                not isinstance(result, dict)
                or sha256(encoded(result)).hexdigest() != cached["sha256"]
            ):
                raise ValueError("docling_checkpoint_invalid")
            return result
        except (KeyError, TypeError, ValueError) as error:
            raise ValueError("docling_checkpoint_invalid") from error
    result = convert()
    storage.write(key, encoded({"result": result, "sha256": sha256(encoded(result)).hexdigest()}))
    return result


def visual_page_content(document: DoclingDocument) -> dict[str, Any]:
    """Use structured provenance; Markdown without valid bounds cites the full page."""
    content = learning_content(document)
    if len(content["pages"]) != 1:
        raise ValueError("docling_invalid_provenance")
    page = next(iter(content["pages"].values()))
    size = page["size"]
    for item in content["texts"]:
        item["confidence"] = 0
        provenance = item.get("prov", [])
        if len(provenance) == 1 and _valid_page_region(provenance[0], page):
            continue
        item["prov"] = [
            {
                "page_no": page["page_no"],
                "charspan": [0, len(item["text"])],
                "bbox": {
                    "l": 0,
                    "t": 0,
                    "r": size["width"],
                    "b": size["height"],
                    "coord_origin": "TOPLEFT",
                },
            }
        ]
    return content


def _valid_page_region(provenance: dict[str, Any], page: dict[str, Any]) -> bool:
    from math import isfinite

    if provenance.get("page_no") != page["page_no"]:
        return False
    bbox = provenance.get("bbox", {})
    coordinates = [bbox.get(key) for key in ("l", "t", "r", "b")]
    if any(not isinstance(value, (int, float)) or not isfinite(value) for value in coordinates):
        return False
    left, top, right, bottom = coordinates
    if bbox.get("coord_origin") == "BOTTOMLEFT":
        top, bottom = page["size"]["height"] - top, page["size"]["height"] - bottom
    elif bbox.get("coord_origin") != "TOPLEFT":
        return False
    return bool(
        0 <= left < right <= page["size"]["width"]
        and 0 <= top < bottom <= page["size"]["height"]
    )


def restore_native_text(document: DoclingDocument, backend: Any) -> None:
    """Use Docling's PDF backend for exact characters within its detected regions.

    Layout token joining is useful for prose, but changes code literals and can
    join multiple numbered questions. Native source characters are authoritative.
    """
    for item in document.texts:
        if len(item.prov) != 1:
            continue
        prov = item.prov[0]
        native = backend.get_text_in_rect(prov.bbox)
        if native.strip():
            item.text = native.replace("\r\n", "\n").replace("\r", "\n")
            item.orig = item.text
            prov.charspan = (0, len(item.text))


def native_page_content(
    document: DoclingDocument, text: str, number: int, *, picture_keys: dict[str, str] | None = None
) -> dict[str, Any]:
    """The complete native page is the authority; layout regions can overlap.

    Docling still supplies page structure and recognized figures/tables. Those
    supplements do not replace or reorder any characters in the original page.
    """
    content = learning_content(document, picture_keys=picture_keys)
    page = content["pages"][str(number)]
    size = page["size"]
    native = {
        "text": text,
        "label": "text",
        "prov": [
            {
                "page_no": number,
                "charspan": [0, len(text)],
                "bbox": {
                    "l": 0,
                    "t": 0,
                    "r": size["width"],
                    "b": size["height"],
                    "coord_origin": "TOPLEFT",
                },
            }
        ],
    }
    content["texts"] = [native] + [
        item for item in content["texts"] if item["label"] in {"picture", "table"}
    ]
    return content

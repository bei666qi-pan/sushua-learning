"""Generic PDF fixtures: image-only scan wrapper and first-page extract."""
from __future__ import annotations

import argparse
from pathlib import Path


def write_image_only_pdf(image: Path, output: Path) -> None:
    from PIL import Image
    page = Image.open(image).convert("RGB")
    output.parent.mkdir(parents=True, exist_ok=True)
    page.save(output, "PDF", resolution=150)


def write_first_page(source: Path, output: Path) -> None:
    from pypdf import PdfReader, PdfWriter
    reader = PdfReader(str(source), strict=False)
    if not reader.pages:
        raise ValueError("empty_pdf")
    writer = PdfWriter()
    writer.add_page(reader.pages[0])
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("wb") as handle:
        writer.write(handle)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=("image-only", "first-page"), required=True)
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    source = Path(args.input)
    output = Path(args.output)
    if not source.is_file():
        raise SystemExit("missing_input")
    if args.mode == "image-only":
        write_image_only_pdf(source, output)
    else:
        write_first_page(source, output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

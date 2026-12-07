"""Rasterize one already-selected page locally. Never expands OCR page selection."""
import sys
import pypdfium2 as pdfium
pdf = pdfium.PdfDocument(sys.argv[1])
try:
    number = int(sys.argv[3]) if len(sys.argv)>3 else 1
    if number<1 or number>len(pdf):
        raise ValueError('invalid_page_number')
    page = pdf[number-1]
    try:
        width, height = page.get_size()
        scale = min(3.0, 4096 / max(width, height))
        bitmap = page.render(scale=scale)
        try:
            bitmap.to_pil().save(sys.argv[2], format='PNG', optimize=True)
        finally:
            bitmap.close()
    finally:
        page.close()
finally:
    pdf.close()

"""Preserve ruled PDF table cells using pdfplumber's existing table finder."""
from collections import Counter
import unicodedata


class TableScriptUncertain(ValueError):
    """A known script glyph could not be safely mapped to a table cell."""


def native_table_text(page, native_text, script_glyphs=()):
    try:
        def meaningful(table):
            if len(table.rows)<2 or len(table.columns)<2:
                return False
            rows=table.extract()
            cells=[cell for row in rows for cell in row]
            populated=sum(bool(str(cell or '').strip()) for cell in cells)
            # Coordinate grids and graph paper have many empty cells. Keeping
            # them as figures prevents thousands of synthetic Markdown cells.
            return populated>=max(4,len(cells)*.15)
        tables = [table for table in page.find_tables() if meaningful(table)]
        if not tables:
            return None
        cells = set(cell for table in tables for row in table.rows for cell in row.cells if cell)
        # Keep pdfplumber's existing table and cell ordering. Only correct a
        # script digit when PDFium's independently validated glyph position
        # matches exactly one pdfplumber character and remains in the same cell.
        corrections = []
        for script in script_glyphs:
            x = (script['x0'] + script['x1']) / 2
            y = (script['top'] + script['bottom']) / 2
            matches = [char for char in page.chars
                       if char.get('text') == script['original']
                       and abs((char['x0']+char['x1'])/2-x) <= 1
                       and char['top']-1 <= y <= char['bottom']+1]
            if len(matches) != 1 or any(item[0] is matches[0] for item in corrections):
                raise TableScriptUncertain('script_glyph_not_unique')
            char = matches[0]
            cx, cy = (char['x0']+char['x1'])/2, (char['top']+char['bottom'])/2
            before = {cell for cell in cells if cell[0] <= cx < cell[2] and cell[1] <= cy < cell[3]}
            shifted = cy + script['rise']
            after = {cell for cell in cells if cell[0] <= cx < cell[2] and cell[1] <= shifted < cell[3]}
            if before != after:
                raise TableScriptUncertain('script_glyph_cell_changed')
            corrections.append((char, script))
        for char, script in corrections:
            char['text'] = script['text']
            for field in ('top', 'bottom', 'doctop'):
                if field in char:
                    char[field] += script['rise']
        def outside_cells(obj):
            if obj.get('object_type') != 'char':
                return False
            x, y = (obj['x0']+obj['x1'])/2, (obj['top']+obj['bottom'])/2
            return not any(left <= x < right and top <= y < bottom for left, top, right, bottom in cells)
        chunks, content = [], []
        # Keep captions, footers and text that does not belong to a detected cell.
        for line in page.filter(outside_cells).extract_text_lines():
            text = line['text'];content.append(text)
            chunks.append((line['top'], line['x0'], text))
        for table in tables:
            rows = [[str(cell or '').replace('\n', ' ').strip() for cell in row]
                    for row in table.extract()]
            if not rows:
                continue
            content.extend(cell for row in rows for cell in row)
            def markdown_row(row):
                return '| ' + ' | '.join(cell.replace('\\', '\\\\').replace('|', '\\|') for cell in row) + ' |'
            markdown = [markdown_row(rows[0]), markdown_row(['---'] * len(rows[0]))]
            markdown.extend(markdown_row(row) for row in rows[1:])
            chunks.append((table.bbox[1], table.bbox[0], '\n'.join(markdown)))
        canonical = lambda text: Counter(''.join(unicodedata.normalize('NFKC', text).split()))
        # Never trade source characters for table formatting or publish duplicate text.
        if canonical('\n'.join(content)) != canonical(native_text):
            return None
        return '\n\n'.join(text for _, _, text in sorted(chunks))
    except TableScriptUncertain:
        raise
    except Exception:
        return None
    finally:
        page.close()

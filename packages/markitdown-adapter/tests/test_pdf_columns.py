import io
import re
import sys
import tempfile
import unittest
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import NameObject, DictionaryObject, DecodedStreamObject

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from sushua_markitdown.page_analysis import inspect
from sushua_markitdown.convert import convert

LEFT = ['Left chapter water. In standard', 'pressure pure water freezes at',
        'zero degrees Celsius. Mass over', 'volume defines material density.']
RIGHT = ['Right chapter photosynthesis. Its', 'raw materials are carbon dioxide',
         'and water. Sunlight becomes', 'chemical energy stored in plants.']

def fixture(left=LEFT, right=RIGHT, spanning=False):
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    font = DictionaryObject({NameObject('/Type'): NameObject('/Font'),
                             NameObject('/Subtype'): NameObject('/Type1'),
                             NameObject('/BaseFont'): NameObject('/Helvetica')})
    page[NameObject('/Resources')] = DictionaryObject({NameObject('/Font'): DictionaryObject({NameObject('/F1'): writer._add_object(font)})})
    # Interleave the drawing stream too: correct order must come from the layout.
    commands = []
    if spanning:
        commands.append('BT /F1 12 Tf 1 0 0 1 36 750 Tm (A full width educational heading above both independent columns) Tj ET')
    for index, (a, b) in enumerate(zip(left, right)):
        for x, text in [(36, a), (330, b)]:
            commands.append(f'BT /F1 8 Tf 1 0 0 1 {x} {700-index*20} Tm ({text}) Tj ET')
    stream = DecodedStreamObject()
    stream.set_data('\n'.join(commands).encode())
    page[NameObject('/Contents')] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()

class PdfColumnsTests(unittest.TestCase):
    def test_native_columns_keep_wrapped_facts_together(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'columns.pdf'
            path.write_bytes(fixture(spanning=True))
            text = inspect(str(path))[0]['layoutText']
        self.assertIsNotNone(text)
        compact = re.sub(r'\s', '', text)
        self.assertIn(''.join(LEFT).replace(' ', ''), compact)
        self.assertIn(''.join(RIGHT).replace(' ', ''), compact)
        self.assertLess(text.index('full width educational heading'), text.index('Left chapter'))
        self.assertLess(text.index('volume defines'), text.index('Right chapter'))

    def test_full_layout_columns_keep_wrapped_facts_together(self):
        content = fixture()
        text = convert('application/pdf', Path('columns.pdf'), content)[0][0]['markdown']
        compact = re.sub(r'\s', '', text)
        self.assertIn(''.join(LEFT).replace(' ', ''), compact)
        self.assertIn(''.join(RIGHT).replace(' ', ''), compact)

    def test_short_table_cells_remain_in_row_order(self):
        left = ['Water', 'Chloroplast', 'Producer', 'Energy']
        right = ['100 Celsius', 'Photosynthesis', 'Green plant', 'One direction']
        text = convert('application/pdf', Path('table.pdf'), fixture(left, right))[0][0]['markdown']
        self.assertLess(text.index('100 Celsius'), text.index('Chloroplast'))
        self.assertLess(text.index('Photosynthesis'), text.index('Producer'))

if __name__ == '__main__':
    unittest.main()

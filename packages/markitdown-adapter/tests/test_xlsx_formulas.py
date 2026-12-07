import io
import sys
import unittest
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from sushua_markitdown.convert import convert_xlsx_sheets


def fixture(cached=False):
    workbook = Workbook()
    first = workbook.active
    first.title = '水的性质'
    first.merge_cells('A1:C1')
    first['A1'] = '标准大气压下纯水的沸点是100摄氏度'
    first['A2'] = '实验甲'
    first['B2'] = 10
    first['A3'] = '实验乙'
    first['B3'] = 20
    first['A4'] = '合计'
    first['B4'] = '=SUM(B2:B3)'
    workbook.create_sheet('光合作用')['A1'] = '绿色植物在叶绿体内进行光合作用'
    stream = io.BytesIO()
    workbook.save(stream)
    if not cached:
        return stream.getvalue()
    out = io.BytesIO()
    with ZipFile(stream) as source, ZipFile(out, 'w', ZIP_DEFLATED) as target:
        for name in source.namelist():
            value = source.read(name)
            if name == 'xl/worksheets/sheet1.xml':
                value = value.replace(b'<f>SUM(B2:B3)</f><v></v>', b'<f>SUM(B2:B3)</f><v>30</v>')
            target.writestr(name, value)
    return out.getvalue()


class XlsxFormulaTests(unittest.TestCase):
    def test_uncached_formulas_are_preserved_instead_of_silently_blank(self):
        pages = convert_xlsx_sheets(fixture())
        self.assertIn('=SUM(B2:B3)', pages[0]['markdown'])
        self.assertEqual([page['pageNumber'] for page in pages], [1, 2])
        self.assertIn('100摄氏度', pages[0]['markdown'])
        self.assertIn('叶绿体', pages[1]['markdown'])

    def test_cached_formula_values_are_preferred_without_recalculation(self):
        pages = convert_xlsx_sheets(fixture(cached=True))
        self.assertIn('| 合计 | 30 |', pages[0]['markdown'])
        self.assertNotIn('=SUM(B2:B3)', pages[0]['markdown'])


if __name__ == '__main__':
    unittest.main()

import re
import sys
import unicodedata
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from sushua_markitdown.page_analysis import inspect, positioned_native_text
from sushua_markitdown.convert import convert
import pypdfium2 as pdfium
from test_pdf_columns import fixture

FIXTURE = Path(__file__).parent / 'fixtures' / 'tencent-doc-font-metrics.pdf'

def compact(text):
    return re.sub(r'\s', '', unicodedata.normalize('NFKC', text))

class PdfFontMetricsTests(unittest.TestCase):
    # This synthetic DOC was converted by the real supplier. Its embedded font
    # declares 221pt and Latin loose boxes span several actual 11pt text rows.
    # The visible PDF is correct; text origins preserve the actual baselines.
    def assert_facts_and_originals(self, pages):
        first = compact(pages[0])
        self.assertIn(compact('F01：水的化学式是 H2O，每个水分子由两个氢原子和一个氧原子组成。'), first)
        self.assertIn(compact('F02：在标准大气压下，纯水的凝固点是 0 摄氏度。'), first)
        self.assertIn(compact('F03：在标准大气压下，纯水的沸点是 100 摄氏度。'), first)
        last = compact(pages[3])
        for question in [
            '在标准大气压下，纯水的沸点是多少？ A. 0 摄氏度 B. 50 摄氏度 C. 100 摄氏度 D. 200 摄氏度 答案：C（100 摄氏度）',
            '绿色植物进行光合作用的主要场所是什么？ A. 叶绿体 B. 细胞核 C. 液泡 D. 细胞壁 答案：A（叶绿体）',
            '生态系统中绿色植物通常属于哪一类生物？ A. 分解者 B. 初级消费者 C. 生产者 D. 次级消费者 答案：C（生产者）',
        ]:
            self.assertIn(compact(question), last)

    def test_native_real_supplier_pdf_preserves_rows_and_values(self):
        pages = inspect(str(FIXTURE))
        self.assertEqual([p['status'] for p in pages], ['native'] * 4)
        self.assertTrue(all(p['layoutText'] for p in pages))
        self.assert_facts_and_originals([p['layoutText'] for p in pages])

    def test_full_real_supplier_pdf_preserves_rows_and_values(self):
        pages, _, _ = convert('application/pdf', FIXTURE, FIXTURE.read_bytes())
        self.assert_facts_and_originals([p['markdown'] for p in pages])

    def test_ordinary_punctuation_does_not_trigger_font_metric_repair(self):
        pdf = pdfium.PdfDocument(fixture())
        page = pdf[0]
        textpage = page.get_textpage()
        try:
            self.assertIsNone(positioned_native_text(textpage, *page.get_size(),
                textpage.get_text_bounded(), require_metric_repair=True))
        finally:
            textpage.close()
            page.close()
            pdf.close()

if __name__ == '__main__':
    unittest.main()

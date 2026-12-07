import io,sys,tempfile,unittest
from unittest.mock import patch
from types import SimpleNamespace
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from sushua_markitdown.page_analysis import inspect
from pypdf import PdfWriter
from pypdf.generic import NameObject,DictionaryObject,DecodedStreamObject

def fixture(rotated=False, replacement=False):
 writer=PdfWriter();page=writer.add_blank_page(width=600,height=800)
 font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
 if replacement:
  cmap=DecodedStreamObject();cmap.set_data(b'/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Test def /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfchar <5A> <FFFD> endbfchar endcmap CMapName currentdict /CMap defineresource pop end end')
  font[NameObject('/ToUnicode')]=writer._add_object(cmap)
 page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
 # Content stream deliberately puts lower lines first. Reconstruct spatial order.
 matrix='0 1 -1 0 100 100' if rotated else '1 0 0 1 72 680'
 stream=DecodedStreamObject();stream.set_data(f'BT /F1 12 Tf {matrix} Tm (B. second answer choice in this sample question) Tj ET\nBT /F1 12 Tf 1 0 0 1 72 720 Tm (1. Which answer is correct in this sample question?) Tj ET\nBT /F1 12 Tf 1 0 0 1 72 700 Tm (A. first answer choice in this sample question{ " Z" if replacement else ""}) Tj ET'.encode())
 page[NameObject('/Contents')]=writer._add_object(stream);out=io.BytesIO();writer.write(out);return out.getvalue()

class NativeLayoutTests(unittest.TestCase):
 def analyze(self,content):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'sample.pdf';path.write_bytes(content);return inspect(str(path))[0]
 def test_native_layout_keeps_question_and_option_order(self):
  page=self.analyze(fixture());self.assertEqual(page['status'],'native')
  self.assertEqual(page.get('layoutText'),'1. Which answer is correct in this sample question?\nA. first answer choice in this sample question\nB. second answer choice in this sample question')
 def test_incomplete_character_mapping_keeps_the_full_layout_fallback(self):
  with patch('sushua_markitdown.page_analysis.chars_to_textmap',return_value=SimpleNamespace(as_string='missing characters')):
   page=self.analyze(fixture());self.assertIsNone(page.get('layoutText'));self.assertIn('sample question',page['text'])
 def test_rotated_text_keeps_the_existing_layout_fallback(self):
  page=self.analyze(fixture(True));self.assertIsNone(page.get('layoutText'))
  self.assertIn('second answer',page['text'])
 def test_even_one_replacement_character_requires_ocr(self):
  page=self.analyze(fixture(replacement=True));self.assertIn('\ufffd',page['text']);self.assertEqual(page['status'],'ocr_needed');self.assertEqual(page['reason'],'mojibake')
if __name__=='__main__':unittest.main()

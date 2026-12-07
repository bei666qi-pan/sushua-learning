import io,sys,tempfile,unittest
from unittest.mock import patch
from pathlib import Path
from pypdf import PdfWriter
from pypdf.generic import NameObject,DictionaryObject,DecodedStreamObject
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT))
from sushua_markitdown.page_analysis import inspect
from sushua_markitdown.table_layout import TableScriptUncertain, native_table_text
import pdfplumber

def table_fixture(script=False):
 writer=PdfWriter();page=writer.add_blank_page(width=600,height=800)
 font=DictionaryObject({NameObject('/Type'):NameObject('/Font'),NameObject('/Subtype'):NameObject('/Type1'),NameObject('/BaseFont'):NameObject('/Helvetica')})
 page[NameObject('/Resources')]=DictionaryObject({NameObject('/Font'):DictionaryObject({NameObject('/F1'):writer._add_object(font)})})
 commands=[]
 def text(x,y,value):commands.append(f'BT /F1 10 Tf 1 0 0 1 {x} {y} Tm ({value}) Tj ET')
 for x in [40,80,170,310,350,440,570]:commands.append(f'{x} 570 m {x} 710 l S')
 for y in [570,620,670,710]:commands.append(f'40 {y} m 570 {y} l S')
 text(40,740,'Synthetic vocabulary worksheet')
 for x in [45,315]:text(x,688,'No.')
 for x in [85,355]:text(x,688,'Word')
 for x in [175,445]:text(x,688,'Meaning')
 text(45,640,'1');text(85,640,'cat');text(175,650,'small domestic');text(175,635,'feline animal')
 text(45,590,'2');text(85,590,'dog');text(175,600,'domestic canine');text(175,585,'animal')
 text(315,640,'3');text(355,640,'alert');text(445,650,'watchful and');text(445,635,'ready to act')
 text(315,590,'4');text(355,590,'alarm');text(445,600,'clock used to');text(445,585,'wake a sleeper')
 text(40,540,'Worksheet footer')
 if script:
  commands.append('BT /F1 10 Tf 1 0 0 1 110 590 Tm (x) Tj 5 Ts (2) Tj 0 Ts ( n3) Tj ET')
  commands.append('BT /F1 10 Tf 1 0 0 1 115 640 Tm (H) Tj -4 Ts (2) Tj 0 Ts ET')
 stream=DecodedStreamObject();stream.set_data('\n'.join(commands).encode());page[NameObject('/Contents')]=writer._add_object(stream)
 out=io.BytesIO();writer.write(out);return out.getvalue()

class NativeTableTests(unittest.TestCase):
 def test_wrapped_table_cells_stay_in_their_own_rows_across_parallel_columns(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'table.pdf';path.write_bytes(table_fixture());result=inspect(str(path))[0]['layoutText']
  self.assertIsNotNone(result)
  self.assertIn('| 3 | alert | watchful and ready to act |',result)
  self.assertIn('| 4 | alarm | clock used to wake a sleeper |',result)
  self.assertIn('Synthetic vocabulary worksheet',result);self.assertIn('Worksheet footer',result)
 def test_superscript_in_table_cell_preserves_column_structure(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'table.pdf';path.write_bytes(table_fixture(True));result=inspect(str(path))[0]['layoutText']
  self.assertIsNotNone(result)
  self.assertIn('x²',result)
  self.assertIn('H₂',result)
  self.assertIn('n3',result)
  self.assertIn('| 4 | alarm | clock used to wake a sleeper |',result)
 def test_uncertain_script_mapping_cannot_be_published_as_native(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'table.pdf';path.write_bytes(table_fixture(True))
   with pdfplumber.open(str(path)) as doc:
    with self.assertRaises(TableScriptUncertain):
     native_table_text(doc.pages[0], 'unused', [dict(original='2',text='²',x0=0,x1=1,top=0,bottom=1,rise=4)])
   with patch('sushua_markitdown.page_analysis.native_table_text', side_effect=TableScriptUncertain):
    page=inspect(str(path))[0]
  self.assertEqual(page['status'],'ocr_needed')
  self.assertEqual(page['reason'],'font_unmapped')
  self.assertIsNone(page['layoutText'])
  self.assertIsNone(page['lines'])
if __name__=='__main__':unittest.main()

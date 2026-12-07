import sys, unittest, xml.etree.ElementTree as ET
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from sushua_markitdown.office_math import math_text
M='http://schemas.openxmlformats.org/officeDocument/2006/math'
def formula(xml):return ET.fromstring('<m:oMath xmlns:m="'+M+'">'+xml+'</m:oMath>')
class OfficeMathTest(unittest.TestCase):
 def test_fraction_and_subscript_preserve_structure(self):
  node=formula('<m:f><m:num><m:sSub><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>1</m:t></m:r></m:sub></m:sSub></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>')
  self.assertEqual(math_text(node),r'\frac{x_{1}}{2}')
 def test_unknown_math_is_not_silently_discarded(self):
  with self.assertRaises(ValueError):math_text(formula('<m:unsupported><m:r><m:t>x</m:t></m:r></m:unsupported>'))
if __name__=='__main__':unittest.main()

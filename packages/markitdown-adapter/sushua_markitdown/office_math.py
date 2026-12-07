"""Loss-aware native Office Math conversion before ordinary DOCX text extraction."""
import io
import zipfile
import xml.etree.ElementTree as ET
M='http://schemas.openxmlformats.org/officeDocument/2006/math'
W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
def math_text(node):
 tag=node.tag.rsplit('}',1)[-1]
 def child(name):
  value=node.find('{'+M+'}'+name)
  return math_text(value) if value is not None else ''
 def prop(group,name,default=''):
  value=node.find('{'+M+'}'+group+'/{'+M+'}'+name)
  return value.get('{'+M+'}val',default) if value is not None else default
 if tag=='t':return node.text or ''
 if tag.endswith('Pr'):return ''
 if tag in ('oMath','oMathPara','r','e','num','den','sub','sup','deg'):
  return ''.join(math_text(n) for n in node)
 if tag=='f':return r'\frac{'+child('num')+'}{'+child('den')+'}'
 if tag=='sSub':return child('e')+'_{'+child('sub')+'}'
 if tag=='sSup':return child('e')+'^{'+child('sup')+'}'
 if tag=='sSubSup':return child('e')+'_{'+child('sub')+'}^{'+child('sup')+'}'
 if tag=='rad':return r'\sqrt'+('['+child('deg')+']' if child('deg') else '')+'{'+child('e')+'}'
 if tag=='acc':
  accent=prop('accPr','chr','̂')
  commands={'̂':'hat','̅':'bar','⃗':'vec','̇':'dot','˙':'dot','̈':'ddot','̃':'tilde'}
  if accent not in commands:raise ValueError('office_math_unsupported_accent')
  return '\\'+commands[accent]+'{'+child('e')+'}'
 if tag=='d':return prop('dPr','begChr','(')+prop('dPr','sepChr','|').join(math_text(n) for n in node if n.tag=='{'+M+'}e')+prop('dPr','endChr',')')
 if tag=='m':return r'\begin{matrix}'+r' \\ '.join(math_text(n) for n in node if n.tag=='{'+M+'}mr')+r'\end{matrix}'
 if tag=='mr':return ' & '.join(math_text(n) for n in node if n.tag=='{'+M+'}e')
 raise ValueError('office_math_unsupported_structure:'+tag)

def preserve_docx_math(data):
 """Replace only OMML nodes with equivalent text runs; preserve the rest of DOCX."""
 source=zipfile.ZipFile(io.BytesIO(data));target=io.BytesIO();changed=False
 with zipfile.ZipFile(target,'w',zipfile.ZIP_DEFLATED) as dest:
  for item in source.infolist():
   content=source.read(item.filename)
   if item.filename.startswith('word/') and item.filename.endswith('.xml') and b'oMath' in content:
    root=ET.fromstring(content)
    for parent in list(root.iter()):
     for index,node in enumerate(list(parent)):
      if node.tag not in ('{'+M+'}oMath','{'+M+'}oMathPara'):continue
      # oMathPara contains its inner equations; skip detached descendants below.
      run=ET.Element('{'+W+'}r');text=ET.SubElement(run,'{'+W+'}t');text.set('{http://www.w3.org/XML/1998/namespace}space','preserve')
      text.text='$'+math_text(node)+'$';parent.remove(node);parent.insert(index,run);changed=True
    content=ET.tostring(root,encoding='utf-8',xml_declaration=True)
   dest.writestr(item,content)
 source.close()
 return target.getvalue() if changed else data

"""Local PDF page inspection. No models, network, rendering, or OCR."""
import json
import math
import ctypes
import unicodedata
import re
from collections import Counter
import pypdfium2.raw as raw
from pdfplumber.utils import chars_to_textmap
import sys
import pypdfium2 as pdfium
import pdfplumber
try:
    from .column_layout import prose_column_text
    from .table_layout import native_table_text, TableScriptUncertain
except ImportError:
    from column_layout import prose_column_text
    from table_layout import native_table_text, TableScriptUncertain

def unreliable_native_math(raw_text, layout_text, script_glyphs):
    # Control characters can replace printed symbols even when most of the
    # page is readable. A corrected script stranded on its own line likewise
    # has no verified attachment to its base. Keep the original page instead.
    for match in re.finditer(r'[\x00-\x08\x0b-\x1f]', raw_text):
        left=raw_text[:match.start()].rstrip()[-1:];right=raw_text[match.end():].lstrip()[:1]
        # Some PDFs map a word-wrap hyphen to a control character; retain the
        # surrounding prose while treating controls within formulae as risky.
        if not (left.isalpha() and right.isalpha()):
            return True
    if any(script.get('symbolFont') for script in script_glyphs):
        return True
    return bool(script_glyphs and layout_text and re.search(r'(?m)^\s*[⁰¹²³⁴⁵⁶⁷⁸⁹₀₁₂₃₄₅₆₇₈₉]+\s*$', layout_text))

def math_extension_glyph(font, glyph_height, font_size):
    # Extensible mathematical braces can connect several lines; extracting
    # their component glyphs as ordinary characters loses that relationship.
    name=font.split('+')[-1]
    return bool(font_size>0 and glyph_height>font_size*1.2 and re.match(r'^(?:cmex\d*|.*math.*(?:extension|size))',name,re.I))

def positioned_native_text(textpage, width, height, native_text, require_metric_repair=False, details=None):
    """Use PDFium glyph positions with the existing line/word grouping rules.

    Fail closed to the full layout converter for rotated, sparse, malformed,
    or incompletely mapped text. Never trade missing characters for latency.
    """
    count = textpage.count_chars()
    if count > 250000 or (details is None and len("".join(native_text.split())) < 80):
        return None
    chars = []
    repair_metrics = False
    try:
        def origin(index):
            x, y = ctypes.c_double(), ctypes.c_double()
            if not raw.FPDFText_GetCharOrigin(textpage, index, ctypes.byref(x), ctypes.byref(y)):
                raise ValueError('pdf_glyph_origin_unavailable')
            if not math.isfinite(x.value) or not math.isfinite(y.value):
                raise ValueError('pdf_glyph_origin_invalid')
            return x.value, y.value
        def font_name(index):
            name=ctypes.create_string_buffer(256);flags=ctypes.c_int()
            length=raw.FPDFText_GetFontInfo(textpage,index,name,len(name),ctypes.byref(flags))
            if not length or length>len(name):
                return ''
            return name.value.decode('latin1')
        def symbol_font(index):
            return bool(re.match(r'^(?:cmsy\d*|symbol(?:mt|std)?)(?:$|[-_])',font_name(index).split('+')[-1],re.I))
        for index in range(count):
            code = raw.FPDFText_GetUnicode(textpage, index)
            if not code or code > 0x10FFFF or 0xD800 <= code <= 0xDFFF:
                return None
            char = chr(code)
            if char in "\r\n":
                continue
            if abs(raw.FPDFText_GetCharAngle(textpage, index)) > 0.001:
                return None
            left, bottom, right, top = textpage.get_charbox(index, loose=True)
            _, tight_bottom, _, tight_top = textpage.get_charbox(index, loose=False)
            size = raw.FPDFText_GetFontSize(textpage, index)
            if not all(math.isfinite(n) for n in (left, bottom, right, top, size)) or right < left or top < bottom:
                return None
            if details is not None and tight_top-tight_bottom>size*1.2 and math_extension_glyph(font_name(index),tight_top-tight_bottom,size):
                details['ambiguousMathStructure']=True
            # Some converted PDFs declare enormous font metrics despite small
            # visible glyphs. Their loose Latin boxes overlap several rows.
            # The PDF text origin still records the actual drawn baseline.
            # Punctuation and single-stroke CJK glyphs naturally have very
            # short ink boxes. They cannot establish malformed font metrics.
            if (unicodedata.category(char) in {'Lu', 'Ll', 'Lt', 'Nd'}
                    and tight_top > tight_bottom
                    and (top-bottom > 3*(tight_top-tight_bottom) or size > 3*max(top-bottom, 1))):
                repair_metrics = True
            chars.append(dict(text=char, x0=left, x1=right, top=height-top,
                              bottom=height-bottom, doctop=height-top,
                              upright=True, size=size, index=index,
                              visual_top=height-tight_top,visual_bottom=height-tight_bottom,
                              glyph_height=tight_top-tight_bottom))
        if require_metric_repair and not repair_metrics:
            return None
        if repair_metrics:
            for char in chars:
                _, y = origin(char['index'])
                baseline = height-y
                char.update(top=baseline, bottom=baseline+max(0, char['glyph_height']),
                            doctop=baseline, size=max(0, char['glyph_height']))
        # PDF text layers usually encode a raised digit as an ordinary ASCII
        # digit at a different baseline. Preserve that visible relationship,
        # rather than silently changing x² to x2 in the learning source. Only
        # Only characters with an unambiguous Unicode script form are mapped;
        # original ink bounds remain unchanged.
        superscript = dict(zip('0123456789abdefghijklmnoprstuvwxyz', '⁰¹²³⁴⁵⁶⁷⁸⁹ᵃᵇᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ'))
        subscript = dict(zip('0123456789aehijklmnoprstuvx', '₀₁₂₃₄₅₆₇₈₉ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ'))
        script_base = None
        script_glyphs = []
        for position, char in enumerate(chars):
            if char['text'] not in superscript and char['text'] not in subscript or position == 0:
                script_base = None
                continue
            previous = chars[position-1]
            if script_base is None:
                if not re.fullmatch(r'[A-Za-z0-9)]', previous['text']):
                    continue
                base = previous
            else:
                base = script_base
            base_height = base['glyph_height']
            if base_height <= 1 or char['glyph_height'] <= 1 or char['glyph_height'] > base_height*1.6:
                script_base = None
                continue
            gap = char['x0']-previous['x1']
            if not -base_height*.5 <= gap <= base_height*.45:
                script_base = None
                continue
            _, base_y = origin(base['index'])
            _, current_y = origin(char['index'])
            rise = current_y-base_y
            # Small script fonts can have a modest shift relative to a short
            # lowercase base (for example sᵢ); require stronger displacement
            # when both glyphs use the same font size.
            minimum=.22 if char['size']<=base['size']*.8 else .35
            if not base_height*minimum <= abs(rise) <= base_height*1.5:
                script_base = None
                continue
            original = char['text']
            mapped=(superscript if rise > 0 else subscript).get(original)
            if not mapped:
                script_base = None
                continue
            char['text'] = mapped
            script_glyphs.append(dict(original=original, text=char['text'], x0=char['x0'], x1=char['x1'],
                                      top=char['visual_top'], bottom=char['visual_bottom'], rise=rise,
                                      symbolFont=symbol_font(char['index'])))
            char['top'] += rise
            char['bottom'] += rise
            char['doctop'] += rise
            script_base = base
        columns = prose_column_text(chars, width, height)
        textmap = chars_to_textmap(chars, layout_bbox=(0,0,width,height),layout_width=width,layout_height=height)
        text = columns or textmap.as_string.strip()
        canonical = lambda value: Counter("".join(unicodedata.normalize("NFKC", value).split()))
        if canonical(text) != canonical(native_text):
            return None
        if details is not None:
            details['scriptGlyphs'] = script_glyphs
        if details is not None and not columns:
            lines, line, glyphs = [], [], []
            def flush():
                if glyphs and ''.join(line).strip():
                    x0=max(0,min(c['x0'] for c in glyphs));x1=min(width,max(c['x1'] for c in glyphs))
                    y0=max(0,min(c['visual_top'] for c in glyphs));y1=min(height,max(c['visual_bottom'] for c in glyphs))
                    if x1>x0 and y1>y0:
                        lines.append(dict(text=''.join(line).strip(),bbox=[x0/width,y0/height,(x1-x0)/width,(y1-y0)/height]))
                line.clear();glyphs.clear()
            for char, glyph in textmap.tuples:
                if char=='\n':flush()
                else:
                    line.append(char)
                    if glyph and char.strip():glyphs.append(glyph)
            flush()
            if canonical('\n'.join(l['text'] for l in lines))==canonical(native_text):details['lines']=lines
        return text
    except Exception:
        return None

def inspect(path):
    pdf = pdfium.PdfDocument(path)
    result = []
    table_pdf = None
    try:
        if len(pdf) > 10000:
            raise ValueError('document_page_limit')
        for index in range(len(pdf)):
            page = pdf[index]
            textpage = page.get_textpage()
            try:
                text = textpage.get_text_bounded().replace('\r\n', '\n')
                width, height = page.get_size()
                images = []
                visual_regions = []
                visual_images = []
                paths = 0
                content_paths = 0
                for obj in page.get_objects():
                    if obj.type == 2:
                        paths += 1
                        box=obj.get_bounds();left,bottom,right,top=box
                        if right-left>2 and top-bottom>2 and bottom>height*.04 and top<height*.97:
                            content_paths += 1
                            visual_regions.append([left/width,(height-top)/height,(right-left)/width,(top-bottom)/height])
                    if obj.type == 3:
                        left,bottom,right,top = obj.get_bounds()
                        if (right-left)*(top-bottom)>=width*height*.0001:
                            region=[max(0,left/width),max(0,(height-top)/height),min(1,(right-left)/width),min(1,(top-bottom)/height)]
                            visual_regions.append(region);visual_images.append(region)
                        if (right-left)*(top-bottom) >= width*height*.08:
                            images.append((left,bottom,right,top))
                uncovered = []
                for box in images:
                    embedded = textpage.get_text_bounded(*box).strip()
                    if len(embedded) < 12:
                        uncovered.append(box)
                unmapped=sum(unicodedata.category(c)=='Co' for c in text)>max(2,len(text)*.005)
                bad_math=bool(re.search(r'¢\s*\(|£\s*[A-Za-z]|[A-Za-z]\s*£',text))
                # A single replacement character can erase a decisive symbol
                # from an otherwise long formula or question.
                bad = '\ufffd' in text or unmapped or bad_math
                # A page number or short header is not a complete text layer for
                # a page full of vector handwriting. A few decorative paths
                # alone are insufficient to justify a paid OCR call.
                vector_content = len(''.join(text.split())) < 12 and content_paths >= 40
                status = 'ocr_needed' if bad or uncovered or vector_content else 'native' if text.strip() else 'blank'
                layout_text = None
                layout_details = {}
                script_uncertain = False
                if status in ('native','ocr_needed') and text.strip():
                    positioned = positioned_native_text(textpage,width,height,text,details=layout_details)
                    # Only vector-rich pages enter table extraction; ordinary prose keeps its fast path.
                    if paths >= 6:
                        try:
                            if table_pdf is None:
                                table_pdf = pdfplumber.open(path)
                            layout_text = native_table_text(table_pdf.pages[index], text, layout_details.get('scriptGlyphs', []))
                        except TableScriptUncertain:
                            # Do not silently flatten a known script or lose
                            # table structure when its cell cannot be matched.
                            status = 'ocr_needed'
                            script_uncertain = True
                            layout_details.pop('lines', None)
                        except Exception:
                            layout_text = None
                    if layout_text is None and not script_uncertain:
                        layout_text = positioned
                    if layout_details.get('ambiguousMathStructure') or unreliable_native_math(text, layout_text, layout_details.get('scriptGlyphs', [])):
                        status = 'ocr_needed'
                        script_uncertain = True
                        layout_details.pop('lines', None)
                result.append(dict(pageNumber=index+1,width=width,height=height,text=text,status=status,
                                   reason='font_unmapped' if unmapped or bad_math or script_uncertain else 'mojibake' if bad else 'uncovered_image' if uncovered else 'vector_content' if vector_content else None,
                                   imageRegions=uncovered,
                                   layoutText=layout_text,lines=layout_details.get('lines'),visualRegions=visual_regions,visualImages=visual_images,
                                   ambiguousMathStructure=bool(layout_details.get('ambiguousMathStructure'))))
            finally:
                textpage.close()
                page.close()
    finally:
        if table_pdf is not None:
            table_pdf.close()
        pdf.close()
    return result

if __name__ == '__main__':
    print(json.dumps(inspect(sys.argv[1]),ensure_ascii=False))

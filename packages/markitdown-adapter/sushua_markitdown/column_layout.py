"""Preserve wrapped prose across a repeated, wide two-column gutter."""
from collections import Counter
import unicodedata
from pdfplumber.utils import chars_to_textmap


def prose_column_text(chars, width, height):
    # Short cells and isolated horizontal gaps are kept in the existing row order.
    glyphs = [char for char in chars if char['text'].strip()]
    lines = []
    for char in sorted(glyphs, key=lambda item: (item['top'], item['x0'])):
        if not lines or abs(char['top'] - lines[-1][0]['top']) > 3:
            lines.append([char])
        else:
            lines[-1].append(char)
    gaps = []
    for line in lines:
        ordered = sorted(line, key=lambda item: item['x0'])
        for index, (a, b) in enumerate(zip(ordered, ordered[1:])):
            start, end = a['x1'], b['x0']
            if (end-start >= max(24, 2*max(a.get('size', 0), b.get('size', 0)))
                    and width*.2 < (start+end)/2 < width*.8
                    and index+1 >= 8 and len(ordered)-index-1 >= 8):
                gaps.append((start, end, line[0]['top']))
    if len(gaps) < 3:
        return None
    # Sweep the gap intervals instead of comparing every pair on dense pages.
    events = sorted([(start, 1) for start, _, _ in gaps] + [(end, -1) for _, end, _ in gaps])
    active, best, cut = 0, 0, 0
    for index, (position, delta) in enumerate(events[:-1]):
        active += delta
        next_position = events[index+1][0]
        if active > best and next_position > position:
            best, cut = active, (position+next_position)/2
    support = [top for start, end, top in gaps if start <= cut <= end]
    if len(support) < 3:
        return None
    before, after, left, right = [], [], [], []
    header_tops, footer_tops = set(), set()
    for line in lines:
        a = [c for c in line if c['x1'] <= cut]
        b = [c for c in line if c['x0'] >= cut]
        spanning = len(a)+len(b) != len(line) or (a and b and min(c['x0'] for c in b)-max(c['x1'] for c in a) < 24)
        if spanning:
            top = line[0]['top']
            if top < min(support):
                header_tops.update(c['top'] for c in line)
            elif top > max(support):
                footer_tops.update(c['top'] for c in line)
            else:
                return None
    # Include whitespace too; the character completeness check is independent of spacing.
    for char in chars:
        if char['top'] in header_tops:
            before.append(char)
        elif char['top'] in footer_tops:
            after.append(char)
        elif (char['x0']+char['x1'])/2 < cut:
            left.append(char)
        else:
            right.append(char)
    if min(sum(len(c['text'].strip()) for c in group) for group in [left, right]) < 80:
        return None
    text = '\n\n'.join(chars_to_textmap(group, layout_bbox=(0, 0, width, height),
                                       layout_width=width, layout_height=height).as_string.strip()
                         for group in [before, left, right, after] if group)
    canonical = lambda value: Counter(''.join(unicodedata.normalize('NFKC', value).split()))
    if canonical(text) != canonical(''.join(c['text'] for c in chars)):
        return None
    return text

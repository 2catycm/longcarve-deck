#!/usr/bin/env python3
"""Generate tests/fixtures/clip_solid_alpha_fixture.pptx — solidFill a:alpha fidelity fixture.

Two 960x540pt slides (stdlib zipfile, DEFLATE). No media needed.

Slide 1 background: p:bg/p:bgPr/a:solidFill srgbClr AABBCC alpha=50000
  → CSS 'rgba(170, 187, 204, 0.5)'.

Row 1-2 fills (p:sp no text):
  1  srgbClr FF0000 alpha=50000 (ellipse)  → 'rgba(255, 0, 0, 0.5)' + border-radius:50%
  2  schemeClr accent1 alpha=25000         → 'rgba(68, 114, 196, 0.25)'
  3  sysClr windowText lastClr=112233 alpha=5000 → 'rgba(17, 34, 51, 0.05)'
  4  prstClr red alpha=75000               → 'rgba(255, 0, 0, 0.75)'
  5  srgbClr AABBCC alpha=100000           → '#AABBCC' (control)
  6  srgbClr AABBCC (no alpha)             → '#AABBCC' (control)
  7  srgbClr FF0000 alpha=4999             → transparent, skipped (no block)
  8  srgbClr AABBCC alpha="abc"            → invalid → 100000 → '#AABBCC'
  9  srgbClr AABBCC alpha=200000           → clamp 100000 → '#AABBCC'
  10 srgbClr AABBCC alpha=99999            → 'rgba(170, 187, 204, 1)' (3-decimal round)
  11 srgbClr AABBCC alpha=12345            → 'rgba(170, 187, 204, 0.123)'
  12 invalid blipFill (missing rel) + solidFill 00AA00 alpha=50000 → fallback 'rgba(0, 170, 0, 0.5)'
  13 solidFill 0000FF alpha=40000 + gradFill → solidFill wins 'rgba(0, 0, 255, 0.4)'
Row 3-4 text shapes (run color default #1F2937 unless noted):
  14 '半透文字底' solidFill FF0000 alpha=50000 → bg rgba(255, 0, 0, 0.5)
  15 '半透文字底+渐变' solidFill 00AA00 alpha=50000 + gradFill → solidFill wins bg rgba(0, 170, 0, 0.5)
  16 '半透文字底+坏图' invalid blipFill + solidFill 0000FF alpha=50000 → fallback bg rgba(0, 0, 255, 0.5)
  17 '半透字色' no fill, run srgbClr FF0000 alpha=50000 → color rgba(255, 0, 0, 0.5), no bg
  18 'scheme字色' run schemeClr accent2 alpha=25000 → color rgba(237, 125, 49, 0.25)
  19 'sys字色' run sysClr windowText lastClr=112233 alpha=5000 → color rgba(17, 34, 51, 0.05)
  20 'prst字色' run prstClr blue alpha=75000 → color rgba(0, 0, 255, 0.75)
  21 '透明底文字' solidFill FF0000 alpha=4999 → no background, text block remains
Table (5 cells; opaque control kept byte-identical):
  甲 bg srgbClr FF0000 alpha=50000, run #AABBCC
  乙 bg schemeClr accent1 alpha=25000, run #223344
  丙 bg sysClr windowText lastClr=112233 alpha=5000, run #445566
  丁 bg prstClr red alpha=75000, lnB srgbClr 008000 alpha=25000, run srgbClr 0000FF alpha=75000
  戊 bg srgbClr EEEEEE (no alpha), lnB srgbClr 112233 alpha=100000, run srgbClr 333333 (legacy #hex)

Slide 2 background: p:bg/p:bgRef/a:schemeClr accent2 alpha=40000
  → CSS 'rgba(237, 125, 49, 0.4)'; one text shape 'bgRef 页'.

Usage: python3 tests/make_pptx_solid_alpha_fixture.py [out_path]
"""
import os
import sys
import zipfile

NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
EMU = 12700


def emu(pt):
    return int(round(pt * EMU))


def xfrm(x, y, w, h):
    return '<a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>' % (emu(x), emu(y), emu(w), emu(h))


def clr(tag, attr, alpha=None):
    a = ''
    if alpha == 'noval':
        a = '<a:alpha/>'
    elif alpha is not None:
        a = '<a:alpha val="%s"/>' % alpha
    return '<a:%s %s>%s</a:%s>' % (tag, attr, a, tag)


def solid(tag, attr, alpha=None):
    return '<a:solidFill>%s</a:solidFill>' % clr(tag, attr, alpha)


def grad():
    return ('<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs>'
            '<a:gs pos="100000"><a:srgbClr val="00FF00"/></a:gs></a:gsLst>'
            '<a:lin ang="0" scaled="1"/></a:gradFill>')


BAD_BLIP = ('<a:blipFill><a:blip r:embed="rId999"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>')
DEF_RUN = '<a:solidFill><a:srgbClr val="1F2937"/></a:solidFill>'


def sp(sid, x, y, w, h, fill, txt='', run=None, geom='rect'):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800">%s</a:rPr><a:t>%s</a:t></a:r></a:p></p:txBody>'
                % (run or DEF_RUN, txt))
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="SA%d"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
            '<p:spPr>%s<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>%s</p:spPr>%s</p:sp>'
            % (sid, sid, ' txBox="1"' if txt else '', xfrm(x, y, w, h), geom, fill, body))


def tc(bg, border, run, txt):
    return ('<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400">%s</a:rPr><a:t>%s</a:t></a:r></a:p></a:txBody>'
            '<a:tcPr>%s%s</a:tcPr></a:tc>' % (run, txt, bg, border))


def lnb(tag, attr, alpha=None):
    return '<a:lnB>%s</a:lnB>' % solid(tag, attr, alpha)


def table():
    cells = (
        tc(solid('srgbClr', 'val="FF0000"', 50000), '', solid('srgbClr', 'val="AABBCC"'), '甲')
        + tc(solid('schemeClr', 'val="accent1"', 25000), '', solid('srgbClr', 'val="223344"'), '乙')
        + tc(solid('sysClr', 'val="windowText" lastClr="112233"', 5000), '', solid('srgbClr', 'val="445566"'), '丙')
        + tc(solid('prstClr', 'val="red"', 75000), lnb('srgbClr', 'val="008000"', 25000),
             solid('srgbClr', 'val="0000FF"', 75000), '丁')
        + tc(solid('srgbClr', 'val="EEEEEE"'), lnb('srgbClr', 'val="112233"', 100000),
             solid('srgbClr', 'val="333333"'), '戊')
    )
    cols = ''.join('<a:gridCol w="%d"/>' % emu(180) for _ in range(5))
    return ('<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="99" name="SolidAlphaTable"/>'
            '<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
            '<p:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></p:xfrm>'
            '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
            '<a:tbl><a:tblGrid>%s</a:tblGrid><a:tr h="%d">%s</a:tr></a:tbl>'
            '</a:graphicData></a:graphic></p:graphicFrame>'
            % (emu(20), emu(220), emu(900), emu(90), cols, emu(90), cells))


def build_slide1():
    parts = []
    sid = 2
    count = 0

    def add(fill, opt=None):
        nonlocal sid, count
        opt = opt or {}
        x = 10 + (count % 8) * 115
        y = 15 + (count // 8) * 55
        parts.append(sp(sid, x, y, 100, 45, fill, opt.get('txt', ''), opt.get('run'), opt.get('geom', 'rect')))
        sid += 1
        count += 1

    add(solid('srgbClr', 'val="FF0000"', 50000), {'geom': 'ellipse'})
    add(solid('schemeClr', 'val="accent1"', 25000))
    add(solid('sysClr', 'val="windowText" lastClr="112233"', 5000))
    add(solid('prstClr', 'val="red"', 75000))
    add(solid('srgbClr', 'val="AABBCC"', 100000))
    add(solid('srgbClr', 'val="AABBCC"'))
    add(solid('srgbClr', 'val="FF0000"', 4999))
    add(solid('srgbClr', 'val="AABBCC"', 'abc'))
    add(solid('srgbClr', 'val="AABBCC"', 200000))
    add(solid('srgbClr', 'val="AABBCC"', 99999))
    add(solid('srgbClr', 'val="AABBCC"', 12345))
    add(solid('srgbClr', 'val="AABBCC"', 'noval'))
    add(BAD_BLIP + solid('srgbClr', 'val="00AA00"', 50000))
    add(solid('srgbClr', 'val="0000FF"', 40000) + grad())
    add(solid('srgbClr', 'val="FF0000"', 50000), {'txt': '半透文字底'})
    add(solid('srgbClr', 'val="00AA00"', 50000) + grad(), {'txt': '半透文字底+渐变'})
    add(BAD_BLIP + solid('srgbClr', 'val="0000FF"', 50000), {'txt': '半透文字底+坏图'})
    add('', {'txt': '半透字色', 'run': solid('srgbClr', 'val="FF0000"', 50000)})
    add('', {'txt': 'scheme字色', 'run': solid('schemeClr', 'val="accent2"', 25000)})
    add('', {'txt': 'sys字色', 'run': solid('sysClr', 'val="windowText" lastClr="112233"', 5000)})
    add('', {'txt': 'prst字色', 'run': solid('prstClr', 'val="blue"', 75000)})
    add(solid('srgbClr', 'val="FF0000"', 4999), {'txt': '透明底文字'})
    return ''.join(parts) + table()


PRESENTATION = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<p:presentation %s><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>'
    '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>' % NS
)
PRESENTATION_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>'
    '</Relationships>'
)
SLIDE_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    '</Relationships>'
)
THEME = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements>'
    '<a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
    '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>'
    '</a:clrScheme></a:themeElements></a:theme>'
)
BG1 = '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="AABBCC"><a:alpha val="50000"/></a:srgbClr></a:solidFill></p:bgPr></p:bg>'
BG2 = '<p:bg><p:bgRef idx="1001"><a:schemeClr val="accent2"><a:alpha val="40000"/></a:schemeClr></p:bgRef></p:bg>'


def wrap_slide(bg, body):
    return ('<?xml version="1.0" encoding="UTF-8"?><p:sld %s><p:cSld>%s<p:spTree>%s</p:spTree></p:cSld></p:sld>'
            % (NS, bg, body))


def build(out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    slide1 = wrap_slide(BG1, build_slide1())
    slide2 = wrap_slide(BG2, sp(2, 20, 20, 300, 60, '', 'bgRef 页'))
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('ppt/presentation.xml', PRESENTATION)
        z.writestr('ppt/_rels/presentation.xml.rels', PRESENTATION_RELS)
        z.writestr('ppt/slides/slide1.xml', slide1)
        z.writestr('ppt/slides/slide2.xml', slide2)
        z.writestr('ppt/slides/_rels/slide1.xml.rels', SLIDE_RELS)
        z.writestr('ppt/slides/_rels/slide2.xml.rels', SLIDE_RELS)
        z.writestr('ppt/theme/theme1.xml', THEME)
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_solid_alpha_fixture.pptx')
    build(out)
    print(out)

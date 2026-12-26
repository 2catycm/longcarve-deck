#!/usr/bin/env python3
"""Generate tests/fixtures/clip_grad_geom_fixture.pptx — preset clip-path geometry + a:gradFill fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) using a 4-quadrant solid-colour PNG.
Background: a:gradFill, gs listed out of order (pos=100000 #112233 first, pos=0 #AABBCC second),
a:lin ang=5400000 (90°) → CSS 'linear-gradient(180deg, #AABBCC 0%, #112233 100%)'.

Row 1 (y=20, 100x70 fills, #3366CC):  1 triangle, 2 rtTriangle, 3 diamond, 4 parallelogram,
                                       5 trapezoid, 6 pentagon, 7 hexagon, 8 octagon
Row 2 (y=105, 100x70 fills, #3366CC): 9 chevron, 10 homePlate, 11 rightArrow, 12 leftArrow,
                                       13 upArrow, 14 downArrow, 15 plus, 16 star5
Row 3 (y=195, 120x80):
  17 p:sp solidFill flowChartDecision → geom diamond
  18 p:sp solidFill flowChartTerminator → geom roundRect adj 0.5 (stadium)
  19 p:pic hexagon → img geom hexagon (quad.png rId2)
  20 p:sp gradFill ellipse: stops (100000 #223344, 0 accent1=#4472C4), ang=90° → 180deg
  21 p:sp gradFill ang=270° → 0deg: stops 0 #00FF00, 60000 #FF0000
  22 p:sp gradFill single stop #445566 → bg '#445566'
  23 p:sp gradFill ang=0° → 90deg: stops 0 #ABCDEF, 50000 alpha=1000 (transparent, skipped), 100000 #123456
Row 4 (y=290, 145x80):
  24 p:sp text "渐变底" + gradFill only (0 #FFCC00, 100000 #CC3300, ang=0 → 90deg)
  25 p:sp text "纯色底" + solidFill #EEEEEE (control: bg '#EEEEEE')
  26 p:sp solidFill rect #AABBCC (control: border-radius:2px)
  27 p:sp gradFill a:path path="circle" (0 #112233, 50000 #FFFFFF, 100000 #998877) → radial circle at 50% 50% with all stops
  28 p:sp solidFill #22AA66 + gradFill → solidFill wins (control)
  29 p:pic rect (control: plain <img> markup, no geom)
Row 5 (y=400, 145x80):
  30 p:sp gradFill + roundRect adj=25000 (#FFFFFF→#000000, ang=0 → 90deg)
  31 p:sp gradFill + triangle (#FFFFFF→#000000, ang=0 → 90deg)
  32 p:sp plain text "普通文本" (control)
  33 p:sp gradFill with only transparent stops (alpha=1000) → no block
  34 p:sp solidFill ellipse #3366CC (regression: border-radius:50%)
  35 p:pic roundRect adj=25000 (regression: border-radius 13.793% / 25.000%)

Usage: python3 tests/make_pptx_grad_geom_fixture.py [out_path]
"""
import os
import struct
import sys
import zipfile
import zlib

NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
RELS_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"'
REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
EMU = 12700


def emu(pt):
    return int(round(pt * EMU))


def quad_png(w=160, h=90):
    """4-quadrant solid RGB PNG: TL red, TR green, BL blue, BR yellow (stdlib only)."""
    tl, tr, bl, br = (220, 30, 30), (30, 170, 60), (30, 70, 220), (240, 200, 30)

    def row(y):
        out = bytearray(b'\x00')
        for x in range(w):
            top = y < h // 2
            left = x < w // 2
            out += bytes((tl if top else bl) if left else (tr if top else br))
        return bytes(out)

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = b''.join(row(y) for y in range(h))
    return (b'\x89PNG\r\n\x1a\n' +
            chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) +
            chunk(b'IDAT', zlib.compress(raw, 9)) +
            chunk(b'IEND', b''))


def xfrm(x, y, w, h):
    return '<a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>' % (emu(x), emu(y), emu(w), emu(h))


def prst_geom(kind, adj=None):
    if kind == 'roundRect' and adj is not None:
        return '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val %d"/></a:avLst></a:prstGeom>' % adj
    return '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>' % kind


def solid(hexval):
    return '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % hexval


def gs(pos, body):
    return '<a:gs pos="%d">%s</a:gs>' % (pos, body)


def gradfill(stops_xml, tail_xml=''):
    return '<a:gradFill><a:gsLst>%s</a:gsLst>%s</a:gradFill>' % (stops_xml, tail_xml)


def sp(sid, name, x, y, w, h, fill_xml='', geom='rect', adj=None, txt=''):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr>'
                '<a:t>%s</a:t></a:r></a:p></p:txBody>' % txt)
    return (
        '<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
        '<p:spPr>%s%s%s</p:spPr>%s</p:sp>'
    ) % (sid, name, ' txBox="1"' if txt else '', xfrm(x, y, w, h), prst_geom(geom, adj), fill_xml, body)


def pic(sid, name, x, y, w, h, geom='rect', adj=None):
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        '<p:spPr>%s%s</p:spPr></p:pic>'
    ) % (sid, name, xfrm(x, y, w, h), prst_geom(geom, adj))


PRESETS_R1 = ['triangle', 'rtTriangle', 'diamond', 'parallelogram', 'trapezoid', 'pentagon', 'hexagon', 'octagon']
PRESETS_R2 = ['chevron', 'homePlate', 'rightArrow', 'leftArrow', 'upArrow', 'downArrow', 'plus', 'star5']


def build_slide1():
    parts = []
    sid = 2
    for i, prst in enumerate(PRESETS_R1):
        parts.append(sp(sid, 'Geom_' + prst, 10 + i * 118, 20, 100, 70, fill_xml=solid('3366CC'), geom=prst))
        sid += 1
    for i, prst in enumerate(PRESETS_R2):
        parts.append(sp(sid, 'Geom_' + prst, 10 + i * 118, 105, 100, 70, fill_xml=solid('3366CC'), geom=prst))
        sid += 1
    # Row 3
    parts.append(sp(sid, 'FlowDecision', 15, 195, 120, 80, fill_xml=solid('2E7D32'), geom='flowChartDecision')); sid += 1
    parts.append(sp(sid, 'FlowTerminator', 150, 195, 120, 80, fill_xml=solid('6A1B9A'), geom='flowChartTerminator')); sid += 1
    parts.append(pic(sid, 'PicHexagon', 285, 195, 120, 80, geom='hexagon')); sid += 1
    parts.append(sp(sid, 'GradRevScheme', 420, 195, 120, 80, geom='ellipse',
                     fill_xml=gradfill(gs(100000, '<a:srgbClr val="223344"/>') + gs(0, '<a:schemeClr val="accent1"/>'),
                                       '<a:lin ang="5400000" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'Grad270', 555, 195, 120, 80,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="00FF00"/>') + gs(60000, '<a:srgbClr val="FF0000"/>'),
                                       '<a:lin ang="16200000" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'GradOneStop', 690, 195, 120, 80,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="445566"/>'), '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'GradAlphaSkip', 825, 195, 120, 80,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="ABCDEF"/>') +
                                       gs(50000, '<a:srgbClr val="000000"><a:alpha val="1000"/></a:srgbClr>') +
                                       gs(100000, '<a:srgbClr val="123456"/>'), '<a:lin ang="0" scaled="1"/>'))); sid += 1
    # Row 4
    parts.append(sp(sid, 'TextGrad', 15, 290, 145, 80, txt='渐变底',
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="FFCC00"/>') + gs(100000, '<a:srgbClr val="CC3300"/>'),
                                       '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'TextSolid', 170, 290, 145, 80, txt='纯色底', fill_xml=solid('EEEEEE'))); sid += 1
    parts.append(sp(sid, 'RectControl', 325, 290, 145, 80, fill_xml=solid('AABBCC'))); sid += 1
    parts.append(sp(sid, 'GradRadial', 480, 290, 145, 80,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="112233"/>') + gs(50000, '<a:srgbClr val="FFFFFF"/>') +
                                       gs(100000, '<a:srgbClr val="998877"/>'), '<a:path path="circle"/>'))); sid += 1
    parts.append(sp(sid, 'SolidBeatsGrad', 635, 290, 145, 80,
                     fill_xml=solid('22AA66') + gradfill(gs(0, '<a:srgbClr val="FF00FF"/>') + gs(100000, '<a:srgbClr val="00FFFF"/>'),
                                                          '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(pic(sid, 'PicPlainControl', 790, 290, 145, 80)); sid += 1
    # Row 5
    parts.append(sp(sid, 'GradRoundRect', 15, 400, 145, 80, geom='roundRect', adj=25000,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="FFFFFF"/>') + gs(100000, '<a:srgbClr val="000000"/>'),
                                       '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'GradTriangle', 170, 400, 145, 80, geom='triangle',
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="FFFFFF"/>') + gs(100000, '<a:srgbClr val="000000"/>'),
                                       '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'PlainText', 325, 400, 145, 80, txt='普通文本')); sid += 1
    parts.append(sp(sid, 'GradAllTransparent', 480, 400, 145, 80,
                     fill_xml=gradfill(gs(0, '<a:srgbClr val="112233"><a:alpha val="1000"/></a:srgbClr>') +
                                       gs(100000, '<a:srgbClr val="445566"><a:alpha val="1000"/></a:srgbClr>'),
                                       '<a:lin ang="0" scaled="1"/>'))); sid += 1
    parts.append(sp(sid, 'SolidEllipse', 635, 400, 145, 80, fill_xml=solid('3366CC'), geom='ellipse')); sid += 1
    parts.append(pic(sid, 'PicRoundRect', 790, 400, 145, 80, geom='roundRect', adj=25000)); sid += 1
    return parts


THEME = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">'
    '<a:themeElements><a:clrScheme name="T">'
    '<a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
    '<a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>'
    '<a:accent1><a:srgbClr val="4472C4"/></a:accent1>'
    '<a:accent2><a:srgbClr val="ED7D31"/></a:accent2>'
    '</a:clrScheme></a:themeElements></a:theme>'
)

BG = ('<p:bg><p:bgPr><a:gradFill><a:gsLst>'
      '<a:gs pos="100000"><a:srgbClr val="112233"/></a:gs>'
      '<a:gs pos="0"><a:srgbClr val="AABBCC"/></a:gs>'
      '</a:gsLst><a:lin ang="5400000" scaled="1"/></a:gradFill></p:bgPr></p:bg>')

PRESENTATION = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<p:presentation {NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>'
    '<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>'
)
PRESENTATION_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<Relationships {RELS_NS}>'
    f'<Relationship Id="rId2" Type="{REL_TYPE}/slide" Target="slides/slide1.xml"/>'
    '</Relationships>'
)
SLIDE1_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<Relationships {RELS_NS}>'
    f'<Relationship Id="rId1" Type="{REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    f'<Relationship Id="rId2" Type="{REL_TYPE}/image" Target="../media/quad.png"/>'
    '</Relationships>'
)
CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="png" ContentType="image/png"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
    '</Types>'
)


def build(out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    slide1 = ('<?xml version="1.0" encoding="UTF-8"?>'
              f'<p:sld {NS}><p:cSld>{BG}<p:spTree>' + ''.join(build_slide1()) + '</p:spTree></p:cSld></p:sld>')
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('ppt/presentation.xml', PRESENTATION)
        z.writestr('ppt/_rels/presentation.xml.rels', PRESENTATION_RELS)
        z.writestr('ppt/slides/slide1.xml', slide1)
        z.writestr('ppt/slides/_rels/slide1.xml.rels', SLIDE1_RELS)
        z.writestr('ppt/theme/theme1.xml', THEME)
        z.writestr('ppt/media/quad.png', quad_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_grad_geom_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')
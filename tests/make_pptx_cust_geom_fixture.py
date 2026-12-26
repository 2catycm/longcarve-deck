#!/usr/bin/env python3
"""Generate tests/fixtures/clip_cust_geom_fixture.pptx — a:custGeom polygon clip-path fixture.

Two 960x540pt slides (stdlib zipfile, DEFLATE) using a 4-quadrant PNG (160x90).

Slide 1 — valid custom geometry (all coordinates normalize by a:path@w/@h, not shape ext):
  1 fill   straight polygon  path 200x100: (0,0)(200,0)(200,100)(100,100)(0,60) close
            → pts (0,0)(100,0)(100,100)(50,100)(0,60)
  2 fill   cubic blob        path 100x100: move(0,0) cubicBezTo(0,100)(100,100)(100,0) close
            → 9 pts (move + t=i/8 i=1..8)
  3 fill   quad fill         path 100x100: move(0,0) quadBezTo(50,100)(100,0) close
            → 7 pts (move + t=i/6 i=1..6)
  4 fill   arcTo half circle path 200x200: move(200,100) arcTo(wR=100,hR=100,stAng=0,swAng=10800000) close
            → 13 pts (move + n=12 samples)
  5 p:pic  custom triangle    path 100x100: (50,0)(100,100)(0,100) close (quad.png data URL)
  6 text   p:sp text + blipFill + custom diamond (path 100x100) → imgFill.geom custom + .eb-fillbg
  7 fill   rot=30° custom 5-pt trapezoid (path 200x100) → block rot 30 + clip-path
  8 fill   group child custom triangle (group scale 0.5; child 300x120 → placed 150x60)
  9 fill   custom succeeds when prstGeom ellipse is also present (custom wins, no ellipse radius)
 10 fill   empty a:path ignored, second path triangle accepted

Slide 2 — fallback controls (invalid custGeom → null → rectangle border-radius:2px, no prstGeom fallback):
  11 fill  two non-empty paths + prstGeom ellipse (#999999) → rectangle, not ellipse
  12 fill  two moveTo commands (#888888) → rectangle
  13 fill  non-numeric guide-ref a:pt x="#val 1" (#777777) → rectangle
  14 fill  missing path@w (#666666) → rectangle
  15 fill  missing path@h (#555555) → rectangle
  16 fill  prstGeom roundRect adj=25000 (#4477AA) regression control
  17 p:pic prstGeom ellipse regression control
  18 fill  prstGeom triangle (#AA7744) regression control
  19 fill  plain rect fill (#CCCCCC) regression control

Usage: python3 tests/make_pptx_cust_geom_fixture.py [out_path]
"""
import os
import struct
import sys
import zipfile
import zlib

NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
      'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"')
REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
EMU = 12700


def emu(pt):
    return int(round(pt * EMU))


def quad_png(w=160, h=90):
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


def xfrm(x, y, w, h, rot=None):
    r = '' if rot is None else ' rot="%d"' % rot
    return '<a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>' % (r, emu(x), emu(y), emu(w), emu(h))


def move(x, y):
    return '<a:moveTo><a:pt x="%s" y="%s"/></a:moveTo>' % (x, y)


def ln(x, y):
    return '<a:lnTo><a:pt x="%s" y="%s"/></a:lnTo>' % (x, y)


def cubic(p1, p2, p3):
    pts = ''.join('<a:pt x="%s" y="%s"/>' % p for p in (p1, p2, p3))
    return '<a:cubicBezTo>%s</a:cubicBezTo>' % pts


def quad(p1, p2):
    pts = ''.join('<a:pt x="%s" y="%s"/>' % p for p in (p1, p2))
    return '<a:quadBezTo>%s</a:quadBezTo>' % pts


def arc(wR, hR, stAng, swAng):
    return '<a:arcTo wR="%s" hR="%s" stAng="%s" swAng="%s"/>' % (wR, hR, stAng, swAng)


CLOSE = '<a:close/>'


def path(inner, w=100, h=100, omit_w=False, omit_h=False):
    a = ''
    if not omit_w:
        a += ' w="%s"' % w
    if not omit_h:
        a += ' h="%s"' % h
    return '<a:path%s>%s</a:path>' % (a, inner)


def cust(*paths, gd=False):
    gd_xml = ''
    if gd:
        gd_xml = '<a:gdLst><a:gd name="ignored" fmla="val 42"/></a:gdLst>'
    return ('<a:custGeom><a:avLst/>%s<a:ahLst/><a:cxnLst/>'
            '<a:rect l="0" t="0" r="r" b="b"/><a:pathLst>%s</a:pathLst></a:custGeom>'
            % (gd_xml, ''.join(paths)))


def prst(kind, adj=None):
    if kind == 'roundRect' and adj is not None:
        return '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val %d"/></a:avLst></a:prstGeom>' % adj
    return '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>' % kind


def solid(hexval):
    return '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % hexval


def blip_stretch():
    return '<a:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>'


def sp(sid, name, x, y, w, h, geom_xml, fill_xml='', txt='', xf=None):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill>'
                '<a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>%s</a:t></a:r></a:p></p:txBody>' % txt)
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
            '<p:spPr>%s%s%s</p:spPr>%s</p:sp>') % (
                sid, name, ' txBox="1"' if txt else '', xf or xfrm(x, y, w, h), geom_xml, fill_xml, body)


def pic(sid, name, x, y, w, h, geom_xml):
    return ('<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
            '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
            '<p:spPr>%s%s</p:spPr></p:pic>') % (sid, name, xfrm(x, y, w, h), geom_xml)


def build_slide1():
    g = []
    # 1 straight polygon (path 200x100, differs from shape 150x60)
    g.append(sp(2, 'CGStraight', 20, 20, 150, 60,
                cust(path(move(0, 0) + ln(200, 0) + ln(200, 100) + ln(100, 100) + ln(0, 60) + CLOSE, 200, 100)),
                solid('3366CC')))
    # 2 cubic blob (8 sampled segments)
    g.append(sp(3, 'CGCubic', 190, 20, 150, 60,
                cust(path(move(0, 0) + cubic((0, 100), (100, 100), (100, 0)) + CLOSE, 100, 100)),
                solid('2E7D32')))
    # 3 quad (6 sampled segments)
    g.append(sp(4, 'CGQuad', 360, 20, 150, 60,
                cust(path(move(0, 0) + quad((50, 100), (100, 0)) + CLOSE, 100, 100)),
                solid('6A1B9A')))
    # 4 arcTo half circle (n=12 samples)
    g.append(sp(5, 'CGArc', 530, 20, 150, 60,
                cust(path(move(200, 100) + arc(100, 100, 0, 10800000) + CLOSE, 200, 200)),
                solid('C2185B')))
    # 5 p:pic custom triangle
    g.append(pic(6, 'CGPic', 700, 20, 150, 60,
                 cust(path(move(50, 0) + ln(100, 100) + ln(0, 100) + CLOSE, 100, 100))))
    # 6 text + blipFill + custom diamond
    g.append(sp(7, 'CGTextFill', 20, 110, 240, 70,
                cust(path(move(50, 0) + ln(100, 50) + ln(50, 100) + ln(0, 50) + CLOSE, 100, 100), gd=True),
                blip_stretch(), txt='自定义图片底'))
    # 7 rot=30° custom trapezoid
    g.append(sp(8, 'CGRot', 290, 110, 150, 60,
                cust(path(move(0, 0) + ln(200, 0) + ln(150, 100) + ln(50, 100) + ln(0, 60) + CLOSE, 200, 100)),
                solid('F57C00'), xf=xfrm(290, 110, 150, 60, rot=1800000)))
    # 8 grouped custom child: group scale 0.5, child 300x120 → placed 150x60
    group = ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="CGGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
             '<p:grpSpPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/>'
             '<a:chOff x="0" y="0"/><a:chExt cx="%d" cy="%d"/></a:xfrm></p:grpSpPr>'
             % (emu(480), emu(110), emu(150), emu(60), emu(300), emu(120))
             + sp(21, 'CGGroupChild', 0, 0, 300, 120,
                  cust(path(move(0, 0) + ln(300, 0) + ln(150, 120) + CLOSE, 300, 120)),
                  solid('7C3AED'))
             + '</p:grpSp>')
    g.append(group)
    # 9 custom wins over prstGeom ellipse
    g.append(sp(9, 'CGCustomBeatsPrst', 660, 110, 150, 60,
                cust(path(move(0, 0) + ln(100, 0) + ln(50, 100) + CLOSE, 100, 100)) + prst('ellipse'),
                solid('0EA5E9')))
    # 10 empty a:path ignored, second path accepted
    g.append(sp(10, 'CGEmptyPathIgnored', 20, 230, 150, 60,
                cust('<a:path w="100" h="100"/>' + path(move(0, 0) + ln(100, 0) + ln(100, 100) + CLOSE, 100, 100)),
                solid('009688')))
    return ''.join(g)


def build_slide2():
    g = []
    # 11 two non-empty paths + prst ellipse → null, no ellipse fallback
    g.append(sp(30, 'FBMultiPath', 20, 30, 150, 60,
                cust(path(move(0, 0) + ln(100, 0) + ln(100, 100) + CLOSE, 100, 100),
                     path(move(0, 0) + ln(50, 0) + ln(50, 100) + CLOSE, 100, 100)) + prst('ellipse'),
                solid('999999')))
    # 12 two moveTo commands → null
    g.append(sp(31, 'FBMultiMove', 190, 30, 150, 60,
                cust(path(move(0, 0) + ln(100, 0) + move(50, 50) + ln(100, 50) + ln(50, 100) + CLOSE, 100, 100)),
                solid('888888')))
    # 13 non-numeric guide reference → null
    g.append(sp(32, 'FBGuideRef', 360, 30, 150, 60,
                cust(path(move('#val 1', 0) + ln(100, 0) + ln(50, 100) + CLOSE, 100, 100), gd=True),
                solid('777777')))
    # 14 missing path@w → null
    g.append(sp(33, 'FBMissingW', 530, 30, 150, 60,
                cust(path(move(0, 0) + ln(100, 0) + ln(50, 100) + CLOSE, 100, 100, omit_w=True)),
                solid('666666')))
    # 15 missing path@h → null
    g.append(sp(34, 'FBMissingH', 700, 30, 150, 60,
                cust(path(move(0, 0) + ln(100, 0) + ln(50, 100) + CLOSE, 100, 100, omit_h=True)),
                solid('555555')))
    # 16-19 preset / plain regression controls
    g.append(sp(35, 'CtlRoundRect', 20, 130, 150, 60, prst('roundRect', 25000), solid('4477AA')))
    g.append(pic(36, 'CtlEllipsePic', 190, 130, 150, 60, prst('ellipse')))
    g.append(sp(37, 'CtlTriangle', 360, 130, 150, 60, prst('triangle'), solid('AA7744')))
    g.append(sp(38, 'CtlPlain', 530, 130, 150, 60, prst('rect'), solid('CCCCCC')))
    return ''.join(g)


NS_SLIDE = ('<?xml version="1.0" encoding="UTF-8"?><p:sld %s><p:cSld><p:spTree>%s</p:spTree></p:cSld></p:sld>')
PRESENTATION = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<p:presentation %s><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/>'
    '</p:sldIdLst><p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>' % NS
)
PRESENTATION_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId2" Type="%s/slide" Target="slides/slide1.xml"/>'
    '<Relationship Id="rId3" Type="%s/slide" Target="slides/slide2.xml"/>'
    '</Relationships>' % (REL_TYPE, REL_TYPE)
)
SLIDE_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="%s/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    '<Relationship Id="rId2" Type="%s/image" Target="../media/quad.png"/>'
    '</Relationships>' % (REL_TYPE, REL_TYPE)
)
THEME = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T"><a:themeElements>'
    '<a:clrScheme name="T"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>'
    '<a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2>'
    '</a:clrScheme></a:themeElements></a:theme>'
)
CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="png" ContentType="image/png"/>'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
    '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>'
    '</Types>'
)


def build(out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    slide1 = NS_SLIDE % (NS, build_slide1())
    slide2 = NS_SLIDE % (NS, build_slide2())
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('ppt/presentation.xml', PRESENTATION)
        z.writestr('ppt/_rels/presentation.xml.rels', PRESENTATION_RELS)
        z.writestr('ppt/slides/slide1.xml', slide1)
        z.writestr('ppt/slides/slide2.xml', slide2)
        z.writestr('ppt/slides/_rels/slide1.xml.rels', SLIDE_RELS)
        z.writestr('ppt/slides/_rels/slide2.xml.rels', SLIDE_RELS)
        z.writestr('ppt/theme/theme1.xml', THEME)
        z.writestr('ppt/media/quad.png', quad_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_cust_geom_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')

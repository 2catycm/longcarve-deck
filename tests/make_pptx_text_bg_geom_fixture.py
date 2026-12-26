#!/usr/bin/env python3
"""Generate tests/fixtures/clip_text_bg_geom_fixture.pptx — p:sp text shape solid/grad background geometry fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE), 17 text shapes covering:
  1  椭圆实色        ellipse + solidFill #3366CC → bgGeom ellipse, bgGeomW/H 220x78
  2  圆角实色        roundRect adj=25000 + solidFill #2E7D32 → border-radius 8.864% / 25.000%
  3  三角实色        triangle + solidFill #6A1B9A → clip-path triangle
  4  矩形实色对照    rect + solidFill #EEEEEE → legacy content background, no bgGeom
  5  椭圆渐变        ellipse + gradFill #FF0000→#0000FF (lin ang=0) → bgGeom ellipse
  6  三角半透渐变    triangle + gradFill rgba(255,0,0,.5)→rgba(0,128,0,.75)
  7  自定义实色      a:custGeom diamond + solidFill #F57C00
  8  渐变对照        rect + gradFill #AABBCC→#112233 → legacy content background, no bgGeom
  9  自定义渐变      a:custGeom 4-pt quad + gradFill rgba(46,125,50,.75)→#FFEB3B
  10 旋转椭圆        ellipse + solidFill #C2185B + rot=30°
  11 翻转圆角        roundRect adj=25000 + solidFill #0EA5E9 + flipH=1
  12 组内三角        grpSp scale 0.5 child triangle + solidFill #7C3AED
  13 无底对照        ellipse geom but no fill → no bg, no bgGeom
  14 非法几何回退    invalid a:custGeom (two non-empty paths) + prstGeom ellipse + solidFill #DDDDDD
                     → geom null (no prstGeom fallback) → legacy content background, no bgGeom
  15 缺失几何回退    no geom + solidFill #BBBBBB → legacy content background, no bgGeom
  16 图片优先        valid blipFill + solidFill #123456 + prstGeom ellipse → imgFill.geom ellipse, no bgGeom
  17 坏图回退        missing-rel blipFill + solidFill #22AA66 + ellipse → fallback solidFill + bgGeom ellipse

Usage: python3 tests/make_pptx_text_bg_geom_fixture.py [out_path]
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


def xfrm(x, y, w, h, rot=None, flipH=False, flipV=False):
    attrs = ''
    if rot is not None:
        attrs += ' rot="%d"' % rot
    if flipH:
        attrs += ' flipH="1"'
    if flipV:
        attrs += ' flipV="1"'
    return '<a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>' % (
        attrs, emu(x), emu(y), emu(w), emu(h))


def prst(kind, adj=None):
    if kind == 'roundRect' and adj is not None:
        return ('<a:prstGeom prst="roundRect"><a:avLst>'
                '<a:gd name="adj" fmla="val %d"/></a:avLst></a:prstGeom>' % adj)
    return '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>' % kind


def move(x, y):
    return '<a:moveTo><a:pt x="%s" y="%s"/></a:moveTo>' % (x, y)


def ln(x, y):
    return '<a:lnTo><a:pt x="%s" y="%s"/></a:lnTo>' % (x, y)


CLOSE = '<a:close/>'


def path(inner, w=100, h=100):
    return '<a:path w="%s" h="%s">%s</a:path>' % (w, h, inner)


def cust(*paths):
    return ('<a:custGeom><a:avLst/><a:ahLst/><a:cxnLst/>'
            '<a:rect l="0" t="0" r="r" b="b"/><a:pathLst>%s</a:pathLst></a:custGeom>'
            % ''.join(paths))


def solid(hexval):
    return '<a:solidFill><a:srgbClr val="%s"/></a:solidFill>' % hexval


def gs(pos, color_xml):
    return '<a:gs pos="%d">%s</a:gs>' % (pos, color_xml)


def srgb(hexval, alpha=None):
    a = '' if alpha is None else '<a:alpha val="%d"/>' % alpha
    return '<a:srgbClr val="%s">%s</a:srgbClr>' % (hexval, a)


def grad(stops, ang=0):
    return ('<a:gradFill><a:gsLst>%s</a:gsLst><a:lin ang="%d" scaled="1"/></a:gradFill>'
            % (''.join(stops), ang))


def blip_stretch(rel='rId2'):
    return ('<a:blipFill><a:blip r:embed="%s"/><a:stretch><a:fillRect/></a:stretch></a:blipFill>'
            % rel)


def sp(sid, name, x, y, w, h, geom_xml='', fill_xml='', txt='', xf=None):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill>'
                '<a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>%s</a:t></a:r></a:p></p:txBody>'
                % txt)
    return ('<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
            '<p:spPr>%s%s%s</p:spPr>%s</p:sp>') % (
                sid, name, xf or xfrm(x, y, w, h), geom_xml, fill_xml, body)


def build_slide1():
    g = []
    w, h = 220, 78
    cols = [20, 250, 480, 710]
    rows = [20, 112, 204, 296, 388]

    # 1 ellipse + solidFill
    g.append(sp(2, 'TxtEllipseSolid', cols[0], rows[0], w, h, prst('ellipse'), solid('3366CC'), '椭圆实色'))
    # 2 roundRect adj=25000 + solidFill
    g.append(sp(3, 'TxtRoundSolid', cols[1], rows[0], w, h, prst('roundRect', 25000), solid('2E7D32'), '圆角实色'))
    # 3 triangle + solidFill
    g.append(sp(4, 'TxtTriSolid', cols[2], rows[0], w, h, prst('triangle'), solid('6A1B9A'), '三角实色'))
    # 4 rect control + solidFill
    g.append(sp(5, 'TxtRectSolid', cols[3], rows[0], w, h, prst('rect'), solid('EEEEEE'), '矩形实色对照'))
    # 5 ellipse + gradient
    g.append(sp(6, 'TxtEllipseGrad', cols[0], rows[1], w, h, prst('ellipse'),
                grad([gs(0, srgb('FF0000')), gs(100000, srgb('0000FF'))], 0), '椭圆渐变'))
    # 6 triangle + alpha gradient
    g.append(sp(7, 'TxtTriAlphaGrad', cols[1], rows[1], w, h, prst('triangle'),
                grad([gs(0, srgb('FF0000', 50000)), gs(100000, srgb('008000', 75000))], 0), '三角半透渐变'))
    # 7 custom diamond + solidFill
    g.append(sp(8, 'TxtCustSolid', cols[2], rows[1], w, h,
                cust(path(move(50, 0) + ln(100, 50) + ln(50, 100) + ln(0, 50) + CLOSE)),
                solid('F57C00'), '自定义实色'))
    # 8 rect control + gradient
    g.append(sp(9, 'TxtRectGrad', cols[3], rows[1], w, h, prst('rect'),
                grad([gs(0, srgb('AABBCC')), gs(100000, srgb('112233'))], 0), '渐变对照'))
    # 9 custom quad + alpha gradient
    g.append(sp(10, 'TxtCustGrad', cols[0], rows[2], w, h,
                cust(path(move(0, 0) + ln(100, 0) + ln(100, 100) + ln(0, 60) + CLOSE)),
                grad([gs(0, srgb('2E7D32', 75000)), gs(100000, srgb('FFEB3B'))], 0), '自定义渐变'))
    # 10 rot=30 ellipse + solidFill
    g.append(sp(11, 'TxtRotEllipse', cols[1], rows[2], w, h, prst('ellipse'), solid('C2185B'), '旋转椭圆',
                xf=xfrm(cols[1], rows[2], w, h, rot=1800000)))
    # 11 flipH roundRect + solidFill
    g.append(sp(12, 'TxtFlipRound', cols[2], rows[2], w, h, prst('roundRect', 25000), solid('0EA5E9'), '翻转圆角',
                xf=xfrm(cols[2], rows[2], w, h, flipH=True)))
    # 12 grouped text child triangle (group scale 0.5; child 440x156 → placed 220x78)
    group = ('<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="TxtBgGroup"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
             '<p:grpSpPr><a:xfrm><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/>'
             '<a:chOff x="0" y="0"/><a:chExt cx="%d" cy="%d"/></a:xfrm></p:grpSpPr>'
             % (emu(cols[3]), emu(rows[2]), emu(w), emu(h), emu(w * 2), emu(h * 2))
             + sp(21, 'TxtGroupTri', 0, 0, w * 2, h * 2, prst('triangle'), solid('7C3AED'), '组内三角')
             + '</p:grpSp>')
    g.append(group)
    # 13 no-fill control (ellipse geom but no background)
    g.append(sp(13, 'TxtNoFill', cols[0], rows[3], w, h, prst('ellipse'), '', '无底对照'))
    # 14 invalid custGeom + prstGeom ellipse → geom null (no fallback) → legacy rect background
    g.append(sp(14, 'TxtBadCust', cols[1], rows[3], w, h,
                cust(path(move(0, 0) + ln(100, 0) + ln(100, 100) + CLOSE),
                     path(move(0, 0) + ln(50, 0) + ln(50, 100) + CLOSE)) + prst('ellipse'),
                solid('DDDDDD'), '非法几何回退'))
    # 15 missing geom → legacy rect background
    g.append(sp(15, 'TxtNoGeom', cols[2], rows[3], w, h, '', solid('BBBBBB'), '缺失几何回退'))
    # 16 valid blipFill + solidFill + ellipse → picture fill wins, no bgGeom
    g.append(sp(16, 'TxtBlipWins', cols[3], rows[3], w, h, prst('ellipse'),
                solid('123456') + blip_stretch('rId2'), '图片优先'))
    # 17 bad blipFill (missing rel) → fallback solidFill + ellipse bgGeom
    g.append(sp(17, 'TxtBadBlipFallback', cols[0], rows[4], w, h, prst('ellipse'),
                solid('22AA66') + blip_stretch('rIdMissing'), '坏图回退'))
    return ''.join(g)


SLIDE = '<?xml version="1.0" encoding="UTF-8"?><p:sld %s><p:cSld><p:spTree>%s</p:spTree></p:cSld></p:sld>'
PRESENTATION = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<p:presentation %s><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>'
    '<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/></p:presentation>' % NS
)
PRESENTATION_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId2" Type="%s/slide" Target="slides/slide1.xml"/>'
    '</Relationships>' % REL_TYPE
)
SLIDE_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="%s/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    '<Relationship Id="rId2" Type="%s/image" Target="../media/quad.png"/>'
    '</Relationships>' % (REL_TYPE, REL_TYPE)
)
CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="png" ContentType="image/png"/>'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
    '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
    '</Types>'
)


def build(out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    slide1 = SLIDE % (NS, build_slide1())
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('ppt/presentation.xml', PRESENTATION)
        z.writestr('ppt/_rels/presentation.xml.rels', PRESENTATION_RELS)
        z.writestr('ppt/slides/slide1.xml', slide1)
        z.writestr('ppt/slides/_rels/slide1.xml.rels', SLIDE_RELS)
        z.writestr('ppt/media/quad.png', quad_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_text_bg_geom_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')

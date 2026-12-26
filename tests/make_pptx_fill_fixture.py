#!/usr/bin/env python3
"""Generate tests/fixtures/clip_fill_fixture.pptx — p:sp picture fills + preset geometry fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) using a 4-quadrant solid-colour PNG:
  1.  p:pic   roundRect adj=25000 @ 40,40 200x150            (geom adj 0.25)
  2.  p:pic   ellipse         @ 260,40 200x150               (geom ellipse)
  3.  p:sp    blipFill + srcRect l=10000 t=10000 r=20000 b=10000 (stretch) @ 480,40 200x150
  4.  p:sp    blipFill + flipH="1" flipV="1" @ 700,40 180x150
  5.  p:sp    blipFill + alphaModFix amt="40000" + roundRect (default adj 16667) @ 40,230 200x150
  6.  p:sp    solidFill ellipse #3366CC @ 260,230 200x150
  7.  p:sp    solidFill rect #AABBCC @ 480,230 200x150      (control: border-radius:2px)
  8.  p:sp    solidFill roundRect adj=90000 → clamp 0.5 #EE8822 @ 700,230 180x150
  9.  p:pic   roundRect adj=0 → no geom (plain img control) @ 40,420 160x80
  10. p:pic   a:tile only → tiled img (SVG pattern, 160x90 → 120x67.5pt cells) @ 220,420 160x80
  11. p:sp    a:tile + solidFill #22AA66 → tile img wins over solidFill @ 400,420 160x80
  12. p:sp    text "填充与几何对照" @ 600,420 300x60

Usage: python3 tests/make_pptx_fill_fixture.py [out_path]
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


def xfrm(x, y, w, h, attrs=''):
    return '<a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>' % (attrs, emu(x), emu(y), emu(w), emu(h))


def prst_geom(kind, adj=None):
    if kind == 'roundRect' and adj is not None:
        return '<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val %d"/></a:avLst></a:prstGeom>' % adj
    return '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>' % kind


def pic(sid, name, x, y, w, h, geom='rect', adj=None, blipfill=None):
    if blipfill is None:
        blipfill = '<a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch>'
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill>%s</p:blipFill>'
        '<p:spPr>%s%s</p:spPr></p:pic>'
    ) % (sid, name, blipfill, xfrm(x, y, w, h), prst_geom(geom, adj))


def sp(sid, name, x, y, w, h, fill_xml='', geom='rect', adj=None, xfrm_attrs='', txt=''):
    body = ''
    if txt:
        body = '<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>%s</a:t></a:r></a:p></p:txBody>' % txt
    return (
        '<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
        '<p:spPr>%s%s%s</p:spPr>%s</p:sp>'
    ) % (sid, name, ' txBox="1"' if txt else '', xfrm(x, y, w, h, xfrm_attrs), prst_geom(geom, adj), fill_xml, body)


STRETCH = '<a:stretch><a:fillRect/></a:stretch>'
TILE = '<a:tile tx="0" ty="0" sx="100000" sy="100000" flip="none" algn="tl"/>'

SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    + pic(2, 'PicRoundRect', 40, 40, 200, 150, geom='roundRect', adj=25000)
    + pic(3, 'PicEllipse', 260, 40, 200, 150, geom='ellipse')
    + sp(4, 'SpBlipCrop', 480, 40, 200, 150, fill_xml='<a:blipFill><a:blip r:embed="rId2"/><a:srcRect l="10000" t="10000" r="20000" b="10000"/>' + STRETCH + '</a:blipFill>')
    + sp(5, 'SpBlipFlip', 700, 40, 180, 150, fill_xml='<a:blipFill><a:blip r:embed="rId2"/>' + STRETCH + '</a:blipFill>', xfrm_attrs=' flipH="1" flipV="1"')
    + sp(6, 'SpBlipAlphaRound', 40, 230, 200, 150, fill_xml='<a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="40000"/></a:blip>' + STRETCH + '</a:blipFill>', geom='roundRect')
    + sp(7, 'SpSolidEllipse', 260, 230, 200, 150, fill_xml='<a:solidFill><a:srgbClr val="3366CC"/></a:solidFill>', geom='ellipse')
    + sp(8, 'SpSolidRect', 480, 230, 200, 150, fill_xml='<a:solidFill><a:srgbClr val="AABBCC"/></a:solidFill>')
    + sp(9, 'SpSolidRoundClamp', 700, 230, 180, 150, fill_xml='<a:solidFill><a:srgbClr val="EE8822"/></a:solidFill>', geom='roundRect', adj=90000)
    + pic(10, 'PicRoundZero', 40, 420, 160, 80, geom='roundRect', adj=0)
    + pic(11, 'PicTile', 220, 420, 160, 80, blipfill='<a:blip r:embed="rId2"/>' + TILE)
    + sp(12, 'SpTileFallback', 400, 420, 160, 80, fill_xml='<a:blipFill><a:blip r:embed="rId2"/>' + TILE + '</a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>')
    + sp(13, 'Caption', 600, 420, 300, 60, txt='填充与几何对照')
    + '</p:spTree></p:cSld></p:sld>'
)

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
    '</Types>'
)


def build(out_path):
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with zipfile.ZipFile(out_path, 'w', compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr('[Content_Types].xml', CONTENT_TYPES)
        z.writestr('ppt/presentation.xml', PRESENTATION)
        z.writestr('ppt/_rels/presentation.xml.rels', PRESENTATION_RELS)
        z.writestr('ppt/slides/slide1.xml', SLIDE1)
        z.writestr('ppt/slides/_rels/slide1.xml.rels', SLIDE1_RELS)
        z.writestr('ppt/media/quad.png', quad_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_fill_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')

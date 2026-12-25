#!/usr/bin/env python3
"""Generate tests/fixtures/clip_geom_fixture.pptx — picture geometry/effects fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) with a 4-quadrant solid-colour PNG:
  1. crop   : a:srcRect l=10000 t=20000 r=30000 b=10000 (visible 60% x 70%) @ 80,60 300x200
  2. flip   : a:xfrm flipH="1" flipV="1" @ 420,60 180x120
  3. alpha  : a:blip/a:alphaModFix amt="40000" (opacity 0.4) @ 640,60 180x120
  4. plain  : uncropped control picture @ 80,300 180x120
  5. badcrop: invalid srcRect l=60000 r=60000 (l+r>=98%) → must degrade to plain picture
  6. text   : ordinary text shape (must be unaffected by picture geometry fields)

Usage: python3 tests/make_pptx_geom_fixture.py [out_path]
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


def pic(sid, name, x, y, w, h, blip='<a:blip r:embed="rId2"/>', src_rect='', xfrm_attrs=''):
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill>%s%s<a:stretch><a:fillRect/></a:stretch></p:blipFill>'
        '<p:spPr><a:xfrm%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/></a:xfrm>'
        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    ) % (sid, name, blip, src_rect, xfrm_attrs, emu(x), emu(y), emu(w), emu(h))


SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    + pic(2, 'Crop', 80, 60, 300, 200, src_rect='<a:srcRect l="10000" t="20000" r="30000" b="10000"/>')
    + pic(3, 'FlipHV', 420, 60, 180, 120, xfrm_attrs=' flipH="1" flipV="1"')
    + pic(4, 'Alpha', 640, 60, 180, 120, blip='<a:blip r:embed="rId2"><a:alphaModFix amt="40000"/></a:blip>')
    + pic(5, 'Plain', 80, 300, 180, 120)
    + pic(6, 'BadCrop', 300, 300, 180, 120, src_rect='<a:srcRect l="60000" r="60000"/>')
    + '<p:sp><p:nvSpPr><p:cNvPr id="7" name="Caption"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
      '<p:spPr><a:xfrm><a:off x="6604000" y="3810000"/><a:ext cx="4064000" cy="889000"/></a:xfrm>'
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
      '<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2000"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr>'
      '<a:t>几何保真对照</a:t></a:r></a:p></p:txBody></p:sp>'
      '</p:spTree></p:cSld></p:sld>'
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
    f'<Relationship Id="rId2" Type="{REL_TYPE}/image" Target="../media/geom.png"/>'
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
        z.writestr('ppt/media/geom.png', quad_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_geom_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')

#!/usr/bin/env python3
"""Generate tests/fixtures/clip_rot_fixture.pptx — a:xfrm@rot (shape rotation) fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) using a 160x90 4-quadrant PNG (quad.png, rId2).
a:xfrm@rot is clockwise in 1/60000 deg → normalised to [0,360), rounded to 2 decimals;
0 / invalid → no `rot` field at all (payload stays byte-identical to the pre-rotation parser).

 1.  p:pic PicRot30        rot="1800000"   (30°)                    @20,20   200x120 → rot 30
 2.  p:pic PicRotNeg90     rot="-5400000"  (-90° → 270°)            @240,20  200x120 → rot 270
 3.  p:pic PicRot450       rot="27000000"  (450° → 90°)             @460,20  200x120 → rot 90
 4.  p:pic PicRotZero      rot="0"                                  @680,20  200x120 → no rot
 5.  p:pic PicRotBad       rot="abc"       (invalid)                @20,170  200x120 → no rot
 6.  p:sp  SpTextRot45     text "旋转文本" + rot="2700000" (45°)     @240,170 200x120 → text rot 45
 7.  p:sp  SpFillRot90     solidFill #3366CC + rot="5400000" (90°)  @460,170 200x120 → fill rot 90
 8.  p:sp  SpImgRot120     blipFill stretch + rot="7230000" (120.5°) @680,170 200x120 → img rot 120.5
 9.  p:sp  SpTileRot60     blipFill tile() + rot="3600000" (60°)    @20,320  200x120 → tile img rot 60
10.  p:graphicFrame TableRot60 rot="3600000" (60°) 2x2 table        @240,320 200x120 → table rot 60
11.  p:sp  TextControl     plain text "旋转对照" (no rot)           @460,320 200x120 → text, no rot
12.  p:grpSp GrpRot        full-slide group xfrm rot="1800000" (30°) @0,0 960x540 child p:pic @680,320 200x120
     → group rotation IS propagated: child parses with rot 30 and its centre (780,380) is rotated
       30° clockwise about the group centre (480,270) → payload x≈584.81, y≈455.26, w 200, h 120.

Usage: python3 tests/make_pptx_rot_fixture.py [out_path]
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


def prst_geom(kind='rect'):
    return '<a:prstGeom prst="%s"><a:avLst/></a:prstGeom>' % kind


def rot_attr(deg_emu):
    return '' if deg_emu is None else ' rot="%s"' % deg_emu


def pic(sid, name, x, y, w, h, blipfill, rot=None):
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill>%s</p:blipFill>'
        '<p:spPr>%s%s</p:spPr></p:pic>'
    ) % (sid, name, blipfill, xfrm(x, y, w, h, rot_attr(rot)), prst_geom())


def sp(sid, name, x, y, w, h, fill_xml='', rot=None, txt=''):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr>'
                '<a:t>%s</a:t></a:r></a:p></p:txBody>' % txt)
    return (
        '<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
        '<p:spPr>%s%s%s</p:spPr>%s</p:sp>'
    ) % (sid, name, ' txBox="1"' if txt else '', xfrm(x, y, w, h, rot_attr(rot)), prst_geom(), fill_xml, body)


def table_frame(sid, name, x, y, w, h, rot=None):
    cell = '<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="333333"/></a:solidFill></a:rPr><a:t>%s</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>'
    rows = ('<a:tr h="%d">%s%s</a:tr>' % (emu(h / 2), cell % '表A1', cell % '表B1') +
            '<a:tr h="%d">%s%s</a:tr>' % (emu(h / 2), cell % '表A2', cell % '表B2'))
    return (
        '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="%d" name="%s"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
        '%s<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">'
        '<a:tbl><a:tblGrid><a:gridCol w="%d"/><a:gridCol w="%d"/></a:tblGrid>%s</a:tbl>'
        '</a:graphicData></a:graphic></p:graphicFrame>'
    ) % (sid, name, xfrm(x, y, w, h, rot_attr(rot)), emu(w / 2), emu(w / 2), rows)


def grp_rot(sid, name, x, y, w, h, child_xml):
    return (
        '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="%d" name="%s"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr><a:xfrm rot="1800000"><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/>'
        '<a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>'
        '%s</p:grpSp>'
    ) % (sid, name, child_xml)


BLIP = '<a:blip r:embed="rId2"/>'
STRETCH = '<a:stretch><a:fillRect/></a:stretch>'
TILE = '<a:tile/>'

SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    + pic(2, 'PicRot30', 20, 20, 200, 120, BLIP + STRETCH, rot=1800000)
    + pic(3, 'PicRotNeg90', 240, 20, 200, 120, BLIP + STRETCH, rot=-5400000)
    + pic(4, 'PicRot450', 460, 20, 200, 120, BLIP + STRETCH, rot=27000000)
    + pic(5, 'PicRotZero', 680, 20, 200, 120, BLIP + STRETCH, rot=0)
    + pic(6, 'PicRotBad', 20, 170, 200, 120, BLIP + STRETCH, rot='abc')
    + sp(7, 'SpTextRot45', 240, 170, 200, 120, rot=2700000, txt='旋转文本')
    + sp(8, 'SpFillRot90', 460, 170, 200, 120, fill_xml='<a:solidFill><a:srgbClr val="3366CC"/></a:solidFill>', rot=5400000)
    + sp(9, 'SpImgRot120', 680, 170, 200, 120, fill_xml='<a:blipFill>' + BLIP + STRETCH + '</a:blipFill>', rot=7230000)
    + sp(10, 'SpTileRot60', 20, 320, 200, 120, fill_xml='<a:blipFill>' + BLIP + TILE + '</a:blipFill>', rot=3600000)
    + table_frame(11, 'TableRot60', 240, 320, 200, 120, rot=3600000)
    + sp(12, 'TextControl', 460, 320, 200, 120, txt='旋转对照')
    + grp_rot(13, 'GrpRot', 680, 320, 200, 120, pic(14, 'GrpChildPic', 680, 320, 200, 120, BLIP + STRETCH))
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
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_rot_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')
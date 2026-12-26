#!/usr/bin/env python3
"""Generate tests/fixtures/clip_grp_fixture.pptx — p:grpSp group rotation + flip fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) using a 160x90 4-quadrant PNG (quad.png, rId2).
Group semantics (p:grpSpPr/a:xfrm): child coords are scaled by (w/chW, h/chH), translated by
(x - chX*sx, y - chY*sy), flipped about the group centre (flipH/flipV), then rotated clockwise
by the group rot about the group centre (x+w/2, y+h/2), i.e. q = C + Rg*Fg*(S*p+Tg-C).
Nested groups compose; orientation O_new = O_tf * R(grot) * D(gflip):
sign = (flipH XOR flipV) ? -1 : 1, rot_new = norm(rot + sign*grot), flips XOR.

 1-3.  GrpMix90      off(40,20) ext 240x135 chExt 240x135 rot=90° (5400000)
        · Grp90Pic    p:pic  x130 y30  w100 h60   → rot 90
        · Grp90Text   p:sp   "组内文本" x130 y100 w100 h40 → rot 90
        · Grp90Fill   p:sp   solidFill #CC6633 x200 y40 w40 h30 → rot 90
 4-5.  GrpScale270   off(300,20) ext 240x135 chExt 480x270 → sx=sy=0.5, rot=270° (16200000)
        · GrpScaledFill  solidFill #2E9E5B ch(60,60,120,80)  → w=60 h=40, rot 270 (scale 0.5)
        · GrpScaledTile  blipFill tile() ch(40,140,240,135)  → w=120 h=67.5, tile 120x67.5, rot 270
 6-7.  GrpNested     outer off(40,220) ext 300x200 chExt 300x200 rot=30° (1800000)
        · GrpInner (inner group off(100,80) ext 160x100 chExt 160x100 rot=60°, in outer child space)
          · GrpInnerText text "嵌套组" ch(40,30,120,50) → rot 90 (60+30), centre rotated twice
        · GrpOuterPic   p:pic own rot=45° (2700000) at outer ch(20,20,100,60) → rot 75 (45+30)
 8-9.  GrpRotZero    off(380,220) ext 240x120 chExt 480x240 → sx=sy=0.5, rot=0 (legacy control)
        · GrpZeroText   text "零旋转对照" ch(40,40,200,80) → x 400 y 240 w 100 h 40, no rot
        · GrpZeroTable  2x2 table ch(260,120,180,90) → x 510 y 280 w 90 h 45, no rot
10-12. GrpChildOwnRot off(700,230) ext 200x120 chOff(0,0) chExt(230,120) → sx=20/23 sy=1, rot=45°
        · GrpOwnRotPic  p:pic own rot=30° at ch(20,20,160,80) → w=139.13 h=80, rot 75 (30+45)
     GrpFlip        off(700,20) ext 200x120 chExt 200x120 flipH="1" rot=0 (centre (800,80))
        · GrpFlipText       text "组翻转忽略" ch(20,20,120,50) → x 760 y 40 w 120 h 50, flipH
        · GrpFlipPicOwnH    p:pic own flipH="1" ch(20,75,60,30) → group flipH XOR own = no flip
        · GrpFlipPicOwnV    p:pic own flipV="1" ch(130,75,60,30) → flipH + flipV (XOR)
13.    CtrlOutside   plain text "旋转对照" @700,380 200x100, no rot (outside any group)

Group flip propagation cases:
14-17. GrpFlipMix    off(40,380) ext 240x135 chExt 240x135 flipH="1" (centre (160,447.5))
        · GrpFlipMixText  text ch(30,20,100,40)      → centre mirrored → x 150 y 400 flipH
        · GrpFlipMixFill  solidFill ch(150,30,60,40) → x 70 y 410 flipH
        · GrpFlipMixPic   p:pic ch(20,90,80,40)      → x 180 y 470 flipH
        · GrpFlipMixTable 2x2 table ch(150,90,80,40) → x 50 y 470 flipH
18.    GrpFlipOwnRot off(300,380) ext 160x120 chExt 160x120 flipH="1"
        · GrpFlipOwnRotPic p:pic own rot=30° ch(20,20,100,60) → x 340 y 400, rot 330 (sign -1), flipH
19.    GrpFlipBoth   off(480,380) ext 160x120 chExt 160x120 flipH="1" flipV="1" (parity even)
        · GrpFlipBothPic p:pic own rot=30° ch(20,20,100,60) → x 520 y 420, rot 30, flipH + flipV
20.    GrpFlipRot90  off(660,380) ext 120x100 chExt 120x100 rot=90° flipH="1" (Rg*Fg order)
        · GrpFlipRot90Fill solidFill ch(20,20,60,30) → x 705 y 425 w 60 h 30 rot 90 flipH
21.    GrpFlipOuter  off(560,20) ext 120x100 chExt 120x100 flipH="1"
        · GrpFlipInner (inner off(20,20) ext 80x60 chExt 80x60 rot=30° flipH="1")
          · GrpFlipInnerText text ch(10,10,40,30) → double flipH + inner rot30 → rot 330, no flips
22.    GrpFlipScale  off(700,150) ext 140x72 chExt 280x180 → sx=0.5 sy=0.4, flipH="1"
        · GrpFlipScalePic p:pic ch(40,20,200,80) → w 100 h 32, flipH
 -     GrpBadChExt   grpSp with chExt cx=0 → invalid group: subtree skipped (skipped = 1)

Usage: python3 tests/make_pptx_grp_fixture.py [out_path]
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


def grp(sid, name, ox, oy, ow, oh, chox, choy, chow, choh, rot=None, extra='', child_xml=''):
    xf = ('<a:xfrm%s%s><a:off x="%d" y="%d"/><a:ext cx="%d" cy="%d"/>'
          '<a:chOff x="%d" y="%d"/><a:chExt cx="%d" cy="%d"/></a:xfrm>') % (
        rot_attr(rot), extra, emu(ox), emu(oy), emu(ow), emu(oh), emu(chox), emu(choy), emu(chow), emu(choh))
    return (
        '<p:grpSp><p:nvGrpSpPr><p:cNvPr id="%d" name="%s"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>'
        '<p:grpSpPr>%s</p:grpSpPr>%s</p:grpSp>'
    ) % (sid, name, xf, child_xml)


BLIP = '<a:blip r:embed="rId2"/>'
STRETCH = '<a:stretch><a:fillRect/></a:stretch>'
TILE = '<a:tile/>'

GRP_MIX90 = grp(30, 'GrpMix90', 40, 20, 240, 135, 0, 0, 240, 135, rot=5400000, child_xml=(
    pic(31, 'Grp90Pic', 130, 30, 100, 60, BLIP + STRETCH)
    + sp(32, 'Grp90Text', 130, 100, 100, 40, txt='组内文本')
    + sp(33, 'Grp90Fill', 200, 40, 40, 30, fill_xml='<a:solidFill><a:srgbClr val="CC6633"/></a:solidFill>')
))
GRP_SCALE270 = grp(40, 'GrpScale270', 300, 20, 240, 135, 0, 0, 480, 270, rot=16200000, child_xml=(
    sp(41, 'GrpScaledFill', 60, 60, 120, 80, fill_xml='<a:solidFill><a:srgbClr val="2E9E5B"/></a:solidFill>')
    + sp(42, 'GrpScaledTile', 40, 140, 240, 135, fill_xml='<a:blipFill>' + BLIP + TILE + '</a:blipFill>')
))
GRP_INNER = grp(44, 'GrpInner', 100, 80, 160, 100, 0, 0, 160, 100, rot=3600000, child_xml=(
    sp(45, 'GrpInnerText', 40, 30, 120, 50, txt='嵌套组')
))
GRP_NESTED = grp(43, 'GrpNested', 40, 220, 300, 200, 0, 0, 300, 200, rot=1800000, child_xml=(
    GRP_INNER + pic(46, 'GrpOuterPic', 20, 20, 100, 60, BLIP + STRETCH, rot=2700000)
))
GRP_ROTZERO = grp(50, 'GrpRotZero', 380, 220, 240, 120, 0, 0, 480, 240, rot=0, child_xml=(
    sp(51, 'GrpZeroText', 40, 40, 200, 80, txt='零旋转对照')
    + table_frame(52, 'GrpZeroTable', 260, 120, 180, 90)
))
GRP_OWNROT = grp(60, 'GrpChildOwnRot', 700, 230, 200, 120, 0, 0, 230, 120, rot=2700000, child_xml=(
    pic(61, 'GrpOwnRotPic', 20, 20, 160, 80, BLIP + STRETCH, rot=1800000)
))
GRP_FLIP = grp(70, 'GrpFlip', 700, 20, 200, 120, 0, 0, 200, 120, rot=0, extra=' flipH="1"', child_xml=(
    sp(71, 'GrpFlipText', 20, 20, 120, 50, txt='组翻转忽略')
    + pic(72, 'GrpFlipPicOwnH', 20, 75, 60, 30, BLIP + STRETCH, rot=None).replace('<a:xfrm>', '<a:xfrm flipH="1">', 1)
    + pic(73, 'GrpFlipPicOwnV', 130, 75, 60, 30, BLIP + STRETCH, rot=None).replace('<a:xfrm>', '<a:xfrm flipV="1">', 1)
))
GRP_FLIP_MIX = grp(100, 'GrpFlipMix', 40, 380, 240, 135, 0, 0, 240, 135, rot=0, extra=' flipH="1"', child_xml=(
    sp(101, 'GrpFlipMixText', 30, 20, 100, 40, txt='组翻转文本')
    + sp(102, 'GrpFlipMixFill', 150, 30, 60, 40, fill_xml='<a:solidFill><a:srgbClr val="CC6633"/></a:solidFill>')
    + pic(103, 'GrpFlipMixPic', 20, 90, 80, 40, BLIP + STRETCH)
    + table_frame(104, 'GrpFlipMixTable', 150, 90, 80, 40)
))
GRP_FLIP_OWNROT = grp(110, 'GrpFlipOwnRot', 300, 380, 160, 120, 0, 0, 160, 120, rot=0, extra=' flipH="1"', child_xml=(
    pic(111, 'GrpFlipOwnRotPic', 20, 20, 100, 60, BLIP + STRETCH, rot=1800000)
))
GRP_FLIP_BOTH = grp(120, 'GrpFlipBoth', 480, 380, 160, 120, 0, 0, 160, 120, rot=0, extra=' flipH="1" flipV="1"', child_xml=(
    pic(121, 'GrpFlipBothPic', 20, 20, 100, 60, BLIP + STRETCH, rot=1800000)
))
GRP_FLIP_ROT90 = grp(130, 'GrpFlipRot90', 660, 380, 120, 100, 0, 0, 120, 100, rot=5400000, extra=' flipH="1"', child_xml=(
    sp(131, 'GrpFlipRot90Fill', 20, 20, 60, 30, fill_xml='<a:solidFill><a:srgbClr val="2E9E5B"/></a:solidFill>')
))
GRP_FLIP_INNER = grp(141, 'GrpFlipInner', 20, 20, 80, 60, 0, 0, 80, 60, rot=1800000, extra=' flipH="1"', child_xml=(
    sp(142, 'GrpFlipInnerText', 10, 10, 40, 30, txt='嵌套双翻')
))
GRP_FLIP_OUTER = grp(140, 'GrpFlipOuter', 560, 20, 120, 100, 0, 0, 120, 100, rot=0, extra=' flipH="1"', child_xml=(
    GRP_FLIP_INNER
))
GRP_FLIP_SCALE = grp(150, 'GrpFlipScale', 700, 150, 140, 72, 0, 0, 280, 180, rot=0, extra=' flipH="1"', child_xml=(
    pic(151, 'GrpFlipScalePic', 40, 20, 200, 80, BLIP + STRETCH)
))
GRP_BAD = grp(80, 'GrpBadChExt', 700, 420, 200, 100, 0, 0, 0, 100, rot=1800000, child_xml=(
    pic(81, 'GrpBadChild', 10, 10, 80, 40, BLIP + STRETCH)
))

SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    + GRP_MIX90
    + GRP_SCALE270
    + GRP_NESTED
    + GRP_ROTZERO
    + GRP_OWNROT
    + GRP_FLIP
    + sp(90, 'CtrlOutside', 700, 380, 200, 100, txt='旋转对照')
    + GRP_FLIP_MIX
    + GRP_FLIP_OWNROT
    + GRP_FLIP_BOTH
    + GRP_FLIP_ROT90
    + GRP_FLIP_OUTER
    + GRP_FLIP_SCALE
    + GRP_BAD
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
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_grp_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')
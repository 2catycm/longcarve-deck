#!/usr/bin/env python3
"""Generate tests/fixtures/clip_tile_fixture.pptx — a:blipFill a:tile (tiled picture fill) fixture.

One 960x540pt slide (stdlib zipfile, DEFLATE) using a 160x90 4-quadrant PNG (quad.png, rId2).
Base tile cell at 96dpi with sx=sy=1: w=160*0.75=120pt, h=90*0.75=67.5pt.

  1.  p:pic PicTileDefault       tile (no attrs)                        @20,20 200x120
        → sx=1 sy=1 tx=0 ty=0 algn=tl w=120 h=67.5 nw=160 nh=90, no flip
  2.  p:pic PicTileScaleShift    tile sx="50000" sy="25000" tx="635000" ty="-127000" algn="ctr" @240,20 200x120
        → sx=0.5 sy=0.25 tx=50 ty=-10 algn=ctr w=60 h=16.88
  3.  p:pic PicTilePctFlipX      tile sx="200%" sy="150%" algn="br" flip="x"  @460,20 200x120
        → sx=2 sy=1.5 algn=br w=240 h=101.25 flip=x
  4.  p:sp  SpTileFlipY          tile flip="y" algn="t"                 @680,20 200x120
        → w=120 h=67.5 flip=y algn=t
  5.  p:sp  SpTileFlipXY         tile flip="xy" algn="r"                @20,170 200x120
  6.  p:sp  SpTileCropAlphaRound blipFill tile + srcRect l=25000 r=25000 b=50000 + alphaModFix amt=50000
        + roundRect adj=25000 + xfrm flipH="1"                          @240,170 200x120
        → crop {l:0.25,t:0,r:0.25,b:0.5}, w=60 h=33.75, opacity 0.4→0.5, geom roundRect 0.25, flipH true
  7.  p:sp  SpTileWithText       tile blipFill + text "平铺上文字"      @460,170 200x120
        → text path (tile ignored, no tile field, no bg)
  8.  p:pic PicTileStretchWins   blipFill stretch + tile               @680,170 200x120
        → stretch wins: img without tile
  9.  p:sp  SpTileBeatsSolid     tile blipFill + solidFill #22AA66     @20,320 200x120
        → img with tile (blipFill beats solidFill; no fill block)
 10.  p:pic PicTileNegShift      tile tx="-1270000" ty="1270000" algn="bl" sx="0.00001" sy="10000000" @240,320 200x120
        → sx=0.01 (clamped) sy=100 (clamped) tx=-100 ty=100 algn=bl w=1.2 h=6750
 11.  p:pic PicTileBadAttrs      tile algn="weird" flip="zz" sx="0" sy="-5" @460,320 200x120
        → algn=tl, no flip, sx=sy=1, w=120 h=67.5
 12.  p:sp  TextControl          plain text "平铺对照"                @680,320 200x120

Usage: python3 tests/make_pptx_tile_fixture.py [out_path]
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


def tile(attrs=''):
    return '<a:tile%s/>' % ((' ' + attrs) if attrs else '')


def pic(sid, name, x, y, w, h, blipfill, geom='rect', adj=None):
    return (
        '<p:pic><p:nvPicPr><p:cNvPr id="%d" name="%s"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
        '<p:blipFill>%s</p:blipFill>'
        '<p:spPr>%s%s</p:spPr></p:pic>'
    ) % (sid, name, blipfill, xfrm(x, y, w, h), prst_geom(geom, adj))


def sp(sid, name, x, y, w, h, fill_xml='', geom='rect', adj=None, xfrm_attrs='', txt=''):
    body = ''
    if txt:
        body = ('<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="1800"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr>'
                '<a:t>%s</a:t></a:r></a:p></p:txBody>' % txt)
    return (
        '<p:sp><p:nvSpPr><p:cNvPr id="%d" name="%s"/><p:cNvSpPr%s/><p:nvPr/></p:nvSpPr>'
        '<p:spPr>%s%s%s</p:spPr>%s</p:sp>'
    ) % (sid, name, ' txBox="1"' if txt else '', xfrm(x, y, w, h, xfrm_attrs), prst_geom(geom, adj), fill_xml, body)


BLIP = '<a:blip r:embed="rId2"/>'
STRETCH = '<a:stretch><a:fillRect/></a:stretch>'

SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    + pic(2, 'PicTileDefault', 20, 20, 200, 120, BLIP + tile())
    + pic(3, 'PicTileScaleShift', 240, 20, 200, 120, BLIP + tile('sx="50000" sy="25000" tx="635000" ty="-127000" algn="ctr"'))
    + pic(4, 'PicTilePctFlipX', 460, 20, 200, 120, BLIP + tile('sx="200%" sy="150%" algn="br" flip="x"'))
    + sp(5, 'SpTileFlipY', 680, 20, 200, 120, fill_xml='<a:blipFill>' + BLIP + tile('flip="y" algn="t"') + '</a:blipFill>')
    + sp(6, 'SpTileFlipXY', 20, 170, 200, 120, fill_xml='<a:blipFill>' + BLIP + tile('flip="xy" algn="r"') + '</a:blipFill>')
    + sp(7, 'SpTileCropAlphaRound', 240, 170, 200, 120, geom='roundRect', adj=25000, xfrm_attrs=' flipH="1"',
          fill_xml='<a:blipFill><a:blip r:embed="rId2"><a:alphaModFix amt="50000"/></a:blip>'
                   '<a:srcRect l="25000" r="25000" b="50000"/>' + tile() + '</a:blipFill>')
    + sp(8, 'SpTileWithText', 460, 170, 200, 120, txt='平铺上文字',
          fill_xml='<a:blipFill>' + BLIP + tile() + '</a:blipFill>')
    + pic(9, 'PicTileStretchWins', 680, 170, 200, 120, BLIP + STRETCH + tile('sx="50000"'))
    + sp(10, 'SpTileBeatsSolid', 20, 320, 200, 120,
          fill_xml='<a:blipFill>' + BLIP + tile() + '</a:blipFill><a:solidFill><a:srgbClr val="22AA66"/></a:solidFill>')
    + pic(11, 'PicTileNegShift', 240, 320, 200, 120, BLIP + tile('tx="-1270000" ty="1270000" algn="bl" sx="0.00001" sy="10000000"'))
    + pic(12, 'PicTileBadAttrs', 460, 320, 200, 120, BLIP + tile('algn="weird" flip="zz" sx="0" sy="-5"'))
    + sp(13, 'TextControl', 680, 320, 200, 120, txt='平铺对照')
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
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_tile_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')
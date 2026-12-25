#!/usr/bin/env python3
"""Generate tests/fixtures/clip_fixture.pptx — a tiny, deflate-compressed PPTX for the
clipboard / PPTX-parser probe (tools/pptx_probe.json).

Two slides (960x540pt), 16:9:
  page 1: purple fill bar + styled title text + 1x2 table
  page 2: embedded PNG picture + body text
Built with the stdlib zipfile module using a UTF-8 non-ASCII media name so the probe
exercises ZIP deflate (method 8) + rels target resolution.

Usage: python3 tests/make_pptx_fixture.py [out_path]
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


def tiny_png(w=160, h=90, rgb=(102, 8, 116)):
    """Minimal solid-colour RGB PNG (stdlib only)."""
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    return (b'\x89PNG\r\n\x1a\n' +
            chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) +
            chunk(b'IDAT', zlib.compress(raw, 9)) +
            chunk(b'IEND', b''))


PRESENTATION = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    f'<p:presentation {NS}>'
    '<p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/></p:sldIdLst>'
    '<p:sldSz cx="12192000" cy="6858000" type="screen16x9"/>'
    '</p:presentation>'
)

PRESENTATION_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<Relationships {RELS_NS}>'
    f'<Relationship Id="rId2" Type="{REL_TYPE}/slide" Target="slides/slide1.xml"/>'
    f'<Relationship Id="rId3" Type="{REL_TYPE}/slide" Target="slides/slide2.xml"/>'
    '</Relationships>'
)

SLIDE1 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld>'
    '<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>'
    '<p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="990600"/></a:xfrm>'
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'
    '<a:solidFill><a:srgbClr val="660874"/></a:solidFill></p:spPr></p:sp>'
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    '<p:spPr><a:xfrm><a:off x="381000" y="114300"/><a:ext cx="9144000" cy="762000"/></a:xfrm>'
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
    '<p:txBody><a:bodyPr/><a:p><a:r><a:rPr sz="2800" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'
    '<a:latin typeface="Microsoft YaHei"/></a:rPr><a:t>夹具标题 · PPTX 解析</a:t></a:r></a:p></p:txBody></p:sp>'
    '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
    '<p:xfrm><a:off x="590550" y="1524000"/><a:ext cx="5080000" cy="1270000"/></p:xfrm>'
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl>'
    '<a:tblGrid><a:gridCol w="2540000"/><a:gridCol w="2540000"/></a:tblGrid>'
    '<a:tr h="635000">'
    '<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr algn="l"/><a:r><a:rPr sz="1600" b="1"><a:solidFill><a:srgbClr val="660874"/></a:solidFill></a:rPr><a:t>指标</a:t></a:r></a:p></a:txBody>'
    '<a:tcPr marL="133350"><a:lnB w="9525"><a:solidFill><a:srgbClr val="DFD8E2"/></a:solidFill></a:lnB>'
    '<a:solidFill><a:srgbClr val="EEE5F2"/></a:solidFill></a:tcPr></a:tc>'
    '<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr algn="r"/><a:r><a:rPr sz="1600" b="1"><a:solidFill><a:srgbClr val="660874"/></a:solidFill></a:rPr><a:t>数值</a:t></a:r></a:p></a:txBody>'
    '<a:tcPr marL="133350"><a:solidFill><a:srgbClr val="EEE5F2"/></a:solidFill></a:tcPr></a:tc>'
    '</a:tr>'
    '<a:tr h="635000">'
    '<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr algn="l"/><a:r><a:rPr sz="1400"/><a:t>准确率</a:t></a:r></a:p></a:txBody></a:tc>'
    '<a:tc><a:txBody><a:bodyPr/><a:p><a:pPr algn="r"/><a:r><a:rPr sz="1400"/><a:t>98.5%</a:t></a:r></a:p></a:txBody></a:tc>'
    '</a:tr>'
    '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>'
    '</p:spTree></p:cSld></p:sld>'
)

SLIDE2 = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<p:sld {NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F4F1F8"/></a:solidFill></p:bgPr></p:bg>'
    '<p:spTree>'
    '<p:pic><p:nvPicPr><p:cNvPr id="2" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>'
    '<p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>'
    '<p:spPr><a:xfrm><a:off x="1270000" y="635000"/><a:ext cx="3048000" cy="1714500"/></a:xfrm>'
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>'
    '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>'
    '<p:spPr><a:xfrm><a:off x="508000" y="3048000"/><a:ext cx="7620000" cy="762000"/></a:xfrm>'
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>'
    '<p:txBody><a:bodyPr/><a:p><a:pPr algn="l"/><a:r><a:rPr sz="2000"><a:solidFill><a:srgbClr val="1F2937"/></a:solidFill></a:rPr><a:t>第二页：图片和说明文字</a:t></a:r>'
    '<a:br/><a:r><a:rPr sz="1600"><a:solidFill><a:srgbClr val="475569"/></a:solidFill></a:rPr><a:t>正文第二行</a:t></a:r></a:p></p:txBody></p:sp>'
    '</p:spTree></p:cSld></p:sld>'
)

SLIDE2_RELS = (
    '<?xml version="1.0" encoding="UTF-8"?>'
    f'<Relationships {RELS_NS}>'
    f'<Relationship Id="rId1" Type="{REL_TYPE}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>'
    f'<Relationship Id="rId2" Type="{REL_TYPE}/image" Target="../media/图表 1.png"/>'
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
        z.writestr('ppt/slides/slide2.xml', SLIDE2)
        z.writestr('ppt/slides/_rels/slide2.xml.rels', SLIDE2_RELS)
        z.writestr('ppt/media/图表 1.png', tiny_png())
    return out_path


if __name__ == '__main__':
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'tests', 'fixtures', 'clip_fixture.pptx')
    print(build(out), os.path.getsize(out), 'bytes')
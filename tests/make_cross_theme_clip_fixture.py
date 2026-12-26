#!/usr/bin/env python3
"""Generate tests/fixtures/clip_cross_theme_fixture.json — cross-theme whole-slide fixture.

A compact, source-theme-independent description of one 960x540 slide used by the
cross-theme / cross-deck whole-slide clipboard path.  It mirrors the synthetic source
page in runtime/editor.js selftest (`Cross-theme / cross-deck whole-slide clipboard`)
and tools/cross_theme_clip_probe.json:

  * a non-atlas source theme (`thu-ppt` fixed-stage style) carrying native absolute
    fill/title/list/table/image/gradient-card atoms + notes;
  * three overlay free blocks covering bgGeom ellipse + rot, image flipH, and
    imgFill roundRect + text;
  * expected portable snapshot shape counts and target normalization contracts
    (flow padding=0 / data-lc-page-fit=1 / zoom empty, fixed stage-frame/canvas,
    title/notes preserved, layout/knobs gated, legacy/same-theme old HTML path).

Usage: python3 tests/make_cross_theme_clip_fixture.py [out_path]
"""
import base64
import json
import os
import struct
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(ROOT, 'tests', 'fixtures', 'clip_cross_theme_fixture.json')


def quad_png(w=8, h=4):
    """4-quadrant tiny PNG used by image + imgFill fixture shapes."""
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


def build_fixture():
    png = quad_png()
    png_url = 'data:image/png;base64,' + base64.b64encode(png).decode('ascii')
    source_html = (
        '<section class="slide thu-slide" data-title="跨主题源页" '
        'style="padding:0;background:linear-gradient(120deg, rgba(10, 40, 90, 0.9), rgba(220, 90, 30, 0.7));">'
        '<div class="ct-fill" style="position:absolute;left:40px;top:30px;width:180px;height:100px;'
        'background:rgba(102, 8, 116, 0.75);border-radius:24px;'
        'clip-path:polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);"></div>'
        '<div class="ct-title" style="position:absolute;left:30px;top:150px;width:600px;height:52px;'
        'font-size:36px;line-height:1.2;font-weight:700;color:rgb(18, 18, 18);">跨主题标题字体保真不得放大换行</div>'
        '<ul class="ct-list" style="position:absolute;left:36px;top:220px;width:420px;margin:0;'
        'padding-left:28px;font-size:20px;color:rgb(30, 30, 30);">'
        '<li>列表一</li><li style="background:rgba(240, 200, 30, 0.5);">列表二</li></ul>'
        '<table class="ct-table" style="position:absolute;left:36px;top:310px;width:340px;'
        'border-collapse:collapse;font-size:14px;color:#111;">'
        '<tr><th style="border:1px solid #333;background:#eef;padding:4px;">列A</th>'
        '<th style="border:1px solid #333;padding:4px;">列B</th></tr>'
        '<tr><td style="border:1px solid #333;padding:4px;">值1</td>'
        '<td style="border:1px solid #333;padding:4px;">值2</td></tr></table>'
        '<img class="ct-img" src="' + png_url + '" style="position:absolute;left:420px;top:60px;'
        'width:80px;height:50px;object-fit:contain;">'
        '<div class="ct-card" style="position:absolute;left:420px;top:240px;width:360px;height:74px;'
        'background:linear-gradient(90deg, rgba(10, 120, 120, 0.8), rgba(20, 200, 100, 0.25));'
        'border-radius:18px;font-size:22px;color:#fff;padding:8px;">渐变圆角段落</div>'
        '<aside class="notes"><div class="notes-body"><p>跨主题备注</p></div></aside>'
        '</section>'
    )
    free_blocks = [
        {
            'key': 'geom', 'type': 'html', 'content': '<p>几何底自由块</p>',
            'x': 40, 'y': 420, 'w': 220, 'h': 70,
            'bg': 'rgba(10, 30, 120, 0.65)',
            'bgGeom': {'prst': 'ellipse'}, 'bgGeomW': 220, 'bgGeomH': 70,
            'rot': 15,
        },
        {
            'key': 'img', 'type': 'image', 'src': png_url,
            'x': 300, 'y': 420, 'w': 120, 'h': 70, 'flipH': True,
        },
        {
            'key': 'imgFill', 'type': 'html', 'content': '<p>图片底自由块</p>',
            'x': 460, 'y': 420, 'w': 220, 'h': 70,
            'imgFill': {'src': png_url, 'geom': {'prst': 'roundRect', 'adj': 25000}},
            'imgFillW': 220, 'imgFillH': 70,
        },
    ]
    return {
        'schema': 'lc-cross-theme-clip/1',
        'description': 'Source-theme-independent whole-slide fixture for cross-theme clipboard normalization',
        'sourceTheme': 'thu-ppt',
        'flowTargetTheme': 'atlas',
        'title': '跨主题源页',
        'notes': '跨主题备注',
        'srcW': 960,
        'srcH': 540,
        'pageBgContains': 'gradient(',
        'sourceSlideHtml': source_html,
        'freeBlocks': free_blocks,
        'expect': {
            'minPortableShapes': 8,
            'kinds': ['fill', 'text', 'table', 'img'],
            'portableShapeContracts': {
                'allFixedH': True,
                'titleHtml': True,
                'listUsesUlLi': True,
                'tableUsesTable': True,
                'imageDataUrl': True,
                'fillHasCssGeom': True,
                'fillRadiusPercentOfLocalBox': '13.333% / 24%',
                'gradientCardHasCssRadius': True,
                'freeGeomHasBgGeomAndRot': True,
                'freeImgHasFlipH': True,
                'freeImgFillHasRoundRectImgFill': True,
            },
            'fontContracts': {
                'titleText': '跨主题标题字体保真不得放大换行',
                'titleLineHeight': 1.2,
                'screenFontRatioTolerance': 0.15,
                'lineHeightRatioTolerance': 0.08,
                'titleMustStaySingleLine': True,
                'checks': ['fixed->flow', 'flow->fixed', 'normalized recopy'],
            },
            'geometryContracts': {
                'fillBorderRadiusUsesLocalBox': True,
                'recopyFillBorderRadius': '13.333% / 24%',
            },
            'flowTarget': {
                'notFixedStage': True,
                'classesContain': 'lc-imported-slide',
                'noThuSlideOrStageFrame': True,
                'stylePadding': '0px',
                'dataLcPageFit': '1',
                'styleZoom': '',
            },
            'fixedTarget': {
                'hasStageFrame': True,
                'hasStageCanvas': True,
                'blocksInsideCanvas': True,
            },
            'meta': {
                'titleFromPayload': '跨主题源页',
                'notesKeep': '跨主题备注',
                'layoutOnlyIfTargetSupports': True,
                'knobsOnlyIfTargetSupports': True,
            },
            'lastClipPaste': {
                'kind': 'lc-slide',
                'portable': True,
                'fromTheme': 'thu-ppt',
                'undoRestoresPageCount': True,
            },
            'legacyWithoutTheme': {'oldHtmlPath': True, 'portableIgnored': True},
            'sameTheme': {'oldHtmlPath': True, 'portableIgnored': True},
            'portableRecopy': {'worksAcrossThemes': True},
        },
    }


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_OUT
    data = build_fixture()
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('wrote %s (%d bytes, %d shapes expected)' % (out, os.path.getsize(out), data['expect']['minPortableShapes']))


if __name__ == '__main__':
    main()

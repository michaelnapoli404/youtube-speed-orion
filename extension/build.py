#!/usr/bin/env python3
"""Build the extension packages into dist/.

  dist/youtube-speed-chrome.zip   Chrome / Edge / Brave (Manifest V3)
  dist/youtube-speed-orion.zip    Orion on iPhone / Mac (Manifest V2)
  dist/youtube-speed-orion.xpi    same as the Orion zip, for file pickers that want .xpi
  dist/chrome/                    unpacked folder for Chrome's "Load unpacked"
"""
import json, math, shutil, struct, zlib, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC, DIST = HERE / 'src', HERE / 'dist'
VERSION = '2.0.1'
NAME = 'YouTube Speed Control'
DESC = 'Speed bar, movie mode and thumb pad for YouTube. S / D keys on desktop.'
SIZES = (16, 32, 48, 128)

def icon_png(n):
    """Blue rounded square with a white speed gauge, drawn pixel by pixel (no image library needed)."""
    rows = []
    r_corner = n * 0.22
    cx, cy, R = n / 2, n * 0.58, n * 0.30
    stroke = max(1.2, n * 0.085)
    ang = math.radians(35)                       # needle points up-right, toward "fast"
    nx, ny = math.cos(ang - math.pi / 2), math.sin(ang - math.pi / 2)
    for y in range(n):
        row = bytearray([0])
        for x in range(n):
            px, py = x + .5, y + .5
            # rounded square mask
            dx = max(r_corner - px, 0, px - (n - r_corner)); dy = max(r_corner - py, 0, py - (n - r_corner))
            if dx * dx + dy * dy > r_corner * r_corner:
                row += bytes((0, 0, 0, 0)); continue
            white = False
            d = math.hypot(px - cx, py - cy)
            if abs(d - R) < stroke / 2 and py <= cy + stroke * .2:      # upper arc
                white = True
            t = (px - cx) * nx + (py - cy) * ny                         # needle
            if 0 <= t <= R * 0.95 and abs((px - cx) * ny - (py - cy) * nx) < stroke / 2:
                white = True
            if d < stroke * 0.9:                                        # hub
                white = True
            row += bytes((255, 255, 255, 255)) if white else bytes((10, 132, 255, 255))
        rows.append(bytes(row))
    raw = b''.join(rows)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

def manifest(v3):
    icons = {str(s): f'icons/icon-{s}.png' for s in SIZES}
    m = {
        'manifest_version': 3 if v3 else 2,
        'name': NAME, 'version': VERSION, 'description': DESC,
        'icons': icons,
        'permissions': ['storage'],
        'content_scripts': [{'matches': ['*://*.youtube.com/*'], 'js': ['content.js'], 'css': ['content.css'], 'run_at': 'document_idle'}],
    }
    if not v3:
        m['browser_specific_settings'] = {'gecko': {'id': 'youtube-speed-control@extension'}}
    return m

def files(v3):
    out = {'manifest.json': json.dumps(manifest(v3), indent=2).encode(),
           'content.js': (SRC / 'content.js').read_bytes(),
           'content.css': (SRC / 'content.css').read_bytes()}
    for s in SIZES:
        out[f'icons/icon-{s}.png'] = icon_png(s)
    return out

def write_zip(path, fs):
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in fs.items():
            z.writestr(name, data)

if __name__ == '__main__':
    shutil.rmtree(DIST, ignore_errors=True)
    DIST.mkdir()
    chrome, orion = files(True), files(False)
    write_zip(DIST / 'youtube-speed-chrome.zip', chrome)
    write_zip(DIST / 'youtube-speed-orion.zip', orion)
    shutil.copy(DIST / 'youtube-speed-orion.zip', DIST / 'youtube-speed-orion.xpi')
    for name, data in chrome.items():
        p = DIST / 'chrome' / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
    print('Built:', *sorted(p.name for p in DIST.iterdir()))

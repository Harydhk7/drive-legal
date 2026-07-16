#!/usr/bin/env python3
"""Generates minimal valid solid-color PNG placeholder assets for Expo.
Pure stdlib (zlib + struct) — no Pillow/sharp dependency needed.
"""
import os
import struct
import zlib

ASSETS_DIR = os.path.join(os.path.dirname(__file__), "..", "assets")

# App theme: dark navy background (#050d1f), cyan accent (#06b6d4).
NAVY = (5, 13, 31, 255)
ACCENT = (6, 182, 212, 255)


def _chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def make_png(path: str, width: int, height: int, rgba, border_px: int = 0, border_rgba=None) -> None:
    """Write a solid-color RGBA PNG, optionally with a border ring (for a simple mark)."""
    raw = bytearray()
    for y in range(height):
        raw.append(0)  # no filter for this scanline
        for x in range(width):
            px = rgba
            if border_px and border_rgba and (
                x < border_px or x >= width - border_px or y < border_px or y >= height - border_px
            ):
                px = border_rgba
            raw.extend(px)
    compressed = zlib.compress(bytes(raw), 9)

    sig = b"\x89PNG\r\n\x1a\n"
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA, no interlace
    png = sig + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", compressed) + _chunk(b"IEND", b"")

    with open(path, "wb") as f:
        f.write(png)
    print(f"wrote {path} ({width}x{height})")


if __name__ == "__main__":
    os.makedirs(ASSETS_DIR, exist_ok=True)
    # App icon — opaque navy square with a cyan ring accent.
    make_png(os.path.join(ASSETS_DIR, "icon.png"), 1024, 1024, NAVY, border_px=48, border_rgba=ACCENT)
    # Splash screen background — matches app.json's splash backgroundColor.
    make_png(os.path.join(ASSETS_DIR, "splash.png"), 1200, 1200, NAVY)
    # Android adaptive icon foreground layer.
    make_png(os.path.join(ASSETS_DIR, "adaptive-icon.png"), 1024, 1024, NAVY, border_px=48, border_rgba=ACCENT)
    # Web favicon.
    make_png(os.path.join(ASSETS_DIR, "favicon.png"), 48, 48, ACCENT)
    # In-app brand mark (Brand.tsx Logo component) — square, clipped to a circle at render time.
    make_png(os.path.join(ASSETS_DIR, "logo.png"), 512, 512, NAVY, border_px=24, border_rgba=ACCENT)

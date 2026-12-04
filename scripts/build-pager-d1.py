#!/usr/bin/env python3
"""Trace the exposed skull silhouette in the approved 1200×812 D1 PNG."""
import argparse
import hashlib
from pathlib import Path

from PIL import Image, ImageFilter

SOURCE_SHA = "59fc753b14cfd5ac18d8dbc7f50f4708ad791f7c02da115a251a17e2e5a836db"
OUTPUT = Path(__file__).resolve().parents[1] / "apps/web/public/assets/pager/d1.png"


def render(source: Path) -> Image.Image:
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA:
        raise ValueError("Expected the approved transparent D1 source PNG")
    original = Image.open(source).convert("RGBA")
    # The charm crosses the left side of the case at x=108. Only its exposed
    # pixels seed the stroke. The opaque case and the face stay above the mask.
    silhouette = Image.new("L", original.size)
    skull = original.getchannel("A").crop((0, 278, 106, 487))
    silhouette.paste(skull.point(lambda alpha: 255 if alpha >= 128 else 0), (0, 278))
    # Four source pixels are just over one display pixel at 340 px.
    stroke = silhouette.filter(ImageFilter.MaxFilter(9))
    stroke.paste(0, (108, 0, original.width, original.height))
    outline = Image.new("RGBA", original.size)
    outline.putalpha(stroke)
    return Image.alpha_composite(outline, original)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    args = parser.parse_args()
    render(args.source).save(OUTPUT, optimize=True)

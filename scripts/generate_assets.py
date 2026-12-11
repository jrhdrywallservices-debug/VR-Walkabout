#!/usr/bin/env python3
"""Generate placeholder demo assets: equirectangular panoramas and a popup image.

Run from the repo root:  python3 scripts/generate_assets.py
"""
import os

from PIL import Image, ImageDraw, ImageFont

W, H = 2048, 1024
OUT = os.path.join(os.path.dirname(__file__), "..", "public")

PANOS = {
    "lobby": {"top": (38, 70, 120), "bottom": (18, 24, 38), "accent": (90, 160, 255)},
    "hall": {"top": (34, 100, 70), "bottom": (16, 30, 24), "accent": (110, 230, 160)},
    "studio": {"top": (96, 56, 120), "bottom": (30, 18, 38), "accent": (220, 140, 255)},
}

CARDINALS = [(0.5, "FRONT"), (0.75, "RIGHT"), (0.0, "BACK"), (0.25, "LEFT")]


def font(size):
    for path in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def make_pano(name, cfg):
    img = Image.new("RGB", (W, H))
    draw = ImageDraw.Draw(img)

    horizon = H // 2
    zenith = lerp(cfg["top"], (235, 240, 250), 0.45)
    floor_far = lerp(cfg["top"], (255, 255, 255), 0.15)
    floor_near = lerp(cfg["bottom"], (120, 128, 140), 0.45)
    for y in range(H):
        if y < horizon:
            c = lerp(zenith, cfg["top"], y / horizon)
        else:
            t = (y - horizon) / (H - horizon)
            c = lerp(floor_far, floor_near, t)
        draw.line([(0, y), (W, y)], fill=c)

    # Meridian grid lines every 30 degrees
    for i in range(12):
        x = int(W * i / 12)
        draw.line([(x, 0), (x, H)], fill=lerp(cfg["accent"], (255, 255, 255), 0.25), width=2)
    draw.line([(0, horizon), (W, horizon)], fill=cfg["accent"], width=4)

    # Pillars to give a sense of space
    for i in range(8):
        x = int(W * (i + 0.5) / 8)
        pw = 36
        draw.rectangle([x - pw, horizon - 190, x + pw, horizon + 240], fill=lerp(cfg["accent"], (40, 44, 52), 0.55))
        draw.rectangle([x - pw, horizon - 190, x + pw, horizon - 170], fill=cfg["accent"])

    # Cardinal direction labels
    big = font(84)
    small = font(40)
    for frac, label in CARDINALS:
        x = int(W * frac) % W
        text = f"{name.upper()} · {label}"
        tw = draw.textlength(text, font=big)
        draw.text((x - tw / 2, horizon - 330), text, font=big, fill=(255, 255, 255))

    note = "VR Walkabout demo panorama"
    tw = draw.textlength(note, font=small)
    draw.text((W / 2 - tw / 2, H - 90), note, font=small, fill=lerp(cfg["accent"], (255, 255, 255), 0.5))

    path = os.path.join(OUT, "panos", f"{name}.jpg")
    img.save(path, quality=82)
    print("wrote", path)


def make_artwork():
    img = Image.new("RGB", (800, 600), (18, 22, 30))
    draw = ImageDraw.Draw(img)
    cx, cy = 400, 300
    for i in range(14, 0, -1):
        r = i * 24
        hue = (i * 37) % 255
        draw.ellipse(
            [cx - r, cy - r * 0.75, cx + r, cy + r * 0.75],
            outline=(hue, 140, 255 - hue),
            width=6,
        )
    f = font(44)
    text = "Placeholder Artwork"
    tw = draw.textlength(text, font=f)
    draw.text((cx - tw / 2, 520), text, font=f, fill=(235, 240, 250))
    path = os.path.join(OUT, "media", "artwork.jpg")
    img.save(path, quality=88)
    print("wrote", path)


if __name__ == "__main__":
    os.makedirs(os.path.join(OUT, "panos"), exist_ok=True)
    os.makedirs(os.path.join(OUT, "media"), exist_ok=True)
    for name, cfg in PANOS.items():
        make_pano(name, cfg)
    make_artwork()

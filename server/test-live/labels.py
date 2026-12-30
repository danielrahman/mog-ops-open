"""Synthetic pack photos for the live test, drawn locally: no real photo leaves the machine.

Usage: python3 -I labels.py OUT_DIR
Writes OUT_DIR/label-small.jpg and OUT_DIR/label-cut.jpg, 1536x2048 like a photo from the app.

label-small.jpg: a made-up skyr whose whole nutrition table is printed small, so it is hard to read once the server
shrinks the photo for the coach. Per 100 g: 89 kcal, 10.1 g protein; the cup is 140 g (125 kcal, 14.1 g protein).
label-cut.jpg: a real product's front (brand, name, flavour, weight) with the nutrition table cut off at the bottom
edge: the values have to come from the web.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1536, 2048
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"


def font(size, bold=False):
    return ImageFont.truetype(BOLD if bold else FONT, size)


def centered(draw, y, text, f, fill):
    w = draw.textlength(text, font=f)
    draw.text(((W - w) / 2, y), text, font=f, fill=fill)


def small_table():
    img = Image.new("RGB", (W, H), (236, 232, 226))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((180, 120, W - 180, H - 140), radius=60, fill=(250, 250, 248), outline=(200, 40, 70), width=8)
    centered(d, 260, "Mlékárna Zkušební", font(70, True), (200, 40, 70))
    centered(d, 400, "SKYR", font(260, True), (30, 30, 60))
    centered(d, 720, "jahoda", font(120), (200, 40, 70))
    centered(d, 900, "vysoký obsah bílkovin", font(64), (30, 30, 60))
    centered(d, 1010, "140 g", font(90, True), (30, 30, 60))
    rows = [
        ("Výživové údaje na 100 g výrobku", ""),
        ("Energetická hodnota", "376 kJ / 89 kcal"),
        ("Tuky", "0,2 g"),
        ("  z toho nasycené mastné kyseliny", "0,1 g"),
        ("Sacharidy", "11,8 g"),
        ("  z toho cukry", "11,0 g"),
        ("Bílkoviny", "10,1 g"),
        ("Sůl", "0,10 g"),
    ]
    f = font(17)
    x0, x1, y = 420, 1110, 1560
    for name, value in rows:
        d.text((x0, y), name, font=f, fill=(40, 40, 40))
        d.text((x1 - d.textlength(value, font=f), y), value, font=f, fill=(40, 40, 40))
        y += 26
        d.line((x0, y - 4, x1, y - 4), fill=(170, 170, 170), width=1)
    d.text((x0, y + 12), "Spotřebujte do: viz víčko. Skladujte při 2 až 6 °C.", font=font(15), fill=(90, 90, 90))
    return img


def cut_table():
    img = Image.new("RGB", (W, H), (228, 236, 242))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((160, 140, W - 160, H + 200), radius=80, fill=(252, 252, 250), outline=(20, 70, 140), width=8)
    centered(d, 300, "Bohušovická mlékárna", font(80, True), (20, 70, 140))
    centered(d, 470, "Islandský", font(120), (20, 70, 140))
    centered(d, 610, "SKYR", font(280, True), (20, 40, 90))
    centered(d, 930, "Tradice", font(110, True), (20, 70, 140))
    centered(d, 1090, "jahoda", font(120), (200, 40, 70))
    centered(d, 1260, "vysoký obsah proteinu", font(64), (20, 40, 90))
    centered(d, 1370, "130 g", font(100, True), (20, 40, 90))
    # Only the head of the table is in the frame; the rows run off the bottom edge.
    f = font(30)
    d.text((300, 1950), "Výživové údaje na 100 g výrobku:", font=f, fill=(40, 40, 40))
    d.text((300, 1995), "Energie/Energia", font=f, fill=(40, 40, 40))
    d.text((300, 2034), "Tuky/Tuky", font=f, fill=(40, 40, 40))
    return img


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    small_table().save(out / "label-small.jpg", quality=88)
    cut_table().save(out / "label-cut.jpg", quality=88)


if __name__ == "__main__":
    main()

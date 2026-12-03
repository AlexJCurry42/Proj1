"""Contact sheet: python3 sheet.py out.png "title" img1 img2 ... (labels = file stems)."""
import sys, os
from PIL import Image, ImageDraw, ImageFont

out, title, files = sys.argv[1], sys.argv[2], sys.argv[3:]
cols = int(os.environ.get('COLS', len(files)))
ims = [Image.open(f).convert('RGB') for f in files]
w = int(os.environ.get('W', 300))
ims = [im.resize((w, int(im.height * w / im.width)), Image.LANCZOS) for im in ims]
h = max(im.height for im in ims)
rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (cols * (w + 6) + 6, rows * (h + 26) + 30), (20, 20, 26))
d = ImageDraw.Draw(sheet)
try:
    font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 13)
except Exception:
    font = ImageFont.load_default()
d.text((8, 8), title, fill=(230, 230, 240), font=font)
for i, (im, f) in enumerate(zip(ims, files)):
    x, y = 6 + (i % cols) * (w + 6), 30 + (i // cols) * (h + 26)
    sheet.paste(im, (x, y + 18))
    d.text((x, y + 2), os.path.splitext(os.path.basename(f))[0], fill=(200, 200, 215), font=font)
sheet.save(out)

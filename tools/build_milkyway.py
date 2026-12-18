"""Render the Milky Way glow texture (galactic equirectangular, l=0 at centre).

Usage: python3 build_milkyway.py <mw.json from d3-celestial> <out.jpg>
Brightness contours (5 levels) are filled, blurred and given cloud/dust structure
with periodic fractal noise. Pixel values are sqrt-encoded; the shader squares them.
"""
import json, math, sys
import numpy as np
from PIL import Image, ImageDraw

W, H = 4096, 2048
EQ2GAL = np.array([[-0.0548755604, -0.8734370902, -0.4838350155],
                   [ 0.4941094279, -0.4448296300,  0.7469822445],
                   [-0.8676661490, -0.1980763734,  0.4559837762]])

def to_gal(ra, dec):
    ra, dec = np.radians(ra), np.radians(dec)
    e = np.stack([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])
    g = EQ2GAL @ e
    return np.degrees(np.arctan2(g[1], g[0])), np.degrees(np.arcsin(np.clip(g[2], -1, 1)))

def px(l, b):
    return (l + 180.0) / 360.0 * W, (90.0 - b) / 180.0 * H

mw = json.load(open(sys.argv[1]))
levels = []
for feat in mw['features']:
    mask = np.zeros((H, W), dtype=bool)
    for poly in feat['geometry']['coordinates']:
        for ring in poly:
            a = np.array(ring, dtype=float)
            l, b = to_gal(a[:, 0], a[:, 1])
            lu = np.degrees(np.unwrap(np.radians(l)))
            span = lu[-1] - lu[0]
            pts_l, pts_b = list(lu), list(b)
            if abs(span) > 180:          # ring circles the sky: close it through the south pole
                pts_l += [lu[-1], lu[0]]
                pts_b += [-90.0, -90.0]
            for k in (-360.0, 0.0, 360.0):
                img = Image.new('1', (W, H), 0)
                xy = [px(x + k, y) for x, y in zip(pts_l, pts_b)]
                xs = [p[0] for p in xy]
                if max(xs) < 0 or min(xs) > W:
                    continue
                ImageDraw.Draw(img).polygon(xy, fill=1)
                mask ^= np.array(img, dtype=bool)
    levels.append(mask.astype(np.float32))
    print(feat['id'], mask.mean())

def fft_blur(a, sigma):
    fy = np.fft.fftfreq(a.shape[0])[:, None]
    fx = np.fft.rfftfreq(a.shape[1])[None, :]
    g = np.exp(-2 * (math.pi * sigma) ** 2 * (fx ** 2 + fy ** 2))
    return np.fft.irfft2(np.fft.rfft2(a) * g, s=a.shape).astype(np.float32)

rng = np.random.default_rng(7)
def fractal(beta, lo, hi):
    n = rng.standard_normal((H, W)).astype(np.float32)
    fy = np.fft.fftfreq(H)[:, None] * H
    fx = np.fft.rfftfreq(W)[None, :] * W / 2      # pixels are square in degrees: W spans 360, H 180
    f = np.sqrt(fx ** 2 + fy ** 2) + 1e-6
    amp = f ** (-beta) * (f > lo) * np.exp(-(f / hi) ** 2)
    r = np.fft.irfft2(np.fft.rfft2(n) * amp, s=(H, W))
    r = (r - r.mean()) / (r.std() + 1e-9)
    return r.astype(np.float32)

w = [0.10, 0.16, 0.24, 0.28, 0.30]
blur = [16, 10, 7, 5, 4]
B = sum(wi * fft_blur(m, s) for wi, m, s in zip(w, levels, blur))

L = (np.arange(W, dtype=np.float32) + 0.5) / W * 360 - 180
Bl = 90 - (np.arange(H, dtype=np.float32) + 0.5) / H * 180
LL, BB = np.meshgrid(L, Bl)

clouds = fractal(1.25, 3, 380)        # large star clouds
grain = fractal(1.0, 30, 700)        # finer clumping
dust = fractal(1.3, 6, 900)
ridge = np.clip(1 - np.abs(dust) * 1.6, 0, 1) ** 3   # thin dark filaments

B = B * np.clip(0.78 + 0.26 * clouds, 0.3, 1.5) * np.clip(0.95 + 0.07 * grain, 0.8, 1.15)
near_plane = np.exp(-(BB / 7.0) ** 2) * np.exp(-(LL / 110.0) ** 2)
B = B * (1 - 0.55 * ridge * near_plane)
# smooth unresolved-star glow concentrated toward the plane and the bulge
B += 0.05 * np.exp(-np.abs(BB) / 10.0) * (0.55 + 0.45 * np.cos(np.radians(LL)))
B += 0.22 * np.exp(-(LL / 11.0) ** 2 - (BB / 6.5) ** 2) * np.clip(0.75 + 0.3 * clouds, 0.3, 1.4)
# Magellanic Clouds (not part of the contour data)
for (l0, b0, sl, sb, amp) in ((280.47 - 360, -32.89, 3.2, 2.6, 0.55), (302.8 - 360, -44.3, 1.6, 1.0, 0.35)):
    d2 = ((LL - l0) * math.cos(math.radians(b0)) / sl) ** 2 + ((BB - b0) / sb) ** 2
    B += amp * np.exp(-d2) * np.clip(0.8 + 0.35 * clouds, 0.3, 1.5)
    bar = ((LL - l0 - 0.5) * math.cos(math.radians(b0)) / (sl * 0.55)) ** 2 + ((BB - b0 + 0.3) / (sb * 0.25)) ** 2
    B += amp * 0.6 * np.exp(-bar)
B = np.clip(B, 0, None)
B /= np.percentile(B, 99.97)
B = np.clip(B, 0, 1) ** 1.25

centre = np.exp(-(LL / 55.0) ** 2)[..., None]
warm = np.array([1.0, 0.86, 0.70], np.float32)
cool = np.array([0.80, 0.88, 1.0], np.float32)
col = cool * (1 - centre) + warm * centre
dusty = (ridge * near_plane)[..., None]
col = col * (1 - 0.35 * dusty) + np.array([0.75, 0.55, 0.40], np.float32) * 0.35 * dusty
rgb = np.sqrt(np.clip(B[..., None] * col, 0, 1))
Image.fromarray((rgb * 255 + 0.5).astype(np.uint8)).save(sys.argv[2], quality=88, optimize=True)
print('done')

"""Build the compact data files the app loads.

Usage: python3 build_data.py <download_dir> <out_dir>
Sources (downloaded separately):
  HYG star database v4.1 (CC BY-SA 4.0) - astronexus/HYG-Database
  d3-celestial data (BSD-3-Clause) - ofrohn/d3-celestial: constellations, lines,
  boundaries, deep-sky objects, Messier names, Local Group.
"""
import csv, json, math, sys, os, hashlib

src, out = sys.argv[1], sys.argv[2]
J = lambda f: json.load(open(os.path.join(src, f), encoding='utf-8'))

GREEK = {'Alp':'α','Bet':'β','Gam':'γ','Del':'δ','Eps':'ε','Zet':'ζ','Eta':'η','The':'θ','Iot':'ι',
         'Kap':'κ','Lam':'λ','Mu':'μ','Nu':'ν','Xi':'ξ','Omi':'ο','Pi':'π','Rho':'ρ','Sig':'σ',
         'Tau':'τ','Ups':'υ','Phi':'φ','Chi':'χ','Psi':'ψ','Ome':'ω'}
SUP = str.maketrans('0123456789', '⁰¹²³⁴⁵⁶⁷⁸⁹')

def ra360(x):
    x = float(x) % 360.0
    return round(x, 4)

# ---------------- stars ----------------
rows = []
for r in csv.DictReader(open(os.path.join(src, 'hyg.csv'), encoding='utf-8')):
    if r['id'] == '0' or r['mag'] == '':
        continue
    mag = float(r['mag'])
    ra = float(r['ra']) * 15.0
    dec = float(r['dec'])
    ci = r['ci']
    ci = '' if ci == '' else '%.2f' % float(ci)
    sp = r['spect'][:1].upper()
    sp = sp if sp in 'OBAFGKM' and sp else ''
    d = float(r['dist'] or 0)
    ly = ''
    if 0 < d < 99999:
        lyv = d * 3.26156
        ly = ('%.1f' % lyv) if lyv < 100 else str(int(round(lyv)))
    name = r['proper'].replace(',', ' ').strip()
    desig = ''
    if r['bayer']:
        b = r['bayer'].split('-')
        g = GREEK.get(b[0], b[0])
        if len(b) > 1:
            g += b[1].translate(SUP)
        desig = g + ' ' + r['con']
    elif r['flam']:
        desig = r['flam'] + ' ' + r['con']
    rows.append((mag, '%.4f,%.4f,%.2f,%s,%s,%s,%s,%s' % (ra, dec, mag, ci, sp, ly, name, desig)))

rows.sort(key=lambda x: x[0])
hdr = 'ra,dec,mag,ci,sp,ly,name,desig\n'
with open(os.path.join(out, 'stars-a.csv'), 'w', encoding='utf-8') as f:
    f.write(hdr + '\n'.join(l for m, l in rows if m <= 6.5) + '\n')
with open(os.path.join(out, 'stars-b.csv'), 'w', encoding='utf-8') as f:
    f.write(hdr + '\n'.join(l for m, l in rows if m > 6.5) + '\n')
print('stars', len(rows), sum(1 for m, _ in rows if m <= 6.5))

# ---------------- constellations ----------------
cons = {f['id']: f for f in J('constellations.json')['features']}
lines = {f['id']: f['geometry']['coordinates'] for f in J('constellations.lines.json')['features']}
bounds = J('constellations.bounds.json')['features']
recs = []
for cid, f in sorted(cons.items()):
    p = f['properties']
    lon, lat = f['geometry']['coordinates']
    recs.append({'id': cid, 'name': p['name'].replace('\u2005', ' '), 'en': p['en'].replace('\u2005', ' '),
                 'rank': int(p['rank']), 'pos': [ra360(lon), round(lat, 3)],
                 'lines': [[[ra360(a), round(b, 4)] for a, b in seg] for seg in lines.get(cid, [])]})
with open(os.path.join(out, 'constellations.json'), 'w', encoding='utf-8') as fo:
    fo.write('[\n' + ',\n'.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) for r in recs) + '\n]\n')

# boundaries: dedupe shared edges
edges = {}
for f in bounds:
    g = f['geometry']
    polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
    for poly in polys:
        for ring in poly:
            pts = [(ra360(a), round(b, 4)) for a, b in ring]
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]
                key = (a, b) if a < b else (b, a)
                edges[key] = 1
# chain edges into polylines for compactness
from collections import defaultdict
adj = defaultdict(list)
for a, b in edges:
    adj[a].append(b); adj[b].append(a)
used = set(); polylines = []
for a, b in edges:
    if (a, b) in used:
        continue
    line = [a, b]; used.add((a, b)); used.add((b, a))
    for end in (1, 0):
        while True:
            cur = line[-1] if end else line[0]
            nxt = None
            for n in adj[cur]:
                if (cur, n) not in used:
                    nxt = n; break
            if nxt is None or len(adj[cur]) != 2:
                break
            used.add((cur, nxt)); used.add((nxt, cur))
            if end: line.append(nxt)
            else: line.insert(0, nxt)
    polylines.append(line)
with open(os.path.join(out, 'bounds.json'), 'w') as fo:
    fo.write('[\n' + ',\n'.join(json.dumps([list(p) for p in l], separators=(',', ':')) for l in polylines) + '\n]\n')
print('bounds polylines', len(polylines), 'edges', len(edges))

# ---------------- deep sky ----------------
NAMES = {
 'LMC': 'Large Magellanic Cloud', 'SMC': 'Small Magellanic Cloud', 'Cr 70': "Orion's Belt", 'Mel 111': 'Coma Star Cluster', 'Cr 399': 'Coathanger', 'Mel 20': 'Alpha Persei Cluster', 'Cr 69': 'Lambda Orionis Cluster', 'Mel 25': 'Hyades', 'NGC 104': '47 Tucanae', 'NGC 5139': 'Omega Centauri', 'NGC 253': 'Sculptor Galaxy', 'NGC 5128': 'Centaurus A',
 'NGC 7000': 'North America Nebula', 'NGC 869': 'Double Cluster', 'NGC 884': 'Double Cluster',
 'NGC 3372': 'Carina Nebula', 'NGC 2070': 'Tarantula Nebula', 'NGC 6992': 'Eastern Veil Nebula',
 'NGC 6960': 'Western Veil Nebula', 'NGC 7293': 'Helix Nebula', 'NGC 2392': 'Eskimo Nebula',
 'NGC 6543': "Cat's Eye Nebula", 'NGC 3242': 'Ghost of Jupiter', 'NGC 7009': 'Saturn Nebula',
 'NGC 7662': 'Blue Snowball', 'NGC 2237': 'Rosette Nebula', 'NGC 2244': 'Rosette Cluster',
 'NGC 1499': 'California Nebula', 'NGC 2264': 'Christmas Tree Cluster', 'NGC 4565': 'Needle Galaxy',
 'NGC 4755': 'Jewel Box', 'NGC 3532': 'Wishing Well Cluster', 'IC 2602': 'Southern Pleiades',
 'IC 1396': "Elephant's Trunk Nebula", 'IC 1805': 'Heart Nebula', 'IC 1848': 'Soul Nebula',
 'NGC 2024': 'Flame Nebula', 'NGC 6888': 'Crescent Nebula', 'NGC 457': 'Owl Cluster',
 'NGC 7635': 'Bubble Nebula', 'NGC 4038': 'Antennae Galaxies', 'NGC 4631': 'Whale Galaxy',
 'NGC 6826': 'Blinking Planetary', 'NGC 3628': 'Hamburger Galaxy', 'NGC 6822': "Barnard's Galaxy",
 'IC 342': 'Hidden Galaxy', 'NGC 2516': 'Southern Beehive', 'NGC 3766': 'Pearl Cluster',
 'NGC 1365': 'Great Barred Spiral', 'NGC 1316': 'Fornax A', 'NGC 6946': 'Fireworks Galaxy',
 'NGC 55': 'String of Pearls Galaxy', 'NGC 300': 'Sculptor Pinwheel', 'NGC 891': 'Silver Sliver Galaxy',
 'NGC 2403': 'Caldwell 7', 'NGC 7331': 'Deer Lick Galaxy', 'NGC 6231': 'Northern Jewel Box',
 'NGC 6752': 'Great Peacock Globular', 'NGC 3115': 'Spindle Galaxy', 'NGC 4449': 'Box Galaxy',
 'NGC 2683': 'UFO Galaxy', 'NGC 4594': 'Sombrero Galaxy', 'NGC 1977': 'Running Man Nebula',
 'NGC 6302': 'Bug Nebula', 'NGC 2440': '', 'NGC 6397': '', 'IC 4665': 'Summer Beehive',
 'NGC 752': '', 'NGC 2451': '', 'NGC 6633': "Tweedledum", 'IC 4756': 'Tweedledee',
 'NGC 1981': '', 'NGC 2362': 'Tau Canis Majoris Cluster', 'NGC 6210': 'Turtle Nebula',
 'NGC 1535': "Cleopatra's Eye", 'NGC 6572': 'Emerald Nebula', 'NGC 5907': 'Splinter Galaxy',
 'NGC 4244': 'Silver Needle Galaxy', 'NGC 4216': '', 'NGC 2841': '', 'NGC 3132': 'Southern Ring Nebula',
 'NGC 5189': 'Spiral Planetary', 'NGC 2818': '', 'NGC 6164': '', 'NGC 1514': 'Crystal Ball Nebula',
}
MNAMES = {'M31': 'Andromeda Galaxy', 'M33': 'Triangulum Galaxy', 'M51': 'Whirlpool Galaxy', 'M101': 'Pinwheel Galaxy',
          'M104': 'Sombrero Galaxy', 'M102': 'Spindle Galaxy', 'M83': 'Southern Pinwheel', 'M7': "Ptolemy's Cluster",
          'M81': "Bode's Galaxy", 'M94': "Croc's Eye Galaxy", 'M64': 'Black Eye Galaxy', 'M24': 'Sagittarius Star Cloud',
          'M44': 'Beehive Cluster', 'M73': '', 'M40': 'Winnecke 4', 'M45': 'Pleiades'}
PA = {'M31': 35, 'M32': 170, 'M110': 170, 'M33': 23, 'M81': 157, 'M82': 65, 'M51': 163, 'M63': 105, 'M64': 115,
      'M65': 3, 'M66': 173, 'M74': 0, 'M77': 70, 'M83': 45, 'M84': 135, 'M85': 10, 'M86': 128, 'M87': 0, 'M88': 141,
      'M90': 23, 'M94': 105, 'M98': 153, 'M99': 0, 'M100': 30, 'M101': 0, 'M102': 122, 'M104': 89, 'M105': 70,
      'M106': 150, 'M108': 79, 'M109': 140, 'M49': 155, 'M58': 95, 'M59': 165, 'M60': 105, 'M61': 45, 'M89': 0,
      'M91': 110, 'M95': 15, 'M96': 168, 'M42': 0, 'M8': 90, 'M17': 125, 'M27': 125, 'M76': 40, 'M1': 125,
      'NGC 253': 52, 'NGC 4565': 136, 'NGC 891': 22, 'NGC 5128': 35, 'NGC 55': 108, 'NGC 300': 111,
      'NGC 4631': 86, 'NGC 3628': 104, 'NGC 2403': 127, 'NGC 7331': 171, 'NGC 1365': 32, 'NGC 2841': 147,
      'NGC 4216': 19, 'NGC 5907': 155, 'NGC 4244': 48, 'NGC 3115': 43, 'NGC 2683': 43, 'LMC': 170, 'SMC': 45,
      'NGC 7000': 0, 'NGC 1499': 120, 'NGC 6992': 10, 'NGC 6960': 10}
GAL = {'s', 's0', 'e', 'i', 'sd', 'g'}

def dims(s):
    if not s:
        return 0.0, 0.0
    p = [float(x) for x in str(s).split('x') if x.strip() not in ('',)]
    if not p:
        return 0.0, 0.0
    return (p[0], p[1] if len(p) > 1 else p[0])

def hpa(k):
    return int(hashlib.md5(k.encode()).hexdigest()[:4], 16) % 180

def fnum(x):
    try:
        v = float(x)
        return None if (v >= 99 or v <= 0.05) else v
    except Exception:
        return None

dsos, seen = [], set()
for f in J('messier.json')['features']:
    p = f['properties']; mid = f['id']
    lon, lat = f['geometry']['coordinates']
    a, b = dims(p['dim'])
    t = p['type']
    if t == 'pos':
        t = 'ast'
    nm = MNAMES.get(mid, p.get('alt', '') or '').replace('´', "'")
    if nm == 'Andromeda': nm = 'Andromeda Galaxy'
    if nm == 'Triangulum': nm = 'Triangulum Galaxy'
    if nm == 'Whirlpool': nm = 'Whirlpool Galaxy'
    if nm == 'Pinwheel': nm = 'Pinwheel Galaxy'
    if nm == 'Sombrero': nm = 'Sombrero Galaxy'
    if nm == 'Spindle': nm = 'Spindle Galaxy'
    if nm == 'Blackeye Galaxy': nm = 'Black Eye Galaxy'
    dsos.append({'id': mid, 'alt': p['desig'], 'name': nm, 't': t, 'ra': ra360(lon), 'dec': round(lat, 4),
                 'mag': fnum(p['mag']), 'a': a, 'b': b, 'pa': PA.get(mid, hpa(mid))})
    for d in str(p['desig']).split('/'):
        seen.add(d.strip())
    seen.add('M ' + mid[1:])

lim = {'s': 11.5, 's0': 11.2, 'e': 11.2, 'i': 11.2, 'sd': 11.5, 'g': 11.0, 'pn': 11.5, 'gc': 9.8, 'oc': 7.5,
       'bn': 9.0, 'en': 9.5, 'sfr': 9.0, 'rn': 8.0, 'snr': 9.0}
for f in J('dsos.14.json')['features']:
    p = f['properties']; des = p['desig']; t = p['type']
    if des in seen or t not in lim:
        continue
    mag = fnum(p['mag'])
    a, b = dims(p['dim'])
    named = des in NAMES and NAMES[des]
    if t in ('bn', 'en', 'sfr', 'snr', 'rn') and not named:
        if mag is None or mag > 8.0 or a < 4:
            continue
    if mag is None:
        if not named:
            continue
    elif mag > lim[t] and not named:
        continue
    if not named and not des.startswith(('NGC ', 'IC ')):
        continue
    lon, lat = f['geometry']['coordinates']
    tt = 'e' if t == 'g' else t
    dsos.append({'id': des, 'alt': '', 'name': NAMES.get(des, ''), 't': tt, 'ra': ra360(lon), 'dec': round(lat, 4),
                 'mag': mag, 'a': a, 'b': b, 'pa': PA.get(des, hpa(des))})
    seen.add(des)

for d in dsos:
    if d['id'] in ('LMC', 'SMC'):
        d['t'] = 'i'; d['mc'] = 1
dsos.sort(key=lambda d: (d['mag'] if d['mag'] is not None else 9.5))
with open(os.path.join(out, 'dso.json'), 'w', encoding='utf-8') as fo:
    fo.write('[\n' + ',\n'.join(json.dumps(d, ensure_ascii=False, separators=(',', ':')) for d in dsos) + '\n]\n')
from collections import Counter
print('dsos', len(dsos), Counter(d['t'] for d in dsos))

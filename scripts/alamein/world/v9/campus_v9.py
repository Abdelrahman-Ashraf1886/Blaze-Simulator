"""New Alamein campus as it stands in the current satellite view, for the grey model (V9).

Shapes are estimated by eye in view pixels and converted to metres east and north of the V8 origin. Nothing here
is surveyed. The satellite image itself is not stored or used as a texture.
`python3 campus_v9.py` writes campus_v9.json.
"""
import csv, json, math, pathlib

HERE = pathlib.Path(__file__).parent
LAT0, LON0 = 30.828385, 28.880146
M_LAT, M_LON = 110850.0, 95690.0
# View name: centre latitude, longitude, metres per pixel
VIEWS = {'n': (30.8298, 28.8827, .29388), 'm': (30.8280, 28.8813, .29388), 's': (30.8263, 28.8802, .29388), 'e': (30.8268, 28.8828, .29388),
         'o': (30.8278, 28.8815, 1.1755)}
U = 1.28

def en(view, p):
    la, lo, k = VIEWS[view]
    return [round((lo - LON0) * M_LON + (p[0] - 697) * k, 2), round((la - LAT0) * M_LAT - (p[1] - 432) * k, 2)]

def poly(view, *pts): return [en(view, p) for p in pts]
def circle(view, c, r, n=40, a0=0, a1=360):
    x, y = en(view, c); r *= VIEWS[view][2]
    return [[round(x + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), 2), round(y + r * math.sin(math.radians(a0 + (a1 - a0) * i / n)), 2)] for i in range(n)]

V8 = {}
def v8(code, grow=0.0):
    """V8 footprint, kept where it fits the view."""
    e, n, w, d, a = V8[code]
    t = -math.radians(31 - a); w = w * U / 2 + grow; d = d * U / 2 + grow
    return [[round(e + u * math.cos(t) - v * math.sin(t), 2), round(n + u * math.sin(t) + v * math.cos(t), 2)] for u, v in ((-w, -d), (w, -d), (w, d), (-w, d))]

def band(view, pts, width):
    """Road strip around a centre line."""
    P = [en(view, p) for p in pts]; L, R = [], []
    for i, p in enumerate(P):
        a, b = P[max(0, i - 1)], P[min(len(P) - 1, i + 1)]; dx, dy = b[0] - a[0], b[1] - a[1]; s = math.hypot(dx, dy)
        nx, ny = -dy / s * width / 2, dx / s * width / 2
        L.append([round(p[0] + nx, 2), round(p[1] + ny, 2)]); R.append([round(p[0] - nx, 2), round(p[1] - ny, 2)])
    return L + R[::-1]

def build(v8_csv):
    for r in csv.DictReader(open(v8_csv, encoding='utf-8-sig')):
        V8[r.get('code') or r['id']] = tuple(float(r[k]) for k in ('east', 'north', 'w', 'd', 'angle'))
    B = []
    def b(id, use, h, state, sure, basis, outline, holes=(), base=0.0):
        B.append(dict(id=id, use=use, top_m=h, base_m=base, state=state, use_confidence=sure, height_basis=basis, outline=outline, holes=list(holes)))
    F, S, G = 'floors counted in photos, 4 m each', 'shadow length', 'guess from similar buildings'
    b('A1', 'Medicine and Dentistry, north block', 20.9, 'built', 'high', F, poly('n', (652, 122), (838, 226), (815, 262), (758, 235), (735, 285), (612, 222), (628, 170)))
    b('A1-drum', 'Round tower of A1', 21.3, 'built', 'high', F, circle('n', (769, 278), 33.6))
    b('A2', 'Medicine and Dentistry, courtyard block', 20.9, 'built', 'high', F, v8('A2'), [poly('n', (625, 362), (662, 388), (605, 480), (563, 453))])
    b('A4', 'Medicine and Dentistry, south block', 20.9, 'built', 'high', F, v8('A4'))
    b('A4-drum', 'Round tower of A4', 21.3, 'built', 'high', F, circle('n', (553, 639), 32))
    b('AI', 'Artificial Intelligence', 18.5, 'built', 'high', S, v8('AI'), [poly('n', (950, 348), (986, 372), (962, 402), (928, 380))])
    b('AI-drum', 'Round tower of AI', 18.9, 'built', 'high', S, circle('n', (949, 457), 45))
    b('LOG', 'International Transport and Logistics', 25.2, 'built', 'high', F, v8('LOG'))
    b('LOG-drum', 'Round tower of Logistics', 22.0, 'built', 'high', S, circle('n', (1097, 472), 33))
    b('B1', 'Engineering', 25.2, 'built', 'high', F, v8('B1'))
    b('M', 'Mosque', 12.4, 'built', 'high', 'V8', v8('M'))
    b('M-minaret', 'Minaret', 23.0, 'built', 'high', 'V8', circle('m', (858, 118), 7, 16))
    b('W1', 'Block beside the mosque', 13.5, 'unfinished', 'unknown', S, v8('W1'), [poly('n', (238, 755), (316, 775), (312, 793), (234, 773))])
    b('W1-drum', 'Round end of W1', 13.9, 'unfinished', 'unknown', S, circle('n', (231, 714), 32))
    b('W2', 'Block with a curved end', 12.0, 'unfinished', 'unknown', S, v8('W2'))
    b('W2-drum', 'Round end of W2', 12.4, 'unfinished', 'unknown', S, circle('m', (1106, 281), 27))
    b('D1', 'Main building with a round opening', 10.5, 'unfinished', 'likely', S, poly('m', (582, 298), (634, 328), (590, 478), (556, 590), (450, 572), (482, 482), (468, 468), (520, 370)), [circle('m', (553, 419), 29)])
    b('H', 'Raised base of the football pitch and running track', 3.0, 'unfinished', 'high', S, poly('m', (705, 315), (712, 285), (735, 255), (775, 232), (820, 222), (872, 230), (915, 255), (940, 295), (948, 340), (945, 385), (855, 695), (838, 735), (805, 768), (765, 785), (720, 785), (670, 768), (632, 732), (612, 690), (615, 630)))
    b('D3a', 'Grandstand, upper steps', 5.0, 'unfinished', 'high', G, poly('m', (962, 474), (980, 480), (938, 638), (922, 632)))
    b('D3b', 'Grandstand, lower steps', 3.6, 'unfinished', 'high', G, poly('m', (950, 472), (962, 474), (922, 632), (910, 628)))
    b('D4', 'Curved sports hall or theatre', 13.0, 'unfinished', 'likely', 'V8', poly('m', (262, 570), (300, 605), (330, 650), (355, 692), (290, 790), (250, 797), (205, 782), (162, 748), (125, 710), (112, 670), (130, 635), (160, 605), (215, 575)))
    b('S1', 'Residence or hospital block', 16.0, 'built', 'unknown', S, v8('S1'))
    b('S1-drum', 'Half-round bay of S1', 16.4, 'built', 'unknown', S, circle('s', (456, 224), 22))
    b('S2', 'Academy hospital', 26.0, 'built', 'high', S, v8('S2'))
    b('S2-front', 'Hospital entrance block', 8.0, 'built', 'high', G, poly('s', (517, 455), (545, 440), (700, 560), (656, 604), (505, 496)))
    b('S3', 'Tall block beside the hospital', 21.5, 'unfinished', 'unknown', S, v8('S3'))
    b('S3-drum', 'Half-round bay of S3', 21.9, 'unfinished', 'unknown', S, circle('s', (878, 478), 20))
    b('S4', 'Low building around an inner court', 4.0, 'unfinished', 'likely', S, poly('s', (745, 108), (900, 205), (865, 268), (757, 212), (725, 275), (668, 235)))
    b('E1', 'Long block under construction', 5.0, 'construction', 'unknown', S, poly('e', (714, 68), (756, 93), (750, 150), (722, 200), (680, 218), (638, 191)))
    b('E1b', 'Small block under construction', 5.0, 'construction', 'unknown', S, poly('e', (625, 70), (670, 90), (630, 148), (595, 130)))
    b('E1c', 'North head of the eastern works', 5.0, 'construction', 'unknown', S, poly('e', (712, 15), (800, 60), (780, 100), (728, 66)))
    b('E2', 'Low slab building', 4.3, 'construction', 'unknown', S, poly('e', (577, 202), (662, 255), (652, 298), (550, 240)))
    b('E6', 'Square slab', 1.5, 'construction', 'unknown', G, poly('e', (760, 285), (800, 315), (762, 390), (715, 355)))
    b('E3', 'Long block at the east wall', 7.2, 'construction', 'unknown', S, poly('e', (945, 225), (982, 250), (880, 420), (848, 390)))
    b('E3n', 'Block at the north-east wall', 9.4, 'construction', 'unknown', S, poly('e', (1040, 122), (1082, 155), (1047, 225), (1002, 190)))
    b('Y1', 'Site shed with a blue roof', 5.0, 'temporary', 'high', G, poly('e', (545, 425), (612, 465), (597, 502), (520, 457)))
    b('Y2', 'Small site building', 5.3, 'temporary', 'unknown', S, poly('e', (735, 520), (778, 560), (745, 617), (700, 590)))
    b('E4', 'Long low slab', 1.5, 'construction', 'unknown', S, poly('s', (1264, 425), (1294, 442), (1215, 602), (1173, 574)))
    b('E5', 'Courtyard building', 8.0, 'construction', 'unknown', S, v8('E5'), [poly('s', (1148, 701), (1178, 712), (1145, 772), (1113, 753))])
    b('N1', 'Unfinished slab beside the garden', 1.7, 'construction', 'unknown', 'V8', v8('N1'))
    b('N2', 'Unfinished slab, south part', 1.7, 'construction', 'unknown', 'V8', v8('N2'))
    b('G', 'West gate', 6.85, 'built', 'high', 'V8', v8('G'), base=5.6)
    b('G2', 'Long canopy between the entry roads', 5.0, 'built', 'high', G, poly('m', (172, 172), (318, 268), (300, 308), (138, 222)), base=4.4)
    b('GN', 'North gate', 6.0, 'built', 'high', G, poly('n', (1008, 158), (1140, 243), (1130, 258), (1000, 172)), base=4.8)
    b('O1', 'Low building outside the west wall, blue roof', 5.0, 'built', 'unknown', G, poly('n', (212, 150), (300, 195), (262, 262), (172, 212)))
    b('O2', 'Low buildings outside the west wall', 4.0, 'built', 'unknown', G, poly('n', (150, 215), (255, 290), (190, 385), (85, 325)), [poly('n', (160, 262), (215, 298), (180, 345), (125, 312))])

    g = []
    def s(id, kind, outline, holes=(), z=0.02): g.append(dict(id=id, kind=kind, z_m=z, outline=outline, holes=list(holes)))
    s('west-road', 'asphalt', band('o', [(745, -60), (430, 470), (362, 580), (200, 864)], 34))
    s('north-road', 'asphalt', band('o', [(560, -45), (725, 60), (1060, 255), (1394, 462)], 32))
    s('east-road', 'asphalt', band('o', [(1240, -40), (1060, 255), (750, 772)], 32))
    s('south-road', 'asphalt', band('o', [(63, 385), (362, 580), (750, 775), (905, 875)], 32))
    s('roundabout', 'asphalt', circle('o', (362, 580), 46), z=.03)
    s('roundabout-island', 'grass', circle('o', (362, 580), 20), z=.2)
    s('inner-west', 'asphalt', band('n', [(555, 5), (478, 130), (250, 520), (60, 850)], 12), z=.04)
    s('inner-west-2', 'asphalt', band('m', [(640, 15), (470, 280), (345, 470), (340, 570), (385, 680), (560, 770), (760, 880), (830, 790), (1210, 300)], 9), z=.04)
    s('inner-cross', 'asphalt', band('n', [(200, 640), (560, 840), (760, 960)], 14), z=.05)
    s('inner-cross-2', 'asphalt', band('m', [(780, 25), (1240, 300), (1394, 395)], 14), z=.05)
    s('inner-north', 'asphalt', band('n', [(560, 60), (640, 55), (900, 200), (1000, 275), (1250, 400), (1394, 480)], 15), z=.05)
    s('inner-east', 'asphalt', band('o', [(985, 258), (1005, 275), (985, 330), (905, 438), (885, 432)], 13), z=.05)
    s('north-gate-road', 'asphalt', band('n', [(1000, 270), (1060, 195), (1100, 120)], 16), z=.05)
    s('entry-north', 'asphalt', band('m', [(70, 125), (180, 140), (330, 235), (430, 330)], 9), z=.05)
    s('entry-south', 'asphalt', band('m', [(66, 255), (180, 300), (300, 375), (440, 400)], 9), z=.05)
    s('west-parking', 'asphalt', poly('n', (330, 215), (400, 260), (130, 720), (63, 690)), z=.05)
    s('hospital-parking', 'asphalt', poly('s', (445, 540), (480, 535), (625, 618), (640, 655), (610, 692), (570, 695), (440, 620), (425, 580)), z=.05)
    s('hospital-parking-2', 'asphalt', poly('s', (660, 660), (720, 650), (775, 685), (780, 725), (715, 805), (665, 812), (640, 780)), z=.05)
    s('garden', 'grass', poly('n', (770, 440), (842, 445), (975, 575), (800, 815), (640, 728)), z=.06)
    s('garden-path', 'paving', band('n', [(870, 250), (870, 300), (800, 345), (785, 400), (845, 450), (850, 520), (915, 560), (930, 605)], 4), z=.1)
    s('garden-circle', 'paving', circle('n', (845, 613), 35), z=.12)
    s('garden-basin', 'water', poly('n', (822, 655), (860, 682), (803, 782), (762, 755)), z=.12)
    s('medical-plaza', 'paving', poly('n', (735, 300), (800, 330), (770, 440), (640, 728), (560, 860), (440, 800), (610, 560)), z=.05)
    s('hospital-terrace', 'paving', poly('s', (552, 180), (862, 370), (790, 485), (620, 395), (500, 448), (415, 400)), z=.3)
    s('S1-court', 'grass', poly('s', (505, 170), (532, 187), (475, 300), (432, 275)), z=.1)
    s('pitch', 'sport', v8('F'), z=.08)
    s('gate-garden-north', 'grass', poly('m', (63, 150), (150, 165), (330, 270), (290, 300), (63, 165)), z=.05)
    s('gate-garden-south', 'grass', poly('m', (63, 290), (170, 320), (275, 385), (190, 425), (63, 355)), z=.05)
    s('gate-inner-garden', 'grass', poly('m', (445, 90), (505, 95), (505, 145), (420, 260), (385, 250), (380, 195)), z=.05)
    s('mosque-garden', 'grass', poly('m', (540, 160), (585, 140), (645, 190), (560, 300), (480, 400), (375, 540), (370, 470), (455, 330)), z=.05)
    wall = [*poly('o', (738, 112), (752, 104)), *poly('n', (1002, 165), (1135, 250), (1394, 372)), *poly('o', (1022, 262), (1018, 296)),
            *poly('e', (1085, 160), (1015, 230), (905, 440), (808, 592), (735, 735), (682, 708), (612, 768)), *poly('o', (742, 714), (480, 556))]
    return dict(schema='blaze.campus-estimate/1', revision='v9-draft', date='2026-12-24', origin=dict(lat=LAT0, lon=LON0, frame='ENU metres'),
                status='Every value is an estimate. None is surveyed.', accuracy=dict(position_m=5, height_pct=15),
                sources=['V8 Buildings.csv', 'Google Maps satellite view, read by eye on 2026-12-24 (Airbus, CNES / Airbus, Maxar)', 'ECG masterplan render for likely uses'],
                buildings=B, ground=g, wall=dict(outline=wall, height_m=2.5))

if __name__ == '__main__':
    import sys
    d = build(sys.argv[1])
    (HERE / 'campus_v9.json').write_text(json.dumps(d, separators=(',', ':')).replace('{"id"', '\n{"id"') + '\n')
    print(len(d['buildings']), 'building parts,', len(d['ground']), 'ground areas')

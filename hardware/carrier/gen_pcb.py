# Builds carrier.kicad_pcb: the XIAO S3 Sense + C5 + C3 carrier board for the timer.
# Run with KiCad 7's Python:  python3 gen_pcb.py  (then route.sh routes and exports it).
# Units: mm. Board coordinates: origin at the back-left corner, x to the right,
# y toward the front (the SMA / switch / LED side). OX/OY shift it onto the sheet.
# y = 0 is the XIAOs' USB end; they overhang the board's back edge (Y0) so that their
# USB-C sockets come out flush with the case's back wall. The board fills the case.
import os, pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'carrier.kicad_pcb')
LIB = '/usr/share/kicad/footprints'
OX, OY = 100.0, 100.0
W = 63.4
Y0, Y1 = 1.4, 41.2                       # board back / front edge (0.8 mm short of the case front: slide room)
H = Y1
TAB = (45.3, 54.7, 43.3)                 # switch tab: x from, x to, front edge (goes into the front wall)
NOTCH_L, NOTCH_R, NOTCH_Y = 3.6, 60.1, 38.3  # front corner notches for the case's screw posts
MM = pcbnew.FromMM
def P(x, y): return pcbnew.VECTOR2I(MM(OX + x), MM(OY + y))

b = pcbnew.BOARD()
ds = b.GetDesignSettings()
ds.SetCopperLayerCount(2)
nc = ds.m_NetSettings.m_DefaultNetClass
nc.SetClearance(MM(0.2)); nc.SetTrackWidth(MM(0.25))
nc.SetViaDiameter(MM(0.6)); nc.SetViaDrill(MM(0.3))
ds.m_MinClearance = MM(0.15); ds.m_TrackMinWidth = MM(0.15)
ds.m_ViasMinSize = MM(0.5); ds.m_MinThroughDrill = MM(0.3)
ds.m_CopperEdgeClearance = MM(0.3)

nets = {}
def net(name):
    if name not in nets:
        n = pcbnew.NETINFO_ITEM(b, name); b.Add(n); nets[name] = n
    return nets[name]

# ── board outline: rounded rectangle, no mounting holes ─────────────────────
R = 1.0
def edge_line(x1, y1, x2, y2):
    s = pcbnew.PCB_SHAPE(b); s.SetShape(pcbnew.SHAPE_T_SEGMENT); s.SetLayer(pcbnew.Edge_Cuts)
    s.SetStart(P(x1, y1)); s.SetEnd(P(x2, y2)); s.SetWidth(MM(0.1)); b.Add(s)
def edge_arc(cx, cy, sx, sy, deg):
    s = pcbnew.PCB_SHAPE(b); s.SetShape(pcbnew.SHAPE_T_ARC); s.SetLayer(pcbnew.Edge_Cuts)
    s.SetCenter(P(cx, cy)); s.SetStart(P(sx, sy)); s.SetArcAngleAndEnd(pcbnew.EDA_ANGLE(deg, pcbnew.DEGREES_T), True)
    s.SetWidth(MM(0.1)); b.Add(s)
OUTLINE = [(R, Y0), (W - R, Y0), (W, Y0 + R), (W, NOTCH_Y), (NOTCH_R, NOTCH_Y), (NOTCH_R, Y1),
           (TAB[1], Y1), (TAB[1], TAB[2]), (TAB[0], TAB[2]), (TAB[0], Y1), (NOTCH_L, Y1), (NOTCH_L, NOTCH_Y),
           (0, NOTCH_Y), (0, Y0 + R)]
for (x1, y1), (x2, y2) in zip(OUTLINE, OUTLINE[1:] + OUTLINE[:1]):
    if (x1, y1) == (W - R, Y0) or (x1, y1) == (0, Y0 + R): continue
    edge_line(x1, y1, x2, y2)
edge_arc(W - R, Y0 + R, W - R, Y0, 90); edge_arc(R, Y0 + R, 0, Y0 + R, 90)

# ── footprints ─────────────────────────────────────────────────────────────
def lib(libname, fpname, ref, value, x, y, rot=0, pads=None):
    fp = pcbnew.FootprintLoad(os.path.join(LIB, libname + '.pretty'), fpname)
    fp.SetReference(ref); fp.SetValue(value)
    fp.SetPosition(P(x, y)); fp.SetOrientationDegrees(rot)
    b.Add(fp)
    for p in fp.Pads():
        n = (pads or {}).get(p.GetNumber())
        if n: p.SetNet(net(n))
    fp.Reference().SetTextSize(pcbnew.VECTOR2I(MM(0.8), MM(0.8))); fp.Reference().SetTextThickness(MM(0.12))
    return fp

def xiao(ref, value, x0, pins):
    """XIAO soldered flat on its castellated edge (Seeed OPL '...-SMD' edge pads only;
    the module's bottom-side pads are left off on purpose). Origin = module back-left
    corner; pin 1 (D0) is at the USB end on the left, pin 14 (5V) at the USB end on the right."""
    fp = pcbnew.FOOTPRINT(b)
    fp.SetReference(ref); fp.SetValue(value)
    fp.SetFPID(pcbnew.LIB_ID('carrier', 'XIAO-SMD-EdgePads'))
    fp.SetPosition(P(x0, 0)); b.Add(fp)
    for i in range(14):
        num = i + 1
        if num <= 7: px, py = 0.835, 2.88 + i * 2.54
        else:        px, py = 17.0, 2.88 + (14 - num) * 2.54
        pad = pcbnew.PAD(fp)
        pad.SetNumber(str(num)); pad.SetAttribute(pcbnew.PAD_ATTRIB_SMD)
        pad.SetShape(pcbnew.PAD_SHAPE_ROUNDRECT); pad.SetRoundRectRadiusRatio(0.25)
        pad.SetSize(pcbnew.VECTOR2I(MM(2.75), MM(2.0)))
        pad.SetLayerSet(pad.SMDMask())
        pad.SetPos0(pcbnew.VECTOR2I(MM(px), MM(py)))
        fp.Add(pad); pad.SetDrawCoord()
        if num in pins: pad.SetNet(net(pins[num]))
    def line(layer, pts, w):
        for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
            s = pcbnew.FP_SHAPE(fp); s.SetShape(pcbnew.SHAPE_T_SEGMENT); s.SetLayer(layer)
            s.SetStart0(pcbnew.VECTOR2I(MM(x1), MM(y1))); s.SetEnd0(pcbnew.VECTOR2I(MM(x2), MM(y2)))
            s.SetWidth(MM(w)); fp.Add(s); s.SetDrawCoord()
    line(pcbnew.F_Fab, [(0, 0), (17.8, 0), (17.8, 21), (0, 21), (0, 0)], 0.1)
    line(pcbnew.F_CrtYd, [(-0.7, -1.6), (18.5, -1.6), (18.5, 21.2), (-0.7, 21.2), (-0.7, -1.6)], 0.05)
    line(pcbnew.F_SilkS, [(2.4, 21.1), (15.4, 21.1)], 0.12)                  # front edge of the module
    line(pcbnew.F_SilkS, [(5.0, 0.3), (12.8, 0.3)], 0.12)                    # USB end
    t = pcbnew.FP_TEXT(fp); t.SetText(value); t.SetLayer(pcbnew.F_SilkS)
    t.SetPos0(pcbnew.VECTOR2I(MM(8.9), MM(10.5))); t.SetTextSize(pcbnew.VECTOR2I(MM(1.0), MM(1.0))); t.SetTextThickness(MM(0.15)); fp.Add(t); t.SetDrawCoord()
    fp.Reference().SetPos0(pcbnew.VECTOR2I(MM(8.9), MM(13.0))); fp.Reference().SetDrawCoord(); fp.Reference().SetTextSize(pcbnew.VECTOR2I(MM(0.9), MM(0.9)))
    fp.Value().SetVisible(False)
    return fp

U1X, U2X, U3X = 2.0, 22.8, 43.6          # module left edges: 2 mm from the board edge, 3 mm apart
# XIAO pin numbers: 1..7 = D0..D6, 8 = D7, 9 = D8, 10 = D9, 11 = D10, 12 = 3V3, 13 = GND, 14 = 5V
xiao('U1', 'XIAO ESP32C5', U1X, {5: 'S3_TX_C5', 6: 'C5_TX_S3', 13: 'GND', 14: '+5V_C5'})
xiao('U2', 'XIAO ESP32S3 Sense', U2X, {1: 'LED', 2: 'MODE', 3: 'VBAT_S', 4: 'S3_TX_C5', 5: 'C5_TX_S3',
                                        6: 'BUZ', 7: 'S3_TX_C3', 8: 'C3_TX_S3', 13: 'GND', 14: 'VBUS'})
xiao('U3', 'XIAO ESP32C3', U3X, {7: 'C3_TX_S3', 8: 'S3_TX_C3', 13: 'GND', 14: '+5V_C3'})

# power hub (centre): VBUS from the S3's USB -> D1 -> C5, D2 -> C3 (reverse-flow protection)
lib('Diode_SMD', 'D_SMA', 'D1', 'SS14', 28.2, 23.6, 0, {'1': '+5V_C5', '2': 'VBUS'})
lib('Diode_SMD', 'D_SMA', 'D2', 'SS14', 35.2, 23.6, 180, {'1': '+5V_C3', '2': 'VBUS'})
lib('Capacitor_SMD', 'CP_Elec_6.3x5.4', 'C1', '100uF 10V', 23.4, 28.9, 180, {'1': '+5V_C5', '2': 'GND'})
lib('Capacitor_SMD', 'CP_Elec_6.3x5.4', 'C2', '100uF 10V', 40.4, 28.9, 0, {'1': '+5V_C3', '2': 'GND'})
lib('Capacitor_SMD', 'C_0805_2012Metric_Pad1.18x1.45mm_HandSolder', 'C4', '10uF', 31.7, 27.4, 270, {'1': 'VBUS', '2': 'GND'})
# buzzer: 12 mm active 5 V buzzer on the board (right), low-side switched by Q1 (left)
lib('Buzzer_Beeper', 'Buzzer_12x9.5RM7.6', 'BZ1', 'BUZZER 5V', 48.2, 28.5, 0, {'1': '+5V_C3', '2': 'BZ_N'})
lib('Package_TO_SOT_SMD', 'SOT-23', 'Q1', 'AO3400A', 9.4, 24.8, 180, {'1': 'GATE', '2': 'GND', '3': 'BZ_N'})
lib('Resistor_SMD', 'R_0603_1608Metric_Pad0.98x0.95mm_HandSolder', 'R2', '1k', 13.1, 24.0, 180, {'1': 'BUZ', '2': 'GATE'})
lib('Resistor_SMD', 'R_0603_1608Metric_Pad0.98x0.95mm_HandSolder', 'R5', '100k', 13.1, 25.9, 0, {'1': 'GATE', '2': 'GND'})
# battery voltage (optional): J2 + R3 (choose by cell count) / R4 100k / C3 0.1uF on D2
lib('Connector_PinHeader_2.54mm', 'PinHeader_1x02_P2.54mm_Vertical', 'J2', 'VBAT', 3.0, 29.5, 90, {'1': 'VBAT', '2': 'GND'})
lib('Resistor_SMD', 'R_0603_1608Metric_Pad0.98x0.95mm_HandSolder', 'R3', 'see notes', 16.7, 23.8, 0, {'1': 'VBAT', '2': 'VBAT_S'})
lib('Resistor_SMD', 'R_0603_1608Metric_Pad0.98x0.95mm_HandSolder', 'R4', '100k', 16.7, 25.6, 180, {'1': 'VBAT_S', '2': 'GND'})
lib('Capacitor_SMD', 'C_0603_1608Metric_Pad1.08x0.95mm_HandSolder', 'C3', '0.1uF', 16.7, 27.4, 180, {'1': 'VBAT_S', '2': 'GND'})
# test points (through-hole pads: 5V after D1, and GND)
lib('TestPoint', 'TestPoint_THTPad_D1.5mm_Drill0.7mm', 'TP1', '5V', 8.6, 31.6, 0, {'1': '+5V_C5'})
lib('TestPoint', 'TestPoint_THTPad_D1.5mm_Drill0.7mm', 'TP2', 'GND', 11.6, 31.6, 0, {'1': 'GND'})
# mode switch (D1 to GND), side lever through the front wall; LED on D0
# SW1 sits on the board's front tab; its lever comes out 0.5 mm past the case's front face.
lib('Button_Switch_SMD', 'SW_SPDT_PCM12', 'SW1', 'MODE', 50.0, 41.15, 0, {'1': 'GND', '2': 'MODE'})
lib('Resistor_SMD', 'R_0603_1608Metric_Pad0.98x0.95mm_HandSolder', 'R1', '330', 60.5, 33.3, 0, {'1': 'LED', '2': 'LED_A'})
# LED dome flush with the case's front face
lib('LED_THT', 'LED_D3.0mm_Horizontal_O1.27mm_Z2.0mm', 'LED1', 'LED 3mm', 55.73, 37.23, 0, {'1': 'GND', '2': 'LED_A'})

# ── tracks (hand-routed). F = top, B = bottom; GND goes to the pours ──────────
F, B = pcbnew.F_Cu, pcbnew.B_Cu
def trk(pts, n, w=0.25, layer=F):
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        t = pcbnew.PCB_TRACK(b); t.SetStart(P(x1, y1)); t.SetEnd(P(x2, y2))
        t.SetWidth(MM(w)); t.SetLayer(layer); t.SetNet(net(n)); b.Add(t)
def via(x, y, n, d=0.6, dr=0.3):
    v = pcbnew.PCB_VIA(b); v.SetPosition(P(x, y)); v.SetWidth(MM(d)); v.SetDrill(MM(dr))
    v.SetNet(net(n)); b.Add(v)
PW = 0.8                                     # power track width
GAP1 = U1X + 17.8 + 1.5                      # middle of the U1/U2 gap
L, Rr = 0.835, 17.0                          # XIAO pad columns (from the module's left edge)
def pin(x0, n):
    return (x0 + L, 2.88 + (n - 1) * 2.54) if n <= 7 else (x0 + Rr, 2.88 + (14 - n) * 2.54)
S3 = lambda n: pin(U2X, n); C5 = lambda n: pin(U1X, n); C3x = lambda n: pin(U3X, n)

# VBUS: S3 5V pin -> down inside the S3 -> (hops under the S3->C3 TX line) -> hub between the diode anodes
trk([S3(14), (35.4, 2.88), (34.6, 3.7), (34.6, 19.4)], 'VBUS', PW); via(34.6, 19.4, 'VBUS', 0.8, 0.4)
trk([(34.6, 19.4), (34.6, 21.3)], 'VBUS', PW, B); via(34.6, 21.3, 'VBUS', 0.8, 0.4)
trk([(34.6, 21.3), (31.7, 22.6), (31.7, 23.6)], 'VBUS', PW)
trk([(30.2, 23.6), (33.2, 23.6)], 'VBUS', PW); trk([(31.7, 23.6), (31.7, 26.4)], 'VBUS', 0.6)
# +5V_C5: D1 cathode -> C1+ ; and up the U1/U2 gap to the C5's 5V pin
trk([(26.2, 23.6), (26.2, 28.9)], '+5V_C5', PW)
trk([(26.2, 23.6), (24.5, 21.9), (GAP1, 21.9), (GAP1, 2.88), C5(14)], '+5V_C5', PW)
# +5V_C3: D2 cathode -> C2+ ; and along the front of the C3 and up its right side to its 5V pin
trk([(37.2, 23.6), (37.2, 28.9)], '+5V_C3', PW)
trk([(37.2, 23.6), (37.2, 21.9), (W - 0.8, 21.9), (W - 0.8, 2.88), C3x(14)], '+5V_C3', PW)
# TP1 (5V): C1+ -> bottom -> TP1
trk([(26.8, 29.4), (26.8, 30.7)], '+5V_C5', 0.5); via(26.8, 30.7, '+5V_C5')
trk([(26.8, 30.7), (26.8, 33.2), (8.6, 33.2), (8.6, 31.6)], '+5V_C5', 0.5, B)
# buzzer +: from the +5V_C3 run along the front of the C3
trk([(48.2, 21.9), (48.2, 28.5)], '+5V_C3', 0.6)

# UART S3 <-> C5 (bottom, across the gap and under the C5)
trk([S3(4), (24.5, 10.5), (25.8, 11.77)], 'S3_TX_C5'); via(25.8, 11.77, 'S3_TX_C5')
trk([(25.8, 11.77), (5.0, 11.77)], 'S3_TX_C5', layer=B); via(5.0, 11.77, 'S3_TX_C5')
trk([(5.0, 11.77), (4.0, 12.6), C5(5)], 'S3_TX_C5')
trk([S3(5), (24.5, 13.04), (25.8, 14.31)], 'C5_TX_S3'); via(25.8, 14.31, 'C5_TX_S3')
trk([(25.8, 14.31), (5.0, 14.31)], 'C5_TX_S3', layer=B); via(5.0, 14.31, 'C5_TX_S3')
trk([(5.0, 14.31), (4.0, 15.1), C5(6)], 'C5_TX_S3')
# UART S3 <-> C3 (top)
trk([S3(7), (23.635, 19.4), (24.5, 20.3), (C3x(8)[0], 20.3), C3x(8)], 'S3_TX_C3')
trk([S3(8), C3x(7)], 'C3_TX_S3')
# BUZ: S3 D5 -> bottom -> R2
trk([S3(6), (24.5, 15.58), (25.8, 16.85)], 'BUZ'); via(25.8, 16.85, 'BUZ')
trk([(25.8, 16.85), (13.8, 16.85), (13.8, 22.6)], 'BUZ', layer=B); via(13.8, 22.6, 'BUZ')
trk([(13.8, 22.6), (13.975, 24.0)], 'BUZ')
trk([(12.225, 24.0), (12.225, 25.9)], 'GATE'); trk([(12.225, 25.9), (10.34, 25.75)], 'GATE')
trk([(8.46, 24.8), (7.0, 24.8), (7.0, 35.5), (55.8, 35.5), (55.8, 28.5)], 'BZ_N', 0.4)
# VBAT_S: S3 D2 -> bottom -> R3/R4/C3 ; VBAT: J2 -> bottom -> R3
trk([S3(3), (24.8, 7.96), (26.3, 6.7)], 'VBAT_S'); via(26.3, 6.7, 'VBAT_S')
trk([(26.3, 6.7), (26.6, 7.0), (26.6, 20.6), (18.6, 20.6)], 'VBAT_S', layer=B); via(18.6, 20.6, 'VBAT_S')
trk([(18.6, 20.6), (17.575, 21.9), (17.575, 23.8), (17.575, 25.6), (17.56, 27.4)], 'VBAT_S')
trk([(15.825, 23.8), (15.0, 22.9), (14.8, 22.6)], 'VBAT'); via(14.8, 22.6, 'VBAT')
trk([(14.8, 22.6), (14.8, 28.0), (4.2, 28.0), (3.0, 29.5)], 'VBAT', layer=B)
# LED: S3 D0 -> bottom -> R1 ; MODE: S3 D1 -> bottom -> SW1
trk([S3(1), (26.3, 2.88)], 'LED'); via(26.3, 2.88, 'LED')
trk([(26.3, 2.88), (28.4, 2.88), (28.4, 33.3), (58.4, 33.3)], 'LED', layer=B); via(58.4, 33.3, 'LED')
trk([(58.4, 33.3), (59.625, 33.3)], 'LED')
trk([(61.375, 33.3), (61.375, 35.0), (58.27, 37.23)], 'LED_A')
trk([S3(2), (26.3, 5.42)], 'MODE'); via(26.3, 5.42, 'MODE')
trk([(26.3, 5.42), (27.5, 5.42), (27.5, 37.2), (50.75, 37.2)], 'MODE', layer=B); via(50.75, 37.2, 'MODE')
trk([(50.75, 37.2), (50.75, 39.72)], 'MODE')

# GND stitching in the S3/C3 gap (the top pour there is cut off by the UART and power runs)
for y in (8.0, 14.0): via(42.1, y, 'GND')

# reference designators: move the crowded ones, hide the ones a silk label already names
REF = {'R2': (12.3, 22.9), 'R5': (13.1, 27.0), 'Q1': (9.4, 22.35), 'R3': (19.0, 23.8), 'R4': (19.0, 25.6),
       'C3': (19.0, 27.2), 'D1': (23.9, 22.7), 'D2': (39.5, 22.7), 'R1': (60.5, 31.9), 'C4': (33.4, 27.4)}
for fp in b.GetFootprints():
    r = fp.GetReference()
    if r in REF: fp.Reference().SetPosition(P(*REF[r]))
    if r in ('J2', 'TP1', 'TP2', 'SW1', 'LED1', 'BZ1'): fp.Reference().SetVisible(False)
    if r[0] in 'RCDQ' and r not in ('C1', 'C2'): fp.Reference().SetTextAngleDegrees(0)

# ── silkscreen ─────────────────────────────────────────────────────────────
def silk(x, y, s, size=0.8, layer=pcbnew.F_SilkS, rot=0):
    t = pcbnew.PCB_TEXT(b); t.SetText(s); t.SetLayer(layer); t.SetPosition(P(x, y))
    t.SetTextSize(pcbnew.VECTOR2I(MM(size), MM(size))); t.SetTextThickness(MM(size * 0.15))
    if rot: t.SetTextAngleDegrees(rot)
    if layer == pcbnew.B_SilkS: t.SetMirrored(True)
    b.Add(t)
silk(4.27, 27.4, 'VBAT+ -', 0.8)
silk(8.6, 29.9, '5V', 0.8); silk(11.6, 29.9, 'GND', 0.8)
silk(42.0, 40.2, 'MODE', 0.8); silk(62.3, 36.6, 'LED', 0.8, rot=90)
silk(W / 2, 9.0, 'FPV C5 LAP TIMER  carrier v1.1', 1.2, pcbnew.B_SilkS)
silk(W / 2, 4.5, 'U1 C5 / U2 S3 Sense / U3 C3  (USB-C flush with the back)', 0.8, pcbnew.B_SilkS)
silk(W / 2, 24.0, 'R3 (VBAT): 1S 68k  2S 240k  3S 430k  4S 680k', 0.8, pcbnew.B_SilkS)
silk(W / 2, 26.0, 'SMA area (front left): parts under 2 mm', 0.8, pcbnew.B_SilkS)
silk(46.0, 16.0, 'JLCJLCJLCJLC', 0.8, pcbnew.B_SilkS)     # where JLCPCB prints its order number

# ── GND pour on both layers ────────────────────────────────────────────────
for layer in (pcbnew.F_Cu, pcbnew.B_Cu):
    z = pcbnew.ZONE(b); z.SetLayer(layer); z.SetNet(net('GND'))
    o = z.Outline(); o.NewOutline()
    for x, y in OUTLINE: o.Append(MM(OX + x), MM(OY + y))
    z.SetLocalClearance(MM(0.3)); z.SetMinThickness(MM(0.25))
    z.SetPadConnection(pcbnew.ZONE_CONNECTION_THERMAL)
    z.SetThermalReliefGap(MM(0.3)); z.SetThermalReliefSpokeWidth(MM(0.4))
    b.Add(z)

pcbnew.SaveBoard(OUT, b)
print('saved', OUT, 'nets', len(nets))

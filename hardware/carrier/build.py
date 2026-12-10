# Regenerates the board (gen_pcb.py), fills the GND pours, runs DRC and writes
# the files to order it: gerber/ + carrier-gerber.zip (JLCPCB etc.), bom.csv, images.
# Needs KiCad 7 (kicad-cli and its Python module):  python3 build.py
import csv, glob, os, shutil, subprocess, sys, zipfile
import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
subprocess.check_call([sys.executable, 'gen_pcb.py'])

b = pcbnew.LoadBoard('carrier.kicad_pcb')
pcbnew.ZONE_FILLER(b).Fill(b.Zones())
pcbnew.SaveBoard('carrier.kicad_pcb', b)
pcbnew.WriteDRCReport(b, 'drc.rpt', pcbnew.EDA_UNITS_MILLIMETRES, True)
rpt = open('drc.rpt').read()
errors = [l for l in rpt.splitlines() if l.startswith('[') and not l.startswith(('[lib_footprint_issues]', '[silk_'))]
unconnected = [l for l in rpt.splitlines() if 'unconnected pads' in l]
print('DRC:', len(errors), 'errors (silk/library notes ignored);', *unconnected)
if errors:
    print('\n'.join(errors)); sys.exit(1)

# gerbers + drill (JLCPCB: Protel extensions, no X2, mask subtracted from silk)
shutil.rmtree('gerber', ignore_errors=True); os.makedirs('gerber')
layers = 'F.Cu,B.Cu,F.Paste,B.Paste,F.SilkS,B.SilkS,F.Mask,B.Mask,Edge.Cuts'
subprocess.check_call(['kicad-cli', 'pcb', 'export', 'gerbers', '--layers', layers, '--no-x2', '--no-netlist',
                       '--subtract-soldermask', '-o', 'gerber/', 'carrier.kicad_pcb'])
subprocess.check_call(['kicad-cli', 'pcb', 'export', 'drill', '--format', 'excellon', '--excellon-units', 'mm',
                       '--excellon-zeros-format', 'decimal', '--excellon-separate-th', '-o', 'gerber/', 'carrier.kicad_pcb'])
with zipfile.ZipFile('carrier-gerber.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    for f in sorted(glob.glob('gerber/*')): z.write(f, os.path.basename(f))

# BOM (hand assembly)
PARTS = {
    'U1': ('Seeed XIAO ESP32C5', 'castellated, solder flat'),
    'U2': ('Seeed XIAO ESP32S3 Sense', 'castellated, solder flat'),
    'U3': ('Seeed XIAO ESP32C3', 'castellated, solder flat'),
    'D1': ('SS14 Schottky 1A 40V', 'SMA (DO-214AC)'), 'D2': ('SS14 Schottky 1A 40V', 'SMA (DO-214AC)'),
    'C1': ('100uF 10V+ aluminium electrolytic', 'SMD 6.3x5.4mm'), 'C2': ('100uF 10V+ aluminium electrolytic', 'SMD 6.3x5.4mm'),
    'C4': ('10uF 10V+ ceramic', '0805'), 'C3': ('0.1uF ceramic', '0603'),
    'Q1': ('AO3400A N-MOSFET', 'SOT-23'),
    'R1': ('330 ohm', '0603'), 'R2': ('1k', '0603'), 'R4': ('100k', '0603'), 'R5': ('100k', '0603'),
    'R3': ('1S 68k / 2S 240k / 3S 430k / 4S 680k (only with VBAT)', '0603'),
    'BZ1': ('active buzzer 5V, 12 mm dia, 9.5 mm tall, 7.6 mm pin pitch (e.g. TMB12A05)', 'THT'),
    'J2': ('battery wires soldered directly (+ / -, optional)', 'THT pads'),
    'SW1': ('C&K PCM12SMTR side slide switch (mode)', 'SMD side-actuated'),
    'LED1': ('3mm LED, horizontal (legs bent 90 degrees)', 'THT'),
    'TP1': ('test pad 5V', '-'), 'TP2': ('test pad GND', '-'),
}
with open('bom.csv', 'w', newline='', encoding='utf-8') as f:
    w = csv.writer(f); w.writerow(['Ref', 'Part', 'Package', 'Footprint'])
    for fp in sorted(b.GetFootprints(), key=lambda x: (x.GetReference().rstrip('0123456789'), int(''.join(c for c in x.GetReference() if c.isdigit()) or 0))):
        r = fp.GetReference(); part, pkg = PARTS.get(r, (fp.GetValue(), ''))
        w.writerow([r, part, pkg, fp.GetFPIDAsString()])

# preview images (top and bottom)
os.makedirs('images', exist_ok=True)
for side, extra in (('F', []), ('B', ['--mirror'])):
    subprocess.check_call(['kicad-cli', 'pcb', 'export', 'svg', '--layers', f'{side}.Cu,{side}.SilkS,{side}.Mask,Edge.Cuts',
                           '--page-size-mode', '2', '--exclude-drawing-sheet', *extra,
                           '-o', f'images/carrier_{"top" if side == "F" else "bottom"}.svg', 'carrier.kicad_pcb'])
print('done: carrier-gerber.zip, bom.csv, images/')

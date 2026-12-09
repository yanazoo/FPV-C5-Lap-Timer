// FPV C5 Lap Timer — case for carrier board v1.0 (63.4 x 34 mm)
// Butterfly lid: two doors hinged on the left and right edges (観音開き).
// The S3 (left door) and C3 (right door) FPC antennas are taped inside the doors.
//
// part = "base" | "door_l" | "door_r" | "assembly"
//   openscad -D 'part="base"' -o base.stl case.scad
part = "assembly";
open_deg = 95;           // door angle for the assembly view (0 = closed; the doors stop at about 97)
$fn = 48;

// ── parameters ───────────────────────────────────────────────────────────
BW = 63.4; BD = 34.0; BT = 1.6;   // carrier board
CLR = 0.3;                        // board-to-wall clearance
BACK = 6.2;                       // extra room behind the board (USB plugs, antenna cable slack)
WALL = 1.8; FLOOR = 1.8;
UNDER = 2.2;                      // gap under the board for THT leads
ABOVE = 11.5;                     // room above the board (S3 Sense stack, SMA nut, U.FL plugs)
DT = 2.4;                         // door thickness
ANT = [21, 41];                   // FPC antenna pocket (40 x 20 x 0.2 mm antenna + margin)
ANT_D = 0.5;
MAG_D = 3.2; MAG_H = 1.6;         // 3 x 1.5 mm neodymium magnets
PIN_DOOR = 1.95; PIN_CASE = 1.8;  // 1.75 mm filament as the hinge pin
KR = DT;                          // knuckle radius (door top flush with knuckle top)
KL = 8;                           // case knuckle length (front and back)
KG = 0.4;                         // knuckle gap

IX = BW + 2*CLR;                  // inner size
IY = BD + 2*CLR + BACK;
BZ = FLOOR + UNDER;               // board bottom
BTOP = BZ + BT;                   // board top
ZR = BTOP + ABOVE;                // rim height = hinge axis height
OY0 = -WALL; OY1 = IY + WALL;     // outer y range
AX = WALL - KR - KG;              // hinge axis x = -AX: inside the side wall top (hidden hinge)
BI = -AX + KR + KG + 0.8;         // inner extent of the thickened wall band that holds the hinge

// board coordinates (origin back-left of the board, y to the front) -> case
function bx(x) = CLR + x;
function by(y) = BACK + CLR + y;

// ── base ─────────────────────────────────────────────────────────────────
module rbox(p, s, r = 1.5) translate(p) hull() for (x = [r, s[0]-r], y = [r, s[1]-r]) translate([x, y, 0]) cylinder(r = r, h = s[2]);

module base() {
    difference() {
        intersection() {
            union() {
                rbox([-WALL, -WALL, 0], [IX + 2*WALL, IY + 2*WALL, ZR]);
                for (s = [0, 1]) case_knuckles(s);
            }
            rbox([-WALL, -WALL, 0], [IX + 2*WALL, IY + 2*WALL, ZR + DT]);
        }
        // cavity
        translate([0, 0, FLOOR]) cube([IX, IY, ZR]);
        // USB-C openings for the three XIAOs (plug overmold passes through)
        for (cx = [2.0, 22.8, 43.6]) translate([bx(cx + 8.9), -WALL - 1, BTOP + 2.6]) rotate([-90, 0, 0])
            hull() for (x = [-5.0, 5.0]) translate([x, 0, 0]) cylinder(r = 3.6, h = WALL + 2);
        // front: C5 SMA bulkhead
        translate([bx(10.9), IY - 1, BTOP + 6.0]) rotate([-90, 0, 0]) cylinder(d = 6.6, h = WALL + 2);
        // front: mode switch lever
        translate([bx(50.0) - 3.0, IY - 1, BTOP - 0.2]) cube([6.0, WALL + 2, 2.6]);
        // front: 3 mm LED
        translate([bx(57.4), IY - 1, 0]) rotate([-90, 0, 0]) hull() for (z = [BTOP + 2.0, BTOP + 4.0]) translate([0, -z, 0]) cylinder(d = 3.4, h = WALL + 2);
        // left: wire slot for the buzzer (J1) and battery (J2)
        translate([-WALL - 1, by(23.0), BTOP + 0.6]) cube([WALL + 2, 9.0, 3.4]);
        // finger notch at the front centre
        translate([IX/2, IY + WALL + 1, ZR]) rotate([90, 0, 0]) cylinder(r = 4, h = WALL + 2);
        // pin holes through the case knuckles
        for (s = [0, 1]) translate([s ? IX + AX : -AX, OY0 - 1, ZR]) rotate([-90, 0, 0]) cylinder(d = PIN_CASE, h = IY + 2*WALL + 2);
        // trough the door knuckle turns in
        for (s = [0, 1]) translate([s ? IX + AX : -AX, OY0 + KL, ZR]) rotate([-90, 0, 0]) cylinder(r = KR + KG, h = OY1 - OY0 - 2*KL);
    }
    // board ledges (left/right/front) and back posts
    for (x = [0, IX - 1.4]) translate([x, by(0), FLOOR]) cube([1.4, BD + CLR, UNDER]);
    translate([0, IY - 1.4, FLOOR]) cube([IX, 1.4, UNDER]);
    for (x = [6, IX/2 - 2, IX - 10]) translate([x, by(0) - 0.3, FLOOR]) cube([4, 1.6, UNDER]);
    // snap bumps that hold the board down (left/right walls)
    for (x = [0, IX], y = [by(6), by(BD - 6)]) translate([x, y, BTOP + 0.55]) rotate([-90, 0, 0])
        cylinder(r = 0.45, h = 6, center = true, $fn = 16);
    // magnet bosses at the front and back centre
    for (y = [0, IY - 4.5]) magnet_boss(y);
}

module magnet_boss(y) {
    difference() {
        hull() {
            translate([IX/2 - 6, y, ZR - 4]) cube([12, 4.5, 4]);
            translate([IX/2 - 6, y == 0 ? 0 : IY - 0.01, ZR - 8.5]) cube([12, 0.01, 4]);
        }
        for (s = [-1, 1]) translate([IX/2 + s*2.6, y + 2.25, ZR - MAG_H]) cylinder(d = MAG_D, h = MAG_H + 1);
    }
}

module case_knuckles(right) {
    // The hinge sits inside the top of the side wall, so nothing sticks out.
    // A thicker band along the wall top holds the pin; its underside is a 45 degree slope (no support).
    translate([right ? IX : 0, 0, 0]) mirror([right ? 1 : 0, 0, 0]) {
        hull() {
            translate([-WALL + 0.01, 0, ZR - KR - KG - 1.0]) cube([WALL + BI - 0.01, IY, KR + KG + 1.0]);
            translate([-WALL + 0.01, 0, ZR - KR - KG - 1.0 - BI]) cube([WALL, IY, 0.01]);
        }
        // knuckle "ears" at the front and back, flush with the outer face and the door top
        for (y0 = [OY0, OY1 - KL]) {
            hull() {
                translate([-WALL, y0, ZR - 0.01]) cube([0.01, KL, DT + 0.01]);
                translate([-AX, y0, ZR]) rotate([-90, 0, 0]) cylinder(r = KR, h = KL);
            }
            translate([-WALL, y0, ZR - KR]) cube([BI + WALL, KL, KR]);
        }
    }
}

// ── doors (left door is modelled; right door is its mirror) ───────────────
// door frame: x = 0 at the hinge axis, z = 0 at the axis / rim, plate above it.
DW = IX/2 + AX - 0.2;   // axis to the centre gap
module door() {
    difference() {
        union() {
            hull() for (x = [0, DW - 1.5], y = [OY0 + 1.5, OY1 - 1.5]) translate([x, y, 0]) cylinder(r = x == 0 ? 0.01 : 1.5, h = DT);
            translate([0, OY0 + KL + KG, 0]) rotate([-90, 0, 0]) cylinder(r = KR, h = OY1 - OY0 - 2*(KL + KG));
        }
        // clear the case knuckles
        for (y0 = [OY0 - 1, OY1 - KL - KG]) translate([-KR - 1, y0, -KR - 1]) cube([2*KR + KG + 1, KL + KG + 1, DT + KR + 2]);
        // hinge pin hole
        translate([0, OY0 - 1, 0]) rotate([-90, 0, 0]) cylinder(d = PIN_DOOR, h = OY1 - OY0 + 2);
        // antenna pocket on the inside face, centred over the cavity half
        translate([AX + (IX/2 - ANT[0])/2, (IY - ANT[1])/2, -0.01]) cube([ANT[0], ANT[1], ANT_D]);
        // magnets (match the bosses)
        for (y = [2.25, IY - 2.25]) translate([AX + IX/2 - 2.6, y, -0.01]) cylinder(d = MAG_D, h = MAG_H + 0.01);
        // finger notch
        translate([DW, OY1 + 1, 0]) rotate([90, 0, 0]) cylinder(r = 4, h = WALL + 2);
    }
}
module door_l_at() translate([-AX, 0, ZR]) children();
module door_r_at() translate([IX + AX, 0, ZR]) mirror([1, 0, 0]) children();

// ── board (preview only) ──────────────────────────────────────────────────
module board() {
    translate([bx(0), by(0), BZ]) {
        color("#1d6a39") cube([BW, BD, BT]);
        for (cx = [2.0, 22.8, 43.6]) translate([cx, 0, BT]) {
            color("#1f3d8f") cube([17.8, 21, 1.0]);
            color("#c9ccd1") translate([4.4, -1.0, 1.0]) cube([9, 7.5, 3.2]);
        }
        color("#2a2a2a") translate([22.8, 0, BT + 3.4]) cube([17.8, 21, 2.6]);
        for (x = [23.4, 40.4]) color("#2b4fa8") translate([x, 28.9, BT]) cylinder(d = 6.3, h = 5.6);
        color("#d4af37") translate([10.9, BD + CLR, BT + 6]) rotate([90, 0, 0]) { cylinder(d = 6.35, h = 6); cylinder(d = 9.2, h = 1.8, $fn = 6); }
        color("#d4af37") translate([10.9, BD + CLR + WALL, BT + 6]) rotate([-90, 0, 0]) cylinder(d = 6.35, h = 8);
    }
}
module antenna() color("#c8a34a", 0.9) translate([AX + (IX/2 - 20)/2, (IY - 40)/2, -0.3]) cube([20, 40, 0.2]);

if (part == "base") base();
else if (part == "door_l") rotate([180, 0, 0]) door();          // print outer face down
else if (part == "door_r") rotate([180, 0, 0]) mirror([1, 0, 0]) door();
else {
    color("#3a3f47") base();
    board();
    door_l_at() rotate([0, -open_deg, 0]) { color("#e8743b") door(); antenna(); }
    door_r_at() rotate([0, -open_deg, 0]) { color("#e8743b") door(); antenna(); }
}

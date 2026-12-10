// FPV C5 Lap Timer — case for carrier board v1.1 (63.4 x 40.4 mm, fills the case)
// Butterfly lid: two doors hinged inside the left and right wall tops (観音開き).
// The S3 (left door) and C3 (right door) FPC antennas are taped inside the doors.
// The board goes in from below, slides 0.7 mm back so the USB-C sockets enter their holes,
// then the floor closes it and locks it there.
//
// part = "base" | "floor" | "door_l" | "door_r" | "assembly"
//   openscad -D 'part="base"' -o base.stl case.scad
part = "assembly";
open_deg = 95;           // door angle for the assembly view (0 = closed; the doors stop at about 97)
$fn = 48;

// ── parameters ───────────────────────────────────────────────────────────
BT = 1.6;                         // board thickness
WALL = 1.8; FLOOR = 1.8;
UNDER = 2.2;                      // gap under the board for THT leads
ABOVE = 11.5;                     // room above the board (S3 Sense stack, SMA nut, U.FL plugs, buzzer 9.5)
USB_OH = 0.6;                     // how far the XIAO's USB-C socket sticks out past its PCB (measure yours)
DT = 2.4;                         // door thickness
ANT = [21, 41];                   // FPC antenna pocket (40 x 20 x 0.2 mm antenna + margin)
ANT_D = 0.5;
MAG_D = 3.2; MAG_H = 1.6;         // 3 x 1.5 mm neodymium magnets
AXLE = 2.6; AXLE_CLR = 0.2;       // the door's own axle stubs, snapped into the case ears
THROAT = 2.25;                    // snap opening above the ear socket (narrower than the axle)
USB_HOLE = [9.3, 3.5];            // USB-C hole in the back face (socket 8.94 x 3.26)
SD_HOLE = [12.5, 2.6];            // S3 Sense microSD slot hole (card 11 x 0.8 mm + room for a fingernail)
SD_DZ = 6.3;                      // card centre height above the board top (measure your Sense stack)
SCREW = 1.7;                      // M2 self-tapping screw pilot hole (front corner posts)
KR = DT;                          // knuckle radius (door top flush with knuckle top)
KL = 8;                           // case knuckle length (front and back)
KG = 0.4;                         // knuckle gap

IX = 64.0; IY = 40.8;             // inner size
BZ = FLOOR + UNDER;               // board bottom
BTOP = BZ + BT;                   // board top
ZR = BTOP + ABOVE;                // rim height = hinge axis height
OY0 = -WALL; OY1 = IY + WALL;     // outer y range
AX = WALL - KR - KG;              // hinge axis x = -AX: inside the side wall top (hidden hinge)
BI = -AX + KR + KG + 0.8;         // inner extent of the thickened wall band that holds the hinge

// board coordinates (gen_pcb.py: x from the board's left edge, y = 0 at the XIAOs' USB end) -> case
XY0 = -WALL + USB_OH;             // the XIAOs' USB end: socket face flush with the back face
function bx(x) = x + (IX - 63.4)/2;
function by(y) = y + XY0;
XIAO_X = [2.0, 22.8, 43.6];       // module left edges on the board
SW_X = 50.0; LED_X = 57.0; SMA_X = 10.9;
POST = [[0, 3.6], [IX - 3.3, IX]];  // front corner screw posts (x ranges), from y POST_Y to the front wall
POST_Y = by(38.3) + 1.0;

// ── base (walls, hinge, open bottom) ─────────────────────────────────────
module rbox(p, s, r = 1.5) translate(p) hull() for (x = [r, s[0]-r], y = [r, s[1]-r]) translate([x, y, 0]) cylinder(r = r, h = s[2]);

module base() {
    difference() {
        union() {
            difference() {
                intersection() {
                    union() {
                        rbox([-WALL, -WALL, 0], [IX + 2*WALL, IY + 2*WALL, ZR]);
                        for (s = [0, 1]) case_knuckles(s);
                    }
                    rbox([-WALL, -WALL, 0], [IX + 2*WALL, IY + 2*WALL, ZR + DT]);
                }
                translate([0, 0, -1]) cube([IX, IY, ZR + 2]);          // cavity, open at the bottom
            }
            // front corner posts for the floor screws (the board has notches for them)
            for (p = POST) translate([p[0], POST_Y, FLOOR]) post(p[1] - p[0], p[0] > 1);
            // board stops: ribs the board is pushed up against (left/right walls, front wall)
            for (x = [0, IX - 0.9]) translate([x, 1.0, BTOP]) cube([0.9, POST_Y - 1.5, 1.0]);
            for (x0 = [5.0, 28.0]) translate([x0, IY - 1.4, BTOP]) cube([10, 1.4, 1.0]);
            magnet_boss(true); magnet_boss(false);
        }
        // back: a pocket inside the wall for each XIAO's USB end (open at the bottom),
        // and a hole just the size of the USB-C socket through the skin left outside it
        for (i = [0:2]) {
            translate([bx(XIAO_X[i]) - 0.3, XY0 - 0.05, -1]) cube([18.4, -XY0 + 0.06, BTOP + (i == 1 ? SD_DZ + SD_HOLE[1]/2 + 0.4 : 4.8) + 1]);
            translate([bx(XIAO_X[i] + 8.9), -WALL - 1, BTOP + 2.6]) rotate([-90, 0, 0])
                hull() for (x = [-1, 1]) translate([x * (USB_HOLE[0] - USB_HOLE[1]) / 2, 0, 0]) cylinder(d = USB_HOLE[1], h = WALL + 1);
        }
        // S3 Sense microSD slot, above the S3's USB-C (the card face sits on the module's USB edge)
        translate([bx(XIAO_X[1] + 8.9) - SD_HOLE[0]/2, -WALL - 1, BTOP + SD_DZ - SD_HOLE[1]/2]) cube([SD_HOLE[0], WALL + 1, SD_HOLE[1]]);
        // groove for the floor's back lip
        translate([-0.01, -0.8, 0.4]) cube([IX + 0.02, 0.81, 1.2]);
        // front: switch tab slot and LED slot (open at the bottom), SMA bulkhead hole
        translate([bx(45.3) - 0.2, IY - 0.01, -1]) cube([9.8, WALL + 1, BTOP + 2.2 + 1]);
        translate([bx(LED_X), IY - 0.01, 0]) rotate([-90, 0, 0]) hull() {
            translate([0, -(BTOP + 3.5), 0]) cylinder(d = 3.4, h = WALL + 1);
            translate([-1.7, 1, 0]) cube([3.4, 0.1, WALL + 1]);
        }
        translate([bx(SMA_X), IY - 1, BTOP + 6.0]) rotate([-90, 0, 0]) cylinder(d = 6.6, h = WALL + 2);
        // left: battery wire hole (J2)
        translate([-WALL - 1, by(29.5), BTOP + 2.5]) rotate([0, 90, 0]) hull() for (dy = [-2, 2]) translate([0, dy, 0]) cylinder(d = 3.0, h = WALL + 2);
        // right: buzzer sound slots
        for (i = [0:4]) translate([IX - 1, by(25.0) + i * 2.2, BTOP + 0.4]) cube([WALL + 2, 1.2, 2.4]);
        // finger notch at the front centre
        translate([IX/2, IY + WALL + 1, ZR]) rotate([90, 0, 0]) cylinder(r = 4, h = WALL + 2);
        // ear sockets for the door axles, with a snap opening (and lead-in) from the top
        for (s = [0, 1]) {
            ax = s ? IX + AX : -AX;
            translate([ax, OY0 + 0.6, ZR]) rotate([-90, 0, 0]) cylinder(d = AXLE + AXLE_CLR, h = OY1 - OY0 - 1.2);
            for (y0 = [OY0 + 0.6, OY1 - KL - 0.01]) translate([0, y0, 0]) {
                translate([ax - THROAT/2, 0, ZR + 0.6]) cube([THROAT, KL - 0.59, 1.3]);   // narrowest just above the socket
                hull() {
                    translate([ax - THROAT/2, 0, ZR + 1.89]) cube([THROAT, KL - 0.59, 0.01]);
                    translate([ax - THROAT/2 - 0.6, 0, ZR + KR + 0.1]) cube([THROAT + 1.2, KL - 0.59, 0.01]);   // lead-in
                }
            }
        }
        // trough the door knuckle turns in
        for (s = [0, 1]) translate([s ? IX + AX : -AX, OY0 + KL, ZR]) rotate([-90, 0, 0]) cylinder(r = KR + KG, h = OY1 - OY0 - 2*KL);
        // screw pilot holes in the posts
        for (p = POST) translate([(p[0] + p[1])/2, (POST_Y + IY)/2, -1]) cylinder(d = SCREW, h = FLOOR + 10);
    }
}

// a post from the floor up into the hinge band; the corner facing the board is rounded
module post(w, right) {
    d = IY - POST_Y;
    hull() for (x = [0, w], y = [0, d]) {
        inner = (right ? x == 0 : x == w) && y == 0;
        translate([x + (inner ? (right ? 1 : -1) : 0), y + (inner ? 1 : 0), 0]) cylinder(r = inner ? 1 : 0.01, h = ZR - FLOOR - 1, $fn = 24);
    }
}

module magnet_boss(back) {
    y = back ? 0 : IY - 4.5;
    yw = back ? 0 : IY - 0.01;
    zw = back ? BTOP + SD_DZ + SD_HOLE[1]/2 + 0.8 : ZR - 8.5;   // the back one stays clear of the S3 Sense board and SD slot
    difference() {
        hull() {
            translate([IX/2 - 6, y, ZR - (back ? 3 : 4)]) cube([12, 4.5, back ? 3 : 4]);
            translate([IX/2 - 6, yw, zw]) cube([12, 0.01, ZR - zw]);
        }
        for (s = [-1, 1]) translate([IX/2 + s*2.6, y + 2.25, ZR - MAG_H]) cylinder(d = MAG_D, h = MAG_H + 1);
    }
}

// ── floor (screwed to the front posts, hooked into the back wall) ─────────
module floor_plate() {
    c = 0.2;
    difference() {
        union() {
            translate([c, c, 0]) cube([IX - 2*c, IY - 2*c, FLOOR]);
            // back lip into the groove
            translate([c, -0.6, 0.5]) cube([IX - 2*c, 0.61 + c, 1.0]);
            // fill the bottom of the back windows (up to just under the XIAOs)
            for (i = [0:2]) translate([bx(XIAO_X[i]) - 0.1, XY0, 0]) cube([18.0, -XY0 + c + 0.01, BTOP - 0.15]);
            // front lip: fills the slide gap in front of the board so it can't slide forward again
            for (r = [[POST[0][1] + 0.3, bx(45.3) - 0.3], [bx(54.7) + 0.3, POST[1][0] - 0.3]])
                translate([r[0], by(41.2) + 0.1, FLOOR - 0.01]) cube([r[1] - r[0], IY - c - by(41.2) - 0.1, BTOP - 0.1 - FLOOR]);
            // fill under the switch tab, and under the LED
            translate([bx(45.3), IY - c - 0.01, 0]) cube([9.4, WALL + c, BZ - 0.1]);
            translate([bx(LED_X) - 1.5, IY - c - 0.01, 0]) cube([3.0, WALL + c, BTOP + 1.8]);
            // posts that push the board up against the ribs (clear of THT leads)
            for (p = [[1.5, 6], [61.9, 6], [21.3, 12], [42.1, 18], [33.0, 21], [18.0, 36.5], [38.0, 38.5], [61.9, 26]])
                translate([bx(p[0]), by(p[1]), FLOOR - 0.01]) cylinder(d = 2.6, h = UNDER + 0.01);
        }
        // countersunk screw holes
        for (p = POST) translate([(p[0] + p[1])/2, (POST_Y + IY)/2, -0.01]) {
            cylinder(d = 2.3, h = FLOOR + 1);
            cylinder(d1 = 4.2, d2 = 2.3, h = 1.0);
        }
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
        // antenna pocket on the inside face, centred over the cavity half
        translate([AX + (IX/2 - ANT[0])/2, (IY - ANT[1])/2, -0.01]) cube([ANT[0], ANT[1], ANT_D]);
        // magnets (match the bosses)
        for (y = [2.25, IY - 2.25]) translate([AX + IX/2 - 2.6, y, -0.01]) cylinder(d = MAG_D, h = MAG_H + 0.01);
        // finger notch
        translate([DW, OY1 + 1, 0]) rotate([90, 0, 0]) cylinder(r = 4, h = WALL + 2);
    }
    // axle stubs that snap into the case ears (one piece with the door)
    translate([0, OY0 + 0.7, 0]) rotate([-90, 0, 0]) cylinder(d = AXLE, h = OY1 - OY0 - 1.4);
}
module door_l_at() translate([-AX, 0, ZR]) children();
module door_r_at() translate([IX + AX, 0, ZR]) mirror([1, 0, 0]) children();

// ── board (preview only) ──────────────────────────────────────────────────
module board() {
    translate([bx(0), 0, BZ]) {
        color("#1d6a39") difference() {
            union() {
                translate([0, by(1.4), 0]) cube([63.4, 39.8, BT]);
                translate([45.3, by(41.2) - 0.01, 0]) cube([9.4, 2.1, BT]);
            }
            translate([-1, by(38.3), -1]) cube([3.6 + 1, 10, BT + 2]);
            translate([60.1, by(38.3), -1]) cube([10, 10, BT + 2]);
        }
        for (cx = XIAO_X) translate([cx, by(0), BT]) {
            color("#1f3d8f") cube([17.8, 21, 1.0]);
            color("#c9ccd1") translate([8.9, -USB_OH, 1.0 + 1.6]) rotate([-90, 0, 0])   // USB-C socket (stadium 8.94 x 3.26)
                hull() for (x = [-2.84, 2.84]) translate([x, 0, 0]) cylinder(d = 3.26, h = 7.5);
        }
        // S3 Sense expansion board above the USB-C, microSD socket + card at its USB end (preview)
        color("#2a2a2a") translate([22.8, by(0), BT + 4.3]) cube([17.8, 21, 1.0]);
        color("#c9ccd1") translate([22.8 + 8.9 - 7, by(0), BT + 5.3]) cube([14, 15, 1.9]);
        color("#333") translate([22.8 + 8.9 - 5.5, by(0) + 0.05, BT + SD_DZ - 0.4]) cube([11, 15, 0.8]);
        for (x = [23.4, 40.4]) color("#2b4fa8") translate([x, by(28.9), BT]) cylinder(d = 6.3, h = 5.6);
        color("#222") translate([52.0, by(28.5), BT]) cylinder(d = 12, h = 9.5);
        color("#c9ccd1") translate([SW_X - 3.35, by(41.15) - 1, BT]) cube([6.7, 2.6, 1.4]);
        color("#555") translate([SW_X - 1.4, by(41.15) + 1.6, BT + 0.2]) cube([1.3, 1.55, 1.0]);
        color("#3fbf4a") translate([LED_X, by(38.5), BT + 3.5]) rotate([-90, 0, 0]) { cylinder(d = 3, h = 3.8); translate([0, 0, 3.8]) sphere(d = 3); }
    }
}
// C5 SMA bulkhead (mounted in the front wall, not on the board)
module sma() translate([bx(SMA_X), 0, BTOP + 6]) {
    color("#d4af37") translate([0, IY, 0]) rotate([90, 0, 0]) { cylinder(d = 6.35, h = 6); cylinder(d = 9.2, h = 1.8, $fn = 6); }
    color("#d4af37") translate([0, IY + WALL, 0]) rotate([-90, 0, 0]) cylinder(d = 6.35, h = 8);
}
module antenna() color("#c8a34a", 0.9) translate([AX + (IX/2 - 20)/2, (IY - 40)/2, -0.3]) cube([20, 40, 0.2]);

if (part == "base") base();
else if (part == "floor") floor_plate();
else if (part == "door_l") rotate([180, 0, 0]) door();          // print outer face down
else if (part == "door_r") rotate([180, 0, 0]) mirror([1, 0, 0]) door();
else {
    color("#3a3f47") base();
    color("#5a606a") floor_plate();
    board(); sma();
    door_l_at() rotate([0, -open_deg, 0]) { color("#e8743b") door(); antenna(); }
    door_r_at() rotate([0, -open_deg, 0]) { color("#e8743b") door(); antenna(); }
}

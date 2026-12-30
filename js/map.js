'use strict';
// The city of Port Averil, as data. Metres; x grows east, z grows south, y is height above the sea.
// world.js bakes this into heights, walls and a road graph, so a road moved here moves everywhere.

const MAP = {
  bounds: { x0: -1500, x1: 2900, z0: -1150, z1: 1150 },

  // half: asphalt half width. verge: drivable edge beyond it (pavement or shoulder). lanes: per direction, 0 = no traffic.
  // Lanes are about twice the real width, which leaves room to weave at full speed.
  classes: {
    highway: { half: 14, verge: 2.5, lanes: 3, laneW: 4.5, traffic: 24, cost: 1 },
    avenue: { half: 10, verge: 5, lanes: 2, laneW: 4.7, traffic: 17, cost: 1.12 },
    hill: { half: 8.5, verge: 2, lanes: 1, laneW: 5.5, traffic: 17, cost: 1.1 },
    causeway: { half: 8.5, verge: 1.5, lanes: 0, laneW: 5.5, traffic: 0, cost: 1.05 },
    alley: { half: 5, verge: 1, lanes: 0, laneW: 4.5, traffic: 0, cost: 1.25 },
  },

  nodes: {
    // The Strand: sea-front highway along the south
    S0: [-1090, 430, 8], S1: [-760, 640, 6], S2: [-330, 700, 5], S3: [20, 690, 5], S4: [330, 645, 5], S5: [680, 650, 4], S6: [1080, 540, 5],
    // East side, climbing
    E1: [1240, 190, 12], E2: [1190, -230, 26], NE: [1010, -600, 46],
    // Kestrel Heights: the hill road
    H1: [640, -830, 62], H2: [200, -740, 52], H3: [-200, -910, 74], H4: [-620, -770, 58], H5: [-990, -540, 36],
    W1: [-1190, -100, 17],
    // Glasshouse: the downtown grid, stepping up the hill to the north
    A1: [-620, 400, 6], A2: [-310, 415, 6], A3: [0, 400, 6], A4: [310, 390, 6], A5: [620, 395, 6],
    B1: [-640, 150, 9], B2: [-315, 155, 9], B3: [0, 150, 9], B4: [315, 145, 9], B5: [640, 150, 9],
    C1: [-630, -95, 20], C2: [-310, -90, 20], C3: [5, -95, 21], C4: [320, -100, 20], C5: [640, -90, 19],
    D1: [-600, -340, 37], D2: [-300, -335, 38], D3: [0, -345, 39], D4: [310, -340, 38], D5: [620, -335, 36],
    // The Causeway: out to the lighthouse and back, over an open drawbridge
    L1: [-1330, 760, 7], L2: [-1080, 960, 9], L3: [-800, 900, 7],
    // Tallow Docks
    K1: [720, 800, 3.2], K2: [1130, 790, 3.2],
    // Ravelin, across the bay: a ring road round old mill streets, stepping up from the water
    X1: [1390, 590, 21],
    R1: [1710, 510, 13], R2: [2080, 570, 9], R3: [2440, 480, 9], R4: [2670, 170, 13], R5: [2650, -190, 24], R6: [2400, -480, 37], R7: [2020, -560, 43], R8: [1660, -420, 37], R9: [1550, -50, 25],
    T1: [1850, 270, 14], T2: [2140, 280, 12], T3: [2410, 274, 13],
    U1: [1830, -10, 24], U2: [2130, 0, 22], U3: [2410, -30, 22],
    V1: [1860, -270, 34], V2: [2130, -290, 34], V3: [2400, -260, 32],
  },

  // Streets run smoothly through their nodes in order.
  roads: [
    { name: 'The Strand', cls: 'highway', nodes: ['W1', 'S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'E1'] },
    { name: 'Eastern Rise', cls: 'highway', nodes: ['E1', 'E2', 'NE'] },
    { name: 'Kestrel Road', cls: 'hill', nodes: ['NE', 'H1', 'H2', 'H3', 'H4', 'H5'], tunnel: ['H1', 'H2'] },
    { name: 'Westway', cls: 'highway', nodes: ['H5', 'W1'] },
    { name: 'Foundry Row', cls: 'avenue', nodes: ['A1', 'A2', 'A3', 'A4', 'A5'] },
    { name: 'Exchange Street', cls: 'avenue', nodes: ['W1', 'B1', 'B2', 'B3', 'B4', 'B5', 'E1'] },
    { name: 'Lantern Street', cls: 'avenue', nodes: ['C1', 'C2', 'C3', 'C4', 'C5', 'E2'] },
    { name: 'Upper Terrace', cls: 'avenue', nodes: ['H5', 'D1', 'D2', 'D3', 'D4', 'D5', 'NE'] },
    { name: 'Tannery Lane', cls: 'avenue', nodes: ['S1', 'A1', 'B1', 'C1', 'D1', 'H4'] },
    { name: 'Mercer Hill', cls: 'avenue', nodes: ['S2', 'A2', 'B2', 'C2', 'D2'] },
    { name: 'Averil Avenue', cls: 'avenue', nodes: ['S3', 'A3', 'B3', 'C3', 'D3', 'H2'] },
    { name: 'Orchard Hill', cls: 'avenue', nodes: ['S4', 'A4', 'B4', 'C4', 'D4'] },
    { name: 'Cooper Street', cls: 'avenue', nodes: ['S5', 'A5', 'B5', 'C5', 'D5', 'H1'] },
    { name: 'The Causeway', cls: 'causeway', nodes: ['S0', 'L1', 'L2', 'L3', 'S1'] },
    { name: 'Tallow Gate', cls: 'avenue', nodes: ['S5', 'K1'] },
    { name: 'Crane Gate', cls: 'avenue', nodes: ['K2', 'S6'] },
    // Shortcuts, each shut by a barricade until somebody drives through it
    { name: 'Glaziers Cut', cls: 'alley', nodes: ['A1', 'B2'] },
    { name: 'Printers Cut', cls: 'alley', nodes: ['B3', 'C4'] },
    { name: 'Candle Steps', cls: 'alley', nodes: ['C2', 'D1'] },
    { name: 'Weavers Cut', cls: 'alley', nodes: ['C5', 'D4'] },
    { name: 'Salters Cut', cls: 'alley', nodes: ['A5', 'B4'] },
    // Ravelin. New roads go last, so everything already numbered keeps its number.
    { name: 'Halden Bridge', cls: 'highway', nodes: ['S6', 'X1', 'R1'] },
    { name: 'Ravelin Pass', cls: 'highway', nodes: ['E2', 'R9'] },
    { name: 'The Ramparts', cls: 'highway', nodes: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R1'] },
    { name: 'Ropewalk', cls: 'avenue', nodes: ['R1', 'T1', 'U1', 'V1', 'R8'] },
    { name: 'Bellfounder Row', cls: 'avenue', nodes: ['R2', 'T2', 'U2', 'V2', 'R7'] },
    { name: 'Kiln Street', cls: 'avenue', nodes: ['R3', 'T3', 'U3', 'V3', 'R6'] },
    { name: 'Tidegate', cls: 'avenue', nodes: ['T1', 'T2', 'T3', 'R4'] },
    { name: 'Ferrier Street', cls: 'avenue', nodes: ['R9', 'U1', 'U2', 'U3', 'R5'] },
    { name: 'Signal Terrace', cls: 'avenue', nodes: ['V1', 'V2', 'V3'] },
    { name: 'Tenter Cut', cls: 'alley', nodes: ['T1', 'U2'] },
    { name: 'Bobbin Cut', cls: 'alley', nodes: ['U2', 'V3'] },
  ],

  // Open ground: rectangles you can drive anywhere on.
  lots: [
    { name: 'Tallow Docks', kind: 'docks', x: 925, z: 870, w: 500, d: 190, y: 3.2 },
    { name: 'Glasshouse Square', kind: 'square', x: 156, z: 272, w: 286, d: 214, y: 7.5 },
    { name: 'Mill Yard', kind: 'yard', x: 2273, z: 134, w: 248, d: 252, y: 17 },
  ],

  // Solid boxes standing in open ground.
  solids: [
    { kind: 'containers', x: 800, z: 850, w: 14, d: 42, h: 8 },
    { kind: 'containers', x: 850, z: 850, w: 14, d: 42, h: 11 },
    { kind: 'containers', x: 1010, z: 845, w: 42, d: 13, h: 8 },
    { kind: 'containers', x: 1010, z: 905, w: 42, d: 13, h: 5.4 },
    { kind: 'containers', x: 1090, z: 880, w: 13, d: 34, h: 11 },
    { kind: 'crane', x: 930, z: 945, w: 10, d: 8, h: 46 },
    { kind: 'fountain', x: 155, z: 272, w: 22, d: 22, h: 3 },
    { kind: 'chimney', x: 2272, z: 128, w: 12, d: 12, h: 52 },
  ],

  // Ramps rise along their yaw (0 = south, +90 degrees = east). gap: how much open water follows.
  ramps: [
    { name: 'Drawbridge west', road: 'L1-L2', at: 0.45, dir: 1, len: 30, w: 22, h: 3.6, kind: 'bridge' },
    { name: 'Drawbridge east', road: 'L1-L2', at: 0.55, dir: -1, len: 30, w: 22, h: 3.6, kind: 'bridge' },
    { name: 'Slipway', x: 925, z: 862, yaw: 90, len: 16, w: 9, h: 3, kind: 'steel' },
    { name: 'Loading ramp', x: 745, z: 905, yaw: 90, len: 14, w: 8, h: 2.4, kind: 'steel' },
    { name: 'Fountain hop', x: 118, z: 272, yaw: 90, len: 13, w: 9, h: 2.6, kind: 'plank' },
    { name: 'Terrace drop', road: 'C3-D3', at: 0.42, dir: -1, len: 12, w: 7, h: 1.6, side: 4.6, kind: 'plank' },
    { name: 'Mercer leap', road: 'C2-D2', at: 0.4, dir: -1, len: 12, w: 7, h: 1.6, side: -4.6, kind: 'plank' },
    { name: 'Strand kicker', road: 'S2-S3', at: 0.5, dir: 1, len: 14, w: 7, h: 2, side: -10, kind: 'steel' },
    { name: 'Yard ramp', x: 2225, z: 95, yaw: 35, len: 15, w: 9, h: 2.8, kind: 'steel' },
    { name: 'Ropewalk drop', road: 'T1-U1', at: 0.55, dir: -1, len: 12, w: 7, h: 1.7, side: 4.6, kind: 'plank' },
    { name: 'Kiln drop', road: 'U3-V3', at: 0.55, dir: -1, len: 12, w: 7, h: 1.7, side: -4.6, kind: 'plank' },
    { name: 'Rampart kicker', road: 'R2-R3', at: 0.5, dir: 1, len: 14, w: 7, h: 2, side: 10, kind: 'steel' },
  ],
  // The open part of the drawbridge, between the two ramps.
  gaps: [{ road: 'L1-L2', from: 0.45, to: 0.55 }],

  districts: [
    { name: 'The Strand', x: 0, z: 680, r: 420 }, { name: 'Glasshouse', x: 0, z: 40, r: 620 }, { name: 'Tallow Docks', x: 925, z: 860, r: 330 },
    { name: 'Kestrel Heights', x: 0, z: -820, r: 760 }, { name: 'Eastern Rise', x: 1180, z: 0, r: 420 }, { name: 'The Causeway', x: -1080, z: 840, r: 380 },
    { name: 'Westway', x: -1130, z: -150, r: 420 }, { name: 'Halden Bridge', x: 1400, z: 580, r: 240 }, { name: 'Ravelin Pass', x: 1380, z: -170, r: 180 }, { name: 'Ravelin', x: 2110, z: 0, r: 720 },
  ],

  // Where races end. Each is a node with something tall beside it, so it can be found by eye.
  landmarks: [
    { id: 'light', name: 'Averil Light', node: 'L2' }, { id: 'gas', name: 'The Gasworks', node: 'A1' }, { id: 'dome', name: 'Kestrel Observatory', node: 'H3' },
    { id: 'cranes', name: 'The Cranes', node: 'K2' }, { id: 'clock', name: 'Exchange Clock', node: 'B3' }, { id: 'mast', name: 'Rise Mast', node: 'NE' },
    { id: 'stack', name: 'The Kiln Stack', node: 'U3' }, { id: 'signal', name: 'Signal Tower', node: 'R7' },
  ],
};

'use strict';
// Tuning tables: cars, traffic, rivals, scoring and events. Change numbers here, not in the code that reads them.
// Speeds are metres per second (x 3.6 = km/h), accelerations metres per second squared.

const CARS = {
  // accel: pull from low speed. grip: sideways hold when gripping. slide: turning force in a slide. tough: how hard a hit it survives.
  // shunt: how hard it shoves. earn: how fast risky driving fills its nerve. half: half width, full height, half length.
  tamarin: { name: 'Tamarin', price: 27500, blurb: 'Balanced coupe. Goes where you point it.', shape: 'coupe', top: 79, accel: 20, brake: 42, grip: 31, slide: 47, mass: 1280, tough: 1, shunt: 1, earn: 1, half: { w: 0.98, h: 1.28, l: 2.25 }, paints: ['#c8452b', '#e8e2d4', '#1f4f5c', '#23262b'] },
  kittiwake: { name: 'Kittiwake', price: 13900, blurb: 'Tiny and twitchy. Earns nerve fastest, folds easily.', shape: 'hatch', top: 74.5, accel: 23, brake: 46, grip: 36, slide: 50, mass: 960, tough: 0.8, shunt: 0.8, earn: 1.3, half: { w: 0.9, h: 1.42, l: 1.95 }, paints: ['#e9b824', '#dfe6e4', '#3d7a5a', '#7a2230'] },
  bulwark: { name: 'Bulwark', price: 38500, blurb: 'Old iron with a temper. Shoves hard, turns when it feels like it.', shape: 'muscle', top: 78, accel: 21.5, brake: 38, grip: 27, slide: 45, mass: 1760, tough: 1.35, shunt: 1.35, earn: 0.95, half: { w: 1.05, h: 1.34, l: 2.5 }, paints: ['#27414a', '#b5552a', '#d9cdb2', '#1c1c1e'] },
  drayman: { name: 'Drayman', price: 31000, blurb: 'A flatbed that thinks it is a battering ram.', shape: 'pickup', top: 73.5, accel: 18.5, brake: 36, grip: 26, slide: 42, mass: 2350, tough: 1.8, shunt: 1.65, earn: 0.9, half: { w: 1.08, h: 1.78, l: 2.6 }, paints: ['#6b7a4b', '#c9beA4', '#8c2f22', '#2d3e50'] },
  pellam: { name: 'Pellam', price: 42000, blurb: 'Office saloon by day. Nobody checks what is under the bonnet.', shape: 'saloon', top: 80, accel: 20.5, brake: 43, grip: 31, slide: 46, mass: 1520, tough: 1.15, shunt: 1.15, earn: 1, half: { w: 0.98, h: 1.42, l: 2.4 }, paints: ['#39424a', '#a9b0ae', '#5b1f24', '#1d3a34'] },
  fennick: { name: 'Fennick', price: 46500, blurb: 'Rally estate. Room for the dog, no mercy for the tyres.', shape: 'estate', top: 78, accel: 22, brake: 43, grip: 33, slide: 52, mass: 1450, tough: 1.15, shunt: 1.05, earn: 1.1, half: { w: 0.97, h: 1.46, l: 2.35 }, paints: ['#2f5d8a', '#e4e0d2', '#a8472a', '#3a3f38'] },
  merrow: { name: 'Merrow', price: 54000, blurb: 'Open roadster. Light, eager, and draughty upside down.', shape: 'roadster', top: 80.5, accel: 22.5, brake: 46, grip: 35, slide: 49, mass: 1010, tough: 0.8, shunt: 0.8, earn: 1.15, half: { w: 0.94, h: 1.16, l: 2.05 }, paints: ['#7a1f2b', '#e6dcc0', '#2d5a4a', '#8fa3ad'] },
  ostler: { name: 'Ostler', price: 68000, blurb: 'Two and a half tonnes of not moving over.', shape: 'suv', top: 77, accel: 20, brake: 39, grip: 28, slide: 43, mass: 2480, tough: 1.9, shunt: 1.6, earn: 0.9, half: { w: 1.08, h: 1.86, l: 2.5 }, paints: ['#24282b', '#cfc8b8', '#4b5a3a', '#6d2b22'] },
  isolde: { name: 'Isolde', price: 174000, blurb: 'Grand tourer. Crosses the city as if it owned both ends.', shape: 'gt', top: 86, accel: 22, brake: 46, grip: 33, slide: 48, mass: 1620, tough: 1.1, shunt: 1.1, earn: 1, half: { w: 1.03, h: 1.26, l: 2.45 }, paints: ['#1f3b33', '#b9b2a2', '#5a1a22', '#20242c'] },
  nightjar: { name: 'Nightjar', price: 390000, blurb: 'A race car with a number plate. Priced like a house.', shape: 'hyper', top: 91, accel: 24, brake: 50, grip: 37, slide: 52, mass: 1180, tough: 0.9, shunt: 0.95, earn: 1.05, half: { w: 1.06, h: 1.08, l: 2.35 }, paints: ['#1b1d20', '#d8d4c8', '#b8431f', '#2b4a5c'] },
  solenne: { name: 'Solenne', price: 128000, blurb: 'Fastest thing in the city, built like an eggshell.', shape: 'wedge', top: 85, accel: 21, brake: 46, grip: 33, slide: 48, mass: 1120, tough: 0.7, shunt: 0.85, earn: 1.05, half: { w: 1.03, h: 1.1, l: 2.25 }, paints: ['#f0ece2', '#d4622a', '#5a6f3c', '#30333a'] },
};

const TRAFFIC = {
  // share: how common. Colours are everyday car colours, so the racers stand out.
  saloon: { share: 5, mass: 1350, half: { w: 0.92, h: 1.45, l: 2.25 } },
  estate: { share: 3, mass: 1450, half: { w: 0.93, h: 1.5, l: 2.35 } },
  cab: { share: 2, mass: 1600, half: { w: 0.94, h: 1.72, l: 2.3 } },
  van: { share: 3, mass: 2100, half: { w: 1.02, h: 2.25, l: 2.6 } },
  boxtruck: { share: 1.4, mass: 4600, half: { w: 1.22, h: 3.2, l: 3.7 } },
  bus: { share: 0.8, mass: 9000, half: { w: 1.27, h: 3.1, l: 5.4 } },
  tanker: { share: 0.35, fuel: true, mass: 14000, half: { w: 1.25, h: 3.3, l: 5.6 } },   // fuel: goes up when hit hard
  hauler: { share: 0.4, mass: 15000, half: { w: 1.27, h: 3.7, l: 7.2 } },
};
const TRAFFIC_PAINTS = ['#b9bcbd', '#8c9296', '#e2e0da', '#3a3f45', '#56666e', '#7b3b35', '#4f5d4c', '#a59a84', '#2e4257'];

const RIVALS = [
  // skill: how close to the limit they drive. temper: how often they attack. nerve: how freely they spend boost.
  { id: 'ferrow', name: 'Mags Ferrow', car: 'bulwark', paint: 1, skill: 0.95, temper: 0.95, nerve: 0.6 },
  { id: 'brisk', name: 'Otto Brisk', car: 'solenne', paint: 1, skill: 1, temper: 0.35, nerve: 0.9 },
  { id: 'pike', name: 'Pike', car: 'kittiwake', paint: 0, skill: 0.97, temper: 0.6, nerve: 0.8 },
  { id: 'calloway', name: 'Dutch Calloway', car: 'drayman', paint: 2, skill: 0.93, temper: 1, nerve: 0.5 },
  { id: 'vesper', name: 'Vesper Lune', car: 'tamarin', paint: 1, skill: 0.99, temper: 0.55, nerve: 0.75 },
];

// Nerve is the boost meter: risk fills it, Surge burns it.
const TUNE = {
  gravity: 24,
  surge: { top: 1.12, accel: 15, burn: 24 },                 // about 12% more speed; the camera sells the rest
  nerve: { base: 100, segment: 50, max: 250, start: 40 },   // a scrap adds a segment, being wrecked takes one
  earn: { oncoming: 13, slide: 15, air: 22, draft: 9, shave: 11, shunt: 12, smash: 3, snitch: 25, board: 50, gate: 20 },   // first four per second
  secondWind: { minRisks: 3, refill: 0.6 },                  // burn a full bar in one go, taking risks: part of it comes back
  credit: 3.2,                                               // seconds after your last contact in which a rival's wreck counts as yours
  wreck: { wall: 27, car: 28, traffic: 28, land: 34, shaken: 0.38, worn: 0.55 },   // closing speeds that wreck a car. shaken: share of that for a rival just shunted. worn: how much full damage lowers it
  wreckTime: 3.4,                                            // seconds from the wreck to the respawn
  lunge: 26,                                                 // extra sideways pull when you turn in on a rival right beside you
  slow: { player: 0.22, scrap: 0.4 },                       // time scale while you wreck, and for the instant you scrap someone
};

// Events. from/via/to are map nodes. medal: gold, silver, bronze (place for races, count or score for the rest).
const EVENTS = [
  { id: 'beeline1', type: 'race', name: 'Lamplighter', kind: 'Beeline', from: ['S2', 'S3'], stops: ['B3', 'NE', 'H3', 'A1', 'K2'], rivals: 5, traffic: 0.8, medal: [1, 2, 3], blurb: 'Clock, mast, dome, gasworks, cranes. Any road you like between them.' },
  { id: 'beeline2', type: 'race', name: 'Over the Tops', kind: 'Beeline', from: ['E1', 'E2'], stops: ['H3', 'A1', 'B3', 'L2'], rivals: 5, traffic: 0.7, medal: [1, 2, 3], blurb: 'Through the tunnel, down past the gasworks and the clock, out to the light.' },
  { id: 'tally1', type: 'tally', name: 'Strand Scrap', kind: 'Scrap Tally', from: ['W1', 'S0'], loop: ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'E1', 'B5', 'B4', 'B3', 'B2', 'B1', 'W1'], time: 120, bonus: 6, rivals: 4, traffic: 0.7, medal: [10, 7, 3], blurb: 'Two minutes. Wreck everyone, then wreck them again.' },
  { id: 'gridlock1', type: 'pileup', name: 'Gridlock', kind: 'Pile-up', from: ['D3', 'C3'], target: 'B3', time: 24, traffic: 1.2, medal: [3500000, 1500000, 500000], blurb: 'One junction, one run-up. Cause as much damage as you can.' },
  { id: 'beeline3', type: 'race', name: 'Both Banks', kind: 'Beeline', from: ['S5', 'S6'], stops: ['R3', 'R7', 'NE', 'B3'], rivals: 5, traffic: 0.7, medal: [1, 2, 3], blurb: 'Over the bridge, round Ravelin and home by the pass.' },
  { id: 'tally2', type: 'tally', name: 'Rampart Rumble', kind: 'Scrap Tally', from: ['R1', 'R2'], loop: ['R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R1'], time: 120, bonus: 6, rivals: 4, traffic: 0.6, medal: [11, 7, 3], blurb: 'Two minutes on the ring road. Nobody goes home clean.' },
  { id: 'gridlock2', type: 'pileup', name: 'Mill Wheel', kind: 'Pile-up', from: ['R7', 'V2'], target: 'U2', time: 26, traffic: 1.2, medal: [2500000, 900000, 350000], blurb: 'Downhill all the way into the busiest corner in Ravelin.' },
  { id: 'gridlock3', type: 'pileup', name: 'Rise and Shunt', kind: 'Pile-up', from: ['E1', 'E2'], target: 'E2', time: 22, traffic: 1.3, medal: [4000000, 1800000, 600000], blurb: 'Six lanes, four roads and nobody expecting you.' },
];

// ---- career ---------------------------------------------------------------------------------------------------
// Parts have three stages. gives: gain per stage. Prices are for a 27,500 car; dearer cars pay more (career.js).
const UPGRADES = {
  engine: { name: 'Engine', price: [2400, 6800, 16500], gives: { top: 0.014, accel: 0.04 } },
  gearbox: { name: 'Gearbox', price: [1700, 4600, 10800], gives: { accel: 0.045 } },
  tyres: { name: 'Tyres and suspension', price: [1200, 3600, 8900], gives: { grip: 0.04, slide: 0.03 } },
  brakes: { name: 'Brakes', price: [900, 2500, 6200], gives: { brake: 0.07 } },
  body: { name: 'Roll cage', price: [1500, 4200, 9800], gives: { tough: 0.13, shunt: 0.04, mass: 0.015 } },
  nerve: { name: 'Surge system', price: [1900, 5200, 12000], gives: { earn: 0.1 } },
};

// What a car can wear. `colour` holds the price of repainting each coloured part.
const LOOKS = {
  colour: { paint: 850, second: 350, rimPaint: 240 },
  finish: { gloss: { name: 'Gloss', price: 0 }, metal: { name: 'Metallic', price: 1200 }, matt: { name: 'Matt', price: 1900 } },
  livery: [{ name: 'Plain', price: 0 }, { name: 'Centre stripes', price: 420 }, { name: 'Two-tone', price: 780 }, { name: 'Side flash', price: 560 }, { name: 'Race number', price: 640 }, { name: 'Broken checks', price: 900 }],
  rims: [{ name: 'Standard', price: 0 }, { name: 'Five spoke', price: 1100 }, { name: 'Mesh', price: 1650 }, { name: 'Turbine', price: 1900 }, { name: 'Deep dish', price: 2300 }, { name: 'Covers', price: 700 }],
  wing: [{ name: 'None', price: 0 }, { name: 'Lip', price: 480 }, { name: 'Ducktail', price: 950 }, { name: 'High wing', price: 1800 }],
  kit: [{ name: 'Standard', price: 0 }, { name: 'Street kit', price: 2600 }, { name: 'Wide arches', price: 4800 }],
  hood: [{ name: 'Standard', price: 0 }, { name: 'Vented', price: 850 }, { name: 'Scoop', price: 1250 }],
  tint: [{ name: 'Clear', price: 0 }, { name: 'Smoked', price: 260 }, { name: 'Dark', price: 340 }],
};

// split: share of the purse for 1st to 10th. down: what taking a racer down pays, and what being taken down costs. Races only.
const ECONOMY = {
  start: 2500, split: [1, 0.66, 0.46, 0.33, 0.24, 0.17, 0.12, 0.08, 0.05, 0.03],
  down: { pay: 240, points: 100, cost: 310 }, points: [500, 350, 250, 180, 130, 90, 60, 40, 20, 10],
  tiers: [0, 1500, 4500, 10000],   // points that open each tier of circuits
  medal: { gold: 1200, silver: 700, bronze: 400, again: 0.25 },   // the timed events; again: the share paid for a medal you already have
  grudge: { pay: 600, points: 200 },                 // for beating the named rival who came for you
};

// Closed circuits on the city's own streets. laps: 3 to 5. field: car value and tuning of the nine racers.
const CIRCUITS = [
  { id: 'glasshouse', name: 'Glasshouse Round', nodes: ['A2', 'A3', 'A4', 'B4', 'B3', 'B2'], laps: 5, purse: 2600, tier: 1, field: { cars: ['kittiwake', 'tamarin', 'drayman', 'bulwark'], up: 0, skill: 0.86 }, blurb: 'Round the square and past the clock. Wide, flat, crowded.' },
  { id: 'strand', name: 'Strand and Foundry', nodes: ['S2', 'S3', 'S4', 'A4', 'A3', 'A2'], laps: 4, purse: 2900, tier: 1, field: { cars: ['kittiwake', 'tamarin', 'drayman', 'bulwark', 'pellam'], up: 0, skill: 0.88 }, blurb: 'Flat out along the sea, then hard on the brakes into town.' },
  { id: 'terrace', name: 'Terrace Climb', nodes: ['C2', 'C3', 'C4', 'D4', 'D3', 'D2'], laps: 5, purse: 4200, tier: 2, field: { cars: ['tamarin', 'bulwark', 'pellam', 'fennick', 'merrow'], up: 1, skill: 0.91 }, blurb: 'Up one hill and down the next. The crests are blind.' },
  { id: 'rise', name: 'Eastern Rise', nodes: ['E1', 'E2', 'C5', 'B5'], laps: 4, purse: 4600, tier: 2, field: { cars: ['pellam', 'fennick', 'merrow', 'ostler', 'bulwark'], up: 1, skill: 0.92 }, blurb: 'Highway one way, shop fronts the other.' },
  { id: 'climb', name: 'Tannery Heights', nodes: ['B1', 'B2', 'B3', 'C3', 'D3', 'D2', 'D1', 'C1'], laps: 4, purse: 6800, tier: 3, field: { cars: ['fennick', 'merrow', 'ostler', 'solenne', 'pellam'], up: 2, skill: 0.95 }, blurb: 'Eight corners, none of them alike.' },
  { id: 'tunnel', name: 'Kestrel Bore', nodes: ['D3', 'H2', 'H1', 'D5', 'D4'], laps: 4, purse: 7400, tier: 3, field: { cars: ['solenne', 'merrow', 'isolde', 'ostler', 'fennick'], up: 2, skill: 0.96 }, blurb: 'Into the hill at full speed and out the other side.' },
  { id: 'mills', name: 'Mill Streets', nodes: ['T1', 'T2', 'T3', 'U3', 'U2', 'U1'], laps: 5, purse: 4400, tier: 2, field: { cars: ['pellam', 'fennick', 'merrow', 'bulwark', 'ostler'], up: 1, skill: 0.915 }, blurb: 'Brick on both sides and no room to be polite.' },
  { id: 'signal', name: 'Signal Hill', nodes: ['U1', 'U2', 'U3', 'V3', 'R6', 'R7', 'R8', 'V1'], laps: 4, purse: 7100, tier: 3, field: { cars: ['merrow', 'solenne', 'fennick', 'ostler', 'isolde'], up: 2, skill: 0.955 }, blurb: 'Up to the tower, along the wall, down through the terraces.' },
  { id: 'ramparts', name: 'The Ramparts', nodes: ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9'], laps: 3, purse: 7900, tier: 3, field: { cars: ['solenne', 'isolde', 'pellam', 'merrow'], up: 2, skill: 0.965 }, blurb: 'The ring road, shut for the evening. Bring top speed.' },
  { id: 'crossing', name: 'The Crossing', nodes: ['B5', 'E1', 'S6', 'X1', 'R1', 'R9', 'E2', 'C5'], laps: 3, purse: 11800, tier: 4, field: { cars: ['solenne', 'isolde', 'nightjar'], up: 3, skill: 0.98 }, blurb: 'Out over the bridge, back through the pass, before the light goes.' },
  { id: 'grand', name: 'Port Averil Grand', nodes: ['S1', 'S2', 'S3', 'S4', 'S5', 'A5', 'B5', 'B4', 'B3', 'B2', 'B1', 'A1'], laps: 3, purse: 12500, tier: 4, field: { cars: ['solenne', 'isolde', 'nightjar'], up: 3, skill: 0.985 }, blurb: 'The long one. Everybody who matters turns up.' },
];

// The named rivals, in order. Finish ahead of one `wins` times and the dealer starts selling you their kind of car. Then they want a rematch.
const LADDER = [
  { id: 'calloway', wins: 2, opens: 'ostler' }, { id: 'pike', wins: 2, opens: 'merrow' }, { id: 'ferrow', wins: 3, opens: 'solenne' },
  { id: 'vesper', wins: 3, opens: 'isolde' }, { id: 'brisk', wins: 3, opens: 'nightjar' },
];
// Everyone else on a starting grid.
const FIELD = [
  ['Ada Thorne', 0.5, 0.7], ['Colm Reddy', 0.8, 0.5], ['Bex Oduya', 0.35, 0.9], ['Silas Penn', 0.65, 0.6], ['Juno Marsh', 0.9, 0.75], ['Teo Varga', 0.45, 0.8], ['Wren Halloran', 0.6, 0.65],
  ['Ike Dunmore', 1, 0.4], ['Nadia Coyle', 0.3, 0.85], ['Rafe Linden', 0.75, 0.7], ['Tilda Moss', 0.55, 0.55], ['Cass Orme', 0.7, 0.9], ['Hal Brandt', 0.85, 0.5], ['Imre Szabo', 0.4, 0.75],
].map(([name, temper, nerve]) => ({ id: name.split(' ')[1].toLowerCase(), name, temper, nerve }));

// Markers in the city, at the kerb. side: 1 = right-hand side going from the first node to the second.
World.spots = [
  ['garage', 'garage', 'S2-S3', 0.3, 1], ['garage2', 'garage', 'C5-E2', 0.45, 1], ['garage3', 'garage', 'R9-U1', 0.5, 1],
  ['c-glasshouse', 'circuit', 'S3-A3', 0.5, 1], ['c-strand', 'circuit', 'S1-S2', 0.75, 1], ['c-terrace', 'circuit', 'B3-C3', 0.5, 1], ['c-rise', 'circuit', 'B4-B5', 0.5, 1],
  ['c-climb', 'circuit', 'W1-B1', 0.6, 1], ['c-tunnel', 'circuit', 'C3-D3', 0.5, 1], ['c-grand', 'circuit', 'S0-S1', 0.6, 1],
  ['e-beeline1', 'event', 'S3-S4', 0.7, 1], ['e-beeline2', 'event', 'E1-E2', 0.5, 1], ['e-tally1', 'event', 'W1-S0', 0.5, 1], ['e-gridlock1', 'event', 'D3-D4', 0.5, 1],
  ['c-mills', 'circuit', 'R2-T2', 0.5, 1], ['c-signal', 'circuit', 'V1-R8', 0.5, 1], ['c-ramparts', 'circuit', 'T3-R4', 0.5, 1], ['c-crossing', 'circuit', 'S5-S6', 0.6, 1],
  ['e-beeline3', 'event', 'S6-X1', 0.25, 1], ['e-tally2', 'event', 'R1-T1', 0.5, 1], ['e-gridlock2', 'event', 'R6-R7', 0.6, 1], ['e-gridlock3', 'event', 'E2-NE', 0.4, 1],
].map(([id, kind, road, at, side]) => {
  const e = World.edgeOf(road), p = World.at(e, at * e.len, side * (e.half + e.verge - 3.4), {}), ref = kind === 'garage' ? null : id.slice(2);
  const of = kind === 'circuit' ? CIRCUITS.find(c => c.id === ref) : EVENTS.find(c => c.id === ref);
  return { id, kind, ref, x: p.x, z: p.z, y: World.ground(p.x, p.z), yaw: Math.atan2(p.tx * side, p.tz * side), name: of ? of.name : 'Garage' };
});
// Nothing breakable stands in a marker's bay.
World.props.splice(0, World.props.length, ...World.props.filter(p => !World.spots.some(s => Math.hypot(s.x - p.x, s.z - p.z) < 8)));

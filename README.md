# Hard Shoulder

An original arcade racer for the browser about speed and wrecking rivals, set in the invented seaside city of Port Averil.
Plain HTML, CSS and JavaScript with Three.js (r159, MIT licence, in `vendor/`). No build step, nothing loaded from the network.
Cars, city, sound and music are all made in code: there are no outside assets.

## Play
**Online: https://igor-hoc-cruz.github.io/hard-shoulder/** (a computer with a keyboard or a controller; sound on).

On your own PC: double-click `Play Hard Shoulder.bat`. Or serve the folder and open it, for example `python -m http.server 5742 --bind 127.0.0.1` here, then http://127.0.0.1:5742/.

| | Keyboard | Controller |
|---|---|---|
| Accelerate, brake / reverse | W, S or arrows | RT, LT |
| Steer | A, D or arrows | left stick |
| Surge (burns nerve) | E or Shift | A |
| Slide | Space, or dab the brake while turning | X or B |
| Look back, reset, pause | C, R, P or Escape | Y, Back, Start |

**Nerve** fills when you take risks: driving the wrong way, shaving past traffic, sliding, flying, shunting. **Surge** burns it.
**Scrap** a rival (make them crash) to fill the bar and lengthen it; get wrecked and you lose a piece. Burn a full bar in one go
while taking risks and some of it comes back: that is a **Rekindle**. While you tumble you can still steer the wreck into somebody.

**The city** has two districts, Port Averil and Ravelin, joined by a bridge and a hill pass. Races and garages are markers at the kerb: stop at one
and accept (Enter, or A). Free driving has 36 speed cameras to smash, 10 signboards to jump through and 14 barricades that open shortcuts.

- **Circuits**: 11 closed loops through the streets, ten racers, 3 to 5 laps. Nobody gets help from the game: rivals drive the same cars by the same rules.
- **Timed events**: **Beelines** (races to landmarks by any road), **Scrap Tally** (wrecks against the clock) and **Gridlock** (pile-up at one junction).
- **Rivals**: five named racers. Beat one often enough and their car goes on sale.
- **Money and points**: finishing pays by place. In races, scrapping a rival earns a little money and points, and being scrapped costs a little, below zero if need be. Abandon a race and its earnings go too.
  In debt you can still race, but not buy. Points open the harder circuits.
- **Garage**: 11 cars, six upgrades with three stages each, and paint, finish, livery, rims, wings, body kits, bonnets and tinted windows.
- **Replays**: your own wrecks and scraps are kept as clips. Watch the last one from the pause menu, and save up to six.

## Where things are
| File | What it does |
|---|---|
| `js/data.js` | every tuning number: cars, traffic, rivals, scoring, events. Start here to change the game |
| `js/map.js` | the city as data: junctions, streets, ramps, landmarks |
| `js/world.js` | bakes the map into heights, walls and a road graph |
| `js/physics.js` | driving model and tumbling wrecks, 120 steps a second |
| `js/traffic.js`, `js/rivals.js`, `js/pilot.js` | ordinary cars, rival drivers, the autopilot |
| `js/rules.js`, `js/sim.js` | who is wrecked and who gets credit, nerve, respawns, events, laps; the order of one step |
| `js/career.js` | money, points, owned cars, upgrades, looks, the rival ladder, and reading old saves safely |
| `js/replay.js` | records the last eight seconds, keeps clips and plays them back |
| `js/view.js`, `js/fx.js`, `js/city.js`, `js/carmodels.js` | camera and picture, effects, scenery, cars and damage |
| `js/audio.js`, `js/hud.js`, `js/main.js` | sound and music, interface, input and loop |

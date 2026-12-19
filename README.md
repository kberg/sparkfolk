# Sparkfolk

**[Play it](https://kberg.github.io/sparkfolk/)**

A planet population simulator that runs in the browser. Small creatures live on a
procedurally generated, Mars-like world shown as a rotating 3D globe. They forage
for food, fish and ore, haul it home to their settlements, raise young, build housing,
and send settlers off (sometimes by boat) to found new settlements when home gets
crowded or hungry.

## Running it

It's plain HTML, CSS and JavaScript modules with no build step and no dependencies.
Browsers won't load JS modules from `file://`, so serve the folder:

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

To put it on GitHub Pages, push the repo and turn on Pages for the branch's root
folder in the repo settings.

## Playing

- **Drag** to roll the planet in any direction, straight over the poles too;
  **scroll / pinch** to zoom. Auto-rotate spins it, and the slider beside it sets
  how fast. **Reset view** sets north back up.
- **Tools** (keys 1–4):
  - 🔍 **Inspect**: click a settlement, a creature, or a patch of land to see what's there.
  - 👣 **Tribe**: drop a new tribe of six onto dry land. You name it first (a name is suggested).
  - 🌱 **Bloom**: make an area fertile.
  - ☄️ **Meteor**: wipes out what it hits (roads too), leaves a crater, and seeds the ground
    with ore. Settlements within 20 tiles are shaken: their people lose up to 40 morale.
- **Space** pauses. Speeds run from 1× (a year takes about 4 minutes) to 100×
  (about 2½ seconds a year).
- The right panel keeps the stats and graphs in view: population, stores, births and
  deaths, jobs, and a log of events.
- **Saving**: the game autosaves in the browser (localStorage) every 10 seconds and
  resumes on reload. **💾 Save** downloads a `.zip` holding the game as one `.json` file, and **📂 Load**
  opens one (older `.sparkfolk` saves still load).
  A save holds the seed plus everything that has changed since, so the planet is
  rebuilt from its seed and the game picks up exactly where it was: same people,
  stores and roads. (What happens next can differ a little from an unsaved run,
  since routes home are recalculated fresh on load.)
- The **Settlements** list shows every settlement, biggest first, under a count of
  cities, towns, villages and camps. Click one to fly to it.
- The **seed** shows in the top bar: the same seed always makes the same planet.
- **New planet…** asks first: name the planet, pick a seed (🎲 rolls either one),
  and confirm, since it replaces the current planet. The name shows in the top bar
  and is kept in saves.

### Sliders

**Creatures**: birth rate, hunger, lifespan, walking speed, carry capacity,
forage range, wanderlust (how readily they migrate), trade (how often caravans go
out), and road building.

**Planet**: resource regrowth, season strength, climate harshness, sea level (raising it floods
coastal settlements), resource abundance (applies to the next new planet), and wilds
danger (the daily risk away from roads).

## How the simulation works

- **World**: elevation, craters, polar ice, fertility and minerals all come from
  seeded 3D noise sampled on a sphere. The simulation runs on a 256×128 tile grid,
  and the globe is drawn from a 1024×512 surface texture.
- **Resources**: food grows in patches on fertile lowland and plains, best near water.
  Ore sits in highlands and mountains. Fish live in shallow coastal water: creatures
  catch them from the shore, quickly, and fish breed back about 4× faster than food
  regrows. But a fish is worth only a little over half a unit of food and spoils faster, so
  fishing mostly helps settlements on the coast. Food and ore regrow over time, food
  faster, and food follows the seasons, which are opposite in the two hemispheres.
- **Climate**: from 40° latitude toward the poles it gets cold, and within 22° of
  the equator it gets hot. Both slow walking and work. Cold also makes creatures
  hungrier and slows food regrowth, but stored food keeps longer. Heat spoils stored
  food faster and dries the land, so less food grows. The Climate harshness slider
  scales all of it, and 0 turns it off.
- **People**: every creature has a name and a birthplace ("Mata of Kawen"), an age
  (120 days to a year), lifetime counts of food, fish and ore gathered, loads hauled
  and distance walked, and a short life story (born, migrated, founded a settlement,
  lost a home, died). Click one to inspect it, or follow it around the globe.
  Turning 10 (rare unless Lifespan is raised) gets a party: fireworks over the
  settlement, and everyone in town or close by stops to play.
  People get better at the jobs they practise: a year of gathering, fishing, mining or
  road clearing makes them good at it (1.25× faster, carrying more), three years quite
  good (1.5×). Trading counts only the days spent bartering, so its bar is lower: 6
  days (about two trips) to be good, 18 to be quite good. The person page lists their skills.
- **Morale** (0–100) rises when a creature is well fed and while it plays, and wears
  down with work and hunger. Creatures resting at home choose between play and work,
  and the lower their morale, the likelier they play. Playing shows as a little spark
  on the globe. Below 40 a creature sulks for up to 10 days, skipping some meals (never
  when it's really hungry), and can't sulk again until its morale is back above 45.
- **Creatures** follow a small state machine: rest at home → search (cheapest-first
  search within their forage range) → walk → harvest → haul home → deliver. They eat
  from what they carry or from the settlement's store, and die of hunger, old age,
  or getting lost in the wilds.
- **Roads** belong to nobody. Each settlement remembers where its loads come from, and
  when it has food to spare it plans a road to a busy field, mine or fishing shore at
  least 4 tiles out (farther and busier spots win). The route reuses roads already
  there, and people clear it a tile at a time, about 15 days each, from home outward.
  Camps and villages work on one road at a time, towns and cities two. Walking on a
  road is 2.4× plains speed whatever the terrain (open ground is slow going), and
  searches count a road step as half a step, so routes bend toward roads and roads
  stretch how far people forage. Away from roads and home there's a 0.05% daily chance
  of being lost in the wilds (the Wilds danger slider scales it). Unused roads fade over
  about four years, meteors blast them away, and **🧹 Remove all roads** wipes them all.
- **Settlement shapes** show their size: a tent for a camp (under 10), a house for a
  village (10+), a hexagon for a town (30+) and a castle for a city (70+).
- **Settlements** store food (which slowly spoils) and ore. Ore builds housing, which
  caps population. Well-fed settlements with free housing have young.
- **Migration**: crowding, hunger, scarce resources or sheer size build up pressure.
  A settlement then picks a promising site at least 10 tiles from any other and sends
  a group of settlers. A settlement with spare ore can build boats to reach other
  continents. The group shares one boat: they gather at the shore and sail together
  (after 40 days it leaves without stragglers, who turn back).
- **Trade caravans**: about every 10 days a settlement with food to spare (more than
  8 a head) looks for a hungry neighbour (under 2 a head) within about 60 steps on
  land. It sends 2–3 idle workers carrying double loads of food or fish (drawn with a
  pack on their backs). They hand it over, bring back ore the neighbour can spare,
  and walk home. Each delivery cheers both towns and builds **ties** between them,
  which make later caravans between the pair likelier, so trade routes form. Roads
  make trips shorter, so towns linked by road trade more.
- Each settlement keeps a distance map over the land it can reach (roads count as
  shorter), so walking home is just "go downhill" on that map. The maps are refreshed
  a few at a time as roads change.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `css/style.css` | Page layout and styling |
| `js/main.js` | UI wiring, sliders, input, main loop |
| `js/globe.js` | Rotating globe renderer (canvas 2D, per-pixel lookup tables) |
| `js/sim.js` | The simulation (no DOM code; also runs under Node) |
| `js/world.js` | Planet generation and surface coloring |
| `js/noise.js`, `js/rng.js` | Seeded 3D value noise and random numbers |
| `js/zip.js` | Writes and reads the `.zip` save files |

You can run the simulation headless under Node:

```js
import { generateWorld } from './js/world.js';
import { Simulation, DEFAULT_PARAMS } from './js/sim.js';
const params = { ...DEFAULT_PARAMS };
const sim = new Simulation(generateWorld(42, { seaLevel: params.seaLevel }), params, 42);
sim.seedInitial(3);
for (let i = 0; i < 4800; i++) sim.step(); // ~10 years
console.log(sim.creatures.length, 'creatures');
```

## Future ideas

- **Family trees**: parents and children on the person page, names passed down,
  family stories.
- **Disasters and a chronicle**: droughts, plagues or harsh winters that sweep a
  region, and a chronicle that records each era.
- **Rivalries**: crowded neighbours competing over the same fields, maybe even
  skirmishing.

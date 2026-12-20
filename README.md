<p align="center"><img src="public/logo.svg" width="96" alt="Ignite3D logo"></p>

<h1 align="center">Ignite3D</h1>
<p align="center"><b>Fast browser CAD for goBILDA FTC robots.</b> 100% frontend — no account, no server.<br>
<a href="https://ignite3d-6944b.web.app/">Open the app →</a><br><br>
<i>Made by Spark Servos</i></p>

---

## New in v2.4.2

- Live Test: a printed intake bar that pivots on a shaft and lies flat against the channel its shaft turns in now
  swings freely (it was held still as if glued to the channel). Two side bars on one pivot line tied by a cross
  shaft swing together as one piece.

## New in v2.4.1

- The **goBILDA battery mount** now carries goBILDA's own model of the 12V 3000mAh NiMH nested battery
  (3100-0012-0020) instead of a plain box: the scalloped nested-cell pack in black wrap, white label with the yellow
  goBILDA band, its strap, and the red / black lead with the inline fuse holder and yellow XT30.
- REV hubs (and the battery) show their colors again in browsers that had kept an older copy of the model.

## New in v2.4

- **Limelight 3A** smart camera (Electronics), from Limelight's official STEP: black housing, white logo, dark lens;
  its 6 M4 tapped holes (8 mm grid) and 4 #10 thru holes snap to goBILDA parts. 72.11 × 48.11 × 16.80 mm, 0.20 lb.
- **Limelight view in Live Test**: a window showing what the camera sees from its lens, with its real field of view
  (H 54.5° × V 42°, 640×480, from docs.limelightvision.io), an outline of that view on the field, and a color pipeline
  (POLLEN yellow, red or blue NECTAR) run on its own pixels — target boxes, crosshair and tx / ty / ta like Limelight OS.
- REV Control Hub and Expansion Hub in their real colors: black housing, white JST ports, yellow XT30s, orange label
  panels under the port rows, and the striped lid (Control Hub orange + white, Expansion Hub grey + white).

## New in v2.3

- **goBILDA StarterBot (mecanum)** example: goBILDA's 2026-27 FTC StarterBot built on mecanum wheels, laid out from
  goBILDA's assembly guide — 15-hole rails with miter-gear drive to hub-shafts (back motors standing, front motors inside
  the rails), the 16-roller bumper bar, the 7-Gecko intake on a 50.9:1 motor (100T -> 20T), and a servo-spun 72 mm Gecko
  funnel wheel at each front corner. Load it from Help, the empty-robot panel, Tools search or the Assemblies library;
  Live Test drives it as a mecanum robot (through its miter gears) and runs the intake and both funnel servos.
- The battery mount's weight and price now include the battery drawn in it.

## New in v2.2.1

- Bent plates draw as one clean sheet: collision highlights used the flat sheet (a second, offset layer that changed with
  the view angle), the sheet's far face could show through, and Live Test drew it flat.
- A zip tie can't pull a plate through other parts any more: the sheet rests on whatever is in its way and bends over it.
- The screwed end of a plate stays exactly on its screws when a tie bends it (it could slide 0.5 mm onto them).
- Zip ties are about 6× faster (no more second-long freezes), and bent plates are lighter to draw, check and solve.

## New in v2.2

- **Polyurethane plates** (toolbar **Plate**, Shift+P, or the top of the parts list): draw a sheet of any shape in a side
  sketch window — rectangles, circles, slots and polygons, added together or cut out, with exact typed sizes and
  Onshape-style driving dimensions (pick two shapes or the origin, type the distance). The hole pattern is punched
  automatically: the goBILDA pattern (14 mm bores on 24 mm + 4×M4 around each, as on U-channel) or M4 only on an 8 mm
  grid. Pick 1/16″–1/4″ and how **bendy** it is (≈40A … 75D). The sheet really bends: it is solved as a thin plate
  (stretch-free, bending stiffness E t³/12(1−ν²)), **lies flat wherever a solid part is screwed on**, and is pulled by
  zip ties as far as a tie can pull (a stiff sheet leaves the tie taut, the Inspector says how far short). Parts snap to
  holes on the curved sheet tangent to it, and the sheet flattens under them; Smart Fasten, Robot Check (on the bent
  shape), Live Test and STL / GLB / STEP export (the sheet as fitted) all use the bent plate.
- **Ziptie tool** (Z): click any two holes (any kind) — the first part is pulled to the second. A loose part moves (tie
  a channel in two places and it sits slanted between them), a part held by one screw swings about it, a part screwed
  down in two places doesn't move (a zip tie is never stronger than screws — it pulls the other part instead, or runs
  taut), a plate bends, and the move stops where parts would touch. Ties ride along with copies, show in the BOM and
  hold parts together in Live Test.
- **Offline version control for cloud files**: edits made with no internet — even across reloads — are kept on this
  computer and merged with teammates' changes part by part when you're back online (against the version both started
  from); when you both changed the same part yours is kept and theirs is saved. **Version history** (Cloud files,
  Settings or the tools search) keeps automatic and named versions; restore one (it syncs, Ctrl+Z undoes it) or open it
  as a new project.
- **Settings** has its own button (the GitHub parts repo has its own window now), an **Orange & blue** colour scheme
  and a graphics quality setting; the 3D view only redraws when something changes and lowers its resolution by itself
  when frames get slow.

## New in v2.0

- **Assembly library** (top of the parts list, or the tools search): ready-made goBILDA mechanisms that drop onto holes
  like a single part — the four example drivetrains (mecanum, tank, X-drive, tank treads), an intake wheel (72 mm Gecko),
  a flywheel shooter (60 mm steel flywheel on a 6000 RPM motor), a motor arm and the gear-driven turret with its motor.
  Each comes fully screwed together (Smart Fasten), grouped, with a see-through preview while you aim it; Live Test
  knows what each one is (intake, shooter, arm, turret).
- **Match practice** (Live Test → Game field → Start match, or Enter): 0:30 AUTO, 0:08 transition, 2:00 TELEOP with the
  BIOBUZZ manual's scoring (LEAVE 3, PARK 5, HIVE TIP 20, up CELL 2, owned FLOWER 2, bottom NECTAR 5, GARDEN 1), the human
  player bringing NECTAR in after each TIP and in the last minute, an optional defence robot that drives in between you
  and your HIVE, a match clock + live score over the field, a results table and your best score.
- **Autonomous builder** (Live Test → Autonomous): build a routine from blocks — drive / strafe / turn by an amount,
  drive to a point (click the field map), run a mechanism for a time, set the turret, wait — preview the path on the map,
  run it on the robot's real physics (closed loop on its pose, mecanum or tank), have it run in a match's AUTO period,
  and export it as a RoadRunner 1.0 OpMode (`.java`, also copied to the clipboard) to start the real code from.
- **Live multiplayer CAD** (cloud files): edits now merge part by part (two people can build at the same moment and both
  keep their changes), you can see who else has the file open (toolbar avatars, a name of your choice), their 3D cursors,
  and the parts they're holding — outlined in their colour and locked for everyone else until they let go.
  (Presence needs the `presence` rules in `firestore.rules` deployed; without them, edits still sync and merge.)

## Offline mode (v2.1)

Ignite3D installs as an app (PWA: Chrome / Edge → the install icon in the address bar, or **Offline mode → Install app**)
and works with no internet. **Offline mode** (tools search, or Settings) downloads, into the browser's storage the app
always reads first:
- **Part models** — all 1,185 goBILDA parts (≈215 MB) or only the parts in your robots (every saved project + what's on
  screen + all screws and nuts). Enough to build, fasten, run Robot Check and Live Test, export STL / GLB / BOM.
- **STEP export data** (optional) — none, only your robots' parts, or all (≈1.4 GB), for exact STEP export offline.
The app itself (≈6 MB) is kept by a service worker; a ⚡ Offline badge shows when there's no connection. Cloud files sync
again when you're back online.

## What it does

- **Hole-to-hole snapping on the goBILDA grid.** Every part's holes (8 mm grid, 14 mm bores, 16 mm square
  M4 patterns) are modelled as snap points. Hover a hole, click, done — parts land flush with their hole axes
  aligned, and the default orientation is the quarter-turn that presses the most hole faces together
  (never one that puts material inside material); faces already covered by another part are not offered. `R` rotates 90°,
  `Tab` mates with a different hole on the new part, `S` turns snapping off for free placement with a gizmo.
  Parts with up to 64 holes (brackets, custom printed parts) try every one of their holes against the hole you point at
  and open on the hole + turn that lines up the most holes on every nearby part (ties: the way the part was drawn);
  `Tab` then steps to the next best fit.
- **Smart Fasten.** `F` + click a hole in a joint, or `J` to fasten every aligned joint at once (up to 4
  well-spread screws per joint). Ignite3D walks the stack of plates on that hole axis, adds up the thickness,
  picks the right M4 SHCS length, puts the head on the outside and a nyloc nut on the far face — or threads it
  straight into tapped holes (motor faces, goBILDA hubs, standoffs, blocks) with no nut.
  Dropping a screw from the catalogue onto a hole does the same thing: the length is corrected to fit the
  joint, the head always lands on the exposed outer face (never inside a wall), and the locknut is added.
  A face pressed flat against another part (a motor standing on pattern spacers) gets no head or nut — that hole is
  left for the screws that go right through.
- **Shaft tool (`Y`):** click a shaft, then the parts that go on it (or select them first and click the shaft). They are
  pulled onto the shaft line and bound to it: move or turn the shaft and they follow; drag a bound part (or `[ ]`) and it
  only slides along the shaft, and that spot is saved (share links, cloud, autosave). The Inspector shows and edits the
  position; Live Test locks bound parts to their shaft. Tubing rollers are bound automatically.
- **Group editing without breaking groups:** select a group, Shift+click more parts or groups and press `Ctrl+G` to add
  them to that group, or merge groups (each one is kept inside the merged group and can be taken back out from the
  Groups list; Ungroup splits a merged group back into its groups). Alt+click one part of a group to take just it out.
- **Mate faces (`U`):** for custom parts at odd angles — click a face of the part to move, then the face it sits flat
  on (any angle); it lands flush, and R / Shift+R or the Inspector's "Turn … °" (any angle) spin it about that face.
- **Turret pose:** select a gear-driven turret — the Inspector turns everything on its turntable about the turret axis,
  or "Fit in 18″" finds the angle that gets the robot inside the starting cube. Robot size treats wheels / gears as
  discs (a wheel turned on its axle no longer counts as 12 mm bigger).
- **Tread tool (`Shift+N`):** click two compatible sprockets / pulleys and a tread runs round them — goBILDA 2400 Series
  tracks (48 / 112 mm Grid-Track and Badlands rubber track, 24 mm pitch, on the track sprockets) or HTD / GT2 timing
  belts on pulleys. Any configuration in line with the same pitch works, including flat (vertical-axle) runs like a
  conveyor. A tread on the floor is a drivetrain in Live Test (tank treads, skid steer); it is in the BOM by the pack.
- **All tools search (`/` or `Ctrl+K`):** the toolbar keeps the most used tools (and pins your own most used extras);
  every tool — 18″ cube, mirror, isolate (`I`), drop to floor, align, screenshot (PNG of the 3D view), the example
  drivetrains — is one search away, so nothing falls off a small laptop screen.
- **Move / turn by (relative):** the Inspector moves the selection by X / Y / Z mm and turns it by degrees about its
  centre (one part or many; "move back" / "turn back" undo just that step), as well as typing absolute positions.
- **Example drivetrains (goBILDA parts only, every screw placed by Smart Fasten):** mecanum (104 mm GripForce, 40A
  rollers), tank (96 mm Rhino), X-drive (omni wheels on corner channels turned 45° — the goBILDA hole pattern repeats every
  45° round a bore) and tank treads (12T track sprockets + 48 mm Badlands track). All fit 18″ and have no collisions.
- **Live Test drivetrains:** mecanum, tank, 6WD, tank treads, omni (H / +), X-drive and swerve (a motor / servo turning a
  module about a vertical axis with a drive wheel under it: each module points where its wheel must roll).
- **Turret motor role:** a turntable motor is "Turret" (auto for the goBILDA gear-driven turret, or pick it under Motor
  roles): a 360° dial turns it to any angle the short way round, keys nudge it, and on the game field auto-align drives it.
- **Colours:** REV hubs are black, GripForce Gecko wheels grey (15A) / black (30A), the goBILDA battery mount (1209-0001-0001) comes with
  its 12V NiMH battery in it, and any custom part can be given any colour with a drawing-app style picker (shade square, hue strip, hex / RGB /
  HSV, eyedropper, recent colours; every copy, saved with the part and its cloud copy).
- **Pattern (`P`):** repeat the selection N times a set distance apart along X / Y / Z, the mated hole axis, or the
  shaft the parts are on.
- **Move arrows + rotation rings** on the selection: drag a ring to turn the part about X / Y / Z, snapping
  in 45° steps (15° / 90° / free in the toolbar). `R` turns 90° about the mated hole axis.
- **1,180 real goBILDA parts** (plus the REV Control Hub and Expansion Hub) converted from goBILDA's own STEP files — everything in goBILDA's kits and bundles
  (FTC Starter Kit, Strafer, BeeLine, U-channel/goRAIL/beam bundles, motion starter packs…) plus popular series: U-channels (incl. the real slot / oval hole
  pattern), low-side & mini channels, goRAIL, beams, grid plates, quad blocks & mounts, clamping mounts, pillow
  blocks, Yellow Jacket motors (5202/5203/5204), servos & ServoBlocks, REX / D shafts, hubs, collars, bearings,
  gears, pulleys, sprockets, the gear-driven turret, Viper-Slide extrusions, odometry pods, control arms & discs, CV joints, hinges,
  ball links, tubes, threaded rods, mecanum (incl. GripForce Vector intake) / Gecko / Rhino / omni / Wasteland wheels, screws, nuts, washers, standoffs and
  spacers. Real names, per-piece prices and masses (goBILDA weights, or real volume × material density).
- **Snap points measured from the real geometry:** every M4 clearance hole, threaded hole, slot end (and every
  1 mm along true sliding slots), 14 mm bearing bore, REX / D bore and shaft end — verified part by part with
  renders and with OpenCascade fit checks (two real solids snapped together must not intersect).
- **Robot Check (`K`):**
  - **Collision detection** on the real goBILDA meshes, live while you build: parts that pass through each
    other turn red, with a marker at the overlap, a toolbar badge and a toast. Flush faces, screws in their
    holes and shafts in their bores are expected and ignored. The test is surface samples sitting more than
    0.4 mm inside another part's material, with shared hole axes excluded.
  - **Structure:** every bolted joint is rated by its screws (none = loose, one = pivots, two or more =
    fastened). It also flags screws with no nut and no threaded hole, shafts with no bearing (or only one
    bearing while carrying a wheel or gear), parts not attached to the robot, and long cantilevers.
  - **Stability:** support polygon from the real ground contacts and the centre-of-gravity height give the
    tip-over angle and the braking/turning acceleration (in g) that would tip the robot.
  - Collision detection and the stability check each have an on/off switch in the panel (remembered per browser).
  - Click any finding to select the parts and fly the camera to it. This is a rule-based check, not a stress
    simulation.
- **FTC overlays:** 18″ sizing cube (turns red when you are too big), live weight in g/lb, center of gravity.
- **Request a part / send feedback:** links in the toolbar, the parts list and Help open the team's Google Forms.
- **Onshape-ready export:** STEP AP214 assembly — one instance per part, exact placement, millimetres, Z-up —
  containing **goBILDA's exact B-rep geometry** for each part (fetched on demand from the
  [ignite3d-cad](https://github.com/fanaustinca/ignite3d-cad) data site), so Onshape gets the real parts. Also STL, GLB
  and a JSON manifest with every occurrence's `/occurrencetransforms` matrix.
- **Parts library** grouped by category → series sub-sections (open/close, remembered), short names that only
  show what differs ("19.2:1 · 312 RPM", "5 Hole · 144 mm"), and a hover card with a rendered thumbnail, SKU,
  price and weight. Yellow Jacket motors are coloured from their real sub-parts (yellow sleeve, black encoder
  cap, dark gearbox, steel shaft).
- **Projects:** keep several robots in one browser (Projects button, top left): new / open / rename / duplicate /
  delete. Each project autosaves; a project linked to a cloud code also saves online.
- **REV Control Hub & Expansion Hub** (Electronics) from REV's own STEP files. Their 4 M3 mounting holes (128 × 88 mm)
  snap onto the goBILDA 8 mm grid. Masses are estimates (REV does not publish them).
- **Cloud files (Firebase):** the cloud button saves the build online under a **6-digit access code**. Anyone with
  the code (or the `?cad=123456` link) can open and edit it. Every change auto-saves to Firestore and streams live to
  everyone who has the file open; the last write wins. Codes are remembered in localStorage, so each one is typed once,
  and the last open file reopens on load. Custom parts a robot uses are uploaded with it (content-addressed, up to
  6 MB each), so teammates who open the code get them too. See [Cloud setup](#cloud-setup-firebase).
- **Autosave** to IndexedDB + localStorage on every change and on reload/close, with a "Saved" indicator; if a
  big build is cleared, the empty scene offers to restore it.
- **BOM** with CSV download, **share links** (`#build=…`, compressed in the URL), undo/redo, grouping,
  mirroring (mecanum L↔R swap), hide / x-ray (clicks go through X-rayed parts to what's behind), autosave, light & dark themes.
- **Kit picker:** choose a goBILDA kit under the search box to see exactly its parts with quantities (from the kit's
  bill of materials); electronics, wiring, belts and chain are listed as non-CAD items.
- **Live Test game field:** Practice (empty 8 × 8 ft) or the full 12 × 12 ft BIOBUZZ field — HIVE frame with both tipping
  HIVES (7 POLLEN at rest in the up CELL hold, the 8th tips it), four FLOWERS, POLLEN and NECTAR, live ball counts and
  tips. Turrets get Turret aim: pick the turret's front, choose a HIVE or the nearest FLOWER, and Auto-align (`V`) keeps it
  pointed there while you drive.
- **Live Test collisions:** printed parts are split into their closed convex blocks, each a solid collider (a squeezed
  ball can't slip through a thin printed plate); the gear-driven turret's turntable and base are
  solid rings round the open 105 mm bore. No shadows (they cost about half the frame rate).
- **Printed parts that just sit on something** (a turret top on the turntable, a turret base on a block) ride with it
  in Live Test even when their holes don't line up with its holes — they no longer hang off the one shaft through them.
- **Custom parts:** upload `.glb`/`.stl`, click to tag holes (auto-centres on round holes, detects
  through-thickness, one-click 16 mm 4-hole stamp), save to your browser, export a `{sku}.glb + {sku}.json`
  bundle or open a pre-filled GitHub issue to add it to the catalog.

## Cloud setup (Firebase)

1. In the [Firebase console](https://console.firebase.google.com), create a project (Analytics is not needed).
2. **Build → Firestore Database → Create database** (production mode, any region).
3. **Firestore → Rules:** paste [`firestore.rules`](firestore.rules) and publish. Anyone can read or write a file
   whose code they know. Listing the collection is denied, so codes can't be enumerated, and nothing can be deleted.
4. **Project settings → Your apps → Web (`</>`):** register an app and copy the `firebaseConfig`
   values into `PASTE_HERE` in [`src/config/firebase.ts`](src/config/firebase.ts). These are public identifiers, so
   committing them is fine. Alternatively, set `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`,
   `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID` and
   `VITE_FIREBASE_APP_ID` at build time.
5. **Firebase Hosting:** [`firebase.json`](firebase.json) and [`.firebaserc`](.firebaserc) target the `ignite3d-6944b`
   project (`dist/`). Deploy manually with `npm run deploy` (after `npx -y firebase-tools@latest login`), or push to
   `main` to deploy via [`.github/workflows/firebase-hosting.yml`](.github/workflows/firebase-hosting.yml) (requires the
   `FIREBASE_SERVICE_ACCOUNT_IGNITE3D` GitHub Actions secret).

Each file is one document `cad/{code}` holding the lz-string-compressed build (under 1 MB, which is about 10,000
parts). Custom parts used by a file live in `customParts/{sha256}` with the mesh split into base64 chunk documents
(`customParts/{id}/chunks/{n}`), written once in a single batch. For local testing without Firebase, add `?cloudmock` to the URL: it uses
a localStorage backend that syncs between tabs.

## Parts pipeline (GitHub + jsDelivr, zero backend)

```
public/catalog.json        part metadata + snap points (generated by `npm run catalog`)
public/parts/{sku}.glb     optional real meshes, Draco ok, MILLIMETRES, same origin as the procedural model
public/parts/index.json    list of SKUs that have a .glb (generated) — the app never probes for missing files
public/thumbnails/{sku}.png  optional
```

At boot the app only fetches `catalog.json`. A part's `.glb` is fetched the first time you hover or use it,
from `https://cdn.jsdelivr.net/gh/{owner}/{repo}@{branch}/public/parts/{sku}.glb` (falling back to this site's
own `./parts/`), then cached in IndexedDB. Parts without a mesh render instantly from an accurate procedural
model — the same model whose holes define the snap points and the STEP export.

Teams can add their own repo (Settings → Team repos) to load custom printed parts from it.

To contribute a mesh: drop `{sku}.glb` in `public/parts/`, run `npm run catalog`, open a PR.

## Develop

```bash
npm install
npm run dev          # http://localhost:5173
npm test             # typecheck + unit tests + build + headless browser e2e
```

The e2e suite drives the real app with a mouse and keyboard (snapping, fastening, exports, share links,
custom upload, CDN mesh upgrade). If an OpenCascade Python (`pythonocc-core`) is available
(`OCCT_PYTHON=/path/to/python`), the exported STEP is also validated with OpenCascade.

## Known limitations

- 4 very large assemblies (the 104 mm and 140 mm mecanum wheels and two Viper-Slide kits) have no exact STEP
  fragment (> 15 MB compressed) and export as bounding-box placeholders; they still render and snap with the real mesh.
- Left/right part pairs (mecanum, Vector intake wheels) swap to their partner on Mirror; parts goBILDA ships in only one
  handedness get a mirrored *placement*, not chiral geometry.
- Excluded (not single parts in goBILDA's STEP): bundles, the 1523 standoff assembly, the 2:1 bevel gear sets, roller packs.
- Some joints still show small overlaps in fit checks (REX-in-REX zero-clearance fits, Gecko-on-hub, Viper-Slide
  hardware below its mounting plane) — see `tools/gobilda/review/`.

The conversion pipeline lives in `tools/gobilda/`.

Unofficial community tool. Part geometry comes from the STEP files goBILDA publishes on gobilda.com;
goBILDA® and REX® are trademarks of their owner.

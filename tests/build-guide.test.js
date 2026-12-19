import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import { hardwareList, joinParts, sameDesign } from '../docs/app/src/joints.js';
import { parseProject, serialize } from '../docs/app/src/project.js';
import { setUnits } from '../docs/app/src/format.js';
import { buildSteps } from '../docs/app/src/build.js';

const HEIGHT = 1000;
const WIDTH = 400;
const DEPTH = 244;
const SHEET = 18;

const side = (name, x) => makePart({ name, length: HEIGHT, width: DEPTH, thickness: SHEET, pose: legacyPose('yzx'), x });
const across = (name, y, fields = {}) => makePart({ name, length: WIDTH - 2 * SHEET, width: DEPTH, thickness: SHEET, pose: legacyPose('xzy'), x: SHEET, y, ...fields });
const back = () => makePart({ name: 'Back', length: HEIGHT, width: WIDTH, thickness: 6, pose: legacyPose('yxz'), z: -6 });

function join(project, kind, a, b) {
  const result = joinParts(project, kind, a.id, b.id);
  assert.equal(result.error, undefined, `${kind} ${a.name} to ${b.name}`);
  return result.project;
}

function carcass({ extra = [], shelves = 0, withBack = true } = {}) {
  const left = side('Side left', 0);
  const right = side('Side right', WIDTH - SHEET);
  const bottom = across('Bottom', 0);
  const top = across('Top', HEIGHT - SHEET);
  const panel = back();
  const loose = Array.from({ length: shelves }, (_, i) => across(`Shelf ${i + 1}`, 250 * (i + 1), {}));
  let project = { name: 'Cabinet', parts: [top, panel, right, bottom, left, ...loose, ...extra].filter((part) => withBack || part !== panel), joints: [] };
  for (const piece of [bottom, top]) {
    project = join(project, 'screws', left, piece);
    project = join(project, 'screws', right, piece);
  }
  for (const board of loose) {
    project = join(project, 'shelfPins', board, left);
    project = join(project, 'shelfPins', board, right);
  }
  if (withBack) for (const piece of [left, right, bottom, top]) project = join(project, 'nails', panel, piece);
  return { project, left, right, bottom, top, panel, loose };
}

const named = (project, ids) => ids.map((id) => project.parts.find((part) => part.id === id).name);
const order = (project) => buildSteps(project).map((step) => named(project, step.adds));

test('an empty project has no steps, and a lone piece is one step that lays it down', () => {
  assert.deepEqual(buildSteps({ name: 'Empty', parts: [], joints: [] }), []);
  const lone = makePart({ name: 'Board' });
  const steps = buildSteps({ name: 'One', parts: [lone], joints: [] });
  assert.equal(steps.length, 1);
  assert.deepEqual(steps[0].lines, ['Place Board. It is not joined to anything yet: join it to the pieces it touches in the edit panel, and this step says how.']);
  assert.deepEqual(steps[0].tools, []);
  assert.deepEqual(steps[0].hardware, []);
});

test('a cabinet starts from a side, adds top and bottom together, closes with the other side and nails the back on last', () => {
  const { project } = carcass();
  assert.deepEqual(order(project), [['Side left'], ['Bottom', 'Top'], ['Side right'], ['Back']]);
  const steps = buildSteps(project);
  assert.equal(steps[1].lines.length, 1);
  assert.match(steps[1].lines[0], /^Screw Side left to Bottom and Top with \d+ screws [\d.]+ × \d+ each\.$/);
  assert.match(steps[3].lines.join(' '), /^Nail Back to /);
  assert.deepEqual(steps[3].tools, ['Hammer']);
  assert.ok(steps[1].tools.includes('Drill/driver'));
});

test('every joint is used in exactly one step, and the steps’ hardware adds up to the whole hardware list', () => {
  const { project } = carcass({ shelves: 2 });
  const steps = buildSteps(project);
  const used = steps.flatMap((step) => step.joints);
  assert.deepEqual([...used].sort(), project.joints.map((joint) => joint.id).sort());
  const total = (rows) => rows.filter((row) => row.count !== null).reduce((sum, row) => sum + row.count, 0);
  assert.equal(steps.reduce((sum, step) => sum + total(step.hardware), 0), total(hardwareList(project)));
  const pieces = steps.flatMap((step) => step.pieces.map((piece) => piece.id));
  assert.deepEqual([...pieces].sort(), project.parts.map((part) => part.id).sort());
});

test('shelves on pins wait until both sides stand, then go in together in one step', () => {
  const { project } = carcass({ shelves: 3, withBack: false });
  const steps = buildSteps(project);
  assert.deepEqual(order(project), [['Side left'], ['Bottom', 'Top'], ['Side right'], ['Shelf 1', 'Shelf 2', 'Shelf 3']]);
  assert.deepEqual(steps[3].lines, [
    'Push 2 shelf pins ⌀5 mm into Side left under each of Shelf 1, Shelf 2 and Shelf 3, then set them on the pins.',
    'Push 2 shelf pins ⌀5 mm into Side right under each of Shelf 1, Shelf 2 and Shelf 3, then set them on the pins.',
  ]);
  assert.ok(steps[3].tools.includes('Drill bit ⌀5 mm with a depth stop at 8 mm'));
  assert.deepEqual(steps[3].hardware.map((row) => [row.item, row.count]), [['Shelf pin', 12]]);
});

test('the gap at a shelf’s pins changes its cut size but not the steps', () => {
  const batten = (name, y) => makePart({ name, length: DEPTH, width: 30, thickness: 20, pose: legacyPose('zyx'), x: SHEET, y: y + SHEET });
  const battens = [batten('Batten 1', 0), batten('Batten 2', 250), batten('Batten 3', 500)];
  const built = carcass({ shelves: 2, withBack: false, extra: battens });
  let project = built.project;
  [built.bottom, ...built.loose].forEach((under, index) => {
    project = join(project, 'screws', battens[index], under);
  });
  const gapped = (gap) => ({ ...project, joints: project.joints.map((joint) => (joint.kind === 'shelfPins' ? { ...joint, gap } : joint)) });
  assert.deepEqual(order(gapped(1)), order(gapped(0)));
  assert.deepEqual(order(gapped(1)).at(-1), ['Batten 1', 'Batten 2', 'Batten 3']);
  const [, upper] = project.joints.filter((joint) => joint.kind === 'shelfPins' && joint.part === idOf(project, 'Shelf 2'));
  const one = { ...project, joints: project.joints.map((joint) => (joint === upper ? { ...joint, gap: 2 } : joint)) };
  assert.deepEqual(order(one), order(project));
  for (const moves of [{ 'Shelf 2': -1 }, { 'Batten 3': -1 }, { 'Shelf 1': 1 }]) assert.deepEqual(order(moved(one, moves)), order(moved(project, moves)));
  const shelves = buildSteps(one).find((step) => step.names.includes('Shelf 1')).pieces;
  assert.deepEqual(shelves.map((piece) => [piece.name, piece.cut.length]), [['Shelf 1', WIDTH - 2 * SHEET - 2], ['Shelf 2', WIDTH - 2 * SHEET - 3]]);
  const cut = (gap) => buildSteps(gapped(gap)).flatMap((step) => step.pieces).find((piece) => piece.name === 'Shelf 1').cut.length;
  assert.deepEqual([cut(0), cut(1)], [WIDTH - 2 * SHEET, WIDTH - 2 * SHEET - 2]);
});

test('pieces joined to nothing come last, identical ones together, and say they are not joined yet', () => {
  const { project } = carcass({ withBack: false });
  const spare = (name, x) => makePart({ name, length: 300, width: 200, thickness: 18, pose: legacyPose('xzy'), x, y: 2000 });
  const loose = { ...project, parts: [...project.parts, spare('Spare 1', 0), makePart({ name: 'Odd', x: 900 }), spare('Spare 2', 500)] };
  const steps = buildSteps(loose);
  assert.deepEqual(order(loose).slice(-2), [['Odd'], ['Spare 1', 'Spare 2']]);
  assert.deepEqual(steps.at(-1).lines, ['Place Spare 1 and Spare 2. They are not joined to anything yet: join them to the pieces they touch in the edit panel, and this step says how.']);
  assert.deepEqual(order(loose).slice(0, 3), [['Side left'], ['Bottom', 'Top'], ['Side right']]);
});

test('pieces with the same name are told apart by where they are', () => {
  const same = (project, start, name) => ({ ...project, parts: project.parts.map((part) => (part.name.startsWith(start) ? { ...part, name } : part)) });
  const twins = buildSteps(same(carcass().project, 'Side', 'Side'));
  assert.match(twins.at(-1).lines[0], /^Nail Back to Side \(left\) and Side \(right\) with \d+ nails/);
  assert.equal(twins.at(-1).lines.length, 2);
  assert.deepEqual(twins[0].names, ['Side (left)']);
  assert.deepEqual(twins[0].pieces.map((piece) => piece.name), ['Side (left)']);
  const shelved = (shelves) => buildSteps(same(carcass({ shelves, withBack: false }).project, 'Shelf', 'Shelf')).at(-1).names;
  assert.deepEqual(shelved(2), ['Shelf (lower)', 'Shelf (upper)']);
  assert.deepEqual(shelved(3), ['Shelf (1 of 3 from the bottom)', 'Shelf (2 of 3 from the bottom)', 'Shelf (3 of 3 from the bottom)']);
  const uneven = (...lengths) => buildSteps({ name: 'Uneven', parts: lengths.map((length, i) => makePart({ name: 'Shelf', length, width: 200, thickness: 18, pose: legacyPose('xzy'), y: 300 * (i + 1) })), joints: [] }).flatMap((step) => step.names).sort();
  assert.deepEqual(uneven(800, 790), ['Shelf (lower)', 'Shelf (upper)']);
  assert.deepEqual(uneven(800, 790, 780), ['Shelf (1 of 3 from the bottom)', 'Shelf (2 of 3 from the bottom)', 'Shelf (3 of 3 from the bottom)']);
  const leg = (x, z) => makePart({ name: 'Leg', length: 700, width: 40, thickness: 40, pose: legacyPose('yzx'), x, z });
  const legs = { name: 'Table', parts: [leg(0, 0), leg(500, 0), leg(0, 300), leg(500, 300)], joints: [] };
  assert.deepEqual(buildSteps(legs)[0].names, ['Leg (back left)', 'Leg (front left)', 'Leg (back right)', 'Leg (front right)']);
  const stacked = { ...legs, parts: [leg(0, 0), leg(0, 0)] };
  assert.deepEqual(buildSteps(stacked)[0].names, ['Leg (1 of 2)', 'Leg (2 of 2)']);
});

const looseSteps = (parts) => buildSteps({ name: 'Loose', parts, joints: [] });
const shelf = (fields) => makePart({ name: 'Shelf', length: 800, width: 200, thickness: 18, pose: legacyPose('xzy'), ...fields });

test('a small difference in where pieces sit does not change the words for their place', () => {
  const grid = [[0, 0, 800], [1000, 0, 790], [0, 600, 790], [1000, 600, 800]].map(([x, y, length]) => shelf({ x, y, length }));
  const names = looseSteps(grid).flatMap((step) => step.names);
  assert.deepEqual(names.sort(), ['Shelf (lower left)', 'Shelf (lower right)', 'Shelf (upper left)', 'Shelf (upper right)']);
  const row = Array.from({ length: 40 }, (_, i) => shelf({ length: 30, x: i * 50 }));
  const rowNames = looseSteps(row).flatMap((step) => step.names);
  assert.equal(new Set(rowNames).size, 40);
  assert.ok(rowNames.includes('Shelf (40 of 40 from the left)'));
  const close = looseSteps([shelf({ x: 0 }), shelf({ x: 0, y: 0, z: 2 }), shelf({ x: 1000 })]).flatMap((step) => step.names);
  assert.equal(new Set(close).size, 3);
});

test('the new pieces say a short place, and the step says once which way they are counted', () => {
  const said = (parts) => {
    const steps = looseSteps(parts);
    assert.equal(steps.length, 1);
    return [steps[0].pieces.map((piece) => piece.shortName), steps[0].countedFrom];
  };
  const stack = (count, fields = {}) => Array.from({ length: count }, (_, i) => shelf({ y: i * 300, ...fields }));
  assert.deepEqual(said(stack(3)), [['Shelf (1 of 3)', 'Shelf (2 of 3)', 'Shelf (3 of 3)'], 'Counted from the bottom']);
  assert.deepEqual(said(stack(2)), [['Shelf (lower)', 'Shelf (upper)'], '']);
  assert.deepEqual(said(stack(1)), [['Shelf'], '']);
  assert.deepEqual(said([shelf({}), shelf({})]), [['Shelf (1 of 2)', 'Shelf (2 of 2)'], '']);
  const grid = [0, 1, 2].flatMap((up) => [0, 1, 2].map((along) => shelf({ x: along * 1000, y: up * 300 })));
  const [short, counted] = said(grid);
  assert.ok(short.includes('Shelf (1 of 3, 3 of 3)'));
  assert.equal(counted, 'Counted from the bottom, then from the left');
  const row = Array.from({ length: 3 }, (_, i) => shelf({ name: 'Rail', x: i * 1000, z: 500 }));
  assert.equal(said([...stack(3), ...row])[1], 'Shelf counted from the bottom; Rail counted from the left');
});

test('an instruction for all of three or more pieces with one name says them once', () => {
  const slatted = (count, rename = () => 'Slat') => {
    const upright = side('Side', 0);
    const slats = Array.from({ length: count }, (_, i) => makePart({ name: rename(i), length: 300, width: 30, thickness: 12, pose: legacyPose('zyx'), x: SHEET, y: 10 + i * 40 }));
    return slats.reduce((project, slat) => join(project, 'screws', slat, upright), { name: 'Rack', parts: [upright, ...slats], joints: [] });
  };
  const last = (project) => buildSteps(project).at(-1);
  const twelve = last(slatted(12));
  assert.equal(twelve.lines.length, 1);
  assert.match(twelve.lines[0], /^Screw the 12 Slat pieces to Side with \d+ screws? .+ each\.$/);
  assert.equal(twelve.pieces[1].name, 'Slat (2 of 12 from the bottom)');
  assert.match(last(slatted(2)).lines[0], /^Screw Slat \(lower\) and Slat \(upper\) to Side with/);
  assert.match(last(slatted(4, (i) => (i < 3 ? 'Slat' : 'Rail'))).lines[0], /^Screw the 3 Slat pieces and Rail to Side with/);
  const oneElsewhere = slatted(4);
  oneElsewhere.parts.push(makePart({ name: 'Slat', length: 500, width: 30, thickness: 12, x: 2000 }));
  assert.match(buildSteps(oneElsewhere)[1].lines[0], /^Screw Slat \(.+\), Slat \(.+\), Slat \(.+\) and Slat \(.+\) to Side with/);

  const { project } = carcass({ shelves: 3, withBack: false });
  const shelved = { ...project, parts: project.parts.map((part) => (part.name.startsWith('Shelf') ? { ...part, name: 'Shelf' } : part)) };
  assert.match(last(shelved).lines[0], /^Push \d+ shelf pins .+ into Side left under each of the 3 Shelf pieces, then set them on the pins\.$/);

  const leg = (x, z) => makePart({ name: 'Leg', length: 700, width: 40, thickness: 40, pose: legacyPose('yzx'), x, z });
  const legs = { name: 'Table', parts: [leg(0, 0), leg(500, 0), leg(0, 300), leg(500, 300)], joints: [] };
  assert.match(buildSteps(legs)[0].lines[0], /^Place the 4 Leg pieces\. They are not joined/);
});

test('reference pieces are left out of every step', () => {
  const box = makePart({ name: 'Tool box', reference: true, weight: 5, length: 300, width: 200, thickness: 200, pose: legacyPose('xzy'), x: 30, y: SHEET });
  const { project } = carcass({ extra: [box], withBack: false });
  const withRest = join(project, 'rests', box, project.parts.find((part) => part.name === 'Bottom'));
  const steps = buildSteps(withRest);
  assert.ok(steps.every((step) => !step.adds.includes(box.id) && !step.shown.includes(box.id)));
  assert.ok(steps.every((step) => step.lines.every((line) => !line.includes('Tool box'))));
});

test('a door is hung after the cabinet, with its magnetic catch fitted in the same step', () => {
  const door = makePart({ name: 'Door', length: HEIGHT, width: WIDTH, thickness: SHEET, pose: legacyPose('yxz'), z: DEPTH });
  const built = carcass({ extra: [door], withBack: false });
  let project = join(built.project, 'hinge', door, built.left);
  project = join(project, 'magnet', door, built.right);
  const steps = buildSteps(project);
  const last = steps.at(-1);
  assert.deepEqual(named(project, last.adds), ['Door']);
  assert.equal(last.hang, true);
  assert.deepEqual(last.lines, ['Hang Door on Side left with 3 butt hinges.', 'Fit a magnetic catch to hold Door shut against Side right.']);
  assert.deepEqual(last.pieces.map((piece) => piece.name), ['Door']);
  assert.equal(last.shown.length, 5);
});

test('a drawer of several pieces is built on the bench first, then slid in as a whole', () => {
  const shelf = makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy') });
  const batten = (name, x) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18 });
  const tray = makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10 });
  const front = makePart({ name: 'Drawer front', length: 446, width: 100, thickness: 18, pose: legacyPose('xyz'), x: 31, y: 18, z: 340 });
  const left = batten('Batten left', 0);
  const right = batten('Batten right', 490);
  let project = { name: 'Slot', parts: [shelf, tray, front, left, right], joints: [] };
  project = join(project, 'screws', left, shelf);
  project = join(project, 'screws', right, shelf);
  project = join(project, 'glue', front, tray);
  project = join(project, 'runner', tray, shelf);
  const steps = buildSteps(project);
  assert.deepEqual(
    steps.map((step) => [named(project, step.adds), step.bench, step.hang]),
    [
      [['Shelf'], null, false],
      [['Batten left', 'Batten right'], null, false],
      [['Tray'], 'Tray', false],
      [['Drawer front'], 'Tray', false],
      [['Tray', 'Drawer front'], null, true],
    ],
  );
  assert.deepEqual(named(project, steps[3].shown), ['Tray', 'Drawer front']);
  assert.deepEqual(steps[3].lines, ['Glue Drawer front to Tray and clamp until the glue sets.']);
  assert.deepEqual(steps[3].tools, ['Clamps']);
  assert.deepEqual(steps[4].pieces, []);
  assert.match(steps[4].lines[0], /^Fit a pair of drawer runners 300 mm, rated \d+ kg, and slide Tray into Shelf\.$/);
});

test('each new piece carries its cut size, and instructions follow the units', () => {
  const { project } = carcass({ withBack: false });
  const steps = buildSteps(project);
  assert.deepEqual(steps[0].pieces.map((piece) => [piece.name, piece.cut.length, piece.cut.width, piece.cut.thickness]), [['Side left', HEIGHT, DEPTH, SHEET]]);
  setUnits('in16');
  try {
    assert.match(buildSteps(project)[1].lines[0], /^Screw Side left to Bottom and Top with \d+ screws #\d+ × \S+\s\S+ each\.$/);
  } finally {
    setUnits('mm');
  }
});

const idOf = (project, name) => project.parts.find((part) => part.name === name).id;
const moved = (project, moves) => ({ ...project, buildMoves: Object.fromEntries(Object.entries(moves).map(([name, by]) => [idOf(project, name), by])) });

test('a piece moved a step later joins the next step, and moved back it has its own step again', () => {
  const { project } = carcass();
  const later = moved(project, { Top: 1 });
  assert.deepEqual(order(later), [['Side left'], ['Bottom'], ['Side right', 'Top'], ['Back']]);
  const steps = buildSteps(later);
  assert.deepEqual(steps[1].pieces.map((piece) => [piece.name, piece.move]), [['Bottom', { by: 0, earlierBy: -1, laterBy: 1, earlier: true, later: true }]]);
  assert.deepEqual(steps[2].pieces.find((piece) => piece.name === 'Top').move, { by: 1, earlierBy: 0, laterBy: 2, earlier: true, later: true });
  assert.match(steps[2].lines.join(' '), /Screw Side left to Top/);
  assert.deepEqual(order(moved(project, { Top: 0 })), order(project));
});

test('a move past the first or last step stops there, and the ends say so', () => {
  const { project } = carcass();
  const first = moved(project, { Back: -10 });
  assert.deepEqual(order(first), [['Side left', 'Back'], ['Bottom', 'Top'], ['Side right']]);
  assert.deepEqual(buildSteps(first)[0].pieces.find((piece) => piece.name === 'Back').move, { by: -3, earlierBy: null, laterBy: -2, earlier: false, later: true });
  assert.deepEqual(buildSteps(project).at(-1).pieces[0].move, { by: 0, earlierBy: -1, laterBy: null, earlier: true, later: false });
  const used = buildSteps(first).flatMap((step) => step.joints);
  assert.deepEqual([...used].sort(), project.joints.map((joint) => joint.id).sort());
});

test('Earlier and Later step past a step a move emptied, and a piece moved back gets its own step again', () => {
  const { project } = carcass();
  const moveOf = (moves, name) => buildSteps(moved(project, moves)).flatMap((step) => step.pieces).find((piece) => piece.name === name).move;
  const sideLater = { 'Side right': 1 };
  assert.deepEqual(order(moved(project, sideLater)), [['Side left'], ['Bottom', 'Top'], ['Back', 'Side right']]);
  const back = moveOf(sideLater, 'Back');
  assert.equal(back.earlierBy, -2);
  assert.deepEqual(order(moved(project, { ...sideLater, Back: back.earlierBy })), [['Side left'], ['Bottom', 'Top', 'Back'], ['Side right']]);
  const leftLater = { 'Side left': 1 };
  assert.deepEqual(order(moved(project, leftLater)), [['Bottom', 'Top', 'Side left'], ['Side right'], ['Back']]);
  assert.equal(moveOf(leftLater, 'Bottom').earlier, false);
  const side = moveOf(sideLater, 'Side right');
  assert.equal(side.earlierBy, 0);
  assert.deepEqual(order(moved(project, { 'Side right': side.earlierBy })), order(project));
});

test('a piece built on its own moves only among the steps of its own assembly', () => {
  const shelf = makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy') });
  const batten = (name, x) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18 });
  const tray = makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10 });
  const front = makePart({ name: 'Drawer front', length: 446, width: 100, thickness: 18, pose: legacyPose('xyz'), x: 31, y: 18, z: 340 });
  const left = batten('Batten left', 0);
  const right = batten('Batten right', 490);
  let project = { name: 'Slot', parts: [shelf, tray, front, left, right], joints: [] };
  project = join(project, 'screws', left, shelf);
  project = join(project, 'screws', right, shelf);
  project = join(project, 'glue', front, tray);
  project = join(project, 'runner', tray, shelf);
  const steps = buildSteps(moved(project, { 'Drawer front': -5 }));
  assert.deepEqual(
    steps.map((step) => [named(project, step.adds), step.bench]),
    [
      [['Shelf'], null],
      [['Batten left', 'Batten right'], null],
      [['Tray', 'Drawer front'], 'Tray'],
      [['Tray', 'Drawer front'], null],
    ],
  );
  assert.deepEqual(steps[2].pieces.find((piece) => piece.name === 'Drawer front').move, { by: -1, earlierBy: null, laterBy: 0, earlier: false, later: true });
});

test('moves are saved with the project at the current format version, only for pieces that moved, and a bad move is refused', () => {
  const { project } = carcass();
  const later = moved(project, { Top: 1, Bottom: 0 });
  const text = serialize(later);
  const data = JSON.parse(text);
  assert.equal(data.version, 15);
  assert.deepEqual(data.buildMoves, [{ part: later.parts.findIndex((part) => part.name === 'Top'), by: 1 }]);
  assert.deepEqual(order(parseProject(text)), order(later));
  assert.equal('buildMoves' in JSON.parse(serialize(project)), false);
  assert.equal('buildMoves' in parseProject(serialize(project)), false);
  const gone = { ...later, parts: later.parts.filter((part) => part.name !== 'Top') };
  assert.equal('buildMoves' in JSON.parse(serialize(gone)), false);
  const bad = (buildMoves) => JSON.stringify({ ...data, buildMoves });
  assert.throws(() => parseProject(bad({})), /invalid build order/);
  assert.throws(() => parseProject(bad([{ part: 99, by: 1 }])), /Build order move 1 moves a piece that is not in the project/);
  assert.throws(() => parseProject(bad([{ part: 0, by: 1.5 }])), /Build order move 1 has an invalid number of steps/);
  assert.throws(() => parseProject(bad([{ part: 0, by: 1 }, { part: 0, by: 2 }])), /Build order move 2 moves the same piece as an earlier move/);
});

test('moving a piece in the build order is not a change to the design', () => {
  const { project } = carcass();
  assert.equal(sameDesign(project, moved(project, { Top: 1 })), true);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import { hardwareList, joinParts } from '../docs/app/src/joints.js';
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

test('pieces joined to nothing come last, identical ones together, and say they are not joined yet', () => {
  const { project } = carcass({ withBack: false });
  const spare = (name, x) => makePart({ name, length: 300, width: 200, thickness: 18, pose: legacyPose('xzy'), x, y: 2000 });
  const loose = { ...project, parts: [...project.parts, spare('Spare 1', 0), makePart({ name: 'Odd', x: 900 }), spare('Spare 2', 500)] };
  const steps = buildSteps(loose);
  assert.deepEqual(order(loose).slice(-2), [['Odd'], ['Spare 1', 'Spare 2']]);
  assert.deepEqual(steps.at(-1).lines, ['Place Spare 1 and Spare 2. They are not joined to anything yet: join them to the pieces they touch in the edit panel, and this step says how.']);
  assert.deepEqual(order(loose).slice(0, 3), [['Side left'], ['Bottom', 'Top'], ['Side right']]);
});

test('two pieces with the same name each keep their line', () => {
  const { project } = carcass();
  const twins = { ...project, parts: project.parts.map((part) => (part.name.startsWith('Side') ? { ...part, name: 'Side' } : part)) };
  const steps = buildSteps(twins);
  assert.equal(steps.at(-1).lines.length, 2);
  assert.match(steps.at(-1).lines[0], /^Nail Back to Side and Side with \d+ nails/);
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

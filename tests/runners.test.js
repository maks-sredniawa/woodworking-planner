import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import {
  assemblyOverlaps,
  changeJoint,
  dragMode,
  hardwareList,
  hardwarePieces,
  joinParts,
  jointProblem,
  placements,
  slideAxis,
  slideDirections,
  suggestedSizes,
  swingStop,
  turnAssembly,
  updateJoint,
  worldBounds,
} from '../docs/app/src/joints.js';
import { parseProject, serialize } from '../docs/app/src/project.js';

const INCH = 25.4;
const shelf = () => makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy'), species: 'birchPlywood' });
const tray = (fields = {}) => makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10, species: 'birchPlywood', ...fields });
const batten = (name, x) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18 });

function slot({ left = 0, right = 490, extra = [], trayFields } = {}) {
  const base = shelf();
  const drawer = tray(trayFields);
  const sides = [left, right].filter((x) => x !== null).map((x, i) => batten(i ? 'Batten right' : 'Batten left', x));
  const { project, joint, error } = joinParts({ name: 'Slot', parts: [base, drawer, ...sides, ...extra], joints: [] }, 'runner', drawer.id, base.id);
  assert.equal(error, undefined);
  return { project, joint, base, drawer, sides };
}

test('a tray on a shelf gets a pair of full-extension runners that pull it out to the front', () => {
  const { project, joint } = slot();
  assert.deepEqual(
    { direction: joint.direction, length: joint.length, extension: joint.extension, thickness: joint.thickness, height: joint.height, open: joint.open, stops: joint.stops },
    { direction: '+z', length: 300, extension: 'full', thickness: 12.7, height: 45, open: 0, stops: true },
  );
  assert.deepEqual(slideDirections(project, joint), ['+z', '-z', '+x', '-x']);
  assert.equal(jointProblem(project, joint.id), null);
  assert.equal(dragMode(project, joint.part), 'slide');
  assert.deepEqual(slideAxis(project, joint.id), { direction: [0, 0, 1] });
});

test('pulling the tray out moves only the tray, straight along its runners, up to how far they extend', () => {
  const { project, joint, drawer, base } = slot();
  const pulled = updateJoint(project, joint.id, 'open', 250);
  assert.deepEqual(worldBounds(pulled, drawer.id), { min: { x: 31, y: 18, z: 260 }, max: { x: 477, y: 30, z: 590 } });
  assert.deepEqual(placements(pulled).get(base.id).o, [0, 0, 0]);
  assert.deepEqual(changeJoint(project, joint.id, 'open', 301), { refused: 'limit' });
  const partial = updateJoint(project, joint.id, 'extension', 'threeQuarter');
  assert.deepEqual(changeJoint(partial, joint.id, 'open', 226), { refused: 'limit' });
  assert.equal(updateJoint(pulled, joint.id, 'extension', 'threeQuarter').joints[0].open, 225);
});

test('a pulled-out tray stops at the first piece in its way, and says what stopped it', () => {
  const post = makePart({ name: 'Post', length: 100, width: 100, thickness: 50, pose: legacyPose('xzy'), x: 200, y: 18, z: 500 });
  const { project, joint } = slot({ extra: [post] });
  assert.deepEqual(swingStop(project, joint.id), { at: 160, by: post.id });
  const pulled = changeJoint(project, joint.id, 'open', 300);
  assert.equal(pulled.project.joints[0].open, 160);
  assert.deepEqual(pulled.stopped, { at: 160, by: post.id });
  const through = updateJoint(updateJoint(project, joint.id, 'stops', false), joint.id, 'open', 300);
  assert.match(jointProblem(updateJoint(through, joint.id, 'stops', true), joint.id), /^Tray is pulled out 300 mm, past Post at 160 mm\. Push it in to 160 mm or move Post\.$/);
});

test('each runner needs a piece beside the tray its own thickness away, give or take half a millimetre', () => {
  const tight = slot({ right: 486 });
  assert.match(jointProblem(tight.project, tight.joint.id), /^No room for the right runner: Batten right is 9 mm from Tray, and the runners are 12\.7 mm thick\.$/);
  const far = slot({ left: -5 });
  assert.match(jointProblem(far.project, far.joint.id), /^The left runner can’t reach Batten left: it is 18 mm from Tray, and the runners are 12\.7 mm thick\.$/);
  const bare = slot({ right: null });
  assert.match(jointProblem(bare.project, bare.joint.id), /^Nothing beside the right of Tray to fix a runner to: the runners are 12\.7 mm thick\.$/);
  const close = slot({ right: 489.6 });
  assert.equal(jointProblem(close.project, close.joint.id), null);
});

test('runners longer than the tray is deep are flagged', () => {
  const { project, joint } = slot();
  assert.match(jointProblem(updateJoint(project, joint.id, 'length', 350), joint.id), /^The runners \(350 mm\) are longer than Tray is deep \(330 mm\)\. Use shorter runners\.$/);
});

test('the hardware list counts two runners and their screws, and the 3D view draws both halves of each', () => {
  const { project, joint, drawer, base } = slot();
  const rows = hardwareList(project);
  assert.deepEqual(rows.map(({ item, size, count }) => [item, size, count]), [['Full-extension drawer runner', [300], 2], ['Screw', [3.5, 16], 12]]);
  const pieces = hardwarePieces(project);
  assert.equal(pieces.length, 4);
  assert.deepEqual(pieces.map((piece) => piece.owner), [drawer.id, base.id, drawer.id, base.id]);
  assert.deepEqual(pieces[0], { type: 'plate', joint: joint.id, owner: drawer.id, min: [24.65, 18, 40], max: [31, 63, 340] });
});

test('runners are saved with the project and a file pulled out past them is refused', () => {
  const { project, joint } = slot();
  const pulled = updateJoint(project, joint.id, 'open', 120);
  const text = serialize(pulled);
  assert.match(text, /"version": 12/);
  const loaded = parseProject(text);
  assert.deepEqual({ ...loaded.joints[0], id: 0, part: 0, to: 0 }, { ...pulled.joints[0], id: 0, part: 0, to: 0 });
  const data = JSON.parse(text);
  data.joints[0].open = 301;
  assert.throws(() => parseProject(JSON.stringify(data)), /Joint 1 has an invalid open\./);
});

test('a pulled-out tray can’t take another joint, and a tray slides on only one set of runners', () => {
  const { project, joint, sides } = slot();
  const pulled = updateJoint(project, joint.id, 'open', 100);
  const moved = { ...pulled, parts: pulled.parts.map((part) => (part.id === sides[0].id ? { ...part, x: 0 } : part)) };
  assert.match(joinParts(moved, 'screws', joint.part, sides[0].id).error ?? '', /^Tray is pulled out 100 mm\. Push it in first to join anything to it\.$/);
  const block = makePart({ name: 'Block', length: 446, width: 330, thickness: 20, pose: legacyPose('xzy'), x: 31, y: 30, z: 10 });
  const stacked = { ...project, parts: [...project.parts, block] };
  assert.equal(joinParts(stacked, 'hinge', joint.part, block.id).error, 'Tray already slides on runners in Shelf. A piece can move on only one hinge or set of runners.');
});

test('a locked tray can’t be pulled out, and turning the assembly turns the direction it slides', () => {
  const { project, joint, drawer } = slot();
  const locked = { ...project, parts: project.parts.map((part) => (part.id === drawer.id ? { ...part, locked: true } : part)) };
  assert.equal(dragMode(locked, drawer.id), 'none');
  assert.equal(changeJoint(locked, joint.id, 'open', 100).refused, 'locked');
  const turned = turnAssembly(project, drawer.id, 'y').project;
  const { direction } = turned.joints[0];
  assert.notEqual(direction, '+z');
  assert.deepEqual(slideAxis(turned, joint.id).direction, ['x', 'y', 'z'].map((axis) => (axis === direction[1] ? (direction[0] === '-' ? -1 : 1) : 0)));
});

test('suggested sizes keep the direction and how far it is pulled out, within the new runners', () => {
  const { project, joint } = slot();
  const changed = updateJoint(updateJoint(project, joint.id, 'length', 250), joint.id, 'open', 200);
  assert.deepEqual(suggestedSizes(changed, changed.joints[0]), { length: 300, thickness: 12.7, height: 45, screwsEach: 6, screwDiameter: 3.5, screwLength: 16, open: 200 });
});

test('an inch-sized drawer gets inch runners', () => {
  const base = makePart({ name: 'Shelf', length: 20 * INCH, width: 14 * INCH, thickness: 0.75 * INCH, pose: legacyPose('xzy') });
  const drawer = makePart({ name: 'Tray', length: 17 * INCH, width: 13 * INCH, thickness: 0.5 * INCH, pose: legacyPose('xzy'), x: 1.5 * INCH, y: 0.75 * INCH, z: INCH });
  const { joint } = joinParts({ name: 'Slot', parts: [base, drawer], joints: [] }, 'runner', drawer.id, base.id);
  assert.deepEqual([joint.length, joint.thickness, joint.height, joint.screwLength], [304.8, 12.7, 44.45, 15.875]);
});

function joinedSlot() {
  const { project, joint, drawer, base, sides } = slot();
  const fixed = sides.reduce((next, side) => joinParts(next, 'screws', side.id, base.id).project, project);
  return { project: updateJoint(fixed, joint.id, 'open', 100), joint, drawer, base, sides };
}

const offset = (project, from, to) => {
  const [a, b] = [worldBounds(project, from), worldBounds(project, to)];
  const centre = (box, axis) => (box.min[axis] + box.max[axis]) / 2;
  return ['x', 'y', 'z'].map((axis) => centre(b, axis) - centre(a, axis));
};
const turnedOffset = (vector, axis) => {
  const turns = { x: ([x, y, z]) => [x, -z, y], y: ([x, y, z]) => [z, y, -x], z: ([x, y, z]) => [-y, x, z] };
  return turns[axis](vector).map((value) => value + 0);
};

for (const [name, axis, direction] of [['Tip', 'x', '-y'], ['Roll', 'z', '+z']]) {
  test(`${name} of the whole slot keeps a pulled-out tray where it was on its shelf, with its runners still beside it`, () => {
    const { project, joint, drawer, base } = joinedSlot();
    const turned = turnAssembly(project, drawer.id, axis).project;
    const runner = turned.joints.find((each) => each.id === joint.id);
    assert.equal(runner.direction, direction);
    assert.ok(slideDirections(turned, runner).includes(direction));
    assert.equal(runner.open, 100);
    assert.deepEqual(offset(turned, base.id, drawer.id), turnedOffset(offset(project, base.id, drawer.id), axis));
    assert.deepEqual(turned.joints.map((each) => jointProblem(turned, each.id)), [null, null, null]);
    assert.deepEqual(assemblyOverlaps(turned), []);
    const owners = hardwarePieces(turned).filter((piece) => piece.joint === joint.id).map((piece) => piece.owner);
    assert.deepEqual(owners, [drawer.id, base.id, drawer.id, base.id]);
  });
}

test('a tray tipped on its side slides up or down, and the runner beside it is named by where it sits', () => {
  const { project, joint, drawer, sides } = joinedSlot();
  const tipped = turnAssembly(project, drawer.id, 'x').project;
  const moved = { ...tipped, parts: tipped.parts.map((part) => (part.id === sides[1].id ? { ...part, x: part.x - 4 } : part)) };
  assert.match(jointProblem(moved, joint.id), /^No room for the right runner: Batten right is 9 mm from Tray, and the runners are 12\.7 mm thick\.$/);
  const rolled = turnAssembly(project, drawer.id, 'z').project;
  const lifted = { ...rolled, parts: rolled.parts.map((part) => (part.id === sides[1].id ? { ...part, y: part.y - 4 } : part)) };
  assert.match(jointProblem(lifted, joint.id), /^No room for the top runner: Batten right is 9 mm from Tray, and the runners are 12\.7 mm thick\.$/);
});

test('runners can be set to slide up or down, but a new pair still defaults to a level direction', () => {
  const panel = makePart({ name: 'Back', length: 508, width: 400, thickness: 18, pose: legacyPose('xyz') });
  const board = makePart({ name: 'Board', length: 300, width: 400, thickness: 12, pose: legacyPose('xyz'), x: 50, z: 18 });
  const { project, joint } = joinParts({ name: 'Rack', parts: [panel, board], joints: [] }, 'runner', board.id, panel.id);
  assert.deepEqual(slideDirections(project, joint), ['+x', '-x', '+y', '-y']);
  assert.ok(['+x', '-x'].includes(joint.direction));
  const up = updateJoint(project, joint.id, 'direction', '+y');
  assert.deepEqual(slideAxis(up, joint.id), { direction: [0, 1, 0] });
  const data = JSON.parse(serialize(up));
  assert.equal(parseProject(JSON.stringify(data)).joints[0].direction, '+y');
  data.joints[0].direction = 'up';
  assert.throws(() => parseProject(JSON.stringify(data)), /Joint 1 has an invalid direction\./);
});

test('a tall pull-out standing on a shelf between battens gets its runners on its sides, above the shelf', () => {
  const panel = makePart({ name: 'Pull-out', length: 500, width: 330, thickness: 150, pose: legacyPose('yzx'), x: 30.7, y: 18, z: 10, species: 'birchPlywood' });
  const base = shelf();
  const sides = [batten('Batten left', 0), batten('Batten right', 193.4)];
  const { project, joint, error } = joinParts({ name: 'Rack', parts: [base, panel, ...sides], joints: [] }, 'runner', panel.id, base.id);
  assert.equal(error, undefined);
  assert.equal(joint.direction, '+z');
  assert.equal(jointProblem(project, joint.id), null);
  const pieces = hardwarePieces(project).filter((piece) => piece.joint === joint.id);
  assert.deepEqual(pieces.map((piece) => piece.owner), [panel.id, base.id, panel.id, base.id]);
  const hundredths = (value) => Math.round(value * 100) / 100;
  assert.deepEqual(pieces.map((piece) => [piece.min[0], piece.max[0]].map(hundredths)), [[24.35, 30.7], [18, 24.35], [180.7, 187.05], [187.05, 193.4]]);
  assert.ok(pieces.every((piece) => piece.min[1] === 18 && piece.max[1] === 18 + joint.height));
  const moved = { ...project, parts: project.parts.map((part) => (part.id === sides[1].id ? { ...part, x: part.x - 4 } : part)) };
  assert.match(jointProblem(moved, joint.id), /^No room for the right runner: Batten right is 8\.7 mm from Pull-out, and the runners are 12\.7 mm thick\.$/);
});

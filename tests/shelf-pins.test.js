import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutList, legacyPose, makePart, totals } from '../docs/app/src/model.js';
import {
  JOINT_GROUPS,
  JOINT_KINDS,
  applySuggestedSizes,
  cutAllowances,
  dragMode,
  pinRow,
  hardwareList,
  hardwarePieces,
  joinParts,
  jointProblem,
  joinedTo,
  moveAssembly,
  movingJoint,
  shelfGap,
  shelfPinHoles,
  updateJoint,
  worldBounds,
} from '../docs/app/src/joints.js';
import { projectPieces } from '../docs/app/src/cutplan.js';
import { parseProject, serialize } from '../docs/app/src/project.js';

const side = (fields = {}) => makePart({ name: 'Side', length: 2000, width: 300, thickness: 18, pose: legacyPose('yzx'), ...fields });
const shelf = (fields = {}) => makePart({ name: 'Shelf', length: 764, width: 300, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 400, ...fields });
const withParts = (...parts) => ({ name: 'Tall shelf', parts, joints: [] });

const INCH = 25.4;
const inches = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'number' ? Math.round(value * INCH * 1e5) / 1e5 : value]));

function pinned(shelfFields, sideFields) {
  const left = side(sideFields);
  const board = shelf(shelfFields);
  const result = joinParts(withParts(left, board), 'shelfPins', board.id, left.id);
  assert.equal(result.error, undefined);
  return { ...result, left, board };
}

const pins = (project) => hardwarePieces(project).filter((piece) => piece.type === 'pin');

test('Shelf pins is a fixing listed after pocket screws', () => {
  assert.equal(JOINT_KINDS.shelfPins, 'Shelf pins');
  assert.deepEqual(JOINT_GROUPS.Fixings, ['screws', 'nails', 'pocketScrews', 'shelfPins', 'glue', 'rests']);
});

test('shelf pins are two ⌀5 × 16 pins at each end in holes 8 deep', () => {
  const { joint } = pinned();
  assert.deepEqual([joint.count, joint.diameter, joint.length, joint.depth], [2, 5, 16, 8]);
  assert.equal(joint.glued, undefined);
});

test('on inch-sized pieces shelf pins are ⌀1/4 × 5/8 in, in holes 5/16 in deep, inset 1 1/2 in', () => {
  const left = makePart({ name: 'Side', pose: legacyPose('yzx'), ...inches({ length: 72, width: 11.25, thickness: 0.75 }) });
  const board = makePart({ name: 'Shelf', pose: legacyPose('xzy'), ...inches({ length: 30, width: 11.25, thickness: 0.75, x: 0.75, y: 20 }) });
  const { project, joint } = joinParts(withParts(left, board), 'shelfPins', board.id, left.id);
  assert.deepEqual([joint.count, joint.diameter, joint.length, joint.depth], [2, 6.35, 15.875, 7.9375]);
  assert.deepEqual(pins(project).map((pin) => Math.round(pin.from[2] * 1000) / 1000), [38.1, 247.65]);
});

test('on a side too thin for holes half the pin long, the holes go in half the side, on the kit’s step', () => {
  for (const [thickness, depth] of [[8, 4], [9, 4], [15, 7], [16, 8]]) {
    const { project, joint } = pinned({ x: thickness }, { thickness });
    assert.equal(joint.depth, depth, `a side ${thickness} thick`);
    assert.equal(jointProblem(project, joint.id), null, `a side ${thickness} thick`);
    const reset = applySuggestedSizes(updateJoint(project, joint.id, 'depth', 12), joint.id).joints[0];
    assert.equal(reset.depth, depth, `Use suggested sizes on a side ${thickness} thick`);
  }
  const left = makePart({ name: 'Side', pose: legacyPose('yzx'), ...inches({ length: 72, width: 11.25, thickness: 3 / 8 }) });
  const board = makePart({ name: 'Shelf', pose: legacyPose('xzy'), ...inches({ length: 30, width: 11.25, thickness: 0.75, x: 3 / 8, y: 20 }) });
  const { project, joint } = joinParts(withParts(left, board), 'shelfPins', board.id, left.id);
  assert.equal(joint.depth, 4.7625);
  assert.equal(jointProblem(project, joint.id), null);
});

test('the shelf is the one resting on the pins whichever piece is picked', () => {
  const left = side();
  const board = shelf();
  const state = withParts(left, board);
  for (const [picked, other] of [[board, left], [left, board]]) {
    const { joint } = joinParts(state, 'shelfPins', picked.id, other.id);
    assert.deepEqual([joint.part, joint.to], [board.id, left.id], `picking ${picked.name}`);
  }
});

test('pieces face to face, one on top of the other, or meeting end to edge are refused with a reason', () => {
  const left = side();
  const panel = side({ name: 'Panel', x: 18 });
  assert.equal(
    joinParts(withParts(left, panel), 'shelfPins', panel.id, left.id).error,
    'Shelf pins hold the end or edge of a shelf against the face of a side, and these lie face to face. Use screws instead.',
  );
  const top = shelf({ name: 'Top', x: 0, length: 800, y: 2000 });
  for (const [picked, other] of [[top, left], [left, top]]) {
    assert.equal(
      joinParts(withParts(left, top), 'shelfPins', picked.id, other.id).error,
      'Shelf pins hold a shelf beside a side, resting on pins under its end, and Top sits on Side. Use Rests on (no fixing) instead.',
    );
  }
  const rail = makePart({ name: 'Rail', length: 600, width: 80, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 400 });
  const post = makePart({ name: 'Post', length: 2000, width: 18, thickness: 80, pose: legacyPose('yxz') });
  assert.equal(
    joinParts(withParts(post, rail), 'shelfPins', rail.id, post.id).error,
    'Shelf pins hold the end or edge of a shelf against the face of a side, and Rail meets the edge of Post with its end.',
  );
});

test('a shelf flush with the bottom of the side has no room for pins under it', () => {
  const left = side();
  const bottom = shelf({ name: 'Bottom', y: 0 });
  assert.equal(
    joinParts(withParts(left, bottom), 'shelfPins', bottom.id, left.id).error,
    'The pins under Bottom would sit below the bottom of Side. Raise Bottom at least 5 mm above it.',
  );
  const low = shelf({ y: 5 });
  assert.equal(joinParts(withParts(left, low), 'shelfPins', low.id, left.id).error, undefined);
});

test('the joint is fixed: it moves nothing and the shelf and the side move as one assembly', () => {
  const { project, joint, left, board } = pinned();
  assert.equal(movingJoint(project, board.id), null);
  assert.equal(dragMode(project, board.id), 'move');
  assert.deepEqual([...joinedTo(project, left.id)].sort(), [left.id, board.id].sort());
  const moved = moveAssembly(project, left.id, { x: 100 });
  assert.equal(worldBounds(moved, board.id).min.x, 118);
  assert.equal(jointProblem(moved, joint.id), null);
});

test('pins stand under the shelf at its end, half in the side and half out, inset 37 from front and back', () => {
  const { project, left } = pinned();
  const drawn = pins(project);
  assert.equal(drawn.length, 2);
  for (const pin of drawn) {
    assert.equal(pin.owner, left.id);
    assert.equal(pin.radius, 2.5);
    assert.deepEqual([pin.from[0], pin.to[0]], [10, 26]);
    assert.equal(pin.from[1], 397.5);
  }
  assert.deepEqual(drawn.map((pin) => pin.from[2]), [37, 263]);
  const right = makePart({ name: 'Right', length: 2000, width: 300, thickness: 18, pose: legacyPose('yzx'), x: 782 });
  const board = shelf({ width: 100 });
  const other = joinParts(withParts(right, board), 'shelfPins', board.id, right.id).project;
  const shallow = pins(other);
  assert.deepEqual(shallow.map((pin) => [pin.from[0], pin.to[0]]), [[790, 774], [790, 774]]);
  assert.deepEqual(shallow.map((pin) => pin.from[2]), [25, 75]);
});

test('the hardware list counts shelf pins by size with where they are used', () => {
  const left = side();
  const right = side({ name: 'Right', x: 782 });
  const lower = shelf({ name: 'Lower' });
  const upper = shelf({ name: 'Upper', y: 800 });
  let state = withParts(left, right, lower, upper);
  for (const [board, wall] of [[lower, left], [lower, right], [upper, left], [upper, right]]) state = joinParts(state, 'shelfPins', board.id, wall.id).project;
  const last = state.joints.at(-1).id;
  state = updateJoint(updateJoint(state, last, 'diameter', 6.35), last, 'length', 15.875);
  const rows = hardwareList(state).filter((row) => row.item === 'Shelf pin');
  assert.deepEqual(rows, [
    { item: 'Shelf pin', size: [5, 16], count: 6, usedOn: ['Lower – Side', 'Lower – Right', 'Upper – Side'] },
    { item: 'Shelf pin', size: [6.35, 15.875], count: 2, usedOn: ['Upper – Right'] },
  ]);
});

test('the side’s cut list row notes its shelf pin holes, and the shelf only its gap', () => {
  const left = side();
  const lower = shelf({ name: 'Lower' });
  const upper = shelf({ name: 'Upper', y: 800 });
  let state = withParts(left, lower, upper);
  state = joinParts(state, 'shelfPins', lower.id, left.id).project;
  state = joinParts(state, 'shelfPins', left.id, upper.id).project;
  const allowances = cutAllowances(state);
  assert.equal(allowances.get(left.id).cuts, '4 shelf pin holes ⌀5');
  assert.equal(allowances.get(left.id).length, 0);
  assert.equal(allowances.get(lower.id).cuts, '1 shorter than drawn, to fit on its shelf pins');
  const rows = cutList(state.parts, allowances);
  assert.equal(rows.find((row) => row.names.includes('Side')).cuts, '4 shelf pin holes ⌀5');
  assert.equal(rows.find((row) => row.names.includes('Side')).length, 2000);
  const one = updateJoint(updateJoint(state, state.joints[0].id, 'count', 1), state.joints[1].id, 'diameter', 6);
  assert.equal(cutAllowances(one).get(left.id).cuts, 'Shelf pin hole ⌀5 · 2 shelf pin holes ⌀6');
});

test('holes deeper than the side is thick or than the pins are long, and pins as thick as the side, are warned about', () => {
  const { project, joint } = pinned();
  assert.equal(jointProblem(project, joint.id), null);
  const set = (field, value) => jointProblem(updateJoint(project, joint.id, field, value), joint.id);
  assert.equal(set('depth', 18), 'The holes (18) go right through Side (18 thick). Make them shallower.');
  assert.equal(set('depth', 16), 'The holes (16) are as deep as the pins are long (16), so nothing is left to hold Shelf. Make them shallower.');
  const short = updateJoint(updateJoint(project, joint.id, 'length', 12), joint.id, 'depth', 14);
  assert.equal(jointProblem(short, joint.id), 'The holes (14) are deeper than the pins are long (12), so nothing is left to hold Shelf. Make them shallower.');
  assert.equal(set('diameter', 18), 'The pins (⌀18) are as thick as Side (18). Use thinner pins.');
  assert.equal(set('depth', 10), null);
});

test('a shelf moved off the side, onto it, or down past its bottom is warned about and draws no pins', () => {
  const { project, joint, board } = pinned();
  const move = (fields) => ({ ...project, parts: project.parts.map((part) => (part.id === board.id ? { ...part, ...fields } : part)) });
  assert.equal(jointProblem(move({ x: 30 }), joint.id), 'Shelf no longer touches Side. Move them back together, or remove the joint.');
  const onTop = move({ x: 0, y: 2000 });
  assert.equal(jointProblem(onTop, joint.id), 'Shelf pins hold a shelf beside a side, resting on pins under its end, and Shelf sits on Side. Use Rests on (no fixing) instead.');
  assert.deepEqual(pins(onTop), []);
  assert.equal(cutAllowances(onTop).size, 0);
  const low = move({ y: 3 });
  assert.equal(jointProblem(low, joint.id), 'The pins under Shelf would sit below the bottom of Side. Raise Shelf at least 5 mm above it.');
  assert.deepEqual(pins(low), []);
});

test('Use suggested sizes resets every pin size', () => {
  const { project, joint } = pinned();
  let changed = project;
  for (const [field, value] of [['count', 4], ['diameter', 6], ['length', 20], ['depth', 12]]) changed = updateJoint(changed, joint.id, field, value);
  const reset = applySuggestedSizes(changed, joint.id).joints[0];
  assert.deepEqual([reset.count, reset.diameter, reset.length, reset.depth], [2, 5, 16, 8]);
});

test('shelf pins are saved and load back; a bad hole depth or a newer file is refused', () => {
  const { project, joint } = pinned();
  const text = serialize(updateJoint(project, joint.id, 'depth', 9.5));
  assert.match(text, /"version": 17/);
  const loaded = parseProject(text);
  const { id, part, to, ...saved } = loaded.joints[0];
  assert.deepEqual(saved, { kind: 'shelfPins', count: 2, diameter: 5, length: 16, depth: 9.5, gap: 1, holesAbove: 0, holesBelow: 0 });
  assert.deepEqual([part, to], [loaded.parts[1].id, loaded.parts[0].id]);
  const raw = JSON.parse(text);
  const older = parseProject(JSON.stringify({ ...raw, version: 14, joints: [{ ...raw.joints[0], gap: undefined }] }));
  assert.equal(older.joints[0].gap, 0);
  assert.equal(cutAllowances(older).get(older.parts[1].id), undefined);
  for (const gap of [-1, 11, 'wide']) assert.throws(() => parseProject(JSON.stringify({ ...raw, joints: [{ ...raw.joints[0], gap }] })), /Joint 1 has an invalid gap/);
  assert.throws(() => parseProject(JSON.stringify({ ...raw, joints: [{ ...raw.joints[0], depth: 0 }] })), /Joint 1 has an invalid depth/);
  assert.throws(() => parseProject(JSON.stringify({ ...raw, joints: [{ ...raw.joints[0], depth: undefined }] })), /Joint 1 has an invalid depth/);
  assert.throws(() => parseProject(JSON.stringify({ ...raw, version: 18 })), /newer version/);
  assert.equal(parseProject(JSON.stringify({ ...raw, version: 10, joints: [] })).parts.length, 2);
});

test('a shelf between two sides is cut shorter by the gap at each end, and stays where it is drawn', () => {
  const left = side();
  const right = side({ name: 'Right', x: 782 });
  const board = shelf();
  let state = withParts(left, right, board);
  for (const wall of [left, right]) state = joinParts(state, 'shelfPins', board.id, wall.id).project;
  const row = () => cutList(state.parts, cutAllowances(state)).find((one) => one.names.includes('Shelf'));
  assert.deepEqual(state.joints.map((joint) => joint.gap), [1, 1]);
  assert.deepEqual([row().length, row().width, row().cuts], [762, 300, '2 shorter than drawn, to fit on its shelf pins']);
  assert.equal(state.parts[2].length, 764);
  assert.deepEqual(state.joints.map((joint) => jointProblem(state, joint.id)), [null, null]);
  state = updateJoint(state, state.joints[0].id, 'gap', 2.5);
  assert.equal(row().length, 760.5);
  assert.equal(applySuggestedSizes(state, state.joints[0].id).joints[0].gap, 2.5);
  for (const joint of state.joints) state = updateJoint(state, joint.id, 'gap', 0);
  assert.deepEqual([row().length, row().cuts], [764, '']);
});

test('a gap the pins cannot bridge is flagged, and only a board is cut shorter for one', () => {
  const { project, joint } = pinned();
  assert.equal(jointProblem(updateJoint(project, joint.id, 'gap', 7.9), joint.id), null);
  assert.equal(jointProblem(updateJoint(project, joint.id, 'gap', 8), joint.id), 'The pins stand out 8 and the gap is 8, so Shelf would not reach them. Make the gap smaller.');
  const shaped = pinned({ shape: 'triangle' });
  assert.equal(shaped.joint.gap, 0);
  const wanted = updateJoint(shaped.project, shaped.joint.id, 'gap', 1);
  assert.equal(jointProblem(wanted, shaped.joint.id), 'Only a board can be cut shorter for a gap. Set the gap to 0 and shape Shelf to fit.');
  assert.equal(cutAllowances(wanted).has(shaped.board.id), false);
  const left = makePart({ name: 'Side', pose: legacyPose('yzx'), ...inches({ length: 72, width: 11.25, thickness: 0.75 }) });
  const board = makePart({ name: 'Shelf', pose: legacyPose('xzy'), ...inches({ length: 30, width: 11.25, thickness: 0.75, x: 0.75, y: 20 }) });
  assert.equal(joinParts(withParts(left, board), 'shelfPins', board.id, left.id).joint.gap, 0.79375);
});

const leg = (name, x, z) => makePart({ name, length: 800, width: 40, thickness: 18, pose: legacyPose('yzx'), x, z });
const cutOf = (project, name) => cutList(project.parts, cutAllowances(project)).find((row) => row.names.includes(name));

function onLegs() {
  const board = shelf();
  const legs = [leg('Front left', 0, 260), leg('Back left', 0, 0), leg('Front right', 782, 260), leg('Back right', 782, 0)];
  let project = withParts(board, ...legs);
  for (const each of legs) project = joinParts(project, 'shelfPins', board.id, each.id).project;
  return project;
}

test('an end held by two legs loses its gap once, the larger one when they differ', () => {
  let project = onLegs();
  assert.deepEqual([cutOf(project, 'Shelf').length, cutOf(project, 'Shelf').cuts], [762, '2 shorter than drawn, to fit on its shelf pins']);
  project = updateJoint(project, project.joints[1].id, 'gap', 3);
  assert.equal(cutOf(project, 'Shelf').length, 760);
  const taken = project.joints.map((joint) => shelfGap(project, joint));
  assert.deepEqual(taken.map((each) => [each.side, each.gap, each.holders]), [['length', 3, 2], ['length', 3, 2], ['length', 1, 2], ['length', 1, 2]]);
  assert.deepEqual([taken[0].sign, taken[1].sign], [-taken[2].sign, -taken[3].sign]);
  project = updateJoint(project, project.joints[0].id, 'gap', 0);
  assert.equal(shelfGap(project, project.joints[0]).gap, 3);
});

test('pins that a larger gap at the same end takes the shelf out of reach of are flagged', () => {
  let project = onLegs();
  project = updateJoint(updateJoint(project, project.joints[1].id, 'length', 30), project.joints[1].id, 'gap', 9);
  assert.equal(jointProblem(project, project.joints[1].id), null);
  assert.equal(jointProblem(project, project.joints[0].id), 'The pins stand out 8 and the largest gap set at this end is 9, so Shelf would not reach them. Make that gap smaller.');
  assert.equal(jointProblem(project, project.joints[2].id), null);
});

test('nothing is taken off a triangle, a reference piece or a shelf moved off its side, and a shelf held by its edge is cut narrower', () => {
  const { project, joint, board } = pinned();
  const changed = (fields) => ({ ...project, parts: project.parts.map((part) => (part.id === board.id ? { ...part, ...fields } : part)) });
  const taken = (state) => shelfGap(state, state.joints[0]);
  assert.deepEqual([taken(project).side, taken(project).gap, taken(project).holders], ['length', 1, 1]);
  for (const fields of [{ shape: 'triangle' }, { reference: true }, { x: 30 }]) assert.equal(taken(changed(fields)), null);
  assert.equal(taken(updateJoint(project, joint.id, 'gap', 0)), null);
  const edged = pinned({ length: 300, width: 764, pose: legacyPose('zxy') });
  assert.equal(taken(edged.project).side, 'width');
  const row = cutOf(edged.project, 'Shelf');
  assert.deepEqual([row.length, row.width, row.cuts], [300, 763, '1 narrower than drawn, to fit on its shelf pins']);
});

test('a gap that would leave nothing of a short board is flagged and not taken off', () => {
  const left = side();
  const right = side({ name: 'Right', x: 20 });
  const board = shelf({ length: 2 });
  let project = withParts(left, right, board);
  for (const wall of [left, right]) project = joinParts(project, 'shelfPins', board.id, wall.id).project;
  assert.deepEqual([cutOf(project, 'Shelf').length, cutOf(project, 'Shelf').cuts], [2, '']);
  for (const joint of project.joints) {
    assert.equal(jointProblem(project, joint.id), 'Shelf is only 2 long, so taking 2 off it for the gap at its pins leaves nothing to cut. Make the gap smaller.');
    assert.equal(shelfGap(project, joint), null);
  }
  project = updateJoint(project, project.joints[0].id, 'gap', 0.5);
  assert.equal(cutOf(project, 'Shelf').length, 0.5);
  assert.equal(jointProblem(project, project.joints[0].id), null);
});

test('the cutting plan, the totals and a dado at the other end go by the size with the gap off', () => {
  const { project, board, left } = pinned();
  assert.equal(projectPieces(project).find((piece) => piece.id === board.id).length, 763);
  const volume = (state) => totals(state.parts, cutAllowances(state)).volume;
  assert.ok(Math.abs(volume(updateJoint(project, project.joints[0].id, 'gap', 0)) - volume(project) - (1 * 300 * 18) / 1e9) < 1e-12);
  const right = side({ name: 'Right', x: 782 });
  const housed = joinParts({ ...project, parts: [...project.parts, right] }, 'dado', board.id, right.id).project;
  const depth = housed.joints[1].depth;
  assert.equal(cutOf(housed, 'Shelf').length, 764 + depth - 1);
  assert.equal(cutAllowances(housed, { gaps: false }).get(board.id).length, depth);
  assert.equal(cutAllowances(project, { gaps: false }).has(board.id), false);
  assert.equal(cutAllowances(project, { gaps: false }).get(left.id).cuts, '2 shelf pin holes ⌀5');
});

const withExtras = (project, above, below) => ({ ...project, joints: project.joints.map((joint) => ({ ...joint, holesAbove: above, holesBelow: below })) });
const drilled = (project) => hardwarePieces(project).filter((piece) => piece.type === 'hole');

test('extra holes run up and down from the pins every 32 mm, drawn on the side and noted in its cut list row', () => {
  const { project, left, joint } = pinned();
  assert.deepEqual([joint.holesAbove, joint.holesBelow, drilled(project).length], [0, 0, 0]);
  const more = withExtras(project, 3, 2);
  assert.deepEqual([...new Set(drilled(more).map((hole) => hole.centre[1]))].sort((a, b) => a - b), [333.5, 365.5, 429.5, 461.5, 493.5]);
  assert.deepEqual([...new Set(drilled(more).map((hole) => hole.centre[2]))], [37, 263]);
  assert.ok(drilled(more).every((hole) => hole.owner === left.id && hole.centre[0] === 18 && hole.normal[0] === 1));
  assert.equal(pins(more).length, 2);
  assert.equal(cutAllowances(more).get(left.id).cuts, '12 shelf pin holes ⌀5');
  assert.deepEqual(hardwareList(more), hardwareList(project));
  assert.deepEqual(pinRow(more, more.joints[0]), { depth: 8, like: joint.id, trouble: null, every: 32, holesBelow: { off: 0, through: 0, clash: 0 }, holesAbove: { off: 0, through: 0, clash: 0 } });
});

test('shelves on one side share a row: a hole at the same place is drilled and counted once', () => {
  const left = side();
  const [lower, upper] = [shelf({ name: 'Lower' }), shelf({ name: 'Upper', y: 400 + 4 * 32 })];
  let project = withParts(left, lower, upper);
  for (const board of [lower, upper]) project = joinParts(project, 'shelfPins', board.id, left.id).project;
  const shared = withExtras(project, 5, 5);
  assert.equal(cutAllowances(shared).get(left.id).cuts, `${2 * (4 + 5 + 5 + 1)} shelf pin holes ⌀5`);
  assert.equal(shelfPinHoles(shared).length, 30);
  const offGrid = { ...project, parts: project.parts.map((part) => (part.id === upper.id ? { ...part, y: part.y + 2 } : part)) };
  const clashing = withExtras(offGrid, 0, 4);
  assert.deepEqual(pinRow(clashing, clashing.joints[1]).holesBelow, { off: 0, through: 0, clash: 1 });
});

test('extra holes off the side or nearer its end than twice their diameter are left out', () => {
  const rowOf = (project) => pinRow(project, project.joints[0]);
  const low = withExtras(pinned({ y: 100 }).project, 0, 5);
  assert.deepEqual(rowOf(low).holesBelow, { off: 3, through: 0, clash: 0 });
  const nearly = (y) => rowOf(withExtras(pinned({ y }).project, 0, 1)).holesBelow.off;
  assert.deepEqual([nearly(44.5), nearly(44.4)], [0, 1]);
  const high = withExtras(pinned({ y: 1900 }).project, 5, 0);
  assert.deepEqual(rowOf(high).holesAbove, { off: 3, through: 0, clash: 0 });
  const topCorners = { corners: 'cut', cornerTopLeft: true, cornerTopRight: true, cornerBottomLeft: true, cornerBottomRight: true, cutLength: 300, cutWidth: 140 };
  const offAt1750 = (sideFields) => rowOf(withExtras(pinned({ y: 1750 }, sideFields).project, 6, 0)).holesAbove.off;
  assert.equal(offAt1750({}), 0);
  assert.ok(offAt1750(topCorners) > 0);
});

test('extra holes are whole numbers from 0 to 40, kept by Use suggested sizes and saved with the project', () => {
  const { project, joint } = pinned();
  for (const bad of [41, -1, 1.5, '']) assert.equal(updateJoint(project, joint.id, 'holesAbove', bad), null);
  const set = updateJoint(updateJoint(project, joint.id, 'holesAbove', 6), joint.id, 'holesBelow', 40);
  const reset = applySuggestedSizes(updateJoint(set, joint.id, 'diameter', 6), joint.id).joints[0];
  assert.deepEqual([reset.diameter, reset.holesAbove, reset.holesBelow], [5, 6, 40]);
  const data = JSON.parse(serialize(set));
  assert.deepEqual([parseProject(JSON.stringify(data)).joints[0].holesAbove, data.joints[0].holesBelow], [6, 40]);
  const { holesAbove, holesBelow, ...before } = data.joints[0];
  const older = parseProject(JSON.stringify({ ...data, version: 15, joints: [before] }));
  assert.deepEqual([older.joints[0].holesAbove, older.joints[0].holesBelow, drilled(older).length], [0, 0, 0]);
  assert.throws(() => parseProject(JSON.stringify({ ...data, joints: [{ ...before, holesAbove: 41 }] })), /Joint 1 has an invalid holesAbove/);
});

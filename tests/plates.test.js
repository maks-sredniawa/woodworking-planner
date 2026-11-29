import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart, updatePart } from '../docs/app/src/model.js';
import { applySuggestedSizes, hardwareList, hardwarePieces, joinParts, jointFace, jointFaces, jointProblem, rotateAssembly, suggestedSizes, updateJoint } from '../docs/app/src/joints.js';

const project = (parts, joints = []) => ({ name: 'Frame', parts, joints });
const stile = (fields = {}) => makePart({ name: 'Stile', length: 600, width: 60, thickness: 18, pose: legacyPose('yxz'), ...fields });
const rail = (fields = {}) => makePart({ name: 'Rail', length: 400, width: 60, thickness: 18, pose: legacyPose('xyz'), x: 60, ...fields });

test('a mending plate goes across two rails meeting end to end, on the back face by default', () => {
  const left = rail({ x: 0 });
  const right = rail({ name: 'Right rail', x: 400 });
  const { joint, error } = joinParts(project([left, right]), 'mendingPlate', right.id, left.id);
  assert.equal(error, undefined);
  assert.deepEqual(
    [joint.count, joint.length, joint.width, joint.screwsEach, joint.screwDiameter, joint.screwLength, joint.face, joint.glued],
    [1, 80, 16, 4, 3.5, 16, '-z', false],
  );
});

test('a mending plate lists only the faces flush across both pieces', () => {
  const left = rail({ x: 0 });
  const thinner = rail({ name: 'Thin', x: 400, thickness: 12 });
  const state = joinParts(project([left, thinner]), 'mendingPlate', thinner.id, left.id).project;
  assert.deepEqual(jointFaces(state, state.joints[0]), ['-z', '-y', '+y']);
  assert.equal(state.joints[0].screwLength, 12);
});

test('a mending plate needs a flat face running across both pieces', () => {
  const left = rail({ x: 0 });
  const offset = rail({ name: 'Offset', x: 400, y: 5, z: 5 });
  assert.equal(
    joinParts(project([left, offset]), 'mendingPlate', offset.id, left.id).error,
    'A mending plate needs one flat face running across both pieces. Line up a face of Offset with a face of Rail first.',
  );
});

test('plate screws are no longer than stock under 14 thick, the plate under the head keeping them inside, and at least 2 shorter from 14 up', () => {
  for (const [thickness, length] of [[6, 6], [9, 8], [11, 10], [12, 12], [13, 12], [14, 12], [17, 12], [18, 16], [21, 16], [22, 20], [40, 20]]) {
    const left = rail({ x: 0, thickness });
    const right = rail({ name: 'Right rail', x: 400, thickness });
    assert.equal(joinParts(project([left, right]), 'mendingPlate', right.id, left.id).joint.screwLength, length, `${thickness} thick`);
  }
});

test('two plates for a joint line over 300 long, and plates sized to fit the pieces', () => {
  const wide = (fields) => makePart({ name: 'Panel', length: 400, width: 350, thickness: 18, pose: legacyPose('xyz'), ...fields });
  const a = wide({ x: 0 });
  const b = wide({ x: 400 });
  assert.equal(joinParts(project([a, b]), 'mendingPlate', b.id, a.id).joint.count, 2);
  const short = rail({ x: 0, length: 30 });
  const next = rail({ x: 30 });
  const { joint } = joinParts(project([short, next]), 'mendingPlate', next.id, short.id);
  assert.deepEqual([joint.length, joint.width], [50, 12]);
});

test('two thin panels lying flat end to end take a plate on their wide face, with screws that fit', () => {
  for (const thick of [6, 9]) {
    const panel = (fields) => makePart({ name: 'Panel', length: 400, width: 300, thickness: thick, pose: legacyPose('xzy'), ...fields });
    const a = panel({ x: 0 });
    const b = panel({ name: 'Next', x: 400 });
    const { project: state, joint, error } = joinParts(project([a, b]), 'mendingPlate', b.id, a.id);
    assert.equal(error, undefined);
    assert.deepEqual([joint.face, joint.length, joint.width, joint.count], ['-y', 80, 16, 1]);
    assert.ok(joint.screwLength <= thick);
    assert.equal(jointProblem(state, joint.id), null);
    assert.deepEqual(suggestedSizes(state, joint).face, '-y');
  }
});

test('a mending plate defaults to the widest flush face rather than a narrow edge', () => {
  const panel = (fields) => makePart({ name: 'Panel', length: 400, width: 300, thickness: 18, pose: legacyPose('xzy'), ...fields });
  const a = panel({ x: 0 });
  const b = panel({ name: 'Next', x: 400 });
  assert.equal(joinParts(project([a, b]), 'mendingPlate', b.id, a.id).joint.face, '-y');
});

test('a corner plate goes on a frame corner, and is refused on pieces in line or with no flush face', () => {
  const upright = stile();
  const bottom = rail();
  const { joint, error } = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id);
  assert.equal(error, undefined);
  assert.deepEqual([joint.leg, joint.width, joint.screwsEach, joint.screwDiameter, joint.screwLength, joint.face], [80, 16, 4, 3.5, 16, '-z']);
  const state = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id).project;
  assert.deepEqual(jointFaces(state, state.joints[0]), ['-z', '+z']);
  const left = rail({ x: 0 });
  const right = rail({ name: 'Right rail', x: 400 });
  assert.equal(
    joinParts(project([left, right]), 'cornerPlate', right.id, left.id).error,
    'A corner plate needs two pieces meeting at a right angle with one flat face across both, and these are in line. Use a mending plate instead.',
  );
  const offset = rail({ name: 'Offset', x: 60, y: 100, z: 5 });
  assert.equal(
    joinParts(project([upright, offset]), 'cornerPlate', offset.id, upright.id).error,
    'A corner plate needs two pieces meeting at a right angle with one flat face across both. Line up a face of Offset with a face of Stile first.',
  );
});

test('a rail in the middle of a stile is a T, which also takes a corner plate', () => {
  const upright = stile();
  const middle = rail({ y: 270 });
  assert.equal(joinParts(project([upright, middle]), 'cornerPlate', middle.id, upright.id).error, undefined);
});

test('plate warnings: screws longer than a piece is thick, a plate wider than its face, a face that is no longer flush', () => {
  const left = rail({ x: 0 });
  const right = rail({ name: 'Right rail', x: 400 });
  const { project: state, joint } = joinParts(project([left, right]), 'mendingPlate', right.id, left.id);
  assert.equal(jointProblem(state, joint.id), null);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'screwLength', 20), joint.id), 'The screws (20) are longer than Right rail is thick (18).');
  const onEdge = updateJoint(state, joint.id, 'face', '-y');
  assert.equal(onEdge.joints[0].face, '-y');
  assert.equal(jointProblem(updateJoint(onEdge, joint.id, 'width', 25), joint.id), 'The plate (80 × 25) is wider than the face it sits on (18).');
  assert.equal(updateJoint(state, joint.id, 'face', '+x'), null);
  const moved = { ...state, parts: state.parts.map((part) => (part.id === right.id ? { ...part, y: 5, z: 5 } : part)) };
  assert.match(jointProblem(moved, joint.id), /needs one flat face running across both pieces/);
  assert.equal(suggestedSizes(moved, moved.joints[0]), null);
});

test('a plate whose chosen face stops being flush is shown, drawn, checked and suggested on the one face it falls back to', () => {
  const panel = (fields) => makePart({ name: 'Panel', length: 400, width: 300, thickness: 9, pose: legacyPose('xzy'), ...fields });
  const a = panel({ x: 0 });
  const b = panel({ name: 'Next', x: 400 });
  const joined = joinParts(project([a, b]), 'mendingPlate', b.id, a.id).project;
  const onTop = updateJoint(joined, joined.joints[0].id, 'face', '+y');
  assert.equal(jointFace(onTop, onTop.joints[0]), '+y');
  const thicker = { ...onTop, parts: onTop.parts.map((part) => (part.id === b.id ? updatePart(part, 'thickness', 12) : part)) };
  const [joint] = thicker.joints;
  assert.equal(jointFaces(thicker, joint).includes('+y'), false);
  assert.equal(jointFace(thicker, joint), '-y');
  const heads = hardwarePieces(thicker).filter((piece) => piece.kind === 'plateScrew');
  assert.ok(heads.length > 0);
  assert.ok(heads.every((head) => head.normal.join() === '0,-1,0'));
  assert.equal(suggestedSizes(thicker, joint).face, '-y');
  assert.equal(applySuggestedSizes(thicker, joint.id).joints[0].face, '-y');
});

test('pockets on a face that no longer fits fall back to the face a new joint would get, wherever they are shown', () => {
  const left = side();
  const right = side({ name: 'Right side', x: 782 });
  const top = makePart({ name: 'Top', length: 800, width: 244, thickness: 18, pose: legacyPose('xzy'), y: 1000 });
  const joined = joinParts(project([left, right, top]), 'pocketScrews', top.id, left.id);
  const stale = { ...joined.project, joints: [{ ...joined.joint, face: '+z' }] };
  const [joint] = stale.joints;
  assert.equal(jointFace(stale, joint), '+x');
  const normals = hardwarePieces(stale).filter((piece) => piece.type === 'pocket').map((pocket) => pocket.normal.join());
  assert.deepEqual(normals, ['1,0,0', '1,0,0']);
  assert.equal(suggestedSizes(stale, joint).face, '+x');
});

test('a plate or pockets with no face that fits have no face', () => {
  const left = rail({ x: 0 });
  const right = rail({ name: 'Right rail', x: 400 });
  const { project: state, joint } = joinParts(project([left, right]), 'mendingPlate', right.id, left.id);
  const moved = { ...state, parts: state.parts.map((part) => (part.id === right.id ? { ...part, y: 5, z: 5 } : part)) };
  assert.equal(jointFace(moved, joint), null);
  const board = shelf();
  const under = makePart({ name: 'Under', length: 764, width: 244, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 282 });
  const pockets = { ...project([under, board]), joints: [{ id: 'j', kind: 'pocketScrews', part: board.id, to: under.id, count: 2, diameter: 4, length: 32, face: '-y', glued: false }] };
  assert.equal(jointFace(pockets, pockets.joints[0]), null);
});

test('a corner plate whose pieces no longer share a flush face is warned about and suggests no sizes', () => {
  const upright = stile();
  const bottom = rail();
  const { project: state, joint } = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id);
  const moved = { ...state, parts: state.parts.map((part) => (part.id === bottom.id ? { ...part, y: 5, z: 5 } : part)) };
  assert.match(jointProblem(moved, joint.id), /Line up a face of Rail with a face of Stile first/);
  assert.equal(suggestedSizes(moved, moved.joints[0]), null);
  assert.deepEqual(hardwarePieces(moved), []);
});

test('a plate longer than the pieces leave room for is warned about, and not offered when no stock plate fits', () => {
  const short = rail({ x: 0, length: 30 });
  const next = rail({ x: 30 });
  const { project: state, joint } = joinParts(project([short, next]), 'mendingPlate', next.id, short.id);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'length', 60), joint.id), null);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'length', 63), joint.id), 'The plate (63 × 12) is longer than the pieces leave room for (60).');
  const shrunk = { ...state, parts: state.parts.map((part) => (part.id === next.id ? { ...part, length: 15 } : part)) };
  assert.equal(jointProblem(shrunk, joint.id), 'The plate (50 × 12) is longer than the pieces leave room for (30).');
  const suggested = suggestedSizes(shrunk, shrunk.joints[0]);
  assert.deepEqual([suggested.length, suggested.width, suggested.screwLength], [undefined, undefined, 16]);

  const left = side();
  const top = makePart({ name: 'Top', length: 800, width: 244, thickness: 18, pose: legacyPose('xzy'), y: 1000 });
  assert.equal(
    joinParts(project([left, top]), 'mendingPlate', top.id, left.id).error,
    'Even the smallest mending plate (40 × 12) is longer than these pieces leave room for (36).',
  );

  const upright = stile();
  const bottom = rail();
  const cornered = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id);
  assert.equal(jointProblem(updateJoint(cornered.project, cornered.joint.id, 'leg', 416), cornered.joint.id), null);
  assert.equal(
    jointProblem(updateJoint(cornered.project, cornered.joint.id, 'leg', 500), cornered.joint.id),
    'The plate (500 × 500 × 16) is longer than the pieces leave room for (416).',
  );
  assert.deepEqual(hardwarePieces(cornered.project).filter((piece) => piece.type === 'plate').length, 2);
  const stub = rail({ name: 'Stub', length: 20 });
  assert.equal(
    joinParts(project([upright, stub]), 'cornerPlate', stub.id, upright.id).error,
    'Even the smallest corner plate (40 × 40 × 12) is longer than these pieces leave room for (32).',
  );
});

test('a corner plate wider than the pieces it sits on is warned about', () => {
  const upright = stile();
  const bottom = rail();
  const { project: state, joint } = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'width', 70), joint.id), 'The plate (80 × 80 × 70) is wider than the face it sits on (60).');
});

test('suggested sizes for a plate follow the face it is on', () => {
  const left = rail({ x: 0 });
  const thinner = rail({ name: 'Thin', x: 400, thickness: 12 });
  const { project: state, joint } = joinParts(project([left, thinner]), 'mendingPlate', thinner.id, left.id);
  const onEdge = updateJoint(updateJoint(state, joint.id, 'face', '-y'), joint.id, 'screwLength', 30);
  assert.deepEqual(suggestedSizes(onEdge, onEdge.joints[0]).screwLength, 20);
  assert.deepEqual(suggestedSizes(onEdge, onEdge.joints[0]).face, '-y');
});

const side = (fields = {}) => makePart({ name: 'Side', length: 1000, width: 244, thickness: 18, pose: legacyPose('yzx'), ...fields });
const shelf = (fields = {}) => makePart({ name: 'Shelf', length: 764, width: 244, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 300, ...fields });

test('pocket screws are drilled in the picked piece, sized from its thickness, pockets on its back', () => {
  const upright = stile();
  const bottom = rail();
  const { joint, error } = joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id);
  assert.equal(error, undefined);
  assert.deepEqual([joint.part, joint.to], [bottom.id, upright.id]);
  assert.deepEqual([joint.count, joint.diameter, joint.length, joint.face, joint.glued], [2, 4, 32, '-z', false]);
  const state = joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id).project;
  assert.deepEqual(jointFaces(state, state.joints[0]), ['-z', '+z']);
});

test('pocket screw length follows the drilled piece: 25 under 15, 32 up to 22, 38 up to 30, 64 above', () => {
  for (const [thickness, length] of [[12, 25], [15, 32], [18, 32], [22, 32], [27, 38], [30, 38], [45, 64]]) {
    const upright = stile({ thickness });
    const bottom = rail({ thickness });
    assert.equal(joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id).joint.length, length, `${thickness} thick`);
  }
});

test('one more pocket screw for every 150 of joint line over 150', () => {
  const left = { ...side(), width: 600 };
  for (const [width, count] of [[149, 2], [299, 2], [300, 3], [450, 4]]) {
    const board = shelf({ width });
    assert.equal(joinParts(project([left, board]), 'pocketScrews', board.id, left.id).joint.count, count, `${width} wide`);
  }
});

test('when the picked piece meets the other with its face, the other is drilled; face to face is refused', () => {
  const left = side();
  const board = shelf();
  const { joint } = joinParts(project([left, board]), 'pocketScrews', left.id, board.id);
  assert.deepEqual([joint.part, joint.to, joint.face], [board.id, left.id, '-y']);
  const under = makePart({ name: 'Under', length: 764, width: 244, thickness: 18, pose: legacyPose('xzy'), x: 18, y: 282 });
  assert.equal(
    joinParts(project([under, board]), 'pocketScrews', board.id, under.id).error,
    'Pocket screws go through the end or edge of one piece, and these lie face to face. Use screws instead.',
  );
});

test('pockets go on the face toward the other piece, so a top on two sides gets them inside both', () => {
  const left = side();
  const right = side({ name: 'Right side', x: 782 });
  const top = makePart({ name: 'Top', length: 800, width: 244, thickness: 18, pose: legacyPose('xzy'), y: 1000 });
  const first = joinParts(project([left, right, top]), 'pocketScrews', top.id, left.id);
  const second = joinParts(first.project, 'pocketScrews', top.id, right.id);
  assert.deepEqual([first.joint.part, first.joint.face], [left.id, '+x']);
  assert.deepEqual([second.joint.part, second.joint.face], [right.id, '-x']);
  const normals = hardwarePieces(second.project).filter((piece) => piece.type === 'pocket').map((pocket) => [pocket.owner, pocket.normal]);
  assert.deepEqual(normals, [[left.id, [1, 0, 0]], [left.id, [1, 0, 0]], [right.id, [-1, 0, 0]], [right.id, [-1, 0, 0]]]);
  assert.equal(suggestedSizes(second.project, second.joint).face, '-x');
});

test('pocket screws that would come out the far side of the other piece are warned about', () => {
  const left = side();
  const board = shelf();
  const { project: state, joint } = joinParts(project([left, board]), 'pocketScrews', board.id, left.id);
  assert.equal(jointProblem(state, joint.id), null);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'length', 38), joint.id), 'The pocket screws (38) come out the far side of Side (18 thick).');
  assert.equal(updateJoint(state, joint.id, 'face', '+y').joints[0].face, '+y');
  assert.equal(updateJoint(state, joint.id, 'face', '-x'), null);
});

test('the hardware list counts plates, their screws with the other screws, pocket screws by size, and glue', () => {
  const upright = stile();
  const bottom = rail();
  const top = rail({ name: 'Top rail', y: 540 });
  const far = rail({ name: 'Far rail', x: 460 });
  const middle = rail({ name: 'Middle', y: 270 });
  let state = project([upright, bottom, top, far, middle]);
  state = joinParts(state, 'cornerPlate', bottom.id, upright.id).project;
  const mended = joinParts(state, 'mendingPlate', far.id, bottom.id);
  state = updateJoint(mended.project, mended.joint.id, 'glued', true);
  state = joinParts(state, 'pocketScrews', top.id, upright.id).project;
  state = joinParts(state, 'pocketScrews', middle.id, upright.id).project;
  assert.deepEqual(
    hardwareList(state).map(({ item, size, count, usedOn }) => [count, item, size, usedOn]),
    [
      [1, 'Mending plate', [80, 16], ['Far rail – Rail']],
      [1, 'Corner plate', [80, 80, 16], ['Rail – Stile']],
      [8, 'Screw', [3.5, 16], ['Rail – Stile', 'Far rail – Rail']],
      [4, 'Pocket screw', [4, 32], ['Top rail – Stile', 'Middle – Stile']],
      [null, 'Wood glue', null, ['Far rail – Rail']],
    ],
  );
});

test('plates sit on the chosen face across the joint, with screw heads; pocket screws show as ovals on the drilled piece', () => {
  const left = rail({ x: 0 });
  const right = rail({ name: 'Right rail', x: 400 });
  const mended = joinParts(project([left, right]), 'mendingPlate', right.id, left.id).project;
  const plates = hardwarePieces(mended).filter((piece) => piece.type === 'plate');
  assert.deepEqual(plates.map(({ min, max }) => [min, max]), [[[360, 22, -2], [440, 38, 0]]]);
  const heads = hardwarePieces(mended).filter((piece) => piece.type === 'head');
  assert.equal(heads.length, 4);
  assert.deepEqual(heads.map((head) => head.normal), Array(4).fill([0, 0, -1]));
  assert.deepEqual(heads.map((head) => head.centre[0] < 400), [true, true, false, false]);

  const upright = stile();
  const bottom = rail();
  const cornered = joinParts(project([upright, bottom]), 'cornerPlate', bottom.id, upright.id).project;
  const legs = hardwarePieces(cornered).filter((piece) => piece.type === 'plate');
  assert.deepEqual(legs.map(({ min, max }) => [min, max]), [[[44, 44, -2], [60, 124, 0]], [[60, 44, -2], [124, 60, 0]]]);
  assert.equal(hardwarePieces(cornered).filter((piece) => piece.type === 'head').length, 4);
  const pocketed = joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id).project;
  const pockets = hardwarePieces(pocketed).filter((piece) => piece.type === 'pocket');
  assert.equal(pockets.length, 2);
  for (const pocket of pockets) {
    assert.equal(pocket.owner, bottom.id);
    assert.deepEqual([pocket.normal, pocket.along, pocket.centre[2]], [[0, 0, -1], [-1, 0, 0], 0]);
    assert.ok(pocket.centre[0] > 60 && pocket.centre[0] < 100, `pocket ${pocket.centre[0]} should sit just behind the end of Rail`);
  }
});

test('turning an assembly turns the face a plate or pocket is on with it', () => {
  const upright = stile();
  const bottom = rail();
  const { project: state, joint } = joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id);
  const turned = rotateAssembly(state, upright.id, 'y');
  assert.equal(turned.joints[0].face, '-x');
  assert.equal(jointProblem(turned, joint.id), null);
  assert.deepEqual(jointFaces(turned, turned.joints[0]), ['-x', '+x']);
});

test('free-shape pieces take a mending plate and pocket screws by their blank, like boards', () => {
  const left = updatePart(rail({ x: 0 }), 'shape', 'free');
  const right = updatePart(rail({ name: 'Right rail', x: 400 }), 'shape', 'free');
  const plated = joinParts(project([left, right]), 'mendingPlate', right.id, left.id);
  assert.equal(plated.error, undefined);
  assert.deepEqual([plated.joint.length, plated.joint.face], [80, '-z']);
  const pocketed = joinParts(project([left, right]), 'pocketScrews', right.id, left.id);
  assert.equal(pocketed.error, undefined);
});

test('a plate or pocket screws is refused on a pair that already has a cut joint, and a cut joint on one that has a plate', () => {
  const post = stile();
  const bar = rail();
  const tenoned = joinParts(project([post, bar]), 'tenon', bar.id, post.id);
  assert.equal(tenoned.error, undefined);
  for (const kind of ['mendingPlate', 'cornerPlate', 'pocketScrews']) {
    assert.equal(joinParts(tenoned.project, kind, bar.id, post.id).error, 'Rail and Stile are already joined. Change that joint instead.');
  }
  const plated = joinParts(project([post, bar]), 'cornerPlate', bar.id, post.id);
  assert.equal(plated.error, undefined);
  for (const kind of ['dado', 'tenon', 'dowels']) {
    assert.equal(joinParts(plated.project, kind, post.id, bar.id).error, 'Stile and Rail are already joined. Change that joint instead.');
  }
});

const INCH = 25.4;
const inches = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === 'number' ? Math.round(value * INCH * 1e5) / 1e5 : value]));

test('plates on 3/4 in rails come from the inch lists, with #6 screws short enough for the wood', () => {
  const left = rail(inches({ length: 16, width: 2.5, thickness: 0.75, x: 0 }));
  const right = rail({ name: 'Right rail', ...inches({ length: 16, width: 2.5, thickness: 0.75, x: 16 }) });
  const mending = joinParts(project([left, right]), 'mendingPlate', right.id, left.id).joint;
  assert.deepEqual([mending.count, mending.length, mending.width, mending.screwDiameter, mending.screwLength], [1, 101.6, 15.875, 3.5, 15.875]);
  const upright = stile(inches({ length: 24, width: 2.5, thickness: 0.75 }));
  const across = rail(inches({ length: 16, width: 2.5, thickness: 0.75, x: 2.5 }));
  const corner = joinParts(project([upright, across]), 'cornerPlate', across.id, upright.id).joint;
  assert.deepEqual([corner.leg, corner.width, corner.screwLength], [76.2, 12.7, 15.875]);
  const wide = [rail(inches({ length: 16, width: 14, thickness: 0.75, x: 0 })), rail({ name: 'Right rail', ...inches({ length: 16, width: 14, thickness: 0.75, x: 16 }) })];
  assert.equal(joinParts(project(wide), 'mendingPlate', wide[1].id, wide[0].id).joint.count, 2);
});

test('an inch-sized rail too narrow for the smallest inch plate names it in inches', () => {
  const left = rail(inches({ length: 16, width: 0.375, thickness: 0.375, x: 0 }));
  const right = rail({ name: 'Right rail', ...inches({ length: 16, width: 0.375, thickness: 0.375, x: 16 }) });
  assert.match(joinParts(project([left, right]), 'mendingPlate', right.id, left.id).error, /^Even the smallest mending plate \(50\.8 × 12\.7\)/);
});

test('inch pocket screw length follows Kreg by the drilled piece, with 3/4 in screws in 1/2 in plywood', () => {
  const cases = [
    [1 / 2, 'pine', 1], [5 / 8, 'pine', 1], [23 / 32, 'pine', 1.25], [3 / 4, 'pine', 1.25], [7 / 8, 'pine', 1.5],
    [1.25, 'pine', 1.5], [41 / 32, 'pine', 1.5], [21 / 16, 'pine', 2.5], [1.375, 'pine', 2.5], [1.5, 'pine', 2.5],
    [15 / 32, 'birchPlywood', 0.75], [1 / 2, 'birchPlywood', 0.75], [5 / 8, 'birchPlywood', 1], [3 / 4, 'birchPlywood', 1.25],
  ];
  for (const [thickness, species, length] of cases) {
    const upright = stile(inches({ thickness }));
    const bottom = rail({ species, ...inches({ thickness }) });
    assert.equal(joinParts(project([upright, bottom]), 'pocketScrews', bottom.id, upright.id).joint.length, inches({ length }).length, `${species} ${thickness} in`);
  }
});

const flat = legacyPose('xzy');
const flatBoard = (fields = {}) => makePart({ name: 'Board', length: 600, width: 200, thickness: 18, pose: flat, ...fields });
const legAgainstEnd = () => makePart({ name: 'Tri', shape: 'triangle', length: 300, width: 200, thickness: 18, pose: flat, x: 600 });

test('a corner plate that would hang off a disc touching a board by its rim is refused, as a new joint and as a warning', () => {
  const board = flatBoard();
  const disc = makePart({ name: 'Disc', shape: 'disc', diameter: 300, thickness: 18, pose: flat, x: 600, z: 50 });
  const refusal = 'A corner plate has to lie flat on both pieces, and here it would hang over the edge of Disc. Use screws instead.';
  assert.equal(joinParts(project([board, disc]), 'cornerPlate', disc.id, board.id).error, refusal);
  const kept = project([board, disc], [{ id: 'j', kind: 'cornerPlate', part: disc.id, to: board.id, leg: 80, width: 16, screwsEach: 4, screwDiameter: 3.5, screwLength: 16, face: '-y', glued: false }]);
  assert.equal(jointProblem(kept, 'j'), refusal);
  assert.deepEqual(jointFaces(kept, kept.joints[0]), []);
  assert.deepEqual(hardwarePieces(kept), []);
});

test('the point of a triangle on a board’s edge line is no face for a mending plate, while its leg along the board’s end takes one on both broad faces', () => {
  const board = flatBoard();
  const tri = legAgainstEnd();
  const { project: state, joint, error } = joinParts(project([board, tri]), 'mendingPlate', tri.id, board.id);
  assert.equal(error, undefined);
  assert.deepEqual(jointFaces(state, joint), ['-y', '+y', '+z']);
  assert.equal(joint.face, '-y');
  assert.equal(jointProblem(state, joint.id), null);
  assert.equal(jointProblem(updateJoint(state, joint.id, 'length', 300), joint.id), 'The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.');
});

test('a board with rounded corners end to end with another takes a mending plate only on the broad faces', () => {
  const board = flatBoard();
  const rounded = flatBoard({ name: 'Rounded', x: 600, corners: 'rounded', cornerRadius: 60 });
  const { project: state, joint } = joinParts(project([board, rounded]), 'mendingPlate', rounded.id, board.id);
  assert.deepEqual(jointFaces(state, joint), ['-y', '+y']);
  const onEdge = project([board, rounded], [{ ...joint, face: '-z' }]);
  assert.equal(jointFace(onEdge, onEdge.joints[0]), '-y');
});

test('a plate check gives the same answer after the pieces move together, names a renamed piece and goes by its current shape', () => {
  const board = flatBoard();
  const disc = makePart({ name: 'Disc', shape: 'disc', diameter: 300, thickness: 18, pose: flat, x: 600, z: 50 });
  const tri = legAgainstEnd();
  const sized = joinParts(project([board, tri]), 'mendingPlate', tri.id, board.id);
  const long = updateJoint(sized.project, sized.joint.id, 'length', 300);
  const shifted = (state, by) => ({ ...state, parts: state.parts.map((part) => ({ ...part, x: part.x + by, y: part.y + by / 2, z: part.z - by })) });
  for (const by of [0, 0.1, 37.5, 1234.567]) {
    assert.equal(jointProblem(shifted(long, by), sized.joint.id), 'The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.', `moved ${by}`);
    assert.deepEqual(jointFaces(shifted(sized.project, by), sized.joint), ['-y', '+y', '+z'], `moved ${by}`);
  }
  const renamed = { ...long, parts: long.parts.map((part) => (part.id === tri.id ? { ...part, name: 'Wedge' } : part)) };
  assert.equal(jointProblem(renamed, sized.joint.id), 'The plate (300 × 16) hangs over the edge of Wedge. Use a smaller plate.');
  const turned = { ...long, joints: long.joints.map((joint) => ({ ...joint, part: board.id, to: tri.id })) };
  assert.equal(jointProblem(turned, sized.joint.id), 'The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.');
  const squared = { ...long, parts: long.parts.map((part) => (part.id === tri.id ? makePart({ ...part, shape: 'board' }) : part)) };
  assert.notEqual(jointProblem(squared, sized.joint.id), 'The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.');
  const rimOnly = { name: 'Frame', parts: [board, disc], joints: [] };
  assert.match(joinParts(rimOnly, 'cornerPlate', disc.id, board.id).error, /hang over the edge of Disc/);
  assert.match(joinParts(shifted(rimOnly, 55), 'cornerPlate', disc.id, board.id).error, /hang over the edge of Disc/);
});

test('a plate warned about is still drawn and listed at the size it has, overhanging or too wide', () => {
  const board = flatBoard();
  const tri = legAgainstEnd();
  const { project: state, joint } = joinParts(project([board, tri]), 'mendingPlate', tri.id, board.id);
  const warned = [
    ['length', 300, 'The plate (300 × 16) hangs over the edge of Tri. Use a smaller plate.', [300, 16]],
    ['width', 250, 'The plate (80 × 250) is wider than the face it sits on (200).', [80, 250]],
  ];
  for (const [field, value, warning, size] of warned) {
    const sized = updateJoint(state, joint.id, field, value);
    assert.equal(jointProblem(sized, joint.id), warning);
    const drawn = hardwarePieces(sized);
    assert.equal(drawn.filter((piece) => piece.type === 'plate').length, 1, field);
    assert.equal(drawn.filter((piece) => piece.type === 'head').length, 4, field);
    assert.deepEqual(hardwareList(sized).find((row) => row.item === 'Mending plate').size, size, field);
  }
});

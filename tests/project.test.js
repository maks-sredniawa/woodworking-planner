import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart, makeShape, overlaps, projectBounds } from '../docs/app/src/model.js';
import { inchSize } from '../docs/app/src/format.js';
import { touchingParts } from '../docs/app/src/joints.js';
import { joinParts, updateJoint, worldBounds } from '../docs/app/src/joints.js';
import { parseProject, serialize, starterProject } from '../docs/app/src/project.js';

const hungDoor = () => {
  const side = makePart({ name: 'Side', length: 1000, width: 244, thickness: 18, pose: legacyPose('yzx') });
  const door = makePart({ name: 'Door', length: 800, width: 400, thickness: 18, pose: legacyPose('yxz'), z: 244 });
  const { project, joint } = joinParts({ name: 'Cabinet', parts: [side, door], joints: [] }, 'hinge', door.id, side.id);
  return updateJoint(project, joint.id, 'open', 35);
};

test('joints are saved with the project and load back joining the same pieces', () => {
  const saved = hungDoor();
  const text = serialize(saved);
  assert.match(text, /"version": 10/);
  const loaded = parseProject(text);
  assert.equal(loaded.joints.length, 1);
  const [joint] = loaded.joints;
  const name = (id) => loaded.parts.find((part) => part.id === id).name;
  assert.deepEqual([joint.kind, name(joint.part), name(joint.to), joint.open, joint.edge], ['hinge', 'Door', 'Side', 35, '-x']);
  assert.deepEqual(worldBounds(loaded, joint.part), worldBounds(saved, saved.joints[0].part));
});

test('older files and the example load with no joints', () => {
  assert.deepEqual(parseProject('{"format":"woodworking-planner","version":2,"parts":[]}').joints, []);
  assert.deepEqual(starterProject().joints, []);
});

test('a file with a broken joint is refused with the joint named', () => {
  const file = (joints) => JSON.stringify({ format: 'woodworking-planner', version: 3, parts: [{}, {}], joints });
  assert.throws(() => parseProject(file([{ kind: 'rivet', part: 0, to: 1 }])), /Joint 1 has an invalid kind/);
  assert.throws(() => parseProject(file([{ kind: 'glue', part: 0, to: 5 }])), /Joint 1 joins a piece that is not in the project/);
  assert.throws(() => parseProject(file([{ kind: 'glue', part: 0, to: 0 }])), /Joint 1 joins a piece to itself/);
  assert.throws(() => parseProject(file([{ kind: 'screws', part: 0, to: 1, count: 0, diameter: 4, length: 40, glued: false }])), /Joint 1 has an invalid count/);
  assert.throws(() => parseProject(file([{ kind: 'glue', part: 0, to: 1 }, { kind: 'glue', part: 1, to: 0 }])), /Joint 2 joins the same two pieces as an earlier joint/);
  assert.throws(() => parseProject('{"format":"woodworking-planner","version":11,"parts":[]}'), /newer version/);
});

test('cut joints are saved with their sizes and load back with the same piece going in', () => {
  const leg = makePart({ name: 'Leg', length: 700, width: 45, thickness: 45, pose: legacyPose('yzx') });
  const rail = makePart({ name: 'Rail', length: 600, width: 80, thickness: 24, pose: legacyPose('xyz'), x: 45, y: 600, z: 10 });
  const joined = joinParts({ name: 'Frame', parts: [leg, rail], joints: [] }, 'tenon', leg.id, rail.id).project;
  const saved = updateJoint(updateJoint(joined, joined.joints[0].id, 'through', true), joined.joints[0].id, 'glued', false);
  const loaded = parseProject(serialize(saved));
  const [joint] = loaded.joints;
  const name = (id) => loaded.parts.find((part) => part.id === id).name;
  assert.deepEqual(
    [joint.kind, name(joint.part), name(joint.to), joint.length, joint.thickness, joint.width, joint.through, joint.glued],
    ['tenon', 'Rail', 'Leg', 30, 8, 60, true, false],
  );
  assert.equal(parseProject(serialize({ ...saved, joints: [] })).joints.length, 0);
});

test('a version 4 file with a free shape and no cut joints opens as before', () => {
  const outline = [{ x: 0, y: 0, bend: 0 }, { x: 400, y: 0, bend: 0 }, { x: 400, y: 300, bend: 0 }, { x: 0, y: 300, bend: 0 }];
  const text = JSON.stringify({
    format: 'woodworking-planner',
    version: 4,
    name: 'Shapes',
    parts: [{ name: 'Top', shape: 'free', points: outline, thickness: 18 }, { name: 'Side', length: 500, width: 200, thickness: 18 }],
    joints: [{ kind: 'glue', part: 0, to: 1 }],
  });
  const loaded = parseProject(text);
  const [top, side] = loaded.parts;
  assert.deepEqual([top.shape, top.length, top.width, top.points.map(({ x, y }) => [x, y])], ['free', 400, 300, outline.map(({ x, y }) => [x, y])]);
  assert.deepEqual([side.shape, side.length, side.width], ['board', 500, 200]);
  assert.deepEqual(loaded.joints.map(({ kind, part, to }) => [kind, part, to]), [['glue', top.id, side.id]]);
  assert.match(serialize(loaded), /"version": 10/);
});

test('a version 5 file with cut joints saves back the same joints', () => {
  const joints = [
    { kind: 'tenon', part: 1, to: 0, length: 30, thickness: 8, width: 60, through: true, glued: false },
    { kind: 'dado', part: 2, to: 0, depth: 6, glued: true },
    { kind: 'dowels', part: 3, to: 0, count: 4, diameter: 8, length: 40, glued: true },
  ];
  const text = JSON.stringify({ format: 'woodworking-planner', version: 5, name: 'Frame', parts: [{}, {}, {}, {}], joints });
  const saved = JSON.parse(serialize(parseProject(text)));
  assert.equal(saved.version, 10);
  assert.deepEqual(saved.joints, joints);
});

test('a hinge saved before doors could be stopped opens with the stop on; a hinge saved with it off keeps it off', () => {
  const saved = JSON.parse(serialize(hungDoor()));
  delete saved.joints[0].stops;
  const old = parseProject(JSON.stringify({ ...saved, version: 3 }));
  assert.equal(old.joints[0].stops, true);
  saved.joints[0].stops = false;
  assert.equal(parseProject(JSON.stringify(saved)).joints[0].stops, false);
  saved.joints[0].stops = 'no';
  assert.throws(() => parseProject(JSON.stringify(saved)), /Joint 1 has an invalid stops/);
});

test('plates and pocket screws are saved and load back with their face', () => {
  const stile = makePart({ name: 'Stile', length: 600, width: 60, thickness: 18, pose: legacyPose('yxz') });
  const rail = makePart({ name: 'Rail', length: 400, width: 60, thickness: 18, pose: legacyPose('xyz'), x: 60 });
  const top = makePart({ name: 'Top rail', length: 400, width: 60, thickness: 18, pose: legacyPose('xyz'), x: 60, y: 540 });
  let state = { name: 'Frame', parts: [stile, rail, top], joints: [] };
  state = joinParts(state, 'cornerPlate', rail.id, stile.id).project;
  state = joinParts(state, 'pocketScrews', top.id, stile.id).project;
  state = updateJoint(state, state.joints[1].id, 'face', '+z');
  const loaded = parseProject(serialize(state));
  assert.deepEqual(loaded.joints.map((joint) => [joint.kind, joint.face]), [['cornerPlate', '-z'], ['pocketScrews', '+z']]);
  assert.equal(loaded.joints[0].leg, 80);
});

test('a version 4 file, saved before the door stop, plates and pocket screws, opens with the stop on and keeps its free shapes', () => {
  const cabinet = hungDoor();
  const saved = JSON.parse(serialize({ ...cabinet, parts: [...cabinet.parts, makeShape('free')] }));
  delete saved.joints[0].stops;
  const loaded = parseProject(JSON.stringify({ ...saved, version: 4 }));
  assert.deepEqual(loaded.joints.map((joint) => [joint.kind, joint.stops, joint.open]), [['hinge', true, 35]]);
  assert.deepEqual(loaded.parts[2].points.map(({ x, y }) => [x, y]), [[0, 0], [400, 0], [400, 200], [300, 300], [0, 300]]);
});

test('a version 6 file, with cut joints and cutting settings but saved before the door stop, opens with the stop on and keeps both', () => {
  const cabinet = hungDoor();
  const leg = makePart({ name: 'Leg', length: 700, width: 45, thickness: 45, pose: legacyPose('yzx'), x: 2000 });
  const rail = makePart({ name: 'Rail', length: 600, width: 80, thickness: 24, pose: legacyPose('xyz'), x: 2045, y: 600, z: 10 });
  const framed = joinParts({ ...cabinet, parts: [...cabinet.parts, leg, rail] }, 'tenon', leg.id, rail.id).project;
  const cutting = { kerf: 4, trim: 2, stock: { 'pine:18': [{ length: 3000, width: 244, own: true }] } };
  const saved = JSON.parse(serialize({ ...framed, cutting }));
  delete saved.joints[0].stops;
  const loaded = parseProject(JSON.stringify({ ...saved, version: 6 }));
  const name = (id) => loaded.parts.find((part) => part.id === id).name;
  assert.deepEqual(
    loaded.joints.map((joint) => [joint.kind, name(joint.part), name(joint.to), joint.stops ?? joint.length]),
    [['hinge', 'Door', 'Side', true], ['tenon', 'Rail', 'Leg', saved.joints[1].length]],
  );
  assert.deepEqual(loaded.cutting, cutting);
  assert.equal(JSON.parse(serialize(loaded)).version, 10);
});

const withoutIds = (project) => ({ ...project, parts: project.parts.map(({ id, ...rest }) => rest) });
const GEOMETRY = ['length', 'width', 'thickness', 'x', 'y', 'z'];

test('the inch example is the same bookshelf in stock inch sizes, with nothing rounded', () => {
  const shelf = starterProject({ inches: true });
  const metric = starterProject();
  assert.equal(shelf.parts.length, 7);
  assert.deepEqual(shelf.parts.map((part) => [part.name, part.pose, part.species]), metric.parts.map((part) => [part.name, part.pose, part.species]));
  for (const part of shelf.parts) {
    for (const field of GEOMETRY) assert.ok(part[field] === 0 || inchSize(part[field]), `${part.name} ${field} ${part[field]} is not an inch size`);
  }
  const box = projectBounds(shelf.parts);
  assert.deepEqual(['x', 'y', 'z'].map((axis) => Math.round((box.max[axis] - box.min[axis]) * 1e5) / 1e5), [812.8, 1009.65, 241.3]);
  assert.deepEqual(overlaps(shelf.parts), []);
  const sides = shelf.parts.filter((part) => part.name === 'Side').map((part) => part.id);
  for (const part of shelf.parts.slice(3)) {
    const touching = touchingParts(shelf.parts, part.id).map((other) => other.id);
    assert.ok(sides.every((id) => touching.includes(id)) && touching.includes(shelf.parts[0].id), `${part.name} at ${part.y} does not touch both sides and the back`);
  }
  assert.deepEqual(shelf.cutting, { kerf: 3.175, trim: 0, stock: {} });
});

test('the millimetre example is unchanged and carries a 3 mm kerf; both examples save and load back at version 8', () => {
  const metric = starterProject();
  assert.deepEqual(metric.cutting, { kerf: 3, trim: 0, stock: {} });
  assert.deepEqual(metric.parts.map((part) => GEOMETRY.map((field) => part[field])), [
    [1000, 800, 6, 0, 0, 0],
    [1000, 244, 18, 0, 0, 6],
    [1000, 244, 18, 782, 0, 6],
    [764, 244, 18, 18, 0, 6],
    [764, 244, 18, 18, 327.3, 6],
    [764, 244, 18, 18, 654.7, 6],
    [764, 244, 18, 18, 982, 6],
  ]);
  for (const example of [metric, starterProject({ inches: true })]) {
    const text = serialize(example);
    assert.match(text, /"version": 10/);
    assert.deepEqual(withoutIds(parseProject(text)), withoutIds(example));
  }
});

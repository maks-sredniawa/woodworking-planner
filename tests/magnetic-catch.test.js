import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import {
  JOINT_GROUPS,
  JOINT_KINDS,
  assemblyOverlaps,
  catchHold,
  changeJoint,
  dragMode,
  hardwareList,
  hardwarePieces,
  joinParts,
  jointProblem,
  mechanism,
  removeJoint,
  sameDesign,
  suggestedSizes,
  swingStop,
  updateJoint,
  worldBounds,
} from '../docs/app/src/joints.js';
import { massText, setUnits } from '../docs/app/src/format.js';
import { parseProject, serialize } from '../docs/app/src/project.js';

const INCH = 25.4;

function cabinet({ thick = 18, extra = [] } = {}) {
  const left = makePart({ name: 'Left side', length: 1000, width: 244, thickness: thick, pose: legacyPose('yzx') });
  const right = makePart({ name: 'Right side', length: 1000, width: 244, thickness: thick, pose: legacyPose('yzx'), x: 400 - thick });
  const door = makePart({ name: 'Door', length: 800, width: 400, thickness: thick, pose: legacyPose('yxz'), z: 244 });
  const { project, joint: hinge } = joinParts({ name: 'Cabinet', parts: [left, right, door, ...extra], joints: [] }, 'hinge', door.id, left.id);
  return { project, hinge, left, right, door };
}

function caught(options) {
  const built = cabinet(options);
  const { project, joint, error } = joinParts(built.project, 'magnet', built.door.id, built.right.id);
  assert.equal(error, undefined);
  return { ...built, project, joint };
}

const inches = (work) => {
  setUnits('in16');
  try {
    return work();
  } finally {
    setUnits('mm');
  }
};

test('a magnetic catch is a moving joint, listed after the drawer runners', () => {
  assert.equal(JOINT_KINDS.magnet, 'Magnetic catch');
  assert.deepEqual(JOINT_GROUPS.Moving, ['hinge', 'runner', 'magnet']);
});

test('a new catch is one 3 kg catch with two 3 × 12 screws', () => {
  const { project, joint, door, right } = caught();
  assert.deepEqual(
    { ...joint, id: 0 },
    { id: 0, kind: 'magnet', part: door.id, to: right.id, count: 1, force: 3, screwsEach: 2, screwDiameter: 3, screwLength: 12 },
  );
  assert.equal(jointProblem(project, joint.id), null);
});

test('on inch-sized pieces the screws are #4 × 1/2 in, and the force reads in pounds in inches', () => {
  const { joint } = caught({ thick: 0.75 * INCH });
  assert.deepEqual([joint.force, joint.screwsEach, joint.screwDiameter, joint.screwLength], [3, 2, 3, 12.7]);
  assert.equal(inches(() => massText(joint.force)), '6.6 lb');
});

test('the door is the part whichever piece is picked', () => {
  const { project, door, right } = cabinet();
  for (const [picked, other] of [[door, right], [right, door]]) {
    const { joint } = joinParts(project, 'magnet', picked.id, other.id);
    assert.deepEqual([joint.part, joint.to], [door.id, right.id]);
  }
});

test('a catch is refused between pieces that don’t swing, don’t touch, swing as one, or while the door is open', () => {
  const { project, door, right, hinge } = cabinet();
  const unhinged = removeJoint(project, hinge.id);
  assert.equal(
    joinParts(unhinged, 'magnet', door.id, right.id).error,
    'Neither Door nor Right side swings on a hinge. A magnetic catch holds a hinged door or arm shut: hang one of them on a hinge first.',
  );
  const apart = { ...project, parts: project.parts.map((part) => (part.id === right.id ? { ...part, z: part.z - 5 } : part)) };
  assert.equal(joinParts(apart, 'magnet', door.id, right.id).error, 'These pieces don’t touch. Move them together first.');
  const knob = makePart({ name: 'Knob', length: 30, width: 30, thickness: 30, pose: legacyPose('xyz'), x: 300, y: 300, z: 262 });
  const pull = makePart({ name: 'Pull', length: 30, width: 30, thickness: 30, pose: legacyPose('xyz'), x: 300, y: 330, z: 262 });
  let knobbed = { ...project, parts: [...project.parts, knob, pull] };
  knobbed = joinParts(knobbed, 'glue', knob.id, door.id).project;
  knobbed = joinParts(knobbed, 'glue', pull.id, knob.id).project;
  assert.equal(joinParts(knobbed, 'magnet', pull.id, door.id).error, 'Pull and Door swing as one, so a catch has nothing to hold shut.');
  const open = updateJoint(project, hinge.id, 'open', 40);
  assert.equal(joinParts(open, 'magnet', right.id, door.id).error, 'Door is open 40°. Close it first to join anything to it.');
});

test('the catch neither fixes the door to its frame nor jams the hinge: the door still swings, and alone', () => {
  const { project, joint, hinge, door, right } = caught();
  const mech = mechanism(project);
  assert.equal(mech.movers.get(hinge.id).jammed, null);
  assert.equal(mech.movers.has(joint.id), false);
  assert.notEqual(mech.groupOf(door.id), mech.groupOf(right.id));
  assert.equal(dragMode(project, door.id), 'swing');
  assert.equal(jointProblem(project, hinge.id), null);
  assert.equal(swingStop(project, hinge.id), null);
  const opened = changeJoint(project, hinge.id, 'open', 40);
  assert.equal(opened.stopped, undefined);
  assert.equal(opened.project.joints.find((each) => each.id === hinge.id).open, 40);
  assert.deepEqual(worldBounds(opened.project, right.id), worldBounds(project, right.id));
  assert.notDeepEqual(worldBounds(opened.project, door.id), worldBounds(project, door.id));
  assert.deepEqual(assemblyOverlaps(opened.project), []);
  assert.equal(jointProblem(opened.project, joint.id), null);
  assert.equal(updateJoint(project, hinge.id, 'open', 180).joints.find((each) => each.id === hinge.id).open, 180);
  assert.ok(sameDesign(project, opened.project));
});

test('the catch says whether it is holding the door shut now', () => {
  const { project, joint, hinge } = caught();
  assert.deepEqual(catchHold(project, joint), { holding: true, open: 0 });
  assert.deepEqual(catchHold(updateJoint(project, hinge.id, 'open', 40), joint), { holding: false, open: 40 });
  assert.equal(catchHold(removeJoint(project, hinge.id), joint), null);
});

test('the hardware list counts catches by force and their screws like a hinge’s', () => {
  const { project, joint } = caught();
  const more = updateJoint(updateJoint(project, joint.id, 'count', 2), joint.id, 'screwsEach', 4);
  const rows = (state) => hardwareList(state).filter((row) => row.usedOn.includes('Door – Right side')).map(({ item, size, load, count }) => [item, size, load, count]);
  assert.deepEqual(rows(project), [['Magnetic catch', null, 3, 1], ['Screw', [3, 12], undefined, 2]]);
  assert.deepEqual(rows(more), [['Magnetic catch', null, 3, 2], ['Screw', [3, 12], undefined, 8]]);
  const order = hardwareList(project).map((row) => row.item);
  assert.ok(order.indexOf('Butt hinge') < order.indexOf('Magnetic catch') && order.indexOf('Magnetic catch') < order.indexOf('Screw'));
});

test('catches of different forces get rows of their own', () => {
  const lower = cabinet();
  const upperDoor = makePart({ name: 'Upper door', length: 800, width: 400, thickness: 18, pose: legacyPose('yxz'), x: 1000, z: 244 });
  const upperLeft = makePart({ name: 'Upper left', length: 1000, width: 244, thickness: 18, pose: legacyPose('yzx'), x: 1000 });
  const upperRight = makePart({ name: 'Upper right', length: 1000, width: 244, thickness: 18, pose: legacyPose('yzx'), x: 1382 });
  let project = { ...lower.project, parts: [...lower.project.parts, upperLeft, upperRight, upperDoor] };
  project = joinParts(project, 'hinge', upperDoor.id, upperLeft.id).project;
  project = joinParts(project, 'magnet', lower.door.id, lower.right.id).project;
  const upper = joinParts(project, 'magnet', upperDoor.id, upperRight.id);
  project = updateJoint(upper.project, upper.joint.id, 'force', 5);
  const catches = hardwareList(project).filter((row) => row.item === 'Magnetic catch');
  assert.deepEqual(catches.map(({ load, count }) => [load, count]), [[3, 1], [5, 1]]);
});

test('the 3D view draws a dark catch on the frame and a strike plate on the door where they meet', () => {
  const { project, joint, door, right } = caught();
  const pieces = hardwarePieces(project).filter((piece) => piece.joint === joint.id);
  assert.deepEqual(pieces, [
    { type: 'plate', kind: 'catch', joint: joint.id, owner: right.id, min: [386.5, 385, 234], max: [395.5, 415, 245] },
    { type: 'plate', joint: joint.id, owner: door.id, min: [386.5, 385, 243], max: [395.5, 415, 244] },
  ]);
  const two = hardwarePieces(updateJoint(project, joint.id, 'count', 2)).filter((piece) => piece.joint === joint.id);
  assert.deepEqual(two.map((piece) => piece.owner), [right.id, door.id, right.id, door.id]);
  assert.equal(hardwarePieces(updateJoint(project, joint.id, 'count', 1)).filter((piece) => piece.joint === joint.id).length, 2);
});

test('warnings: the pieces no longer touch, the door is no longer hinged, or the frame now swings with it', () => {
  const block = makePart({ name: 'Block', length: 82, width: 100, thickness: 44, pose: legacyPose('xyz'), x: 300, y: 0, z: 200 });
  const { project, joint, hinge, right, door } = caught({ extra: [block] });
  const apart = { ...project, parts: project.parts.map((part) => (part.id === right.id ? { ...part, z: part.z - 5 } : part)) };
  assert.equal(jointProblem(apart, joint.id), 'Door no longer touches Right side. Move them back together, or remove the joint.');
  assert.equal(
    jointProblem(removeJoint(project, hinge.id), joint.id),
    'Door no longer swings on a hinge, so the catch has nothing to hold shut. Hang it on a hinge again, or remove the joint.',
  );
  const glued = joinParts(joinParts(project, 'glue', block.id, right.id).project, 'glue', block.id, door.id).project;
  assert.equal(jointProblem(glued, joint.id), 'Door now swings as one with Right side, so the catch has nothing to hold shut. Remove the joint.');
});

test('Use suggested sizes resets the count and the screws, and keeps the force', () => {
  const { project, joint } = caught();
  const changed = ['count', 'force', 'screwsEach', 'screwLength'].reduce((state, field, i) => updateJoint(state, joint.id, field, [3, 8, 5, 20][i]), project);
  assert.deepEqual(suggestedSizes(changed, changed.joints.find((each) => each.id === joint.id)), { count: 1, force: 8, screwsEach: 2, screwDiameter: 3, screwLength: 12 });
});

test('the force must be above 0 and up to 100 kg, and changing it changes the design', () => {
  const { project, joint } = caught();
  assert.equal(changeJoint(project, joint.id, 'force', 0).refused, 'invalid');
  assert.equal(changeJoint(project, joint.id, 'force', 101).refused, 'invalid');
  const stronger = updateJoint(project, joint.id, 'force', 100);
  assert.equal(stronger.joints.find((each) => each.id === joint.id).force, 100);
  assert.equal(sameDesign(project, stronger), false);
});

test('a catch is saved at the current format version and opens again, and a bad force is refused', () => {
  const { project, joint } = caught();
  const text = serialize(project);
  assert.match(text, /"version": 16/);
  const loaded = parseProject(text);
  const saved = loaded.joints.find((each) => each.kind === 'magnet');
  assert.deepEqual({ ...saved, id: 0, part: 0, to: 0 }, { ...joint, id: 0, part: 0, to: 0 });
  assert.equal(jointProblem(loaded, saved.id), null);
  const data = JSON.parse(text);
  data.joints[1].force = 0;
  assert.throws(() => parseProject(JSON.stringify(data)), /Joint 2 has an invalid force\./);
});

test('a file with the catch’s pieces swapped opens with the door as the part again', () => {
  const { project, door, right } = caught();
  const data = JSON.parse(serialize(project));
  const saved = data.joints[1];
  [saved.part, saved.to] = [saved.to, saved.part];
  const loaded = parseProject(JSON.stringify(data));
  const index = (id) => project.parts.findIndex((part) => part.id === id);
  const reopened = loaded.joints.find((each) => each.kind === 'magnet');
  assert.deepEqual([reopened.part, reopened.to], [loaded.parts[index(door.id)].id, loaded.parts[index(right.id)].id]);
  assert.equal(jointProblem(loaded, reopened.id), null);
});

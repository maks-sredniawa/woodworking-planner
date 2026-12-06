import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart, updatePart } from '../docs/app/src/model.js';
import { changeJoint, changePart, dragMode, joinParts, moveAssembly, removeJoint, sameDesign, updateJoint, useDragMode } from '../docs/app/src/joints.js';
import { newCutting } from '../docs/app/src/cutplan.js';
import { loadUse, saveUse } from '../docs/app/src/storage.js';

const shelf = () => makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy'), species: 'birchPlywood' });
const tray = () => makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10, species: 'birchPlywood' });
const batten = (name, x) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18 });
const box = () => makePart({ name: 'TSTAK box', length: 440, width: 300, thickness: 180, pose: legacyPose('xzy'), x: 34, y: 30, z: 20, reference: true });
const side = () => makePart({ name: 'Side', length: 1000, width: 244, thickness: 18, pose: legacyPose('yzx'), x: 1000 });
const door = () => makePart({ name: 'Door', length: 800, width: 400, thickness: 18, pose: legacyPose('yxz'), x: 1000, z: 244 });
const stool = () => makePart({ name: 'Stool', length: 300, width: 300, thickness: 30, pose: legacyPose('xzy'), x: 3000 });

function rack() {
  const parts = [shelf(), tray(), batten('Batten left', 0), batten('Batten right', 490), box(), side(), door(), stool()];
  const id = (name) => parts.find((part) => part.name === name).id;
  let project = { name: 'Rack', parts, joints: [] };
  const joints = {};
  for (const [kind, picked, other] of [['runner', 'Tray', 'Shelf'], ['rests', 'TSTAK box', 'Tray'], ['hinge', 'Door', 'Side'], ['screws', 'Batten left', 'Shelf']]) {
    const joined = joinParts(project, kind, id(picked), id(other));
    assert.equal(joined.error, undefined, kind);
    project = joined.project;
    joints[kind] = joined.joint;
  }
  return { project, joints, id };
}

const locked = (project, id) => ({ ...project, parts: project.parts.map((part) => (part.id === id ? { ...part, locked: true } : part)) });

test('in Use mode a tray still slides, a door still swings and a box resting on the tray slides with it', () => {
  const { project, id } = rack();
  assert.equal(useDragMode(project, id('Tray')), 'slide');
  assert.equal(useDragMode(project, id('TSTAK box')), 'slide');
  assert.equal(useDragMode(project, id('Door')), 'swing');
});

test('in Use mode the frame, what is fixed to it and a loose piece do not drag, though they do outside it', () => {
  const { project, id } = rack();
  for (const name of ['Shelf', 'Batten left', 'Batten right', 'Side', 'Stool']) {
    assert.equal(dragMode(project, id(name)), 'move', name);
    assert.equal(useDragMode(project, id(name)), 'none', name);
  }
});

test('Use mode leaves locks as they are: a locked tray stays in, and a locked frame still lets it slide', () => {
  const { project, id } = rack();
  const stuck = locked(project, id('Tray'));
  assert.equal(useDragMode(stuck, id('Tray')), 'none');
  assert.equal(useDragMode(stuck, id('TSTAK box')), 'none');
  assert.equal(useDragMode(stuck, id('Door')), 'swing');
  const pinned = locked(locked(project, id('Shelf')), id('Side'));
  assert.equal(useDragMode(pinned, id('Tray')), 'slide');
  assert.equal(useDragMode(pinned, id('Door')), 'swing');
  assert.equal(useDragMode(pinned, id('Shelf')), 'none');
});

test('a door that no longer touches the piece it hangs on does not drag in Use mode', () => {
  const { project, id } = rack();
  const apart = { ...project, parts: project.parts.map((part) => (part.id === id('Door') ? { ...part, z: 400 } : part)) };
  assert.equal(dragMode(apart, id('Door')), 'move');
  assert.equal(useDragMode(apart, id('Door')), 'none');
});

test('opening a door and pulling a drawer out keep the design the same', () => {
  const { project, joints } = rack();
  const pulled = updateJoint(project, joints.runner.id, 'open', 120);
  const swung = updateJoint(pulled, joints.hinge.id, 'open', 75);
  assert.equal(swung.joints.find((joint) => joint.id === joints.hinge.id).open, 75);
  assert.ok(sameDesign(project, project));
  assert.ok(sameDesign(project, pulled));
  assert.ok(sameDesign(swung, project));
});

test('any other change is a different design', () => {
  const { project, joints, id } = rack();
  const part = (name) => project.parts.find((each) => each.id === id(name));
  const withPart = (next) => changePart(project, next).project;
  const changes = {
    moved: moveAssembly(project, id('Stool'), { x: 3010 }),
    resized: withPart(updatePart(part('Stool'), 'length', 310)),
    renamedPiece: withPart(updatePart(part('Stool'), 'name', 'Seat')),
    locked: locked(project, id('Shelf')),
    reference: withPart(updatePart(part('Stool'), 'reference', true)),
    added: { ...project, parts: [...project.parts, makePart({ name: 'Extra' })] },
    removed: { ...project, parts: project.parts.filter((each) => each.id !== id('Stool')) },
    unjoined: removeJoint(project, joints.screws.id),
    jointSize: updateJoint(project, joints.screws.id, 'count', joints.screws.count + 1),
    unstopped: updateJoint(project, joints.runner.id, 'stops', false),
    rated: updateJoint(project, joints.runner.id, 'load', 100),
    weighed: withPart(updatePart(part('Stool'), 'weight', 12)),
    renamed: { ...project, name: 'Other rack' },
    kerf: { ...project, cutting: { ...newCutting(false), kerf: 5 } },
  };
  for (const [name, changed] of Object.entries(changes)) {
    assert.ok(changed, name);
    assert.equal(sameDesign(project, changed), false, name);
  }
  const openedToo = changeJoint(changes.moved, joints.runner.id, 'open', 50).project;
  assert.equal(sameDesign(project, openedToo), false);
});

test('Use mode is off until it is turned on, and is remembered per browser', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  assert.equal(loadUse(), false);
  saveUse(true);
  assert.equal(store.get('woodworking-planner:use'), 'on');
  assert.equal(loadUse(), true);
  saveUse(false);
  assert.equal(loadUse(), false);
  globalThis.localStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(loadUse(), false);
  assert.doesNotThrow(() => saveUse(true));
});

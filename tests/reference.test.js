import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutList, duplicatePart, legacyPose, makePart, partFromFile, totals, updatePart } from '../docs/app/src/model.js';
import {
  JOINT_GROUPS,
  JOINT_KINDS,
  assemblyOverlaps,
  cutAllowances,
  dragMode,
  hardwareList,
  joinParts,
  jointProblem,
  moveAssembly,
  suggestedSizes,
  swingStop,
  updateJoint,
  worldBounds,
} from '../docs/app/src/joints.js';
import { cuttingPlan, misfitIds, projectPieces } from '../docs/app/src/cutplan.js';
import { parseProject, serialize } from '../docs/app/src/project.js';

const shelf = (fields = {}) => makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy'), species: 'birchPlywood', ...fields });
const tray = () => makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10, species: 'birchPlywood' });
const batten = (name, x) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18 });
const box = (fields = {}) => makePart({ name: 'TSTAK box', length: 440, width: 300, thickness: 180, pose: legacyPose('xzy'), species: 'walnut', x: 34, y: 30, z: 20, reference: true, ...fields });
const lip = () => makePart({ name: 'Lip', length: 446, width: 100, thickness: 20, pose: legacyPose('xyz'), x: 31, y: 150, z: 500 });

const withParts = (...parts) => ({ name: 'Rack', parts, joints: [] });
const named = (project, name) => project.parts.find((part) => part.name === name);

function rack(extra = []) {
  const parts = [shelf(), tray(), batten('Batten left', 0), batten('Batten right', 490), box(), ...extra];
  const slot = joinParts(withParts(...parts), 'runner', parts[1].id, parts[0].id);
  assert.equal(slot.error, undefined);
  return { project: slot.project, runner: slot.joint, tray: parts[1], box: parts[4] };
}

test('a new piece is not a reference, and the tick changes nothing else, even on a locked piece', () => {
  const plain = shelf();
  assert.equal(plain.reference, false);
  const locked = { ...plain, locked: true };
  const ticked = updatePart(locked, 'reference', true);
  assert.deepEqual(ticked, { ...locked, reference: true });
  assert.equal(updatePart(plain, 'reference', 'yes'), null);
});

test('a reference piece is left out of the cut list and of every total', () => {
  const wood = shelf();
  const both = [wood, box()];
  assert.deepEqual(cutList(both).map((row) => row.names), [['Shelf']]);
  assert.deepEqual(totals(both), totals([wood]));
  assert.equal(totals(both).count, 1);
  assert.deepEqual(totals([box()]), { count: 0, volume: 0, area: 0, weight: 0 });
});

test('a reference piece is not laid out, buys no stock and never doesn’t fit it', () => {
  const huge = box({ length: 5000, width: 3000, species: 'birchPlywood', thickness: 18 });
  const project = withParts(shelf(), huge);
  assert.deepEqual(projectPieces(project).map((piece) => piece.name), ['Shelf']);
  assert.equal(misfitIds(projectPieces(project)).size, 0);
  const plan = cuttingPlan(projectPieces(project));
  assert.equal(plan.sheets, 1);
  assert.equal(plan.misfits, 0);
  assert.equal(cuttingPlan(projectPieces(withParts(huge))).groups.length, 0);
  assert.equal(misfitIds(projectPieces(withParts({ ...huge, reference: false }))).size, 1);
});

test('a reference piece gets no cut allowance, while the wood joined to it by a cut joint keeps its own', () => {
  const leg = makePart({ name: 'Leg', length: 700, width: 45, thickness: 45, pose: legacyPose('yzx') });
  const rail = makePart({ name: 'Rail', length: 600, width: 80, thickness: 24, pose: legacyPose('xyz'), x: 45, y: 600, z: 10 });
  const woodRail = joinParts(withParts({ ...leg, reference: true }, rail), 'tenon', rail.id, leg.id).project;
  assert.deepEqual([...cutAllowances(woodRail).keys()], [rail.id]);
  assert.equal(cutList(woodRail.parts, cutAllowances(woodRail))[0].lengthItems, 'a 30 tenon');
  const woodLeg = joinParts(withParts(leg, { ...rail, reference: true }), 'tenon', rail.id, leg.id).project;
  assert.deepEqual([...cutAllowances(woodLeg).keys()], [leg.id]);
  assert.equal(cutList(woodLeg.parts, cutAllowances(woodLeg))[0].cuts, 'Mortise 30 deep');
});

test('Rests on is a fixing with no fields that adds nothing to the hardware list, while other joints on a reference piece still count', () => {
  assert.equal(JOINT_KINDS.rests, 'Rests on (no fixing)');
  assert.deepEqual(JOINT_GROUPS.Fixings, ['screws', 'nails', 'pocketScrews', 'shelfPins', 'glue', 'rests']);
  const base = shelf();
  const top = box({ x: 0, y: 18, z: 0 });
  const { project, joint } = joinParts(withParts(base, top), 'rests', top.id, base.id);
  assert.deepEqual(joint, { id: joint.id, kind: 'rests', part: top.id, to: base.id });
  assert.deepEqual(hardwareList(project), []);
  assert.deepEqual(cutAllowances(project), new Map());
  assert.equal(jointProblem(project, joint.id), null);
  assert.deepEqual(suggestedSizes(project, joint), {});
  const screwed = joinParts(withParts(base, top), 'screws', top.id, base.id).project;
  assert.deepEqual(hardwareList(screwed).map(({ item, count }) => [item, count]), [['Screw', 3]]);
});

test('Rests on is offered for any touching pair, like glue, and makes the two pieces one assembly', () => {
  const base = shelf();
  const top = box({ x: 0, y: 18, z: 0, shape: 'disc', diameter: 200 });
  const apart = box({ x: 0, y: 40, z: 0 });
  assert.match(joinParts(withParts(base, apart), 'rests', apart.id, base.id).error, /don’t touch/);
  const { project } = joinParts(withParts(base, top), 'rests', top.id, base.id);
  assert.equal(dragMode(project, top.id), 'move');
  const moved = moveAssembly(project, base.id, { x: 100, y: 0, z: 0 });
  assert.equal(named(moved, 'TSTAK box').x, 100);
  const parted = { ...project, parts: project.parts.map((part) => (part.id === top.id ? { ...part, y: 50 } : part)) };
  assert.match(jointProblem(parted, project.joints[0].id), /no longer touches/);
});

test('Rests on puts the upper piece first whichever of the two was picked, and keeps the picked order side by side', () => {
  const base = shelf();
  const top = box({ x: 0, y: 18, z: 0 });
  for (const [picked, other] of [[top, base], [base, top]]) {
    const { joint } = joinParts(withParts(base, top), 'rests', picked.id, other.id);
    assert.deepEqual([joint.part, joint.to], [top.id, base.id]);
  }
  const beside = box({ x: 508, y: 0, z: 0 });
  for (const [picked, other] of [[beside, base], [base, beside]]) {
    const { joint } = joinParts(withParts(base, beside), 'rests', picked.id, other.id);
    assert.deepEqual([joint.part, joint.to], [picked.id, other.id]);
  }
});

test('a box joined from the tray under it rests on the tray, and the tray stops at the lip as when joined from the box', () => {
  const loose = rack([lip()]);
  const fromBox = joinParts(loose.project, 'rests', loose.box.id, loose.tray.id);
  const fromTray = joinParts(loose.project, 'rests', loose.tray.id, loose.box.id);
  assert.deepEqual([fromTray.joint.part, fromTray.joint.to], [loose.box.id, loose.tray.id]);
  assert.deepEqual(swingStop(fromTray.project, loose.runner.id), swingStop(fromBox.project, loose.runner.id));
  assert.equal(dragMode(fromTray.project, loose.box.id), 'slide');
});

test('a reference box overlapping a shelf is flagged, so it shows whether the box fits its slot', () => {
  const base = shelf();
  const sunk = box({ x: 0, y: 10, z: 0 });
  assert.deepEqual(assemblyOverlaps(withParts(base, sunk)), [[base.id, sunk.id]]);
  assert.deepEqual(assemblyOverlaps(withParts(base, { ...sunk, y: 18 })), []);
});

test('a box resting on a tray slides out with it and stops the tray at a lip the tray alone would pass under', () => {
  const loose = rack([lip()]);
  assert.equal(swingStop(loose.project, loose.runner.id), null);
  const pulledAlone = updateJoint(loose.project, loose.runner.id, 'open', 250);
  assert.deepEqual(worldBounds(pulledAlone, loose.box.id), worldBounds(loose.project, loose.box.id));
  assert.deepEqual(assemblyOverlaps(pulledAlone), []);

  const rested = joinParts(loose.project, 'rests', loose.box.id, loose.tray.id).project;
  const lipId = named(rested, 'Lip').id;
  assert.deepEqual(swingStop(rested, loose.runner.id), { at: 180, by: lipId });
  const pulled = updateJoint(rested, loose.runner.id, 'open', 100);
  assert.deepEqual(worldBounds(pulled, loose.box.id), { min: { x: 34, y: 30, z: 120 }, max: { x: 474, y: 210, z: 420 } });
  assert.equal(updateJoint(rested, loose.runner.id, 'open', 300).joints.find((joint) => joint.id === loose.runner.id).open, 180);
  assert.equal(dragMode(rested, loose.box.id), 'slide');
});

test('a duplicated reference piece stays a reference and starts unlocked', () => {
  const original = box({ locked: true });
  const copy = duplicatePart(original, [original]);
  assert.equal(copy.reference, true);
  assert.equal(copy.locked, false);
  assert.equal(duplicatePart(shelf(), [shelf()]).reference, false);
});

test('reference pieces and Rests on joints are saved at format version 10, and older files open without them', () => {
  const { project, runner, box: boxed, tray: carrier } = rack();
  const rested = joinParts(project, 'rests', boxed.id, carrier.id).project;
  const text = serialize(rested);
  assert.match(text, /"version": 11/);
  const loaded = parseProject(text);
  assert.equal(named(loaded, 'TSTAK box').reference, true);
  assert.equal(named(loaded, 'Shelf').reference, false);
  assert.deepEqual(loaded.joints.map((joint) => joint.kind), ['runner', 'rests']);
  assert.deepEqual(swingStop(loaded, loaded.joints[0].id), swingStop(rested, runner.id));
  const data = JSON.parse(text);
  assert.throws(() => parseProject(JSON.stringify({ ...data, version: 12 })), /newer version/);
  data.parts[4].reference = 'yes';
  assert.throws(() => parseProject(JSON.stringify(data)), /Part 5 has an invalid reference\./);
  const older = JSON.parse(text);
  older.version = 9;
  older.joints = older.joints.filter((joint) => joint.kind !== 'rests');
  for (const part of older.parts) delete part.reference;
  assert.ok(parseProject(JSON.stringify(older)).parts.every((part) => part.reference === false));
  assert.equal(partFromFile({ name: 'Old' }, 0).reference, false);
});

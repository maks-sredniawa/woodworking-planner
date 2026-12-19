import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart, partFromFile, storedWeight, totals, updatePart, weighedReferences } from '../docs/app/src/model.js';
import { hardwareList, joinParts, jointProblem, loadReading, runnerLoad, suggestSizes, updateJoint } from '../docs/app/src/joints.js';
import { parseProject, serialize } from '../docs/app/src/project.js';
import { lbToKg, massField, massText, parseMass, setUnits } from '../docs/app/src/format.js';

const INCH = 25.4;
const TRAY_KG = ((446 * 330 * 12) / 1e9) * 680;
const shelf = (fields = {}) => makePart({ name: 'Shelf', length: 508, width: 340, thickness: 18, pose: legacyPose('xzy'), species: 'birchPlywood', ...fields });
const tray = (fields = {}) => makePart({ name: 'Tray', length: 446, width: 330, thickness: 12, pose: legacyPose('xzy'), x: 31, y: 18, z: 10, species: 'birchPlywood', ...fields });
const batten = (name, x, fields = {}) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y: 18, ...fields });
const box = (fields = {}) => makePart({ name: 'TSTAK box', length: 440, width: 300, thickness: 180, pose: legacyPose('xzy'), x: 34, y: 30, z: 20, reference: true, ...fields });

function rack({ boxes = [box({ weight: 30 })], x = 0 } = {}) {
  const shift = (part) => ({ ...part, x: part.x + x });
  const parts = [shelf(), tray(), batten('Batten left', 0), batten('Batten right', 490), ...boxes].map(shift);
  let { project, joint } = joinParts({ name: 'Rack', parts, joints: [] }, 'runner', parts[1].id, parts[0].id);
  parts.slice(4).reduce((below, each) => {
    project = joinParts(project, 'rests', each.id, below.id).project;
    return each;
  }, parts[1]);
  return { project, runner: joint, tray: parts[1] };
}

function inUnits(id, work) {
  setUnits(id);
  try {
    return work();
  } finally {
    setUnits('mm');
  }
}

test('new runners are rated 45 kg a pair, and inch runners 100 lb', () => {
  assert.equal(rack().runner.load, 45);
  const base = makePart({ name: 'Shelf', length: 20 * INCH, width: 14 * INCH, thickness: 0.75 * INCH, pose: legacyPose('xzy') });
  const drawer = makePart({ name: 'Tray', length: 17 * INCH, width: 13 * INCH, thickness: 0.5 * INCH, pose: legacyPose('xzy'), x: 1.5 * INCH, y: 0.75 * INCH, z: INCH });
  const { joint } = joinParts({ name: 'Slot', parts: [base, drawer], joints: [] }, 'runner', drawer.id, base.id);
  assert.equal(joint.load, 45.359237);
  assert.equal(joint.load, lbToKg(100));
  assert.equal(inUnits('in16', () => massText(joint.load)), '100 lb');
  assert.equal(massText(joint.load), '45.4 kg');
});

test('a load rating is typed in kg, or in lb in inch projects, and either unit can be named', () => {
  assert.deepEqual(parseMass('25'), { kg: 25 });
  assert.deepEqual(parseMass('25.04'), { kg: 25 });
  assert.deepEqual(parseMass('100 lb'), { kg: 45.359237 });
  assert.deepEqual(parseMass(''), { empty: true });
  assert.deepEqual(parseMass('30 k', { typing: true }), { incomplete: true });
  assert.match(parseMass('heavy').error, /Enter a weight/);
  inUnits('in16', () => {
    assert.deepEqual(parseMass('100'), { kg: 45.359237 });
    assert.deepEqual(parseMass('30kg'), { kg: 30 });
    assert.equal(massField(45.359237), '100');
    assert.equal(massField(null), '');
  });
});

test('the load is the tray, everything resting on it and anything on hinges or runners it carries', () => {
  const { project, runner, tray: drawer } = rack();
  const load = runnerLoad(project, runner.id);
  assert.ok(Math.abs(load.kg - (TRAY_KG + 30)) < 1e-9);
  assert.deepEqual(load.unweighed, []);
  const front = makePart({ name: 'Front', length: 446, width: 100, thickness: 18, pose: legacyPose('xyz'), x: 31, y: 18, z: 340 });
  const glued = joinParts({ ...project, parts: [...project.parts, front] }, 'glue', front.id, drawer.id).project;
  const frontKg = ((446 * 100 * 18) / 1e9) * 510;
  assert.ok(Math.abs(runnerLoad(glued, runner.id).kg - (TRAY_KG + 30 + frontKg)) < 1e-9);
  const loose = { ...project, joints: project.joints.filter((joint) => joint.kind !== 'rests') };
  assert.ok(Math.abs(runnerLoad(loose, runner.id).kg - TRAY_KG) < 1e-9);
});

test('a reference piece counts by its own weight, not its wood, and 0 with none set', () => {
  const unknown = rack({ boxes: [box({ species: 'oak' })] });
  const load = runnerLoad(unknown.project, unknown.runner.id);
  assert.ok(Math.abs(load.kg - TRAY_KG) < 1e-9);
  assert.deepEqual(load.unweighed.map((part) => part.name), ['TSTAK box']);
});

test('runners carrying more than their rating are warned about, naming what has no weight', () => {
  const { project, runner } = rack();
  assert.equal(jointProblem(project, runner.id), null);
  assert.equal(jointProblem(updateJoint(project, runner.id, 'load', 31.3), runner.id), null);
  assert.equal(jointProblem(updateJoint(project, runner.id, 'load', 25), runner.id), 'Tray carries 31.2 kg; its runners are rated 25 kg.');
  assert.equal(jointProblem(updateJoint(project, runner.id, 'load', 31.2), runner.id), 'Tray carries 31.3 kg; its runners are rated 31.2 kg.');
  assert.equal(inUnits('in16', () => jointProblem(updateJoint(project, runner.id, 'load', lbToKg(50)), runner.id)), 'Tray carries 68.8 lb; its runners are rated 50 lb.');
  const one = rack({ boxes: [box({ weight: 30 }), box({ name: 'TSTAK VI box', y: 210, weight: null })] });
  assert.equal(jointProblem(updateJoint(one.project, one.runner.id, 'load', 25), one.runner.id), 'Tray carries 31.2 kg; its runners are rated 25 kg (TSTAK VI box has no weight set).');
  const two = rack({ boxes: [box(), box({ y: 210 })] });
  assert.equal(jointProblem(updateJoint(two.project, two.runner.id, 'load', 1), two.runner.id), 'Tray carries 1.2 kg; its runners are rated 1 kg (2 reference pieces have no weight set).');
});

test('the card reads the load as the warning does, rounded up only when over the rating and reading the same', () => {
  const reading = (load, { project, runner } = rack()) => loadReading(project, { ...runner, load });
  assert.deepEqual(['over', 'weighs', 'rated', 'missing'].map((key) => reading(31.2)[key]), [true, '31.3 kg', '31.2 kg', '']);
  assert.deepEqual(['over', 'weighs', 'rated'].map((key) => reading(31.3)[key]), [false, '31.2 kg', '31.3 kg']);
  assert.equal(reading(25).weighs, '31.2 kg');
  const one = rack({ boxes: [box({ weight: 30 }), box({ name: 'TSTAK VI box', y: 210, weight: null })] });
  assert.equal(reading(45, one).missing, ' (TSTAK VI box has no weight set)');
  const two = rack({ boxes: [box(), box({ y: 210 })] });
  assert.equal(reading(45, two).missing, ' (2 reference pieces have no weight set)');
});

test('the load check comes after the runners fit', () => {
  const { project, runner } = rack();
  const tight = { ...project, parts: project.parts.map((part) => (part.name === 'Batten right' ? { ...part, x: 486 } : part)) };
  assert.match(jointProblem(updateJoint(tight, runner.id, 'load', 25), runner.id), /^No room for the right runner/);
});

test('a load rating must be above 0 and at most 1000 kg, and Use suggested sizes keeps it', () => {
  const { project, runner } = rack();
  for (const bad of [0, -5, 1001, '', 'heavy', null]) assert.equal(updateJoint(project, runner.id, 'load', bad), null);
  const heavy = updateJoint(project, runner.id, 'load', 100);
  const changed = updateJoint(heavy, runner.id, 'length', 250);
  const suggested = suggestSizes(changed, runner.id).project.joints[0];
  assert.deepEqual([suggested.length, suggested.load], [300, 100]);
});

test('ratings that read differently are separate rows in the hardware list, and ones that read the same share one', () => {
  const first = rack();
  const second = rack({ x: 1000 });
  const both = {
    name: 'Two',
    parts: [...first.project.parts, ...second.project.parts],
    joints: [...first.project.joints, ...updateJoint(second.project, second.runner.id, 'load', 100).joints],
  };
  assert.deepEqual(hardwareList(both).map(({ item, size, load, count }) => [item, size, load, count]), [
    ['Full-extension drawer runner', [300], 45, 2],
    ['Full-extension drawer runner', [300], 100, 2],
    ['Screw', [3.5, 16], undefined, 24],
  ]);
  const twins = { ...both, joints: [...updateJoint(first.project, first.runner.id, 'load', 45.4).joints, ...updateJoint(second.project, second.runner.id, 'load', lbToKg(100)).joints] };
  assert.deepEqual(hardwareList(twins).map(({ item, count }) => [item, count]), [['Full-extension drawer runner', 4], ['Screw', 24]]);
  assert.deepEqual(inUnits('in16', () => hardwareList(twins).map(({ item, count }) => [item, count])), [['Full-extension drawer runner', 2], ['Full-extension drawer runner', 2], ['Screw', 24]]);
  const same = { ...both, joints: [...first.project.joints, ...second.project.joints] };
  assert.deepEqual(hardwareList(same).map(({ item, load, count }) => [item, load, count]), [['Full-extension drawer runner', 45, 4], ['Screw', undefined, 24]]);
});

test('a reference piece’s weight is optional, kept in kg, and stays out of the wood totals', () => {
  const plain = box();
  assert.equal(plain.weight, null);
  assert.equal(updatePart(plain, 'weight', 30).weight, 30);
  assert.equal(updatePart({ ...plain, weight: 30 }, 'weight', '').weight, null);
  assert.equal(updatePart({ ...plain, locked: true }, 'weight', 12.5).weight, 12.5);
  for (const bad of [0, -1, 1001, true, 'heavy']) assert.equal(updatePart(plain, 'weight', bad), null);
  const weighed = box({ weight: 30 });
  assert.deepEqual(totals([shelf(), weighed]), totals([shelf()]));
  assert.equal(storedWeight([shelf(), weighed, box()]), 30);
  assert.equal(weighedReferences([shelf(), box()]), false);
  assert.equal(weighedReferences([shelf(), weighed]), true);
  assert.equal(weighedReferences([shelf({ weight: 30 })]), false);
});

test('the rating and the weight are saved, at the current format version', () => {
  const { project, runner } = rack();
  const rated = updateJoint(project, runner.id, 'load', 100);
  const text = serialize(rated);
  assert.match(text, /"version": 17/);
  const data = JSON.parse(text);
  assert.equal(data.joints[0].load, 100);
  assert.equal(data.parts[4].weight, 30);
  const loaded = parseProject(text);
  assert.equal(loaded.joints[0].load, 100);
  assert.equal(loaded.parts[4].weight, 30);
  assert.equal(loaded.parts[0].weight, null);
  data.joints[0].load = 0;
  assert.throws(() => parseProject(JSON.stringify(data)), /Joint 1 has an invalid load\./);
  data.joints[0].load = 100;
  data.parts[4].weight = 'heavy';
  assert.throws(() => parseProject(JSON.stringify(data)), /Part 5 has an invalid weight\./);
});

test('older files open with runners rated 45 kg, or 100 lb for inch runners, and no weights', () => {
  const { project } = rack();
  const older = JSON.parse(serialize(project));
  older.version = 11;
  delete older.joints[0].load;
  for (const part of older.parts) delete part.weight;
  const loaded = parseProject(JSON.stringify(older));
  assert.equal(loaded.joints[0].load, 45);
  assert.ok(loaded.parts.every((part) => part.weight === null));
  assert.equal(partFromFile({ name: 'Old' }, 0).weight, null);

  const base = makePart({ name: 'Shelf', length: 20 * INCH, width: 14 * INCH, thickness: 0.75 * INCH, pose: legacyPose('xzy') });
  const drawer = makePart({ name: 'Tray', length: 17 * INCH, width: 13 * INCH, thickness: 0.5 * INCH, pose: legacyPose('xzy'), x: 1.5 * INCH, y: 0.75 * INCH, z: INCH });
  const inches = JSON.parse(serialize(joinParts({ name: 'Slot', parts: [base, drawer], joints: [] }, 'runner', drawer.id, base.id).project));
  inches.version = 9;
  delete inches.joints[0].load;
  assert.equal(parseProject(JSON.stringify(inches)).joints[0].load, lbToKg(100));
});

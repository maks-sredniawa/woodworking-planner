import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import { changeJoint, cutAllowances, hardwareList, joinParts, jointProblem, problemTexts, updateJoint } from '../docs/app/src/joints.js';
import { buildSteps } from '../docs/app/src/build.js';
import { setUnits } from '../docs/app/src/format.js';

const flat = (name, length, width, thickness, at, fields = {}) => makePart({ name, length, width, thickness, pose: legacyPose('xzy'), species: 'birchPlywood', ...at, ...fields });
const upright = (name, x, fields = {}) => makePart({ name, length: 900, width: 340, thickness: 18, pose: legacyPose('yzx'), species: 'birchPlywood', x, ...fields });
const batten = (name, x, y = 418) => makePart({ name, length: 340, width: 45, thickness: 18, pose: legacyPose('zyx'), x, y });
const PINS = [['Shelf', 'shelfPins', 'Side left'], ['Shelf', 'shelfPins', 'Side right']];
const SLOT = [['Batten left', 'screws', 'Shelf'], ['Batten right', 'screws', 'Shelf'], ['Tray', 'runner', 'Shelf'], ['Box', 'rests', 'Tray']];
const TIPS = 'Shelf only sits on its pins, so pulling Tray out more than 142 mm tips it. Fix Shelf to the back or a side.';

function build(parts, joints) {
  return joints.reduce((project, [part, kind, to]) => {
    const id = (name) => parts.find((each) => each.name === name).id;
    const { project: joined, error } = joinParts(project, kind, id(part), id(to));
    assert.equal(error, undefined);
    return joined;
  }, { name: 'Rack', parts, joints: [] });
}

const slotParts = ({ weight = 30, shelf = {}, y = 400 } = {}) => [
  flat('Shelf', 508, 340, 18, { x: 18, y }, shelf),
  batten('Batten left', 18, y + 18),
  batten('Batten right', 508, y + 18),
  flat('Tray', 446, 330, 12, { x: 49, y: y + 18, z: 10 }),
  flat('Box', 440, 320, 180, { x: 52, y: y + 30, z: 10 }, { reference: true, weight }),
];

function pinned({ extra = [], joints = [], ...options } = {}) {
  return build([upright('Side left', 0), upright('Side right', 526), ...slotParts(options), ...extra], [...PINS, ...SLOT, ...joints]);
}

const runnerOf = (project, name = 'Tray') => project.joints.find((joint) => joint.kind === 'runner' && project.parts.find((part) => part.id === joint.part).name === name);
const warning = (project, name) => jointProblem(project, runnerOf(project, name).id);

function inUnits(id, work) {
  setUnits(id);
  try {
    return work();
  } finally {
    setUnits('mm');
  }
}

test('a loaded tray on a shelf that only sits on its pins tips it once the weight passes the front pins', () => {
  const tray = (446 * 330 * 12 * 680) / 1e9;
  const rest = ((506 * 340 * 18 * 680) + 2 * (340 * 45 * 18 * 510)) / 1e9;
  const front = 340 - 37;
  const centre = (30 * 170 + tray * 175) / (30 + tray);
  const tipsAt = front - centre + (rest * (front - 170)) / (30 + tray);
  assert.equal(Math.floor(tipsAt), 142);
  assert.equal(warning(pinned()), TIPS);
});

test('a tray that stops short of the tipping point gives no warning', () => {
  const project = pinned();
  const short = updateJoint(project, runnerOf(project).id, 'length', 140);
  assert.equal(warning(short), null);
  const longer = updateJoint(project, runnerOf(project).id, 'length', 180);
  assert.equal(warning(longer), TIPS);
  assert.equal(warning(updateJoint(longer, runnerOf(longer).id, 'extension', 'threeQuarter')), null);
});

test('a light tray does not tip a heavy shelf', () => {
  assert.equal(warning(pinned({ weight: 0.5, shelf: { reference: true, weight: 25 } })), null);
  assert.match(warning(pinned({ weight: 30, shelf: { reference: true, weight: 25 } })), /tips it/);
});

test('what rests on the shelf holds it down', () => {
  const anvil = flat('Anvil', 508, 200, 40, { x: 18, y: 463 }, { reference: true, weight: 60 });
  const light = { weight: 3, extra: [anvil] };
  assert.match(warning(pinned(light)), /tips it/);
  assert.equal(warning(pinned({ ...light, joints: [['Anvil', 'rests', 'Batten left']] })), null);
});

test('each drawer is judged alone, with the others on the shelf pushed in', () => {
  const parts = [
    upright('Side left', 0),
    upright('Side right', 526),
    flat('Shelf', 508, 340, 18, { x: 18, y: 400 }),
    batten('Batten left', 18),
    batten('Batten middle', 262),
    batten('Batten right', 508),
    flat('Tray', 200, 330, 12, { x: 49, y: 418, z: 10 }, { reference: true, weight: 20 }),
    flat('Other tray', 202, 330, 12, { x: 293, y: 418, z: 10 }, { reference: true, weight: 20 }),
  ];
  const project = build(parts, [...PINS, ...['left', 'middle', 'right'].map((side) => [`Batten ${side}`, 'screws', 'Shelf']), ['Tray', 'runner', 'Shelf'], ['Other tray', 'runner', 'Shelf']]);
  const alone = warning(project);
  assert.match(alone, /more than 27\d mm tips it/);
  assert.equal(warning(updateJoint(project, runnerOf(project, 'Other tray').id, 'open', 250)), alone);
});

test('a load with no weight set is taken as heavy, and the warning says the weight is not known', () => {
  assert.equal(
    warning(pinned({ weight: null })),
    'Shelf only sits on its pins, so pulling Tray out more than 133 mm can tip it (Box has no weight set). Fix Shelf to the back or a side.',
  );
  const project = pinned({ weight: null });
  assert.equal(warning(updateJoint(project, runnerOf(project).id, 'length', 130)), null);
  const unknownShelf = pinned({ shelf: { reference: true, weight: null } });
  assert.match(warning(unknownShelf), /can tip it \(Shelf has no weight set\)\./);
});

test('one proper fixing to a piece outside the shelf is enough to stop the warning', () => {
  const back = makePart({ name: 'Back', length: 900, width: 544, thickness: 6, pose: '+y-x+z', species: 'birchPlywood', z: -6 });
  const nailed = [['Back', 'nails', 'Side left'], ['Back', 'nails', 'Side right']];
  assert.equal(warning(pinned({ extra: [back], joints: nailed })), TIPS);
  assert.equal(warning(pinned({ extra: [back], joints: [...nailed, ['Back', 'screws', 'Shelf']] })), null);
  assert.equal(warning(pinned({ extra: [back], joints: [...nailed, ['Back', 'rests', 'Shelf']] })), TIPS);
  const project = pinned();
  const [pin] = project.joints;
  const screwed = joinParts({ ...project, joints: project.joints.slice(1) }, 'screws', pin.part, pin.to).project;
  assert.equal(warning(screwed), null);
});

test('a shelf or cabinet standing on the floor by itself is left out', () => {
  assert.equal(warning(build(slotParts({ y: 0 }), SLOT)), null);
  const box = flat('Crate', 200, 340, 400, { x: 526, y: 0 });
  assert.equal(warning(build([...slotParts({ y: 0 }), box], [...SLOT, ['Shelf', 'rests', 'Crate']])), null);
});

test('a part that only rests on another tips over the edge of where they meet', () => {
  const table = (width) => flat('Table', 800, width, 30, { x: 0, y: 0 });
  const onTable = (width) => build([table(width), ...slotParts({ y: 30 })], [['Shelf', 'rests', 'Table'], ...SLOT]);
  assert.equal(warning(onTable(300)), 'Shelf only rests on Table, so pulling Tray out more than 139 mm tips it. Fix Shelf to Table.');
  assert.equal(warning(onTable(600)), 'Shelf only rests on Table, so pulling Tray out more than 182 mm tips it. Fix Shelf to Table.');
  const rail = (name, z) => flat(name, 508, 40, 30, { x: 18, y: 0, z });
  const onRails = build([rail('Back rail', 0), rail('Front rail', 260), ...slotParts({ y: 30 })], [['Shelf', 'rests', 'Back rail'], ['Front rail', 'rests', 'Shelf'], ...SLOT]);
  assert.equal(warning(onRails), 'Shelf only rests on other pieces, so pulling Tray out more than 139 mm tips it. Fix Shelf to one of them.');
});

test('sliding sideways is judged against the support on that side', () => {
  const parts = [
    upright('Side left', 0),
    flat('Shelf', 508, 340, 18, { x: 18, y: 400 }),
    makePart({ name: 'Batten back', length: 508, width: 45, thickness: 18, pose: legacyPose('xyz'), x: 18, y: 418 }),
    makePart({ name: 'Batten front', length: 508, width: 45, thickness: 18, pose: legacyPose('xyz'), x: 18, y: 418, z: 322 }),
    flat('Tray', 440, 278.6, 12, { x: 80, y: 418, z: 30.7 }),
  ];
  const joints = [['Shelf', 'shelfPins', 'Side left'], ['Batten back', 'screws', 'Shelf'], ['Batten front', 'screws', 'Shelf'], ['Tray', 'runner', 'Shelf']];
  const sideways = (project, direction) => updateJoint(project, runnerOf(project).id, 'direction', direction);
  assert.equal(warning(sideways(build(parts, joints), '+x')), 'Shelf only sits on its pins, so pulling Tray out tips it. Fix Shelf to the back or a side.');
  const both = build([...parts, upright('Side right', 526)], [...joints, ['Shelf', 'shelfPins', 'Side right']]);
  assert.equal(warning(sideways(both, '-x')), null);
  const loaded = { ...both, parts: both.parts.map((part) => (part.name === 'Tray' ? { ...part, reference: true, weight: 40 } : part)) };
  assert.match(warning(sideways(loaded, '+x')), /more than 2\d\d mm tips it/);
});

test('a shaped load is weighed at its true centre, not the middle of its box', () => {
  const wedge = (pose) => {
    const project = pinned();
    return { ...project, parts: project.parts.map((part) => (part.name === 'Box' ? { ...makePart({ shape: 'triangle', name: 'Box', length: 440, width: 320, thickness: 180, pose, x: 52, y: 430, z: 10, reference: true, weight: 30 }), id: part.id } : part)) };
  };
  const least = (project) => Number(warning(project).match(/more than (\d+) mm/)[1]);
  assert.ok(Math.abs(Math.abs(least(wedge('+x+z-y')) - least(wedge('+x-z+y'))) - (320 / 3) * (30 / 31.2)) < 2);
});

test('pulling the tray out does not change the warning', () => {
  const project = pinned();
  const { project: out } = changeJoint(project, runnerOf(project).id, 'open', 200);
  assert.equal(runnerOf(out).open, 200);
  assert.equal(warning(out), TIPS);
});

test('the runners fitting and their load rating come first', () => {
  const project = pinned();
  assert.equal(warning(updateJoint(project, runnerOf(project).id, 'load', 25)), 'Tray carries 31.2 kg; its runners are rated 25 kg.');
  assert.match(warning(updateJoint(project, runnerOf(project).id, 'length', 400)), /longer than Tray is deep/);
});

test('in inches the distance reads as a fraction', () => {
  assert.equal(
    inUnits('in16', () => warning(pinned())),
    'Shelf only sits on its pins, so pulling Tray out more than 5\u00a05/8 in tips it. Fix Shelf to the back or a side.',
  );
});

test('the card’s summary says the first sentence', () => {
  const project = pinned();
  assert.equal(problemTexts(project, runnerOf(project).id).first, 'Shelf only sits on its pins, so pulling Tray out more than 142 mm tips it');
});

test('the warning leaves the project, its sizes, hardware and steps as they were', () => {
  const project = pinned();
  const { id } = runnerOf(project);
  const short = updateJoint(project, id, 'length', 140);
  const steps = (each) => buildSteps(each).length;
  assert.notEqual(jointProblem(project, id), null);
  assert.equal(jointProblem(short, id), null);
  assert.deepEqual(cutAllowances(project), cutAllowances(short));
  assert.equal(steps(project), steps(short));
  assert.equal(hardwareList(project).length, hardwareList(short).length);
});

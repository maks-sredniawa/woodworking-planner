import { test } from 'node:test';
import assert from 'node:assert/strict';
import { legacyPose, makePart } from '../docs/app/src/model.js';
import { hardwareList, hardwarePieces, joinParts, jointProblem, pinHoleDepth, pinRow, shelfPinHoles, updateJoint } from '../docs/app/src/joints.js';
import { setUnits } from '../docs/app/src/format.js';
import { buildSteps } from '../docs/app/src/build.js';
import { faceDrawing } from '../docs/app/src/facedrawing.js';

const INCH = 25.4;
const SIDE = { length: 1600, width: 340, thickness: 18, pose: legacyPose('yzx') };
const side = (name, x = 0, fields = {}) => makePart({ name, ...SIDE, x, ...fields });
const shelf = (name, y, fields = {}) => makePart({ name, length: 510, width: 340, thickness: 18, pose: legacyPose('xzy'), x: 18, y, ...fields });

function join(project, kind, a, b) {
  const result = joinParts(project, kind, a.id, b.id);
  assert.equal(result.error, undefined, `${kind} ${a.name} to ${b.name}`);
  return result.project;
}

const built = (parts, joints) => joints.reduce((project, [kind, a, b]) => join(project, kind, a, b), { name: 'Built', parts, joints: [] });

function shelved(...heights) {
  const [left, right] = [side('Side left'), side('Side right', 528)];
  const shelves = heights.map((y, i) => shelf(`Shelf ${i + 1}`, y));
  return built([left, right, ...shelves], shelves.flatMap((board) => [['shelfPins', board, left], ['shelfPins', board, right]]));
}

const prepOf = (project) => buildSteps(project).find((step) => step.prep);
const jobs = (project) => prepOf(project).prep.entries.flatMap((entry) => entry.jobs.map(({ say, detail }) => [say, detail].map((text) => text.replace(/\u00a0/g, ' '))));
const everyPin = (project, change) => ({ ...project, joints: project.joints.map((joint) => (joint.kind === 'shelfPins' ? { ...joint, ...change(joint) } : joint)) });

test('a project with nothing to drill or cut has no preparation step', () => {
  const [left, board] = [side('Side'), shelf('Shelf', 400)];
  const screwed = built([left, board], [['screws', board, left]]);
  assert.equal(prepOf(screwed), undefined);
  assert.deepEqual(buildSteps(screwed).map((step) => step.number), [1, 2]);
});

test('shelf pin holes are drilled first, said once for both sides, with their heights and insets', () => {
  const project = shelved(352, 576, 800, 1024, 1248);
  const [first, ...rest] = buildSteps(project);
  assert.ok(first.prep && rest.every((step) => !step.prep));
  assert.deepEqual([first.number, rest[0].number], [1, 2]);
  assert.deepEqual(first.lines, ['Drill these while the pieces lie flat.']);
  assert.deepEqual(jobs(project), [
    ['Drill 10 shelf pin holes ⌀5 mm, 8 mm deep, in the inside face of each of Side left and Side right.', '37 mm from the front and back edges, at 349.5, 573.5, 797.5, 1021.5 and 1245.5 mm from the bottom end.'],
  ]);
  assert.equal(first.prep.entries.length, 1);
  assert.equal(first.prep.entries[0].caption, 'Side left, inside face. The inside face of Side right is its mirror image.');
  assert.equal(first.prep.tally, '20 holes');
  assert.deepEqual(first.tools, ['Drill/driver', 'Drill bit ⌀5 mm with a depth stop at 8 mm']);
  assert.deepEqual([first.adds, first.pieces, first.joints, first.hardware], [[], [], [], []]);
  assert.deepEqual(first.shown.map((id) => project.parts.find((part) => part.id === id).name), ['Side left', 'Side right']);
  assert.ok(rest.every((step) => !step.tools.some((tool) => tool.startsWith('Drill bit'))));
});

test('the holes to drill are where the pins are drawn', () => {
  const project = shelved(352, 800);
  const pins = hardwarePieces(project).filter((piece) => piece.type === 'pin');
  const holes = shelfPinHoles(project);
  assert.equal(pins.length, holes.length);
  pins.forEach((pin, i) => {
    assert.equal(holes[i].owner, pin.owner);
    assert.deepEqual(holes[i].centre.slice(1), pin.from.slice(1));
  });
});

test('rows of extra holes at one spacing join into one row, drilled once, and are said briefly', () => {
  const extras = { 352: [2, 6], 576: [0, 6], 800: [0, 6], 1024: [0, 6], 1248: [0, 4] };
  const plain = shelved(...Object.keys(extras).map(Number));
  const heightOf = (joint) => plain.parts.find((part) => part.id === joint.part).y;
  const project = everyPin(plain, (joint) => ({ holesBelow: extras[heightOf(joint)][0], holesAbove: extras[heightOf(joint)][1] }));
  assert.deepEqual(jobs(project), [
    ['Drill 70 shelf pin holes ⌀5 mm, 8 mm deep, in the inside face of each of Side left and Side right.', '2 rows, 37 mm from the front and back edges. In each row: 35 holes every 32 mm, from 285.5 to 1373.5 mm, measured from the bottom end.'],
  ]);
  assert.deepEqual(hardwareList(project), hardwareList(plain));
  const drawn = faceDrawing(prepOf(project).prep.entries[0].face, { width: 280, most: 120 });
  const texts = drawn.marks.flatMap(({ text }) => text ?? []);
  assert.equal(drawn.marks.filter((mark) => mark.tag === 'circle').length, 70);
  for (const said of ['35 per row, every 32', '285.5', '1373.5', '1600', '340', '37', 'bottom end', 'top end', 'front edge']) assert.ok(texts.includes(said), said);
});

test('holes at mixed spacings keep the single ones apart from the rows', () => {
  const project = shelved(352, 1000);
  const [low] = project.joints;
  const only = { ...project, joints: project.joints.map((joint) => (joint.part === low.part ? { ...joint, holesAbove: 5 } : joint)) };
  assert.equal(jobs(only)[0][1], '2 rows, 37 mm from the front and back edges. In each row: 6 holes every 32 mm, from 349.5 to 509.5 mm, then a hole at 997.5 mm, measured from the bottom end.');
});

test('sides drilled differently are said apart', () => {
  const project = shelved(352);
  const uneven = updateJoint(project, project.joints[0].id, 'holesAbove', 2);
  const said = jobs(uneven);
  assert.deepEqual(said.map(([say]) => say), [
    'Drill 6 shelf pin holes ⌀5 mm, 8 mm deep, in the inside face of Side left.',
    'Drill 2 shelf pin holes ⌀5 mm, 8 mm deep, in the inside face of Side right.',
  ]);
});

test('a divider with shelves on both sides is drilled in its left and its right face', () => {
  const [left, middle, right] = [side('Side left'), side('Divider', 528), side('Side right', 1056)];
  const [one, two] = [shelf('Shelf one', 400), shelf('Shelf two', 700, { x: 546 })];
  const project = built([left, middle, right, one, two], [['shelfPins', one, left], ['shelfPins', one, middle], ['shelfPins', two, middle], ['shelfPins', two, right]]);
  assert.deepEqual(jobs(project).map(([say]) => say.replace(/^.+ deep, in /, '')), [
    'each of 2 faces: the inside face of Side left and the left face of Divider.',
    'each of 2 faces: the right face of Divider and the inside face of Side right.',
  ]);
});

test('each drawing is the face as seen from outside it, with the bottom end on the left', () => {
  const project = shelved(352);
  const uneven = updateJoint(project, project.joints[0].id, 'holesAbove', 2);
  const tops = prepOf(uneven).prep.entries.map(({ face }) => faceDrawing(face, { width: 280, most: 120 }).marks.filter((mark) => mark.class === 'name').map(({ text }) => text));
  assert.deepEqual(tops, [['bottom end', 'top end', 'front edge'], ['bottom end', 'top end', 'back edge']]);
});

test('dowel holes, dados and pocket holes are prepared too, each with its tools', () => {
  const [left, right] = [side('Side left', 0, { length: 800, width: 300 }), side('Side right', 582, { length: 800, width: 300 })];
  const board = (name, y) => makePart({ name, length: 564, width: 300, thickness: 18, pose: legacyPose('xzy'), x: 18, y });
  const [bottom, middle, top] = [board('Bottom', 0), board('Middle', 400), board('Top', 782)];
  const both = (kind, piece) => [left, right].map((wall) => [kind, piece, wall]);
  const project = built([left, right, bottom, middle, top], [...both('dado', bottom), ...both('pocketScrews', middle), ...both('dowels', top)]);
  assert.deepEqual(prepOf(project).lines, ['Drill and cut these while the pieces lie flat.']);
  assert.equal(prepOf(project).prep.tally, '24 holes, 6 pocket holes, 2 dados');
  assert.deepEqual(jobs(project), [
    ['Drill 6 dowel holes ⌀8 mm, 12 mm deep, in the inside face of each of Side left and Side right.', '9 mm from the top end: 6 holes every 50 mm, from 25 to 275 mm, measured from the front edge.'],
    ['Cut a dado 18 mm wide, 6 mm deep, in the inside face of each of Side left and Side right.', '0 to 18 mm from the bottom end.'],
    ['Drill 6 dowel holes ⌀8 mm, 28 mm deep, in each end of Top.', 'In the middle, 9 mm from the top and bottom faces: 6 holes every 50 mm, from 25 to 275 mm, measured from the front edge.'],
    ['Drill 6 pocket holes for screws 4 × 32 in the bottom face of Middle.', 'At each end, 25, 150 and 275 mm from the front edge.'],
  ]);
  const steps = buildSteps(project);
  assert.deepEqual([...steps[0].tools].sort(), ['Dowel jig', 'Drill bit ⌀8 mm with a depth stop', 'Drill/driver', 'Pocket-hole jig', 'Router or table saw for the dado']);
  assert.deepEqual([...new Set(steps.slice(1).flatMap((step) => step.tools))].sort(), ['Clamps', 'Drill/driver']);
  assert.deepEqual(steps.flatMap((step) => step.joints).sort(), project.joints.map((joint) => joint.id).sort());
  const total = (rows) => rows.reduce((sum, row) => sum + (row.count ?? 0), 0);
  assert.equal(steps.reduce((sum, step) => sum + total(step.hardware), 0), total(hardwareList(project)));
});

function table() {
  const leg = (name, x, z) => makePart({ name, length: 720, width: 45, thickness: 45, pose: legacyPose('yzx'), x, z });
  const rail = (name, z) => makePart({ name, length: 910, width: 90, thickness: 22, pose: legacyPose('xyz'), x: 45, y: 630, z });
  const legs = [leg('Leg', 0, 0), leg('Leg', 955, 0), leg('Leg', 0, 555), leg('Leg', 955, 555)];
  const rails = [rail('Rail back', 10), rail('Rail front', 568)];
  return built([...legs, ...rails], rails.flatMap((each, i) => [['tenon', each, legs[2 * i]], ['tenon', each, legs[2 * i + 1]]]));
}

test('mortises at the back and at the front are said apart, each with its own positions', () => {
  const project = table();
  assert.deepEqual(jobs(project), [
    [
      'Cut a mortise 70 × 7 mm, 30 mm deep, in each of 2 faces: the right face of Leg (back left) and the left face of Leg (back right).',
      '640 to 710 mm from the bottom end, and 20.5 to 27.5 mm from the front edge.',
    ],
    [
      'Cut a mortise 70 × 7 mm, 30 mm deep, in each of 2 faces: the right face of Leg (front left) and the left face of Leg (front right).',
      '640 to 710 mm from the bottom end, and 17.5 to 24.5 mm from the front edge.',
    ],
    ['Cut a tenon 30 mm long, 70 × 7 mm, on each end of Rail back and Rail front.', '10 to 80 mm from the bottom edge, and 7.5 to 14.5 mm from the front face.'],
  ]);
  assert.deepEqual(prepOf(project).prep.entries.map(({ caption }) => caption), [
    'Leg (back left), right face. The left face of Leg (back right) is its mirror image.',
    'Leg (front left), right face. The left face of Leg (front right) is its mirror image.',
    'Rail back, left end. The left end of Rail front is the same. The right end of each of Rail back and Rail front is its mirror image.',
  ]);
  assert.deepEqual(prepOf(project).tools, ['Tenon saw', 'Chisel']);
});

test('positions are measured on the piece as it is cut, tenons and shelf gaps included', () => {
  const project = table();
  const rail = project.parts.find((part) => part.name === 'Rail back');
  const [left, right] = [side('Low left', 0, { x: 200, y: 0, length: 630, width: 45 }), shelf('Cleat', 400, { x: 218, length: 300, width: 45 })];
  const pinned = join({ ...project, parts: [...project.parts, left, right] }, 'shelfPins', right, left);
  const upright = makePart({ name: 'Upright', length: 200, width: 45, thickness: 18, pose: legacyPose('yzx'), x: 400, y: 418, z: 0 });
  const housed = join({ ...pinned, parts: [...pinned.parts, upright] }, 'dado', upright, right);
  const detail = jobs(housed).find(([say]) => say.startsWith('Cut a dado'))[1];
  assert.equal(detail, '181 to 199 mm from the left end.');
  assert.equal(rail.length, 910);
});

test('a reference piece is never prepared, but the side that takes its pins is', () => {
  const project = shelved(352);
  const owned = (name) => ({ ...project, parts: project.parts.map((part) => (part.name === name ? { ...part, reference: true } : part)) });
  assert.deepEqual(jobs(owned('Side right')).map(([say]) => say), ['Drill 2 shelf pin holes ⌀5 mm, 8 mm deep, in the right face of Side left.']);
  assert.match(jobs(owned('Shelf 1'))[0][0], /in the inside face of each of Side left and Side right\.$/);
});

test('a joint whose holes cannot be placed keeps its drill in the step that fits it', () => {
  const project = shelved(352);
  const apart = { ...project, parts: project.parts.map((part) => (part.name === 'Shelf 1' ? { ...part, y: 3 } : part)) };
  assert.equal(prepOf(apart), undefined);
  assert.ok(buildSteps(apart).some((step) => step.tools.includes('Drill bit ⌀5 mm with a depth stop at 8 mm')));
});

test('a saved move still counts steps of the assembly, not the preparation step', () => {
  const project = shelved(352, 800);
  const upper = project.parts.find((part) => part.name === 'Shelf 2');
  const moved = { ...project, buildMoves: { [upper.id]: -5 } };
  const steps = buildSteps(moved);
  assert.ok(steps[0].prep);
  assert.ok(steps[1].adds.includes(upper.id));
  assert.equal(steps[1].pieces.find((piece) => piece.id === upper.id).move.earlier, false);
});

test('in inches the step speaks inches, and an inch row is spaced 1 1/4 in', () => {
  const inches = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, Math.round(value * INCH * 1e5) / 1e5]));
  const left = makePart({ name: 'Side', pose: legacyPose('yzx'), ...inches({ length: 72, width: 11.25, thickness: 0.75 }) });
  const board = makePart({ name: 'Shelf', pose: legacyPose('xzy'), ...inches({ length: 30, width: 11.25, thickness: 0.75, x: 0.75, y: 20 }) });
  const project = everyPin(built([left, board], [['shelfPins', board, left]]), () => ({ holesAbove: 3, holesBelow: 3 }));
  setUnits('in16');
  try {
    assert.deepEqual(jobs(project), [
      ['Drill 14 shelf pin holes ⌀1/4 in, 5/16 in deep, in the right face of Side.', '2 rows, 1 1/2 in from the front and back edges. In each row: 7 holes every 1 1/4 in, from 16 1/8 to 23 5/8 in, measured from the bottom end.'],
    ]);
    assert.deepEqual(prepOf(project).tools, ['Drill/driver', 'Drill bit ⌀1/4 in with a depth stop at 5/16 in']);
  } finally {
    setUnits('mm');
  }
});

test('every figure of a drawing stays inside it, at the narrowest card and in print', () => {
  for (const project of [shelved(352, 576, 800), table()]) {
    for (const { face } of prepOf(project).prep.entries) {
      for (const size of [{ width: 240, most: 120 }, { width: 340, most: 80 }, { width: 680, most: 130 }]) {
        const { width, height, marks } = faceDrawing(face, size);
        assert.equal(width, size.width);
        for (const { tag, x, y, width: wide = 0, height: high = 0, cx = 0, cy = 0, r = 0 } of marks) {
          if (tag === 'rect') assert.ok(x >= 0 && y >= 0 && x + wide <= width && y + high <= height);
          if (tag === 'circle') assert.ok(cx - r >= 0 && cy - r >= 0 && cx + r <= width && cy + r <= height);
        }
      }
    }
  }
});

function bay(...boards) {
  const uprights = [side('Left', 0), side('Div', 528), side('Right', 1056)];
  const shelves = boards.map(({ name, right, ...fields }) => shelf(name, 400, { ...(right ? { x: 546 } : {}), ...fields }));
  const pairs = boards.flatMap(({ right }, i) => (right ? [1, 2] : [0, 1]).map((upright) => ['shelfPins', shelves[i], uprights[upright]]));
  return built([...uprights, ...shelves], pairs);
}
const captions = (project) => prepOf(project).prep.entries.map(({ caption }) => caption);
const notesOf = (project) =>
  prepOf(project).prep.entries.map(({ face }) => faceDrawing(face, { width: 420, most: 120 }).marks.filter((mark) => mark.class === 'note').map(({ text }) => text.replace(/\u00a0/g, ' ')).join(' '));

test('the two faces of a divider drilled at different edges are said apart, each from its own edge', () => {
  const project = bay({ name: 'Back shelf', width: 200 }, { name: 'Front shelf', width: 200, z: 140, right: true });
  assert.deepEqual(jobs(project), [
    ['Drill 2 shelf pin holes ⌀5 mm, 8 mm deep, in each of 2 faces: the inside face of Left and the left face of Div.', '37 mm from the back edge and 163 mm from the back edge, at 397.5 mm from the bottom end.'],
    ['Drill 2 shelf pin holes ⌀5 mm, 8 mm deep, in each of 2 faces: the right face of Div and the inside face of Right.', '163 mm from the front edge and 37 mm from the front edge, at 397.5 mm from the bottom end.'],
  ]);
  assert.deepEqual(captions(project), ['Left, inside face. The left face of Div is its mirror image.', 'Div, right face. The inside face of Right is its mirror image.']);
});

test('a divider with level shelves on both sides is captioned face by face', () => {
  const project = bay({ name: 'One' }, { name: 'Two', right: true });
  assert.deepEqual(jobs(project), [
    ['Drill 2 shelf pin holes ⌀5 mm, 8 mm deep, in each of 4 faces: the inside face of each of Left and Right and both faces of Div.', '37 mm from the front and back edges, at 397.5 mm from the bottom end.'],
  ]);
  assert.deepEqual(captions(project), ['Left, inside face. The right face of Div is the same. The left face of Div and the inside face of Right are its mirror image.']);
});

test('a piece drilled at the other edge than a divider is not called the same', () => {
  const uprights = [side('Div', 0), side('Left', -528), side('Right', 528), side('Far', 1056)];
  const boards = [shelf('One', 400, { x: -510, width: 200 }), shelf('Two', 400, { width: 200 }), shelf('Three', 400, { x: 546, width: 200, z: 140 })];
  const project = built([...uprights, ...boards], [['shelfPins', boards[0], uprights[0]], ['shelfPins', boards[1], uprights[0]], ['shelfPins', boards[2], uprights[3]]]);
  assert.deepEqual(captions(project), ['Div, left face. The right face of Div is its mirror image.', 'Far, inside face.']);
});

test('the drawing counts the holes of each row on its own', () => {
  const mixed = everyPin(shelved(352), () => ({ holesAbove: 13 }));
  const narrow = { ...mixed, parts: [...mixed.parts, shelf('Narrow', 1000, { width: 200 })] };
  const both = everyPin(['Side left', 'Side right'].reduce((project, name) => join(project, 'shelfPins', narrow.parts.at(-1), project.parts.find((part) => part.name === name)), narrow), (joint) => ({ holesAbove: joint.part === narrow.parts.at(-1).id ? 11 : 13 }));
  assert.match(notesOf(both)[0], /^14 per row, every 32 12 per row, every 32$/);
  const offset = shelved(352);
  const second = shelf('Second', 368, { width: 150, z: 190 });
  const first = { ...offset, parts: [...offset.parts.map((part) => (part.name === 'Shelf 1' ? { ...part, width: 150 } : part)), second] };
  const staggered = everyPin(['Side left', 'Side right'].reduce((project, name) => join(project, 'shelfPins', second, project.parts.find((part) => part.name === name)), first), () => ({ holesAbove: 8 }));
  assert.equal(notesOf(staggered)[0], '9 per row, every 32, rows 227 and 303 from the front edge 9 per row, every 32, rows 37 and 113 from the front edge');
});

test('shelves that share holes get one depth, the shallower, and the pins are drawn that deep', () => {
  const plain = shelved(352, 576);
  const deep = plain.parts.find((part) => part.name === 'Shelf 2').id;
  const set = everyPin(plain, (joint) => (joint.part === deep ? { length: 24, depth: 12 } : { holesAbove: 7 }));
  const [shallow, shared] = [set.joints.find((joint) => joint.part !== deep), set.joints.find((joint) => joint.part === deep)];
  assert.deepEqual([pinHoleDepth(set, shallow), pinHoleDepth(set, shared), pinRow(set, shared).like], [8, 8, shallow.id]);
  assert.equal(jobs(set).length, 1);
  assert.match(jobs(set)[0][0], /^Drill 16 shelf pin holes ⌀5 mm, 8 mm deep/);
  assert.deepEqual(prepOf(set).tools, ['Drill/driver', 'Drill bit ⌀5 mm with a depth stop at 8 mm']);
  const pin = hardwarePieces(set).find((piece) => piece.joint === shared.id && piece.type === 'pin');
  assert.deepEqual([pin.from[0], pin.to[0]], [10, 34]);
  const apart = everyPin(plain, (joint) => (joint.part === deep ? { length: 24, depth: 12 } : {}));
  assert.equal(pinHoleDepth(apart, shared), 12);
  assert.deepEqual(jobs(apart).map(([say]) => say.match(/, (\d+) mm deep/)[1]), ['8', '12']);
});

test('holes from the two faces of a divider never meet: extra ones are left out and the pins’ own are warned about', () => {
  const thin = (thickness, change) => {
    const uprights = [side('Left', 0), side('Div', 528, { thickness }), side('Right', 1028 + thickness)];
    const boards = [shelf('One', 400), shelf('Two', 400, { x: 528 + thickness, length: 500 })];
    return everyPin(built([...uprights, ...boards], boards.flatMap((board, i) => [['shelfPins', board, uprights[i]], ['shelfPins', board, uprights[i + 1]]])), change);
  };
  const onDiv = (project) => project.joints.filter((joint) => project.parts.find((part) => part.id === joint.to).name === 'Div');
  const meeting = thin(12, () => ({ holesAbove: 5 }));
  assert.deepEqual(onDiv(meeting).map((joint) => pinRow(meeting, joint).holesAbove.through), [0, 5]);
  for (const joint of onDiv(meeting)) assert.match(jointProblem(meeting, joint.id), /^The holes \(6\) meet a hole or cut in the other face of Div \(12 thick\), or leave less than 2 mm of wood before it\./);
  const clear = thin(18, () => ({ holesAbove: 5 }));
  assert.ok(onDiv(clear).every((joint) => pinRow(clear, joint).holesAbove.through === 0 && jointProblem(clear, joint.id) === null));
  const barely = thin(18, () => ({ holesAbove: 5, depth: 8.1 }));
  assert.ok(onDiv(barely).every((joint) => jointProblem(barely, joint.id) !== null));
});

test('extra holes keep 2 mm of wood to a dado, a mortise, dowel holes and other pin holes', () => {
  const left = side('Side left');
  const clashes = (kind, other, y = 400) => {
    const board = shelf('Shelf', y);
    const project = built([left, board, other], [['shelfPins', board, left], [kind, other, left]]);
    const more = { ...project, joints: project.joints.map((joint) => (joint.part === board.id ? { ...joint, holesAbove: 5 } : joint)) };
    return pinRow(more, more.joints[0]).holesAbove.clash;
  };
  const other = (y, fields = {}) => shelf('Other', y, fields);
  assert.deepEqual([465, 466, 485].map((y) => clashes('dado', other(y))), [1, 0, 1]);
  assert.deepEqual([0, 12].map((z) => clashes('dowels', other(485, { z }))), [0, 1]);
  assert.equal(clashes('dowels', other(1600, { x: 0, z: 12 }), 1550), 1);
  assert.deepEqual([490, 488].map((y) => clashes('tenon', other(y, { width: 60, z: 20 }))), [1, 1]);
  assert.deepEqual([435, 439].map((y) => clashes('shelfPins', other(y))), [1, 0]);
});

test('pins too close to other holes or cuts are warned about', () => {
  const left = side('Side left');
  const [board, other] = [shelf('Shelf', 400), shelf('Other', 384, { z: 12, thickness: 16 })];
  const project = built([left, board, other], [['shelfPins', board, left], ['dowels', other, left]]);
  assert.equal(jointProblem(project, project.joints[0].id), 'The holes come within 2 mm of each other or of another hole or cut in Side left. Move Shelf, or use fewer or thinner pins.');
  const deep = { ...project, joints: [{ ...project.joints[0], depth: 16.5, length: 24 }] };
  assert.equal(jointProblem(deep, deep.joints[0].id), 'The holes (16.5) leave less than 2 mm of Side left (18 thick) behind them. Make them shallower.');
});

test('in inches a metric bit and dowel are marked as rounded', () => {
  setUnits('in16');
  try {
    assert.deepEqual(prepOf(shelved(352)).tools, ['Drill/driver', 'Drill bit ≈ ⌀3/16 in with a depth stop at ≈ 5/16 in']);
    assert.ok(buildSteps(shelved(352)).some((step) => step.lines.some((line) => line.includes('2 shelf pins ≈ ⌀3/16 in'))));
  } finally {
    setUnits('mm');
  }
});

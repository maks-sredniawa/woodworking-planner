import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bounds, extents, legacyPose, makePart, poseAxes } from '../docs/app/src/model.js';
import { hardwarePieces, joinParts, joineryXray, jointProblem, pinRow } from '../docs/app/src/joints.js';
import { isRounded, setUnits } from '../docs/app/src/format.js';
import { buildSteps } from '../docs/app/src/build.js';
import { faceDrawing } from '../docs/app/src/facedrawing.js';

const LAYOUTS = Number(process.env.RANDOM_LAYOUTS ?? 200);
const SEED = Number(process.env.RANDOM_SEED ?? 1);
const AXES = ['x', 'y', 'z'];
const INCH = 25.4;
const LEAST_WOOD = 2;
const NAMES = { left: '-x', right: '+x', bottom: '-y', top: '+y', back: '-z', front: '+z' };
const SAID_WITHIN = { mm: 0.11, in16: INCH / 32 + 0.06 };
const HOLE_WORDS = { 'shelf pin': 'pin', dowel: 'dowel' };

function randomOf(seed) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (share) => next() < share, pick: (list) => list[Math.floor(next() * list.length)], whole: (low, high) => low + Math.floor(next() * (high - low + 1)) };
}

const turned = (pose, axis) => legacyPose(axis === 'x' ? pose : pose.replace(/[xz]/g, (each) => (each === 'x' ? 'z' : 'x')));
const overlap = (a, b, axis) => Math.min(bounds(a).max[axis], bounds(b).max[axis]) - Math.max(bounds(a).min[axis], bounds(b).min[axis]);

function randomLayout(seed) {
  const { chance, pick, whole } = randomOf(seed);
  const inches = chance(0.3);
  const units = inches ? 'in16' : pick(['mm', 'mm', 'mm', 'in16']);
  const axis = pick(['x', 'z']);
  const deepWay = axis === 'x' ? 'z' : 'x';
  const at = (along, y, deep) => ({ [axis]: along, y, [deepWay]: deep });
  const lying = chance(0.2);
  const thicknesses = inches ? [12.7, 19.05] : units === 'mm' ? [10, 12, 15, 16, 18, 25] : [10, 12, 16, 18, 25];
  const depths = inches ? [203.2, 285.75, 342.9] : [150, 200, 340];
  const shelfThickness = inches ? 19.05 : 18;
  const deep = pick(depths);
  const high = lying ? 400 : whole(6, 15) * 100;
  const uprights = [];
  const shelves = [];
  const joints = [];
  let place = whole(0, 2) * 100;
  let bay = [];
  for (let i = 0, count = whole(2, 4); i < count; i++) {
    const thickness = pick(thicknesses);
    const own = chance(0.8) ? deep : pick(depths);
    const sizes = lying ? { length: own, width: high, pose: turned('zyx', axis) } : { length: high, width: own, pose: turned('yzx', axis) };
    const upright = makePart({ name: `P${i}`, thickness, ...sizes, ...at(place, 0, pick([0, 0, deep - own])) });
    if (uprights.length) {
      const before = uprights.at(-1);
      const from = bounds(before).max[axis];
      const wide = place - from;
      const kept = chance(0.5) ? bay : [];
      const turnedOver = kept.length > 0 && chance(0.6);
      const planned = turnedOver
        ? kept.map((shelf) => ({ ...shelf, z: deep - shelf.size - shelf.z }))
        : Array.from({ length: whole(1, 3) }, () => {
            const size = pick([...depths, deep]);
            return {
              y: kept.length ? pick(kept).y : chance(0.6) ? 48 + 32 * whole(1, Math.floor(high / 32) - 4) : whole(40, high - 60),
              size,
              edgeOn: chance(0.2),
              z: pick([0, 0, Math.max(0, deep - size), whole(0, 100)]),
              kind: chance(0.8) ? 'shelfPins' : pick(['dowels', 'dowels', 'dado']),
            };
          });
      bay = [];
      for (const shelfPlan of planned) {
        const { y, size, edgeOn, z, kind } = shelfPlan;
        const board = makePart({
          name: `S${shelves.length}`,
          thickness: shelfThickness,
          ...(edgeOn ? { length: size, width: wide, pose: turned('zxy', axis) } : { length: wide, width: size, pose: turned('xzy', axis) }),
          ...at(from, y, z),
        });
        if (shelves.some((other) => AXES.every((each) => overlap(board, other, each) > -0.1))) continue;
        bay.push(shelfPlan);
        shelves.push(board);
        joints.push([kind, board, before], [kind, board, upright]);
      }
    }
    uprights.push(upright);
    place += thickness + whole(4, 6) * 100;
  }
  let project = { name: `Layout ${seed}`, parts: [...uprights, ...shelves], joints: [] };
  for (const [kind, board, upright] of joints) project = joinParts(project, kind, board.id, upright.id).project ?? project;
  const same = { holesAbove: whole(0, 12), holesBelow: whole(0, 6) };
  const uneven = chance(0.5);
  const set = (joint) => {
    if (joint.kind !== 'shelfPins') return joint;
    const change = chance(0.7) ? same : { holesAbove: whole(0, 10), holesBelow: whole(0, 10) };
    const odd = uneven && chance(0.5) ? { depth: pick(inches ? [4.7625, 6.35, 9.525] : units === 'mm' ? [5, 6, 8, 9.5, 11] : [5, 8, 11]), length: pick([16, 24]), diameter: pick(inches ? [6.35, 6.35, 6.35, 4.7625] : [5, 5, 5, 6]), count: pick([1, 2, 3, 5]) } : {};
    return { ...joint, gap: 0, ...change, ...odd };
  };
  const referenced = chance(0.1) ? pick(project.parts).id : null;
  return {
    units,
    project: { ...project, parts: project.parts.map((part) => (part.id === referenced ? { ...part, reference: true } : part)), joints: project.joints.map(set) },
  };
}

const signedAxis = (normal) => {
  const i = normal.findIndex((value) => Math.abs(value) > 0.5);
  return `${normal[i] < 0 ? '-' : '+'}${AXES[i]}`;
};
const indexOf = (face) => AXES.indexOf(face[1]);
const faceCoordinate = (part, face) => bounds(part)[face[0] === '-' ? 'min' : 'max'][face[1]];

function holeFrom(project, kind, owner, inner, outer, radius, joint) {
  const way = outer.map((value, i) => value - inner[i]);
  const face = signedAxis(way.map((value) => value / Math.hypot(...way)));
  const plane = faceCoordinate(project.parts.find(({ id }) => id === owner), face);
  return { kind, owner, face, joint, diameter: 2 * radius, depth: Math.abs(plane - inner[indexOf(face)]), centre: inner.map((value, i) => (i === indexOf(face) ? plane : value)) };
}

function drawnHoles(project) {
  const hardware = hardwarePieces(project);
  const pins = hardware.filter(({ type }) => type === 'pin').map((pin) => holeFrom(project, 'pin', pin.owner, pin.from, pin.to, pin.radius, pin.joint));
  const depthOf = new Map(pins.map(({ joint, depth }) => [joint, depth]));
  const extras = hardware
    .filter(({ type }) => type === 'hole')
    .map(({ owner, centre, normal, radius, joint }) => ({ kind: 'pin', extra: true, owner, face: signedAxis(normal), joint, centre, diameter: 2 * radius, depth: depthOf.get(joint) }));
  const dowels = project.joints
    .filter(({ kind }) => kind === 'dowels')
    .flatMap((joint) =>
      joineryXray({ ...project, joints: [joint] }, joint.part).flatMap(({ from, to, radius }) => [
        holeFrom(project, 'dowel', joint.part, from, to, radius, joint.id),
        holeFrom(project, 'dowel', joint.to, to, from, radius, joint.id),
      ]),
    );
  return [...pins, ...extras, ...dowels];
}

const drawnDados = (project) =>
  project.joints.filter(({ kind }) => kind === 'dado').flatMap((joint) => joineryXray({ ...project, joints: [joint] }, joint.part).map(({ owner, min, max }) => ({ owner, min, max })));

const near = (a, b, within) => Math.abs(a - b) <= within;
const listed = (text) => text.split(/, | and /).map(figure);

function figure(text) {
  const said = text.replace('≈ ', '').trim();
  const match = said.match(/^(?:([\d.]+)(?: |$))?(?:(\d+)\/(\d+))?$/);
  assert.ok(match && said, `"${text}" is not a figure`);
  return Number(match[1] ?? 0) + (match[2] ? Number(match[2]) / Number(match[3]) : 0);
}

const listOf = String.raw`(?:≈ )?[\d./ ]+(?:(?:,| and) [\d./ ]+)*`;

function rowPlaces(text, scale, sizeOf) {
  const places = [...text.matchAll(/(in the middle, )?((?:≈ )?[\d./ ]+) (?:mm|in) from the (\w+)(?: and (\w+))? (?:face|edge|end)s?/gi)].flatMap(([, middle, away, one, two]) => {
    const from = [one, two].filter(Boolean).map((name) => ({ signed: NAMES[name], away: figure(away) * scale }));
    if (middle) assert.ok(from.length === 2 && near(from[0].away, sizeOf(from[0].signed[1]) / 2, 1), `"${text}" is not in the middle`);
    return middle ? from.slice(0, 1) : from;
  });
  assert.ok(places.length, `no row in "${text}"`);
  return places;
}

function runPlaces(text, scale) {
  return text.split(/, then /).flatMap((run) => {
    const even = run.match(/^(\d+) holes every (.+?) (?:mm|in), from (.+?) to (.+?) (?:mm|in)$/);
    if (!even) return listed(run.match(new RegExp(`^(?:holes|a hole) at (${listOf}) (?:mm|in)$`))[1]).map((value) => value * scale);
    const [count, every, from, to] = [Number(even[1]), ...even.slice(2).map((value) => figure(value) * scale)];
    assert.ok(near((to - from) / (count - 1), every, scale > 1 ? 1.4 : 0.11), `"${run}" does not add up`);
    return Array.from({ length: count }, (_, i) => from + (i * (to - from)) / (count - 1));
  });
}

function saidPlaces(detail, scale, sizeOf) {
  return detail.split(/(?<=\.) (?!In each row)/).flatMap((sentence) => {
    const brief = sentence.match(/^(?:(\d+) rows, (.+?)\. In each row: |(.+?): )(.+), measured from the (\w+) (?:end|edge|face)\.$/);
    const plain = brief ? null : sentence.match(new RegExp(`^(.+), at (${listOf}) (?:mm|in) from the (\\w+) (?:end|edge|face)\\.$`));
    assert.ok(brief || plain, `"${sentence}" cannot be read`);
    const rows = rowPlaces(brief ? brief[2] ?? brief[3] : plain[1], scale, sizeOf);
    if (brief?.[1]) assert.equal(rows.length, Number(brief[1]), sentence);
    const datum = NAMES[brief ? brief[5] : plain[3]];
    const along = brief ? runPlaces(brief[4], scale) : listed(plain[2]).map((value) => value * scale);
    return rows.flatMap((row) => along.map((away) => [row, { signed: datum, away }]));
  });
}

function saidFaces(text, project) {
  const byName = new Map(project.parts.map((part) => [part.name, part]));
  const uprights = project.parts.filter(({ name }) => name[0] === 'P');
  const insideOf = (part) => {
    const axis = poseAxes(part.pose).thickness[1];
    const beside = (way) => uprights.filter((other) => other !== part && Math.sign(bounds(other).min[axis] - bounds(part).min[axis]) === way && !other.reference);
    const level = (other) => AXES.filter((each) => each !== axis).every((each) => overlap(part, other, each) > extents(part)[each] / 4);
    const ways = [-1, 1].filter((way) => beside(way).some(level));
    assert.equal(ways.length, 1, `"inside" says nothing on ${part.name}`);
    return `${ways[0] < 0 ? '-' : '+'}${axis}`;
  };
  return [...text.matchAll(/\b(both|each|the) (?:(left|right|front|back|top|bottom|inside) )?(face|edge|end)s? of (?:each of )?([PS]\d+(?:(?:, | and )[PS]\d+(?! of))*)/gi)].flatMap(([, , name, side, names]) =>
    names.split(/, | and /).flatMap((each) => {
      const part = byName.get(each);
      const axis = AXES.find((one) => poseAxes(part.pose)[{ face: 'thickness', edge: 'width', end: 'length' }[side]][1] === one);
      if (!name) return [`-${axis}`, `+${axis}`].map((face) => ({ part, face }));
      const face = name === 'inside' ? insideOf(part) : NAMES[name];
      assert.equal(face[1], axis, `${each} has no ${name} ${side}`);
      return [{ part, face }];
    }),
  );
}

function sameHoles(places, holes, within, message) {
  assert.equal(places.length, holes.length, `${message}: ${places.length} said, ${holes.length} drawn`);
  const left = [...holes];
  for (const place of places) {
    const found = left.findIndex((hole) => Object.entries(place).every(([axis, value]) => near(hole.centre[AXES.indexOf(axis)], value, within)));
    assert.ok(found >= 0, `${message}: no hole at ${JSON.stringify(place)}`);
    left.splice(found, 1);
  }
}

const cross = (a, b) => AXES.map((_, i) => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3] + 0);
const unit = (signed) => AXES.map((axis) => (axis === signed[1] ? (signed[0] === '-' ? -1 : 1) : 0));
const awayFrom = (part, signed, centre) => Math.abs(centre[indexOf(signed)] - faceCoordinate(part, signed));

function seenFrom(part, face, right, holes) {
  const up = signedAxis(cross(unit(face), unit(right)));
  const opposite = (signed) => `${signed[0] === '-' ? '+' : '-'}${signed[1]}`;
  return holes.map((hole) => [awayFrom(part, opposite(right), hole.centre), awayFrom(part, opposite(up), hole.centre), hole.diameter, hole.depth]);
}

function checkDrawing(entry, part, face, holes, dados, within, scale) {
  for (const size of [{ width: 240, most: 120 }, { width: 420, most: 120 }, { width: 340, most: 80 }]) {
    const { marks } = faceDrawing(entry.face, size);
    const texts = (name) => marks.filter((mark) => mark.tag === 'text' && mark.class === name).map(({ text }) => text.replace(/\u00a0/g, ' '));
    const [near_, far, top] = texts('name').map((text) => NAMES[text.split(' ')[0]]);
    assert.deepEqual(cross(unit(far), unit(top)), unit(face), `${part.name}: the drawing is not seen from outside`);
    const box = marks.find(({ tag, class: name }) => tag === 'rect' && (name === 'blank' || name === 'face'));
    const [wide, tall] = [extents(part)[far[1]], extents(part)[top[1]]];
    const circles = marks.filter(({ tag }) => tag === 'circle').map(({ cx, cy }) => [((cx - box.x) / box.width) * wide, ((cy - box.y) / box.height) * tall]);
    const seen = holes.map(({ centre }) => [awayFrom(part, near_, centre), awayFrom(part, top, centre)]);
    assert.equal(circles.length, seen.length, `${part.name}: holes in the drawing`);
    for (const [x, y] of seen) assert.ok(circles.some(([cx, cy]) => near(cx, x, 0.05) && near(cy, y, 0.05)), `${part.name}: no dot at ${x}, ${y}`);

    const notes = [];
    for (const text of texts('note')) {
      if (/^\d+ (per row|holes), every/.test(text)) notes.push(text);
      else notes[notes.length - 1] += ` ${text}`;
    }
    const lines = marks.filter((mark) => mark.class === 'tick' && mark.y1 === mark.y2 && mark.y1 > box.y + box.height);
    assert.equal(lines.length, notes.length, `${part.name}: brackets and their notes`);
    const saysSize = (text, value) => near(value, figure(text) * scale, within) && text.includes('≈') === isRounded(value);
    notes.forEach((note, i) => {
      const [, count, word, every] = note.match(/^(\d+) (per row|holes), every ((?:≈ )?[\d./ ]+)/);
      const [from, to] = [lines[i].x1, lines[i].x2].map((x) => ((x - box.x) / box.width) * wide);
      const kind = note.match(/(shelf pin|dowel) holes/)?.[1];
      const depth = note.match(/, ((?:≈ )?[\d./ ]+) deep/)?.[1];
      const diameter = note.match(/((?:≈ )?⌀[\d./ ]+)/)?.[1].replace('⌀', '');
      const places = note.match(/ rows? (.+) from the (\w+) (?:end|edge|face)$/);
      const inside = holes
        .map((hole) => ({ hole, along: awayFrom(part, near_, hole.centre), across: places ? awayFrom(part, NAMES[places[2]], hole.centre) : awayFrom(part, top, hole.centre) }))
        .filter(({ along }) => along > from - 0.015 && along < to + 0.015)
        .filter(({ hole }) => (!kind || HOLE_WORDS[kind] === hole.kind) && (!depth || saysSize(depth, hole.depth)) && (!diameter || saysSize(diameter, hole.diameter)))
        .filter(({ across }) => !places || listed(places[1]).some((value) => near(across, value * scale, within)));
      const rows = [];
      for (const { along, across } of inside) {
        const row = rows.find((each) => near(each.across, across, 0.049));
        if (row) row.along.push(along);
        else rows.push({ across, along: [along] });
      }
      const fits = ({ along }) => {
        const sorted = [...along].sort((a, b) => a - b);
        return sorted.length === Number(count) && sorted.slice(1).every((value, k) => near(value - sorted[k], figure(every) * scale, within));
      };
      const wrong = `${part.name}: "${note}" does not match ${JSON.stringify(rows)}`;
      if (!places) assert.ok(rows.length > 0 && rows.every(fits), wrong);
      const wanted = places ? listed(places[1]) : rows;
      if (places) for (const value of wanted) assert.ok(rows.some((row) => near(row.across, value * scale, within) && fits(row)), wrong);
      assert.equal(word === 'per row', wanted.length > 1, wrong);
    });
    const edges = dados.flatMap(({ min, max }) => [min, max]);
    const places = [...holes.map(({ centre }) => centre), ...edges].flatMap((point) => [near_, far, top, NAMES[Object.keys(NAMES).find((name) => NAMES[name][1] === top[1] && NAMES[name] !== top)]].map((signed) => awayFrom(part, signed, point)));
    for (const said of texts('figure').map((text) => figure(text) * scale)) assert.ok([0, wide, tall, ...places].some((value) => near(value, said, within)), `${part.name}: nothing is ${said} from an edge`);
  }
}

function gapBetween(a, b) {
  const i = indexOf(a.face);
  const span = ({ centre, depth, face }) => [centre[i], centre[i] - (face[0] === '-' ? -1 : 1) * depth].sort((x, y) => x - y);
  const [one, two] = [span(a), span(b)];
  const aside = Math.hypot(...a.centre.map((value, k) => (k === i ? 0 : value - b.centre[k]))) - (a.diameter + b.diameter) / 2;
  return Math.hypot(Math.max(0, aside), Math.max(0, one[0] - two[1], two[0] - one[1]));
}

function gapToDado(hole, { min, max }) {
  const i = indexOf(hole.face);
  const inner = hole.centre[i] - (hole.face[0] === '-' ? -1 : 1) * hole.depth;
  const [low, high] = [hole.centre[i], inner].sort((x, y) => x - y);
  const aside = Math.hypot(...hole.centre.map((value, k) => (k === i ? 0 : Math.max(0, min[k] - value, value - max[k])))) - hole.diameter / 2;
  return Math.hypot(Math.max(0, aside), Math.max(0, min[i] - high, low - max[i]));
}

function checkWood(project, holes, dados) {
  const part = (id) => project.parts.find((each) => each.id === id);
  const closest = (hole) =>
    Math.min(
      extents(part(hole.owner))[hole.face[1]] - hole.depth,
      ...holes.filter((other) => other !== hole && other.owner === hole.owner && other.face[1] === hole.face[1]).map((other) => gapBetween(hole, other)),
      ...dados.filter(({ owner }) => owner === hole.owner).map((dado) => gapToDado(hole, dado)),
    );
  for (const hole of holes.filter(({ extra }) => extra)) assert.ok(closest(hole) >= LEAST_WOOD - 0.01, `an extra hole in ${part(hole.owner).name} leaves ${closest(hole)} of wood`);
  for (const joint of project.joints.filter(({ kind }) => kind === 'shelfPins')) {
    const own = holes.filter((hole) => hole.joint === joint.id && !hole.extra);
    if (!own.length) continue;
    const row = pinRow(project, joint);
    const thick = extents(part(joint.to))[own[0].face[1]];
    assert.equal(/^The holes/.test(jointProblem(project, joint.id) ?? ''), Math.min(...own.map((hole) => closestOwn(project, hole, holes, dados, thick))) < LEAST_WOOD - 0.01 || own[0].depth >= joint.length, `the warning on ${part(joint.part).name} in ${part(joint.to).name}`);
    assert.ok(own.every(({ depth }) => depth <= joint.depth + 1e-6 && near(depth, row.depth, 1e-6)), 'a pin sits deeper than its joint says');
    const steps = [...Array(joint.holesAbove).keys()].map((i) => i + 1).concat([...Array(joint.holesBelow).keys()].map((i) => -i - 1));
    const levels = steps.map((step) => own.map(({ centre }) => holes.find((hole) => hole.owner === joint.to && hole.face === own[0].face && hole.kind === 'pin' && hole.diameter === joint.diameter && near(hole.centre[1], centre[1] + step * row.every, 0.05) && AXES.every((axis, i) => axis === 'y' || near(hole.centre[i], centre[i], 0.05)))));
    const whole = levels.filter((level) => level.every(Boolean));
    const leftOut = ['holesAbove', 'holesBelow'].reduce((sum, field) => sum + row[field].off + row[field].clash + row[field].through, 0);
    assert.ok(steps.length - whole.length <= leftOut, `${steps.length - whole.length} levels are missing, ${leftOut} are said to be`);
    if (!leftOut) for (const hole of whole.flat()) assert.ok(near(hole.depth, own[0].depth, 1e-6), 'a shared hole is not as deep as the pins that use it');
  }
}

const closestOwn = (project, hole, holes, dados, thick) =>
  Math.min(
    thick - hole.depth,
    ...holes.filter((other) => other !== hole && !other.extra && other.owner === hole.owner && other.face[1] === hole.face[1]).map((other) => gapBetween(hole, other)),
    ...dados.filter(({ owner }) => owner === hole.owner).map((dado) => gapToDado(hole, dado)),
  );

function checkLayout(seed) {
  const { project, units } = randomLayout(seed);
  const scale = units === 'mm' ? 1 : INCH;
  const within = SAID_WITHIN[units];
  const holes = drawnHoles(project);
  const dados = drawnDados(project);
  checkWood(project, holes, dados);
  setUnits(units);
  try {
    const prep = buildSteps(project).find((step) => step.prep)?.prep;
    const cut = (id) => !project.parts.find((part) => part.id === id).reference;
    const unread = new Set(holes.filter(({ owner }) => cut(owner)));
    for (const entry of prep?.entries ?? []) {
      const faces = saidFaces(entry.jobs[0].say, project);
      const named = new Set(faces.map(({ part, face }) => `${part.name}${face}`));
      assert.equal(named.size, faces.length, `a face is said twice: ${entry.jobs[0].say}`);
      const count = entry.jobs[0].say.match(/each of (\d+) (?:face|edge|end)s:/)?.[1];
      if (count) assert.equal(faces.length, Number(count), entry.jobs[0].say);
      const onFace = ({ part, face }) => holes.filter((hole) => hole.owner === part.id && hole.face === face);
      for (const { say: spoken, detail: rest } of entry.jobs) {
        const [say, detail] = [spoken, rest].map((text) => text.replace(/\u00a0/g, ' '));
        assert.deepEqual(saidFaces(say, project).map(({ part, face }) => `${part.name}${face}`), [...named], 'the jobs of one entry name different faces');
        const job = say.match(/^Drill (a|\d+) (shelf pin|dowel) holes? ((?:≈ )?⌀[\d./ ]+) (?:mm|in), ((?:≈ )?[\d./ ]+) (?:mm|in) deep, in (.+)\.$/);
        if (!job) {
          assert.match(say, /^Cut /);
          continue;
        }
        const [diameter, depth] = [job[3].replace('⌀', ''), job[4]].map((text) => figure(text) * scale);
        for (const target of faces) {
          const { part } = target;
          const mine = onFace(target).filter((hole) => hole.kind === HOLE_WORDS[job[2]] && near(hole.diameter, diameter, within) && near(hole.depth, depth, within) && unread.has(hole));
          const places = saidPlaces(detail, scale, (axis) => extents(part)[axis]).map((each) =>
            Object.fromEntries(each.map(({ signed, away }) => [signed[1], faceCoordinate(part, signed) - (signed[0] === '-' ? -1 : 1) * away])),
          );
          assert.equal(places.length, job[1] === 'a' ? 1 : Number(job[1]), `${say} ${detail}`);
          sameHoles(places, mine, within, `${say} ${detail}`);
          mine.forEach((hole) => unread.delete(hole));
        }
      }
      const [first, ...others] = entry.caption.split('. ').map((text) => text.replace(/\.$/, ''));
      const drawnOn = saidFaces(`the ${first.split(', ')[1]} of ${first.split(', ')[0]}`, project)[0];
      const right = NAMES[faceDrawing(entry.face, { width: 420, most: 120 }).marks.filter((mark) => mark.class === 'name')[1].text.split(' ')[0]];
      const pattern = ({ part, face }) => seenFrom(part, face, right, onFace({ part, face }));
      const high = extents(drawnOn.part)[signedAxis(cross(unit(drawnOn.face), unit(right)))[1]];
      const captioned = [`${drawnOn.part.name}${drawnOn.face}`];
      for (const line of others) {
        const mirrored = line.endsWith('its mirror image');
        assert.ok(mirrored || line.endsWith('the same'), line);
        const wanted = pattern(drawnOn).map(([u, v, ...size]) => [u, mirrored ? high - v : v, ...size]);
        for (const target of saidFaces(line, project)) {
          captioned.push(`${target.part.name}${target.face}`);
          const left = pattern(target);
          assert.equal(left.length, wanted.length, entry.caption);
          for (const hole of wanted) assert.ok(left.some((other) => other.every((value, i) => near(value, hole[i], 0.1))), `${entry.caption} It is not.`);
        }
      }
      assert.deepEqual(captioned.sort(), [...named].sort(), entry.caption);
      const onDrawn = dados.filter(({ owner, min, max }) => owner === drawnOn.part.id && [min, max].some((point) => awayFrom(drawnOn.part, drawnOn.face, point) < 0.1));
      checkDrawing(entry, drawnOn.part, drawnOn.face, onFace(drawnOn), onDrawn, within, scale);
    }
    assert.equal(unread.size, 0, `${unread.size} holes are never said`);
  } finally {
    setUnits('mm');
  }
  return { holes, dados, project };
}

test(`what the preparation step says and draws matches the holes of the 3D view in ${LAYOUTS} random layouts`, () => {
  const seen = { holes: 0, dowels: 0, dados: 0, shared: 0, leftOut: 0, warned: 0, dividers: 0 };
  for (let seed = SEED; seed < SEED + LAYOUTS; seed++) {
    try {
      const { holes, dados, project } = checkLayout(seed);
      seen.holes += holes.length;
      seen.dowels += holes.filter(({ kind }) => kind === 'dowel').length;
      seen.dados += dados.length;
      const faces = new Set(holes.filter(({ kind }) => kind === 'pin').map(({ owner, face }) => `${owner}${face}`));
      seen.dividers += [...faces].filter((key) => faces.has(key.replace('+', '-')) && key.includes('+')).length;
      for (const joint of project.joints) {
        const row = joint.kind === 'shelfPins' && pinRow(project, joint);
        if (!row) continue;
        seen.shared += row.depth !== joint.depth ? 1 : 0;
        seen.leftOut += row.holesAbove.clash + row.holesBelow.clash + row.holesAbove.through + row.holesBelow.through;
        seen.warned += row.trouble ? 1 : 0;
      }
    } catch (error) {
      error.message = `layout ${seed}: ${error.message}`;
      throw error;
    }
  }
  for (const [what, count] of Object.entries(seen)) assert.ok(count >= LAYOUTS / 50, `only ${count} ${what} in ${LAYOUTS} layouts`);
});

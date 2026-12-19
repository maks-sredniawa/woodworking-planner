import { approx, dims, len, screwSize, unitName } from './format.js';
import { blank, bounds, cornersActive, cutParts, extents, outline, poseAxes } from './model.js';
import { SIDE_NAMES, SIDE_WORDS, cutBounds, flatWork, sideOf } from './joints.js';

const AXES = ['x', 'y', 'z'];
const MEASURED_FROM = { x: 0, y: 0, z: 1 };
const LISTED_MOST = 6;
const RUN_LEAST = 4;
const CLOSE_SPACING_MM = 100;
const SAME_SPOT_MM = 0.01;
const SAME_ROW_MM = 0.05;
const TWIN_SHARE = 0.9;
const LEVEL_SHARE = 0.5;
const BESIDE_SHARE = 0.25;
const PANEL_RATIO = 2;
const KIND_ORDER = ['pinHole', 'dowelHole', 'dado', 'mortise', 'tenon', 'pocket'];
const COUNTED = [
  [['pinHole', 'dowelHole'], 'hole'],
  [['pocket'], 'pocket hole'],
  [['dado'], 'dado'],
  [['mortise'], 'mortise'],
  [['tenon'], 'tenon'],
];

const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
const measure = (values) => `${approx(values)}${listed(values.map(len))} ${unitName()}`;
const size = (value) => measure([value]);
const bySizes = (sizes) => `${approx(sizes)}${sizes.map(len).join(' × ')} ${unitName()}`;
const counted = (count, word) => (count === 1 ? `a ${word}` : `${count} ${word}s`);
const sentence = (text) => `${text[0].toUpperCase()}${text.slice(1)}.`;
const same = (a, b) => Math.abs(a - b) <= SAME_SPOT_MM;
const spot = (value) => Math.round(value * 20);
const signOf = (signed) => (signed[0] === '-' ? -1 : 1);
const opposite = (signed) => `${signed[0] === '-' ? '+' : '-'}${signed[1]}`;
const flatAxes = (face) => AXES.filter((axis) => axis !== face[1]);
const otherAxis = (unit, axis) => unit.axes.find((each) => each !== axis);

function distinct(values) {
  return [...values].sort((a, b) => a - b).filter((value, i, all) => i === 0 || !same(value, all[i - 1]));
}

function grouped(items, keyOf) {
  const groups = new Map();
  for (const item of items) {
    const key = String(keyOf(item));
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()];
}

const sideWord = (piece, axis) => SIDE_WORDS[sideOf(piece, axis)];
const endName = (piece, axis, far) => `${SIDE_NAMES[axis][far]} ${sideWord(piece, axis)}`;

function panelsAhead(piece, face, parts) {
  const axis = face[1];
  const own = bounds(piece);
  const shared = (other, each) => Math.min(own.max[each], bounds(other).max[each]) - Math.max(own.min[each], bounds(other).min[each]);
  const ahead = (other) => (signOf(face) > 0 ? bounds(other).min[axis] >= own.max[axis] : bounds(other).max[axis] <= own.min[axis]);
  return parts
    .filter((other) => other.id !== piece.id && sideOf(other, axis) === 'thickness' && ahead(other))
    .map((other) => ({ other, share: Math.min(...flatAxes(face).map((each) => shared(other, each) / extents(piece)[each])) }));
}

function facesTwin(piece, face, parts) {
  const alike = (other) =>
    ['length', 'width'].every((side) => {
      const [less, more] = [blank(piece)[side], blank(other)[side]].sort((a, b) => a - b);
      return less >= TWIN_SHARE * more;
    });
  return panelsAhead(piece, face, parts).some(({ other, share }) => share > LEVEL_SHARE && alike(other));
}

function faceName(piece, face, parts, worked) {
  const { width, thickness } = blank(piece);
  const uprightPanel = face[1] !== 'y' && sideOf(piece, face[1]) === 'thickness' && width >= PANEL_RATIO * thickness;
  const outermost = !worked.has(`${piece.id}${opposite(face)}`) && !panelsAhead(piece, opposite(face), parts).some(({ share }) => share > BESIDE_SHARE);
  if (uprightPanel && outermost && facesTwin(piece, face, parts)) return 'inside face';
  return endName(piece, face[1], signOf(face) > 0 ? 1 : 0);
}

function faceOutline(piece, face, low, sizes) {
  const { length, width } = poseAxes(piece.pose);
  const centre = (axis) => piece[axis] + extents(piece)[axis] / 2 - low[axis];
  if (piece.shape === 'dowel') {
    if (face[1] !== length[1]) return null;
    const turns = Array.from({ length: 48 }, (_, i) => (i / 24) * Math.PI);
    return [turns.map((turn) => flatAxes(face).map((axis, i) => centre(axis) + (piece.dowelDiameter / 2) * (i ? Math.sin(turn) : Math.cos(turn))))];
  }
  const asDrawn = flatAxes(face).every((axis) => same(sizes[axis], extents(piece)[axis]));
  if (sideOf(piece, face[1]) !== 'thickness' || !asDrawn || (piece.shape === 'board' && !cornersActive(piece))) return null;
  const { points, holes } = outline(piece);
  const place = ([u, v]) => flatAxes(face).map((axis) => centre(axis) + (length[1] === axis ? signOf(length) * u : signOf(width) * v));
  return [points, ...holes].map((ring) => ring.map(place));
}

function unitOf(work, project, parts, worked) {
  const [{ owner, face }] = work;
  const piece = parts.find((part) => part.id === owner);
  const whole = cutBounds(project, owner);
  const axes = flatAxes(face);
  const sizes = Object.fromEntries(axes.map((axis) => [axis, whole.max[axis] - whole.min[axis]]));
  const flat = (point) => Object.fromEntries(axes.map((axis) => [axis, point[AXES.indexOf(axis)] - whole.min[axis]]));
  const features = work.map(({ centre, min, max, ...each }) => (centre ? { ...each, at: flat(centre) } : { ...each, from: flat(min), to: flat(max) }));
  return { piece, face, axes, size: sizes, features, name: faceName(piece, face, parts, worked), outline: faceOutline(piece, face, whole.min, sizes) };
}

function unitKey(unit) {
  const where = (feature, axis) => (feature.at ? [feature.at] : [feature.from, feature.to]).map((point) => spot(point[axis]));
  const work = unit.features.map((feature) => {
    const { kind, diameter, depth, through, across, end, screw } = feature;
    return JSON.stringify([kind, diameter, depth, through, across, end, screw, unit.axes.map((axis) => where(feature, axis))]);
  });
  const corners = (unit.outline ?? []).flat().map((point) => point.map(spot).join());
  return JSON.stringify([unit.face[1], unit.axes.map((axis) => [sideOf(unit.piece, axis), spot(unit.size[axis])]), corners.sort(), work.sort()]);
}

const piecesOf = (units) => [...new Set(units.map(({ piece }) => piece.id))];
const sideWordOf = (unit) => sideWord(unit.piece, unit.face[1]);

function facesOf(units, say, whole) {
  const named = grouped(units, ({ piece }) => piece.id).map((own) => ({ id: own[0].piece.id, name: own.length > 1 ? whole(sideWordOf(own[0])) : `the ${own[0].name}` }));
  return grouped(named, ({ name }) => name).map((group) => {
    const { said, many } = say(group.map(({ id }) => id));
    const each = group[0].name.startsWith('each ') ? '' : 'each of ';
    return `${group[0].name} of ${many ? each : ''}${said}`;
  });
}

function whereOn(units, say) {
  const inEach = facesOf(units, say, (word) => `each ${word}`);
  if (inEach.length === 1) return inEach[0];
  return `each of ${units.length} ${sideWordOf(units[0])}s: ${listed(facesOf(units, say, (word) => `both ${word}s`))}`;
}

const isMiddle = (unit, axis, value) => same(value, unit.size[axis] / 2);

function fromEdges(unit, axis, values) {
  const whole = unit.size[axis];
  const placed = values.map((value) => {
    if (isMiddle(unit, axis, value)) return { away: value, far: [0, 1], middle: true };
    return { away: Math.min(value, whole - value), far: [value < whole / 2 ? 0 : 1] };
  });
  return listed(
    grouped(placed, ({ away, middle }) => `${spot(away)}${Boolean(middle)}`).map((group) => {
      const far = [...new Set(group.flatMap((each) => each.far))].sort((a, b) => (axis === 'x' ? a - b : b - a));
      const names = listed(far.map((each) => SIDE_NAMES[axis][each]));
      return `${group[0].middle ? 'in the middle, ' : ''}${size(group[0].away)} from the ${names} ${sideWord(unit.piece, axis)}${far.length > 1 ? 's' : ''}`;
    }),
  );
}

export const datumOf = (axis) => MEASURED_FROM[axis];
export const fromDatum = (unit, axis, value) => (datumOf(axis) ? unit.size[axis] - value : value);
export const datumName = (unit, axis) => endName(unit.piece, axis, datumOf(axis));
export const farName = (unit, axis) => endName(unit.piece, axis, 1 - datumOf(axis));

export function evenRuns(values, worthSaying) {
  const runs = [];
  let start = 0;
  while (start < values.length) {
    const every = values[start + 1] - values[start];
    let end = start + 1;
    while (end + 1 < values.length && same(values[end + 1] - values[end], every)) end += 1;
    const count = end - start + 1;
    const even = end < values.length && count >= RUN_LEAST && worthSaying(every, count);
    runs.push(even ? { count, every, from: values[start], to: values[end] } : { count: 1, from: values[start], to: values[start] });
    start = even ? end + 1 : start + 1;
  }
  return runs;
}

const briefRuns = (values) => evenRuns(values, (every) => values.length > LISTED_MOST || every < CLOSE_SPACING_MM);

function runsText(runs) {
  const said = [];
  for (const run of runs) {
    if (run.count > 1) said.push(`${run.count} holes every ${size(run.every)}, from ${approx([run.from, run.to])}${len(run.from)} to ${len(run.to)} ${unitName()}`);
    else if (Array.isArray(said.at(-1))) said.at(-1).push(run.from);
    else said.push([run.from]);
  }
  return said.map((each) => (Array.isArray(each) ? `${each.length > 1 ? 'holes' : 'a hole'} at ${measure(each)}` : each)).join(', then ');
}

export function rowsOf(holes, across) {
  const rows = [];
  for (const hole of [...holes].sort((a, b) => a.at[across] - b.at[across])) {
    const row = rows.at(-1);
    if (row && hole.at[across] - row[0].at[across] < SAME_ROW_MM) row.push(hole);
    else rows.push([hole]);
  }
  return rows;
}

function longWay(unit, holes) {
  const spread = (axis) => distinct(holes.map((hole) => hole.at[axis])).length;
  return [...unit.axes].sort((a, b) => spread(b) - spread(a) || unit.size[b] - unit.size[a])[0];
}

function holesDetail(unit, holes) {
  const axis = holes[0].kind === 'pinHole' ? 'y' : longWay(unit, holes);
  const across = otherAxis(unit, axis);
  const rows = rowsOf(holes, across).map((row) => ({ value: row[0].at[across], along: distinct(row.map((hole) => fromDatum(unit, axis, hole.at[axis]))) }));
  return grouped(rows, ({ along }) => along.map(spot))
    .map((group) => {
      const where = fromEdges(unit, across, group.map(({ value }) => value));
      const runs = briefRuns(group[0].along);
      const from = `from the ${datumName(unit, axis)}`;
      if (runs.every((run) => run.count === 1)) return sentence(`${where}, at ${measure(group[0].along)} ${from}`);
      const rows = group.length > 1 ? `${group.length} rows, ${where}. In each row: ` : `${where}: `;
      return sentence(`${rows}${runsText(runs)}, measured ${from}`);
    })
    .join(' ');
}

const spanOf = (unit, axis, { from, to }) => [from, to].map((point) => fromDatum(unit, axis, point[axis])).sort((a, b) => a - b);
const spanText = ([from, to]) => `${approx([from, to])}${len(from)} to ${len(to)}`;
export const fillsFace = (unit, axis, rect) => same(spanOf(unit, axis, rect)[0], 0) && same(spanOf(unit, axis, rect)[1], unit.size[axis]);

function rectsDetail(unit, rects, axis) {
  const across = otherAxis(unit, axis);
  return grouped(rects, (rect) => spanOf(unit, across, rect).map(spot))
    .map((group) => {
      const spans = group.map((rect) => spanOf(unit, axis, rect)).sort((a, b) => a[0] - b[0]);
      const rest = fillsFace(unit, across, group[0]) ? '' : `, and ${spanText(spanOf(unit, across, group[0]))} ${unitName()} from the ${datumName(unit, across)}`;
      return sentence(`${listed(spans.map(spanText))} ${unitName()} from the ${datumName(unit, axis)}${rest}`);
    })
    .join(' ');
}

function pocketsDetail(unit, pockets) {
  const ends = grouped(pockets, ({ end }) => end).map((group) => {
    const [{ end }] = group;
    const across = otherAxis(unit, end[1]);
    return { end, across, along: distinct(group.map((pocket) => fromDatum(unit, across, pocket.at[across]))) };
  });
  return grouped(ends, ({ across, along }) => [across, ...along.map(spot)])
    .map((group) => {
      const [{ end, across, along }] = group;
      const where = group.length > 1 ? `at each ${sideWord(unit.piece, end[1])}` : `at the ${endName(unit.piece, end[1], signOf(end) > 0 ? 1 : 0)}`;
      return sentence(`${where}, ${measure(along)} from the ${datumName(unit, across)}`);
    })
    .join(' ');
}

const rectSizes = ({ from, to }) => Object.keys(from).map((axis) => to[axis] - from[axis]).sort((a, b) => b - a);
const longSide = (unit, { from, to }) => [...unit.axes].sort((a, b) => to[b] - from[b] - (to[a] - from[a]))[0];
const mortiseDetail = (unit, rects) => rectsDetail(unit, rects, longSide(unit, rects[0]));
const holeJob = (word) => ({
  alike: ({ diameter, depth }) => [diameter, depth],
  say: ({ diameter, depth }, count, where) => `Drill ${counted(count, word)} ${dims([diameter], '⌀')} ${unitName()}, ${size(depth)} deep, in ${where}.`,
  detail: holesDetail,
});

const JOBS = {
  pinHole: holeJob('shelf pin hole'),
  dowelHole: holeJob('dowel hole'),
  dado: {
    alike: ({ across, from, to, depth }) => [across, spot(to[across] - from[across]), depth],
    say: ({ across, from, to, depth }, count, where) => `Cut ${counted(count, 'dado')} ${size(to[across] - from[across])} wide, ${size(depth)} deep, in ${where}.`,
    detail: (unit, rects) => rectsDetail(unit, rects, rects[0].across),
  },
  mortise: {
    alike: (rect) => [...rectSizes(rect).map(spot), rect.depth, rect.through],
    say: (rect, count, where) => `Cut ${counted(count, 'mortise')} ${bySizes(rectSizes(rect))}, ${rect.through ? 'right through' : `${size(rect.depth)} deep`}, in ${where}.`,
    detail: mortiseDetail,
  },
  tenon: {
    alike: (rect) => [...rectSizes(rect).map(spot), rect.depth],
    say: (rect, count, where) => `Cut ${counted(count, 'tenon')} ${size(rect.depth)} long, ${bySizes(rectSizes(rect))}, on ${where}.`,
    detail: mortiseDetail,
  },
  pocket: {
    alike: ({ screw }) => screw,
    say: ({ screw }, count, where) => `Drill ${counted(count, 'pocket hole')} for screws ${screwSize(...screw)} in ${where}.`,
    detail: pocketsDetail,
  },
};

function captionOf([first, ...others], say) {
  const alike = (units, word) => {
    if (!units.length) return '';
    const faces = facesOf(units, say);
    return sentence(`${listed(faces)} ${faces.length > 1 ? 'are' : 'is'} ${word}`);
  };
  return [
    `${say([first.piece.id]).said}, ${first.name}.`,
    alike(others.filter(({ face }) => face === first.face), 'the same'),
    alike(others.filter(({ face }) => face !== first.face), 'its mirror image'),
  ]
    .filter(Boolean)
    .join(' ');
}

function entryOf(units, say) {
  const [unit] = units;
  const where = whereOn(units, say);
  const jobs = KIND_ORDER.flatMap((kind) => grouped(unit.features.filter((feature) => feature.kind === kind), JOBS[kind].alike));
  return {
    jobs: jobs.map((features) => {
      const { say: sayJob, detail } = JOBS[features[0].kind];
      return { say: sayJob(features[0], features.length, where), detail: detail(unit, features) };
    }),
    face: unit,
    caption: captionOf(units, say),
  };
}

function tally(work) {
  return COUNTED.flatMap(([kinds, word]) => {
    const count = work.filter(({ kind }) => kinds.includes(kind)).length;
    return count ? [`${count} ${word}${count > 1 ? 's' : ''}`] : [];
  }).join(', ');
}

function intro(work) {
  const drills = work.some(({ kind }) => kind.endsWith('Hole') || kind === 'pocket');
  const cuts = work.some(({ kind }) => ['dado', 'mortise', 'tenon'].includes(kind));
  return `${[drills && 'Drill', cuts && 'cut'].filter(Boolean).join(' and ').replace(/^c/, 'C')} these while the pieces lie flat.`;
}

export function preparation(project, inOrder, say) {
  const { work, joints } = flatWork(project);
  if (!work.length) return { entries: [], joints };
  const parts = cutParts(project.parts);
  const worked = new Set(work.map(({ owner, face }) => `${owner}${face}`));
  const rank = (unit) => Math.min(...unit.features.map(({ kind }) => KIND_ORDER.indexOf(kind)));
  const units = grouped(work, ({ owner, face }) => `${owner}${face}`)
    .map((group) => unitOf(group, project, parts, worked))
    .sort((a, b) => rank(a) - rank(b) || inOrder(a.piece.id, b.piece.id));
  return {
    entries: grouped(units, unitKey).map((alike) => entryOf(alike, say)),
    intro: intro(work),
    tally: tally(work),
    pieces: piecesOf(units),
    joints,
    used: new Set(work.map(({ joint }) => joint)),
  };
}

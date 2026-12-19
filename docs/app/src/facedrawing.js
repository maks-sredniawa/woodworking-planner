import { approx, len } from './format.js';
import { SIDE_NAMES, SIDE_WORDS, sideOf } from './joints.js';
import { datumName, datumOf, evenRuns, farName, fillsFace, fromDatum, rowsOf } from './prepare.js';

const AXES = ['x', 'y', 'z'];
const TEXT_PX = 11;
const MONO_PX = 6.7;
const SANS_PX = 5.7;
const FIGURE_PITCH_PX = 13;
const RIGHT_GUTTER_PX = 22;
const GUTTERS_ABOUT_PX = 60;
const LEFT_GUTTER_LEAST_PX = 18;
const NAME_ROW_PX = 16;
const TICK_PX = 6;
const THIN_FACE_PX = 40;
const HATCH_EVERY_PX = 4;
const RECT_LEAST_PX = 6;
const POCKET_LEAST_PX = [12, 5];
const BRACKETS_MOST = 4;
const HOLE_PX = { least: 1.25, most: 3, share: 0.3 };
const RUN_FROM = 8;
const TOUCHING_MM = 0.01;

const clamp = (value, least, most) => Math.max(least, Math.min(most, value));
const distinct = (values) => [...values].sort((a, b) => a - b).filter((value, i, all) => i === 0 || value - all[i - 1] > TOUCHING_MM);
const figure = (value) => `${approx([value])}${len(value)}`;
const signOf = (signed) => (signed[0] === '-' ? -1 : 1);

function upSide(face, right, rightSign) {
  const across = AXES.find((axis) => axis !== face[1] && axis !== right);
  const turn = (AXES.indexOf(right) - AXES.indexOf(face[1]) + 3) % 3 === 1 ? 1 : -1;
  return { across, far: signOf(face) * rightSign * turn > 0 ? 1 : 0 };
}

function spreadOut(wanted, pitch, most) {
  const placed = [...wanted];
  for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i], placed[i - 1] + pitch);
  for (let i = placed.length - 1, limit = most; i >= 0; i--, limit = placed[i + 1] - pitch) placed[i] = Math.min(placed[i], limit);
  return placed;
}

function hatch({ x, y, width, height }) {
  const lines = [];
  for (let at = HATCH_EVERY_PX; at < width + height; at += HATCH_EVERY_PX) {
    const [from, to] = [Math.max(0, at - height), Math.min(at, width)];
    lines.push(`M${x + from} ${y + at - from}L${x + to} ${y + at - to}`);
  }
  return { tag: 'path', class: 'hatch', d: lines.join('') };
}

function widened(from, to, least, [low, high]) {
  if (to - from >= least) return [from, to];
  const start = clamp((from + to - least) / 2, low, high - least);
  return [start, start + least];
}

function lengthMarks(unit, axis, features = unit.features) {
  const holes = features.filter((feature) => feature.at && feature.kind !== 'pocket').map(({ at }) => fromDatum(unit, axis, at[axis]));
  const pockets = features.filter(({ kind, end }) => kind === 'pocket' && end[1] !== axis).map(({ at }) => fromDatum(unit, axis, at[axis]));
  const rects = features.filter((feature) => feature.from && !fillsFace(unit, axis, feature)).flatMap(({ from, to }) => [from, to].map((point) => fromDatum(unit, axis, point[axis])));
  return distinct([...holes, ...pockets, ...rects]);
}

function holeRows(unit, axis, across) {
  const alike = new Map();
  for (const hole of unit.features.filter(({ kind }) => kind === 'pinHole' || kind === 'dowelHole')) {
    const key = [hole.kind, hole.diameter, hole.depth].join();
    alike.set(key, [...(alike.get(key) ?? []), hole]);
  }
  return [...alike.values()].flatMap((holes) =>
    rowsOf(holes, across).map((row) => {
      const [{ kind, diameter, depth, at }] = row;
      return { kind, diameter, depth, place: fromDatum(unit, across, at[across]), along: distinct(row.map((hole) => fromDatum(unit, axis, hole.at[axis]))) };
    }),
  );
}

function rowRuns(rows, worthSaying) {
  const brackets = new Map();
  const singles = [];
  for (const row of rows) {
    for (const run of evenRuns(row.along, worthSaying)) {
      if (run.count === 1) {
        singles.push(run.from);
        continue;
      }
      const key = [row.kind, row.diameter, row.depth, run.count, Math.round(run.from * 20), Math.round(run.to * 20)].join();
      const known = brackets.get(key);
      if (known) known.rows.push(row);
      else brackets.set(key, { ...run, rows: [row] });
    }
  }
  return { brackets: [...brackets.values()].sort((a, b) => a.from - b.from || a.to - b.to), singles };
}

function bracketNote(unit, across, rows, run) {
  const said = `${run.count} ${run.rows.length > 1 ? 'per row' : 'holes'}, every ${figure(run.every)}`;
  const within = (row) => row.along.some((value) => value >= run.from - TOUCHING_MM && value <= run.to + TOUCHING_MM);
  const others = rows.filter((row) => within(row) && !run.rows.includes(row));
  if (!others.length) return said;
  const [{ kind, diameter, depth }] = run.rows;
  const unlike = [
    others.some((row) => row.kind !== kind) && (kind === 'pinHole' ? 'shelf pin holes' : 'dowel holes'),
    others.some((row) => row.kind === kind && row.diameter !== diameter) && `${approx([diameter])}⌀${len(diameter)}`,
    others.some((row) => row.kind === kind && row.depth !== depth) && `${figure(depth)} deep`,
  ].filter(Boolean);
  const places = distinct(run.rows.map(({ place }) => place)).map(figure);
  const where = places.length > 1 ? `${places.slice(0, -1).join(', ')} and ${places.at(-1)}` : places[0];
  return [said, ...unlike, `${places.length > 1 ? 'rows' : 'row'} ${where} from the ${datumName(unit, across)}`].join(', ');
}

function wrapped(said, most) {
  const lines = [''];
  for (const word of said.split(' ')) {
    const longer = `${lines.at(-1)} ${word}`.trim();
    if (longer.length * SANS_PX > most && lines.at(-1)) lines.push(word);
    else lines[lines.length - 1] = longer;
  }
  return lines;
}

function breadthMarks(unit, across, most) {
  const kinds = [...new Set(unit.features.map(({ kind }) => kind))];
  const inside = (values) => values.filter((value) => value > TOUCHING_MM && value < unit.size[across] - TOUCHING_MM);
  const all = inside(lengthMarks(unit, across));
  if (all.length <= most) return all;
  const outOfRuns = kinds.flatMap((kind) => {
    const own = inside(lengthMarks(unit, across, unit.features.filter((feature) => feature.kind === kind)));
    return evenRuns(own, () => true).flatMap((run) => (run.count > 1 ? [] : [run.from]));
  });
  const few = distinct(outOfRuns);
  return few.length <= most ? few : [];
}

function breadthFigures(unit, across, most) {
  const whole = unit.size[across];
  const marks = breadthMarks(unit, across, most);
  const near = marks.filter((value) => value <= whole / 2 + TOUCHING_MM);
  const far = marks.filter((value) => value > whole / 2 + TOUCHING_MM);
  if (near.length > 1 || far.length > 1) return { running: [0, ...marks].map((value) => ({ value, text: figure(value) })), spans: [] };
  return {
    running: [],
    spans: [...near.map((value) => ({ from: 0, to: value, text: figure(value) })), ...far.map((value) => ({ from: value, to: whole, text: figure(whole - value) }))],
  };
}

export function faceDrawing(unit, { width, most }) {
  const [along, across] = [...unit.axes].sort((a, b) => unit.size[b] - unit.size[a] || (a === 'y' ? -1 : 1));
  const [length, breadth] = [unit.size[along], unit.size[across]];
  const up = upSide(unit.face, along, datumOf(along) ? -1 : 1);
  const datumOnTop = up.far === datumOf(across);
  const about = clamp((breadth * (width - GUTTERS_ABOUT_PX)) / length, THIN_FACE_PX, most);
  const breadths = breadthFigures(unit, across, Math.floor(about / FIGURE_PITCH_PX) + 1);
  const labels = [...breadths.running, ...breadths.spans];
  const left = Math.max(LEFT_GUTTER_LEAST_PX, Math.ceil(Math.max(0, ...labels.map(({ text }) => text.length)) * MONO_PX) + 14);
  const room = width - left - RIGHT_GUTTER_PX;
  const scale = Math.min(room / length, most / breadth);
  const high = Math.max(THIN_FACE_PX, breadth * scale);
  const box = { x: left, y: NAME_ROW_PX, width: length * scale, height: Math.min(high, most) };
  const upScale = box.height / breadth;
  const stretched = upScale > scale * 1.05;
  const x = (value) => box.x + value * scale;
  const y = (value) => box.y + (datumOnTop ? value : breadth - value) * upScale;
  const place = (point) => [x(fromDatum(unit, along, point[along])), y(fromDatum(unit, across, point[across]))];
  const marks = [];
  const line = (className, x1, y1, x2, y2) => marks.push({ tag: 'line', class: className, x1, y1, x2, y2 });
  const text = (said, at, className, anchor, turned = false) =>
    marks.push({ tag: 'text', class: className, 'text-anchor': anchor, ...(turned ? { transform: `translate(${at[0]} ${at[1]}) rotate(-90)` } : { x: at[0], y: at[1] }), text: said });

  const tenons = unit.features.filter(({ kind }) => kind === 'tenon');
  const outside = { tag: 'rect', x: box.x, y: box.y, width: box.width, height: box.height };
  if (unit.outline) {
    const ring = (points) => `M${points.map(([first, second]) => place({ [unit.axes[0]]: first, [unit.axes[1]]: second }).join(' ')).join('L')}Z`;
    marks.push({ ...outside, class: 'blank' }, { tag: 'path', class: 'face', d: unit.outline.map(ring).join('') });
  } else marks.push({ ...outside, class: 'face' });
  if (tenons.length) marks.push(hatch(box));

  for (const { from, to, kind } of unit.features) {
    if (!from) continue;
    const [[x1, y1], [x2, y2]] = [place(from), place(to)];
    const [start, end] = widened(Math.min(x1, x2), Math.max(x1, x2), RECT_LEAST_PX, [box.x, box.x + box.width]);
    const [top, bottom] = widened(Math.min(y1, y2), Math.max(y1, y2), RECT_LEAST_PX, [box.y, box.y + box.height]);
    const rect = { x: start, y: top, width: end - start, height: bottom - top };
    if (kind === 'tenon') marks.push({ tag: 'rect', class: 'tenon', ...rect });
    else marks.push({ tag: 'rect', class: 'recess', ...rect }, hatch(rect));
  }

  const holes = unit.features.filter(({ kind }) => kind === 'pinHole' || kind === 'dowelHole').map((hole) => ({ ...hole, spot: place(hole.at) }));
  const gaps = [0, 1].flatMap((i) => distinct(holes.map(({ spot }) => spot[i])).map((value, at, all) => value - all[at - 1])).filter((gap) => gap > 0.1);
  for (const { spot, diameter } of holes) {
    const drawn = Math.max(HOLE_PX.least, (diameter / 2) * scale, Math.min(HOLE_PX.most, HOLE_PX.share * Math.min(Infinity, ...gaps)));
    marks.push({ tag: 'circle', class: 'hole', cx: spot[0], cy: spot[1], r: drawn });
  }
  for (const pocket of unit.features.filter(({ kind }) => kind === 'pocket')) {
    const [cx, cy] = place(pocket.at);
    const size = [pocket.length, pocket.width].map((value, i) => Math.max(POCKET_LEAST_PX[i], value * scale));
    const [wide, tall] = pocket.end[1] === along ? size : [...size].reverse();
    marks.push({ tag: 'rect', class: 'hole', x: clamp(cx - wide / 2, box.x, box.x + box.width - wide), y: clamp(cy - tall / 2, box.y, box.y + box.height - tall), width: wide, height: tall, rx: Math.min(wide, tall) / 2 });
  }

  const foot = box.y + box.height;
  const inside = (value) => value > TOUCHING_MM && value < length - TOUCHING_MM;
  const values = lengthMarks(unit, along).filter(inside);
  const rows = holeRows(unit, along, across);
  const runs = rowRuns(rows, (every, count) => every * scale < FIGURE_PITCH_PX || count >= RUN_FROM);
  const cuts = lengthMarks(unit, along, unit.features.filter((feature) => feature.from || feature.kind === 'pocket'));
  const ends = distinct([...runs.brackets.flatMap(({ from, to }) => [from, to]), ...runs.singles, ...cuts].filter(inside));
  const fits = (ends.length + 2) * FIGURE_PITCH_PX <= box.width + FIGURE_PITCH_PX && runs.brackets.length <= BRACKETS_MOST;
  const shown = fits ? ends : [values[0], values.at(-1)];
  const figures = [0, ...shown, length];
  for (const value of values) line('tick', x(value), foot, x(value), foot + TICK_PX);
  for (const value of [0, length]) line('tick', x(value), foot, x(value), foot + TICK_PX);
  const brackets = fits ? runs.brackets : [];
  let below = foot + TICK_PX;
  if (brackets.length) {
    const notes = [];
    for (const run of brackets) {
      below += 4;
      line('tick', x(run.from), below, x(run.to), below);
      for (const end of [run.from, run.to]) line('tick', x(end), below - 3, x(end), below + 3);
      for (const said of wrapped(bracketNote(unit, across, rows, run), width)) {
        const half = (said.length * SANS_PX) / 2;
        below += FIGURE_PITCH_PX;
        notes.push([said, [clamp(x((run.from + run.to) / 2), half, width - half), below], 'note', 'middle']);
      }
    }
    below += 2;
    for (const value of shown) line('tick', x(value), foot + TICK_PX, x(value), below);
    for (const note of notes) text(...note);
  }
  const spots = spreadOut(figures.map(x), FIGURE_PITCH_PX, box.x + box.width);
  figures.forEach((value, i) => {
    if (Math.abs(spots[i] - x(value)) > 0.5) line('tick', x(value), below, spots[i], below + 5);
    text(figure(value), [spots[i] + TEXT_PX / 2 - 1.5, below + 8], 'figure', 'end', true);
  });
  const longest = Math.max(...figures.map((value) => figure(value).length));
  const height = below + 8 + longest * MONO_PX + NAME_ROW_PX + 2;
  const names = [datumName(unit, along), farName(unit, along)];
  text(names[0], [0, height - 4], 'name', 'start');
  text(names[1], [Math.min(width, Math.max(box.x + box.width + RIGHT_GUTTER_PX, names.join('   ').length * SANS_PX)), height - 4], 'name', 'end');
  text(`${SIDE_NAMES[across][up.far]} ${SIDE_WORDS[sideOf(unit.piece, across)]}`, [box.x + box.width / 2, box.y - 5], 'name', 'middle');

  const gutter = box.x - 6;
  for (const { from, to } of breadths.spans) {
    line('tick', gutter, y(from), gutter, y(to));
    for (const end of [from, to]) line('tick', gutter - 3, y(end), gutter + 3, y(end));
  }
  for (const { value } of breadths.running) line('tick', gutter, y(value), box.x, y(value));
  const sideLabels = [...breadths.spans.map(({ from, to, text: said }) => ({ said, at: y((from + to) / 2) })), ...breadths.running.map(({ value, text: said }) => ({ said, at: y(value) }))].sort((a, b) => a.at - b.at);
  const levels = spreadOut(sideLabels.map(({ at }) => at), FIGURE_PITCH_PX, Math.max(foot, box.y + sideLabels.length * FIGURE_PITCH_PX));
  sideLabels.forEach(({ said }, i) => text(said, [gutter - 5, levels[i] + 4], 'figure', 'end'));

  const edge = box.x + box.width + 8;
  line('tick', edge, box.y, edge, foot);
  for (const end of [box.y, foot]) line('tick', edge - 3, end + 3, edge + 3, end - 3);
  text(figure(breadth), [edge + TEXT_PX + 1, box.y + box.height / 2], 'figure', 'middle', true);
  return { width, height: Math.ceil(height), marks, stretched };
}

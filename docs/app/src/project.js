import { legacyPose, makePart, newId, partFromFile, roundMm } from './model.js';
import { JOINT_FIELDS, JOINT_FIELD_DEFAULTS, JOINT_KINDS, jointFieldValue, movesOn, openLimit, orderCatches } from './joints.js';
import { cuttingFromFile, cuttingToFile, newCutting } from './cutplan.js';
import { exactMm } from './format.js';

export const FORMAT = 'woodworking-planner';
export const FORMAT_VERSION = 17;
const MOST_STEPS_MOVED = 1000;

export function serialize(project) {
  const index = new Map(project.parts.map((part, i) => [part.id, i]));
  return JSON.stringify(
    {
      format: FORMAT,
      version: FORMAT_VERSION,
      name: project.name,
      parts: project.parts.map(({ id, ...rest }) => rest),
      joints: (project.joints ?? []).map(({ id, part, to, ...rest }) => ({ ...rest, part: index.get(part), to: index.get(to) })),
      cutting: cuttingToFile(project),
      ...movesToFile(project, index),
    },
    null,
    2,
  );
}

function movesToFile(project, index) {
  const moves = Object.entries(project.buildMoves ?? {})
    .filter(([id, by]) => index.has(id) && by !== 0)
    .map(([id, by]) => ({ part: index.get(id), by }));
  return moves.length ? { buildMoves: moves, ...(project.aroundScrews && { aroundScrews: true }) } : {};
}

function buildMovesFromFile(raw, parts) {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) throw new Error('This project has an invalid build order.');
  const moves = {};
  raw.forEach((move, index) => {
    const where = `Build order move ${index + 1}`;
    if (!Number.isInteger(move?.part) || move.part < 0 || move.part >= parts.length) throw new Error(`${where} moves a piece that is not in the project.`);
    if (!Number.isInteger(move.by) || Math.abs(move.by) > MOST_STEPS_MOVED) throw new Error(`${where} has an invalid number of steps.`);
    const id = parts[move.part].id;
    if (Object.hasOwn(moves, id)) throw new Error(`${where} moves the same piece as an earlier move.`);
    if (move.by !== 0) moves[id] = move.by;
  });
  return moves;
}

function jointFromFile(raw, index, parts, earlier) {
  const where = `Joint ${index + 1}`;
  if (!Object.hasOwn(JOINT_KINDS, raw?.kind)) throw new Error(`${where} has an invalid kind.`);
  const ends = [raw.part, raw.to];
  if (!ends.every((end) => Number.isInteger(end) && end >= 0 && end < parts.length)) {
    throw new Error(`${where} joins a piece that is not in the project.`);
  }
  if (raw.part === raw.to) throw new Error(`${where} joins a piece to itself.`);
  const pair = [raw.part, raw.to].sort().join(':');
  if (earlier.has(pair)) throw new Error(`${where} joins the same two pieces as an earlier joint.`);
  earlier.add(pair);
  const joint = { id: newId(), kind: raw.kind, part: parts[raw.part].id, to: parts[raw.to].id };
  const defaults = JOINT_FIELD_DEFAULTS[raw.kind] ?? {};
  for (const field of Object.keys(JOINT_FIELDS[raw.kind])) {
    const fallback = defaults[field];
    const missing = raw[field] === undefined && field in defaults;
    const value = missing ? (typeof fallback === 'function' ? fallback(parts[raw.part], parts[raw.to]) : fallback) : jointFieldValue(raw.kind, field, raw[field]);
    if (value === undefined) throw new Error(`${where} has an invalid ${field}.`);
    joint[field] = value;
  }
  if (movesOn(joint) && joint.open > openLimit(joint)) throw new Error(`${where} has an invalid open.`);
  return joint;
}

export function parseProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a project: it is not valid JSON.');
  }
  if (data?.format !== FORMAT) throw new Error('This file is not a Woodworking planner project.');
  if (data.version > FORMAT_VERSION) throw new Error('This project was saved by a newer version of the app.');
  if (!Array.isArray(data.parts)) throw new Error('This project has no list of parts.');
  const parts = data.parts.map(partFromFile);
  const earlier = new Set();
  const joints = Array.isArray(data.joints) ? data.joints.map((raw, index) => jointFromFile(raw, index, parts, earlier)) : [];
  const name = typeof data.name === 'string' && data.name.trim() ? data.name.slice(0, 80) : 'Untitled project';
  const cutting = cuttingFromFile(data.cutting);
  const buildMoves = buildMovesFromFile(data.buildMoves, parts);
  return orderCatches({ name, parts, joints, cutting, ...(Object.keys(buildMoves).length && { buildMoves, ...(data.aroundScrews === true && { aroundScrews: true }) }) });
}

const METRIC_SHELF = { sheet: 18, back: 6, depth: 244, width: 800, height: 1000 };
const INCH_SHELF = { sheet: 0.75, back: 0.25, depth: 9.25, width: 32, height: 39.75 };

export function starterProject({ inches = false } = {}) {
  const scale = inches ? 25.4 : 1;
  const { sheet, back, depth, width, height } = Object.fromEntries(Object.entries(inches ? INCH_SHELF : METRIC_SHELF).map(([key, value]) => [key, exactMm(value * scale)]));
  const inner = width - 2 * sheet;
  const gap = (height - 4 * sheet) / 3;
  const level = inches ? exactMm : roundMm;
  const shelf = (name, y) =>
    makePart({ name, length: exactMm(inner), width: depth, thickness: sheet, pose: legacyPose('xzy'), x: sheet, y: level(y), z: back });
  return {
    name: 'Small bookshelf',
    parts: [
      makePart({ name: 'Back panel', length: height, width, thickness: back, pose: legacyPose('yxz'), species: 'birchPlywood' }),
      makePart({ name: 'Side', length: height, width: depth, thickness: sheet, pose: legacyPose('yzx'), z: back }),
      makePart({ name: 'Side', length: height, width: depth, thickness: sheet, pose: legacyPose('yzx'), x: exactMm(width - sheet), z: back }),
      shelf('Bottom', 0),
      shelf('Shelf', sheet + gap),
      shelf('Shelf', 2 * (sheet + gap)),
      shelf('Top', height - sheet),
    ],
    joints: [],
    cutting: newCutting(inches),
  };
}

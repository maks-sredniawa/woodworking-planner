import { approx, ceilLen, exactKg, exactMm, floorLen, inInches, inchSize, lbToKg, len, lenUnit, massText, mmSteps, num, unitName } from './format.js';
import {
  MAX_SIZE_MM,
  MAX_WEIGHT_KG,
  SHAPES,
  blank,
  bodyOf,
  bounds,
  cutParts,
  extents,
  isIdentity,
  movePart,
  newId,
  overlaps,
  pieceVolume,
  pieceWeight,
  poseAxes,
  projectBounds,
  recentre,
  rotatePart,
  MIN_SIZE_MM,
  roundMm,
  snapBodies,
  solidOf,
  turnAxis,
  unweighed,
} from './model.js';
import { TOUCH_MM, depthBehind, hull, meetingRegion, meetingShapes, placeSolid, prism, solidsClash, solidsGap, woodRuns } from './geometry.js';

const AXES = ['x', 'y', 'z'];

const near = (a, b) => Math.abs(a - b) < TOUCH_MM;
const findPart = (project, id) => project.parts.find((part) => part.id === id);
const jointsOf = (project) => project.joints ?? [];
const NAME_MARKS = ['\uE000', '\uE001'];
const MARKED_NAME = /\uE000[^\uE001]*\uE001/g;
let markingNames = false;
const nameOf = (part) => {
  const name = part?.name || 'Unnamed';
  return markingNames ? `${NAME_MARKS[0]}${name}${NAME_MARKS[1]}` : name;
};

function withNamesMarked(work) {
  markingNames = true;
  try {
    return work();
  } finally {
    markingNames = false;
  }
}

function boxContact(a, b) {
  const boxA = bounds(a);
  const boxB = bounds(b);
  for (const axis of AXES) {
    let sign = 0;
    if (near(boxA.max[axis], boxB.min[axis])) sign = 1;
    else if (near(boxB.max[axis], boxA.min[axis])) sign = -1;
    if (!sign) continue;
    const region = {};
    for (const other of AXES.filter((each) => each !== axis)) {
      const low = Math.max(boxA.min[other], boxB.min[other]);
      const high = Math.min(boxA.max[other], boxB.max[other]);
      if (high - low < TOUCH_MM) return null;
      region[other] = [low, high];
    }
    return { axis, sign, at: sign > 0 ? boxA.max[axis] : boxA.min[axis], region };
  }
  return null;
}

const meetingPlane = (below, above, axis) => (bounds(below).max[axis] + bounds(above).min[axis]) / 2;
const keepOr = (box, met) => (Math.abs(box - met) < TOUCH_MM ? box : roundMm(met));

function trueContact(a, b) {
  const touch = boxContact(a, b);
  if (!touch) return null;
  const [below, above] = touch.sign > 0 ? [a, b] : [b, a];
  const met = meetingRegion(solidOf(below), solidOf(above), AXES.indexOf(touch.axis), meetingPlane(below, above, touch.axis));
  if (!met) return null;
  const region = {};
  for (const [axis, [low, high]] of Object.entries(touch.region)) {
    const [from, to] = met[AXES.indexOf(axis)];
    region[axis] = [Math.max(low, keepOr(low, from)), Math.min(high, keepOr(high, to))];
  }
  return { ...touch, region };
}

const contacts = new WeakMap();

export function contact(a, b) {
  if (!contacts.has(a)) contacts.set(a, new WeakMap());
  const known = contacts.get(a);
  if (!known.has(b)) known.set(b, trueContact(a, b));
  return known.get(b);
}

const depths = new WeakMap();

function woodDepth(piece, other, footprint) {
  if (!depths.has(piece)) depths.set(piece, new WeakMap());
  const known = depths.get(piece);
  if (!known.has(other)) known.set(other, new Map());
  const byArea = known.get(other);
  const touch = contact(other, piece);
  const area = footprint ? within(touch.region, footprint) : touch.region;
  const key = JSON.stringify([Boolean(footprint), ...AXES.map((axis) => area[axis] ?? null)]);
  if (!byArea.has(key)) {
    const region = Object.fromEntries(Object.entries(area).map(([axis, span]) => [AXES.indexOf(axis), span]));
    const depth = depthBehind(solidOf(piece), AXES.indexOf(touch.axis), touch.at, touch.sign, region, footprint ? 0 : null);
    byArea.set(key, exactMm(depth ?? extents(piece)[touch.axis]));
  }
  return byArea.get(key);
}

function within(region, footprint) {
  return Object.fromEntries(Object.entries(region).map(([axis, [low, high]]) => [axis, [Math.max(low, footprint[axis][0]), Math.min(high, footprint[axis][1])]]));
}

const spanOf = ([low, high]) => exactMm(high - low);

function tenonRoom(part, touch) {
  const across = poseAxes(part.pose).thickness[1];
  const along = AXES.find((axis) => axis !== touch.axis && axis !== across);
  return { across, along, thickness: spanOf(touch.region[across]), width: spanOf(touch.region[along]) };
}

function tenonSpot(part, touch, { thickness, width }) {
  const { across, along } = tenonRoom(part, touch);
  const own = bounds(part);
  const onPart = (axis, size) => onEnd(touch.region[axis], size, [own.min[axis], own.max[axis]]);
  return { [across]: onPart(across, thickness), [along]: onPart(along, width) };
}

export function shoulderSizes(project, joint) {
  const cut = joint?.kind === 'tenon' && cutJoint(project, joint);
  if (!cut) return null;
  const spot = tenonSpot(cut.part, cut.touch, joint);
  const own = bounds(cut.part);
  const pair = (axis) => [spot[axis][0] - own.min[axis], own.max[axis] - spot[axis][1]].map((side) => exactMm(Math.max(0, side))).sort((a, b) => a - b);
  return { faces: pair(cut.room.across), edges: pair(cut.room.along) };
}

const tenonDepth = (part, to, sizes) => woodDepth(to, part, tenonSpot(part, contact(to, part), sizes));

export function touchingParts(parts, id) {
  const piece = parts.find((part) => part.id === id);
  if (!piece) return [];
  return parts.filter((part) => part.id !== id && contact(piece, part));
}

export const JOINT_KINDS = {
  screws: 'Screws',
  nails: 'Nails',
  glue: 'Glue',
  rests: 'Rests on (no fixing)',
  bracket: 'Angle bracket',
  hinge: 'Hinge',
  runner: 'Drawer runners',
  magnet: 'Magnetic catch',
  dado: 'Dado',
  tenon: 'Mortise and tenon',
  dowels: 'Dowels',
  pocketScrews: 'Pocket screws',
  shelfPins: 'Shelf pins',
  mendingPlate: 'Mending plate',
  cornerPlate: 'Corner plate',
};

export const JOINT_GROUPS = {
  Fixings: ['screws', 'nails', 'pocketScrews', 'shelfPins', 'glue', 'rests'],
  'Plates and brackets': ['bracket', 'mendingPlate', 'cornerPlate'],
  'Cut joints': ['dado', 'tenon', 'dowels'],
  Moving: ['hinge', 'runner', 'magnet'],
};

const CUT_KINDS = ['dado', 'tenon', 'dowels'];
const GOES_IN = { dado: ['length', 'width'], tenon: ['length'] };

export const HINGE_TYPES = { butt: 'Butt', concealed: 'Concealed (35 mm cup)', piano: 'Piano' };
export const FACES = { '-z': 'Back face', '-y': 'Bottom face', '-x': 'Left face', '+x': 'Right face', '+y': 'Top face', '+z': 'Front face' };
export const EDGES = { '-x': 'Left edge', '+x': 'Right edge', '-y': 'Bottom edge', '+y': 'Top edge', '-z': 'Back edge', '+z': 'Front edge' };
export const SLIDE_DIRECTIONS = { '+z': 'Front', '-z': 'Back', '+x': 'Right', '-x': 'Left', '+y': 'Up', '-y': 'Down' };
export const RUNNER_EXTENSIONS = { full: 'Full extension', threeQuarter: '3/4 extension' };
const RUNNER_ITEMS = { full: 'Full-extension drawer runner', threeQuarter: '3/4-extension drawer runner' };
const RUNNER_PLAY_MM = 0.5;
const CATCH_FORCE_KG = 3;
const CATCH_MOST_KG = 100;
export const SHELF_GAP_MOST_MM = 10;
const EXTRA_HOLES_MOST = 40;
const HOLE_FROM_END_DIAMETERS = 2;
const LEAST_WOOD_MM = 2;
const CLOSE_ENOUGH_MM = 0.001;

const CONCEALED_CUP_MM = 35;
const CONCEALED_DOOR_MM = 16;
const EDGE_PREFERENCE = ['-z', '-x', '+y', '+x', '-y', '+z'];
const HEAD_MM = 2;

const INCH = 25.4;
const inch = (value) => exactMm(value * INCH);
const inchList = (list) => list.map(inch);
const roundTo = (value, step) => exactMm(Math.round(exactMm(value / step)) * step);
const floorTo = (value, step) => exactMm(Math.floor(exactMm(value / step)) * step);

const MM_PLATES = [[40, 12], [50, 12], [63, 16], [80, 16]];
const NAILS_IN = [[1 / 2, 1], [5 / 8, 1.2], [3 / 4, 1.2], [1, 1.5], [1.25, 1.7], [1.5, 1.8], [1.75, 1.8], [2, 2.3], [2.5, 2.5], [3, 2.9], [3.5, 3]];

const KITS = {
  mm: {
    screwLengths: [12, 16, 20, 25, 30, 35, 40, 45, 50, 60, 70, 80, 90, 100, 120],
    screwGauge: (through) => (through <= 12 ? 3.5 : through >= 30 ? 5 : 4),
    screwBite: 15,
    screwEvery: 150,
    nailLengths: [15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100],
    nailDiameter: (length) => (length <= 25 ? 1.2 : length <= 50 ? 2 : 2.8),
    nailEvery: 100,
    bracketLeg: 40,
    bracketWidth: (leg) => (leg >= 60 ? 20 : 16),
    bracketEvery: 400,
    shortScrews: [6, 8, 10],
    thinStock: 12,
    plateScrews: [12, 16, 20],
    plates: { mendingPlate: MM_PLATES, cornerPlate: MM_PLATES },
    twoPlatesOver: 300,
    pocketLength: (thick) => (thick < 15 ? 25 : thick <= 22 ? 32 : thick <= 30 ? 38 : 64),
    pocketEvery: 150,
    hingeCounts: [900, 1500],
    buttUpTo: 600,
    buttSizes: [50, 75],
    sixScrewsFrom: 65,
    pianoEvery: 100,
    dadoStep: 1,
    tenonStep: 1,
    tenonLeast: 6,
    tenonHalfStep: 0.1,
    tenonShoulderFrom: 60,
    tenonShoulders: 20,
    tenonWidthStep: 0.1,
    tenonLengthStep: 5,
    dowel: (thinner) => (thinner < 15 ? [6, 30] : thinner <= 25 ? [8, 40] : [10, 50]),
    dowelLengths: [20, 25, 30, 35, 40, 50, 60],
    dowelEvery: 50,
    runnerLengths: [250, 300, 350, 400, 450, 500, 550, 600],
    runnerThickness: 12.7,
    runnerHeight: 45,
    runnerScrew: [3.5, 16],
    runnerLoad: 45,
    catchScrew: [3, 12],
    shelfPin: [5, 16],
    shelfPinInset: 37,
    shelfPinDepthStep: 1,
    shelfPinGap: 1,
    shelfPinEvery: 32,
  },
  in: {
    screwLengths: inchList([3 / 8, 1 / 2, 5 / 8, 3 / 4, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4]),
    screwGauge: (through, length) => (length > inch(3) || through >= inch(1.25) ? 5 : through <= inch(0.5) ? 3.5 : 4),
    screwBite: inch(5 / 8),
    screwEvery: inch(6),
    nailLengths: NAILS_IN.map(([length]) => inch(length)),
    nailDiameter: (length) => NAILS_IN.find(([each]) => inch(each) === length)[1],
    nailEvery: inch(4),
    bracketLeg: inch(1.5),
    bracketWidth: (leg) => inch(leg >= inch(3) ? 3 / 4 : 5 / 8),
    bracketEvery: inch(16),
    shortScrews: inchList([1 / 4, 3 / 8]),
    thinStock: inch(1 / 2),
    plateScrews: inchList([1 / 2, 5 / 8, 3 / 4]),
    plates: {
      mendingPlate: [[2, 1 / 2], [2.5, 5 / 8], [3, 5 / 8], [4, 5 / 8]].map(inchList),
      cornerPlate: [[2, 3 / 8], [2.5, 1 / 2], [3, 1 / 2]].map(inchList),
    },
    twoPlatesOver: inch(12),
    pocketLength: (thick, species) =>
      species === 'birchPlywood' && thick <= inch(1 / 2)
        ? inch(3 / 4)
        : [[11 / 16, 1], [7 / 8, 1.25], [21 / 16, 1.5], [Infinity, 2.5]].find(([under]) => thick < inch(under)).map(inch)[1],
    pocketEvery: inch(6),
    hingeCounts: [inch(36), inch(60)],
    buttUpTo: inch(24),
    buttSizes: [inch(2), inch(3)],
    sixScrewsFrom: inch(2.5),
    pianoEvery: inch(4),
    dadoStep: inch(1 / 16),
    tenonStep: inch(1 / 16),
    tenonLeast: inch(1 / 4),
    tenonHalfStep: inch(1 / 16),
    tenonShoulderFrom: inch(2.5),
    tenonShoulders: inch(3 / 4),
    tenonWidthStep: inch(1 / 16),
    tenonLengthStep: inch(1 / 4),
    dowel: (thinner) => (thinner < inch(5 / 8) ? [inch(1 / 4), inch(1.25)] : thinner <= inch(1) ? [inch(3 / 8), inch(1.5)] : [inch(1 / 2), inch(2)]),
    dowelLengths: inchList([1, 1.25, 1.5, 2, 2.5]),
    dowelEvery: inch(2),
    runnerLengths: inchList([10, 12, 14, 16, 18, 20, 22, 24]),
    runnerThickness: inch(1 / 2),
    runnerHeight: inch(1.75),
    runnerScrew: [3.5, inch(5 / 8)],
    runnerLoad: lbToKg(100),
    catchScrew: [3, inch(1 / 2)],
    shelfPin: inchList([1 / 4, 5 / 8]),
    shelfPinInset: inch(1.5),
    shelfPinDepthStep: inch(1 / 16),
    shelfPinGap: inch(1 / 32),
    shelfPinEvery: inch(1.25),
  },
};

function standard(sizes, wanted, most) {
  const fitting = sizes.filter((size) => size <= most);
  return sizes.find((size) => size >= wanted && size <= most) ?? fitting.at(-1) ?? sizes[0];
}

const largestUpTo = (sizes, most) => sizes.filter((size) => size <= most).at(-1) ?? sizes[0];

const fixingScrew = (kit, sizes, depth) => largestUpTo([...kit.shortScrews, ...sizes], Math.max(depth - HEAD_MM, Math.min(kit.thinStock, depth)));

function meeting(part, to) {
  const touch = contact(to, part);
  if (!touch) return null;
  const spans = Object.values(touch.region).map(([low, high]) => high - low);
  const depths = [extents(part)[touch.axis], extents(to)[touch.axis]].sort((a, b) => a - b);
  return { ...touch, long: Math.max(...spans), short: Math.min(...spans), through: depths[0], into: depths[1] };
}

const goesThroughPart = (part, to, touch) => extents(part)[touch.axis] <= extents(to)[touch.axis];

function fixingDepths(part, to, count) {
  const touch = contact(to, part);
  const [through, into] = goesThroughPart(part, to, touch) ? [part, to] : [to, part];
  const spots = dowelSpots(part, to, { count, diameter: 0 });
  const least = (piece, other) => Math.min(...spots.map((spot) => woodDepth(piece, other, spot)));
  return { through: least(through, into), into: least(into, through) };
}

function fixingTooLong(joint, part, to, meet) {
  const wood = fixingDepths(part, to, joint.count);
  const most = wood.through + wood.into;
  if (joint.length <= most) return null;
  const boxed = wood.through === exactMm(meet.through) && wood.into === exactMm(meet.into);
  const where = boxed ? 'both pieces together' : `the wood where the ${joint.kind} sit`;
  return `Longer than ${where} (${lenUnit(most)}): it will come out the other side.`;
}

const edgeAxis = (edge) => edge[1];
const edgeSign = (edge) => (edge[0] === '-' ? -1 : 1);

function edgeCoordinate(part, edge) {
  const box = bounds(part);
  return edgeSign(edge) < 0 ? box.min[edgeAxis(edge)] : box.max[edgeAxis(edge)];
}

export function hingeEdges(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  return touch ? Object.keys(EDGES).filter((edge) => edgeAxis(edge) !== touch.axis) : [];
}

function defaultEdge(part, to, touch) {
  const box = bounds(to);
  const centre = (axis) => (box.min[axis] + box.max[axis]) / 2;
  const candidates = EDGE_PREFERENCE.filter((edge) => edgeAxis(edge) !== touch.axis);
  const distance = (edge) => Math.abs(edgeCoordinate(part, edge) - centre(edgeAxis(edge)));
  return candidates.reduce((best, edge) => (distance(edge) < distance(best) - TOUCH_MM ? edge : best));
}

export const movesOn = (joint) => joint?.kind === 'hinge' || joint?.kind === 'runner';
export const fixes = (joint) => !movesOn(joint) && joint?.kind !== 'magnet';
export const runnerTravel = (joint) => (joint.extension === 'threeQuarter' ? exactMm(joint.length * 0.75) : joint.length);
export const openLimit = (joint) => (joint.kind === 'runner' ? runnerTravel(joint) : joint.opensTo);

const slideOptions = (touch) => Object.keys(SLIDE_DIRECTIONS).filter((direction) => edgeAxis(direction) !== touch.axis);

export function slideDirections(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  return touch ? slideOptions(touch) : [];
}

function defaultDirection(part, to, touch) {
  const gap = (direction) => Math.abs(edgeCoordinate(part, direction) - edgeCoordinate(to, direction));
  const level = slideOptions(touch).filter((direction) => edgeAxis(direction) !== 'y');
  return level.reduce((best, direction) => (gap(direction) < gap(best) - TOUCH_MM ? direction : best));
}

const slideDirectionOf = (joint, part, to, touch) => (slideOptions(touch).includes(joint.direction) ? joint.direction : defaultDirection(part, to, touch));

const hingeAxisOf = (touch, edge) => AXES.find((axis) => axis !== touch.axis && axis !== edgeAxis(edge));

const thickness = (part) => Math.min(...Object.values(extents(part)));
const kitOf = (part, to) => KITS[inchSize(Math.min(thickness(part), thickness(to))) ? 'in' : 'mm'];
const thicknessAxis = (part) => poseAxes(part.pose).thickness[1];
const span = ([low, high]) => high - low;
const thirdAxis = (a, b) => AXES.find((axis) => axis !== a && axis !== b);

function flushFaces(part, to, touch) {
  return Object.keys(FACES).filter((face) => edgeAxis(face) !== touch.axis && near(edgeCoordinate(part, face), edgeCoordinate(to, face)));
}

function plateCorner(part, to, touch, face) {
  const along = thirdAxis(touch.axis, edgeAxis(face));
  const [low, high] = touch.region[along];
  const pieces = [part, to].map((piece) => ({ piece, box: bounds(piece) }));
  for (const [end, out] of [[low, -1], [high, 1]]) {
    const reach = ({ box }) => (out < 0 ? box.min[along] : box.max[along]);
    const ending = pieces.find((entry) => near(reach(entry), end));
    const going = pieces.find((entry) => entry !== ending && out * (reach(entry) - end) >= TOUCH_MM);
    if (ending && going) {
      return { along, end, out, into: going.piece === part ? touch.sign : -touch.sign, ending: ending.piece, going: going.piece };
    }
  }
  return null;
}

const plateKind = (kind) => kind === 'mendingPlate' || kind === 'cornerPlate';

const PLATE_SAMPLES = 5;
const SAMPLE_INSET_MM = 0.1;

const sampled = ([low, high]) => Array.from({ length: PLATE_SAMPLES }, (_, i) => low + ((high - low) * i) / (PLATE_SAMPLES - 1));

const BARE_KEPT = 500;
const bareAnswers = new Map();

function placedShape(piece, origin) {
  const { id, name, x, y, z, ...shape } = piece;
  return { ...shape, at: AXES.map((axis) => exactMm(piece[axis] - origin[axis])) };
}

const shiftedFootprint = (footprint, origin) =>
  AXES.map((axis) => footprint[axis]?.map((value) => exactMm(value - origin[axis])) ?? null);

function bareUnder(footprints, part, to, face) {
  const key = JSON.stringify([face, placedShape(part, part), placedShape(to, part), footprints.map((footprint) => shiftedFootprint(footprint, part))]);
  if (!bareAnswers.has(key)) {
    if (bareAnswers.size > BARE_KEPT) bareAnswers.clear();
    bareAnswers.set(key, [part, to].indexOf(findBare(footprints, part, to, face)));
  }
  return [part, to][bareAnswers.get(key)] ?? null;
}

function findBare(footprints, part, to, face) {
  const axis = edgeAxis(face);
  const [first, second] = AXES.filter((each) => each !== axis);
  for (const piece of [part, to]) {
    const box = bounds(piece);
    const surface = edgeCoordinate(piece, face);
    const clip = (range, along) => [Math.max(Math.min(...range), box.min[along]) + SAMPLE_INSET_MM, Math.min(Math.max(...range), box.max[along]) - SAMPLE_INSET_MM];
    for (const footprint of footprints) {
      const [one, two] = [clip(footprint[first], first), clip(footprint[second], second)];
      if (one[0] > one[1] || two[0] > two[1]) continue;
      for (const a of sampled(one)) {
        for (const b of sampled(two)) {
          const point = at({ [axis]: surface, [first]: a, [second]: b });
          const runs = woodRuns(solidOf(piece), AXES.indexOf(axis), point);
          if (!runs.some(([low, high]) => low <= surface + TOUCH_MM && high >= surface - TOUCH_MM)) return piece;
        }
      }
    }
  }
  return null;
}

function stockPlateBare(kind, part, to, touch, face) {
  const kit = kitOf(part, to);
  const room = plateRoom(kind, part, to, touch, face);
  const plate = stockPlate(room, kit.plates[kind]);
  if (!plate) return null;
  const [length, width] = plate;
  const joint = kind === 'mendingPlate' ? { kind, length, width, count: platesAlong(room, kit) } : { kind, leg: length, width };
  return bareUnder(plateFootprints(joint, part, to, touch, face), part, to, face);
}

const plateSpots = new WeakMap();

function platesOn(kind, part, to, touch) {
  if (!plateSpots.has(part)) plateSpots.set(part, new WeakMap());
  const known = plateSpots.get(part);
  if (!known.has(to)) known.set(to, new Map());
  const byKind = known.get(to);
  if (!byKind.has(kind)) {
    const flush = flushFaces(part, to, touch);
    const placed = kind === 'cornerPlate' ? flush.filter((face) => plateCorner(part, to, touch, face)) : flush;
    const spots = placed.map((face) => ({ face, bare: stockPlateBare(kind, part, to, touch, face) }));
    byKind.set(kind, { placed, faces: spots.filter(({ bare }) => !bare).map(({ face }) => face), bare: spots.find(({ bare }) => bare)?.bare ?? null });
  }
  return byKind.get(kind);
}

function facesFor(kind, part, to, touch) {
  if (kind === 'pocketScrews') {
    const axis = thicknessAxis(part);
    return axis === touch.axis ? [] : [`-${axis}`, `+${axis}`];
  }
  return plateKind(kind) ? platesOn(kind, part, to, touch).faces : [];
}

export function jointFaces(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  return touch ? facesFor(joint.kind, part, to, touch) : [];
}

function faceOf(joint, part, to, touch) {
  const faces = facesFor(joint.kind, part, to, touch);
  if (faces.includes(joint.face)) return joint.face;
  if (joint.kind === 'pocketScrews') return faces.length ? pocketFace(part, to) : null;
  return roomiestPlate(joint.kind, part, to, touch)?.face ?? null;
}

export function jointFace(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  return touch ? faceOf(joint, part, to, touch) : null;
}

function roomiestPlate(kind, part, to, touch) {
  const plates = kitOf(part, to).plates[kind];
  const rooms = facesFor(kind, part, to, touch)
    .map((face) => ({ face, room: plateRoom(kind, part, to, touch, face) }))
    .sort((a, b) => b.room.width - a.room.width);
  return rooms.find(({ room }) => stockPlate(room, plates)) ?? rooms[0];
}

function plateRefusal(kind, part, to, touch) {
  const lineUp = `Line up a face of ${nameOf(part)} with a face of ${nameOf(to)} first.`;
  const flush = flushFaces(part, to, touch);
  if (kind === 'mendingPlate' && !flush.length) return `A mending plate needs one flat face running across both pieces. ${lineUp}`;
  const needs = 'A corner plate needs two pieces meeting at a right angle with one flat face across both';
  if (!flush.length) return `${needs}. ${lineUp}`;
  const { placed, faces, bare } = platesOn(kind, part, to, touch);
  if (!placed.length) return `${needs}, and these are in line. Use a mending plate instead.`;
  if (faces.length) return null;
  return `A ${JOINT_KINDS[kind].toLowerCase()} has to lie flat on both pieces, and here it would hang over the edge of ${nameOf(bare)}. Use screws instead.`;
}

const pocketLength = (drilled, kit) => kit.pocketLength(extents(drilled)[thicknessAxis(drilled)], drilled.species);

const pocketRefusal = 'Pocket screws go through the end or edge of one piece, and these lie face to face. Use screws instead.';

function pocketProblem(joint, part, to, touch) {
  if (thicknessAxis(part) === touch.axis) return pocketRefusal;
  const out = joint.length - extents(part)[thicknessAxis(part)];
  const depth = extents(to)[touch.axis];
  return out > depth ? `The pocket screws (${len(joint.length)}) come out the far side of ${nameOf(to)} (${len(depth)} thick).` : null;
}

const plateFits = (room, [length, width]) => width <= room.width && length <= room.length(width);
const platesAlong = (room, kit) => (room.line > kit.twoPlatesOver ? 2 : 1);
const stockPlate = (room, plates) => plates.filter((plate) => plateFits(room, plate)).at(-1) ?? null;
const plateSize = (kind, length, width) => (kind === 'mendingPlate' ? [length, width] : [length, length, width]).map(len).join(' × ');

function plateMissing(kind, part, to, touch) {
  const { room } = roomiestPlate(kind, part, to, touch);
  const plates = kitOf(part, to).plates[kind];
  if (stockPlate(room, plates)) return null;
  const [length, width] = plates[0];
  const smallest = `Even the smallest ${JOINT_KINDS[kind].toLowerCase()} (${plateSize(kind, length, width)})`;
  if (width > room.width) return `${smallest} is wider than the face it would sit on (${len(room.width)}).`;
  return `${smallest} is longer than these pieces leave room for (${len(room.length(width))}).`;
}

function screwsTooLong(length, holds) {
  const thin = holds.filter(({ depth }) => length > depth).sort((a, b) => a.depth - b.depth)[0];
  return thin ? `The screws (${len(length)}) are longer than ${nameOf(thin.piece)} is thick (${len(thin.depth)}).` : null;
}

function plateScrews(part, to, face) {
  const depth = Math.min(extents(part)[edgeAxis(face)], extents(to)[edgeAxis(face)]);
  const kit = kitOf(part, to);
  return { screwsEach: 4, screwDiameter: 3.5, screwLength: fixingScrew(kit, kit.plateScrews, depth) };
}

function plateRoom(kind, part, to, touch, face) {
  if (kind === 'mendingPlate') {
    const line = span(touch.region[thirdAxis(touch.axis, edgeAxis(face))]);
    const length = 2 * Math.min(extents(part)[touch.axis], extents(to)[touch.axis]);
    return { length: () => length, width: line, line };
  }
  const corner = plateCorner(part, to, touch, face);
  const going = bounds(corner.going);
  const beyond = corner.out * ((corner.out < 0 ? going.min : going.max)[corner.along] - corner.end);
  const past = Math.min(extents(corner.ending)[touch.axis], beyond);
  return {
    length: (width) => past + width,
    width: Math.min(extents(corner.going)[touch.axis], extents(corner.ending)[corner.along]),
  };
}

function pocketFace(part, to) {
  const axis = thicknessAxis(part);
  const own = bounds(part);
  const other = bounds(to);
  const onlyAbove = other.max[axis] - own.max[axis] >= TOUCH_MM && own.min[axis] - other.min[axis] < TOUCH_MM;
  return `${onlyAbove ? '+' : '-'}${axis}`;
}

function bracketHolds(corner, part, to) {
  const piece = (id) => (id === part.id ? part : to);
  return [[piece(corner.base), corner.axis], [piece(corner.standing), corner.across]].map(([each, axis]) => ({ piece: each, depth: extents(each)[axis] }));
}

function hingeTypeDefaults(type, edgeLength, part, to) {
  const kit = kitOf(part, to);
  const screwLength = largestUpTo(kit.screwLengths, Math.min(thickness(part), thickness(to)) - HEAD_MM);
  if (type === 'piano') {
    return { count: 1, size: edgeLength, screwsEach: 2 * Math.ceil(exactMm(edgeLength / kit.pianoEvery)), screwDiameter: 3, screwLength, opensTo: 180 };
  }
  const [two, three] = kit.hingeCounts;
  const count = edgeLength <= two ? 2 : edgeLength <= three ? 3 : 4;
  if (type === 'concealed') return { count, size: CONCEALED_CUP_MM, screwsEach: 4, screwDiameter: 3.5, screwLength, opensTo: 110 };
  const size = kit.buttSizes[edgeLength <= kit.buttUpTo ? 0 : 1];
  return { count, size, screwsEach: size >= kit.sixScrewsFrom ? 6 : 4, screwDiameter: 3.5, screwLength, opensTo: 180 };
}

function hingeDefaults(meet, part, to) {
  const edge = defaultEdge(part, to, meet);
  const edgeLength = extents(part)[hingeAxisOf(meet, edge)];
  return { hingeType: 'butt', edge, open: 0, stops: true, ...hingeTypeDefaults('butt', edgeLength, part, to) };
}

function runnerSizes(part, to, direction) {
  const kit = kitOf(part, to);
  const [screwDiameter, screwLength] = kit.runnerScrew;
  return {
    length: largestUpTo(kit.runnerLengths, extents(part)[edgeAxis(direction)]),
    thickness: kit.runnerThickness,
    height: kit.runnerHeight,
    screwsEach: 6,
    screwDiameter,
    screwLength,
  };
}

function runnerDefaults(meet, part, to) {
  const direction = defaultDirection(part, to, meet);
  return { direction, extension: 'full', ...runnerSizes(part, to, direction), load: kitOf(part, to).runnerLoad, open: 0, stops: true };
}

const every = (length, spacing) => Math.max(2, Math.ceil(exactMm(length / spacing)));

const DEFAULTS = {
  screws: (_, part, to) => {
    const kit = kitOf(part, to);
    const count = every(sharedLength(part, to), kit.screwEvery);
    const { through, into } = fixingDepths(part, to, count);
    const length = standard(kit.screwLengths, through + Math.min(into, Math.max(kit.screwBite, 1.5 * through)), through + into);
    return { count, diameter: kit.screwGauge(through, length), length, glued: false };
  },
  nails: (_, part, to) => {
    const kit = kitOf(part, to);
    const count = every(sharedLength(part, to), kit.nailEvery);
    const { through, into } = fixingDepths(part, to, count);
    const length = standard(kit.nailLengths, 2.5 * through, through + into);
    return { count, diameter: kit.nailDiameter(length), length, glued: false };
  },
  glue: () => ({}),
  rests: () => ({}),
  bracket: ({ long, through }, part, to) => {
    const kit = kitOf(part, to);
    const leg = kit.bracketLeg;
    const corner = insideCorner(to, part);
    const depth = corner ? Math.min(...bracketHolds(corner, part, to).map((hold) => hold.depth)) : through;
    return {
      count: every(long, kit.bracketEvery),
      leg,
      width: kit.bracketWidth(leg),
      screwsEach: 4,
      screwDiameter: 3.5,
      screwLength: fixingScrew(kit, kit.screwLengths, depth),
      glued: false,
    };
  },
  hinge: hingeDefaults,
  runner: runnerDefaults,
  magnet: (_, part, to) => {
    const [screwDiameter, screwLength] = kitOf(part, to).catchScrew;
    return { count: 1, force: CATCH_FORCE_KG, screwsEach: 2, screwDiameter, screwLength };
  },
  dado: (meet, part, to) => {
    const { dadoStep } = kitOf(part, to);
    return { depth: Math.max(dadoStep, roundTo(woodDepth(to, part) / 3, dadoStep)), glued: true };
  },
  tenon: (meet, part, to) => {
    const kit = kitOf(part, to);
    const { width, thickness: across } = tenonRoom(part, meet);
    const sizes = {
      thickness: Math.min(Math.max(kit.tenonLeast, roundTo(across / 3, kit.tenonStep)), floorTo(across / 2, kit.tenonHalfStep)),
      width: roundTo(width >= kit.tenonShoulderFrom ? width - kit.tenonShoulders : width / 2, kit.tenonWidthStep),
    };
    const depth = tenonDepth(part, to, sizes);
    const step = kit.tenonLengthStep;
    return { length: Math.min(depth, Math.max(step, floorTo((2 * depth) / 3, step))), ...sizes, through: false, glued: true };
  },
  dowels: (_, part, to) => {
    const kit = kitOf(part, to);
    const [diameter, longest] = kit.dowel(Math.min(thickness(part), thickness(to)));
    const count = Math.max(2, Math.floor(exactMm(sharedLength(part, to) / kit.dowelEvery)));
    const length = Math.min(longest, largestUpTo(kit.dowelLengths, holeRoom(part, to, { count, diameter })));
    return { count, diameter, length, glued: true };
  },
  mendingPlate: (meet, part, to, wanted) => {
    const kit = kitOf(part, to);
    const face = faceOf({ kind: 'mendingPlate', face: wanted?.face }, part, to, meet);
    const room = plateRoom('mendingPlate', part, to, meet, face);
    const plate = stockPlate(room, kit.plates.mendingPlate);
    return { count: platesAlong(room, kit), ...(plate && { length: plate[0], width: plate[1] }), ...plateScrews(part, to, face), face, glued: false };
  },
  cornerPlate: (meet, part, to, wanted) => {
    const face = faceOf({ kind: 'cornerPlate', face: wanted?.face }, part, to, meet);
    const plate = stockPlate(plateRoom('cornerPlate', part, to, meet, face), kitOf(part, to).plates.cornerPlate);
    return { ...(plate && { leg: plate[0], width: plate[1] }), ...plateScrews(part, to, face), face, glued: false };
  },
  pocketScrews: (meet, part, to, wanted) => {
    const kit = kitOf(part, to);
    const line = span(meet.region[thirdAxis(meet.axis, thicknessAxis(part))]);
    const face = faceOf({ kind: 'pocketScrews', face: wanted?.face }, part, to, meet);
    const extra = Math.floor(exactMm(Math.max(0, line - kit.pocketEvery) / kit.pocketEvery));
    return { count: 2 + extra, diameter: 4, length: pocketLength(part, kit), ...(face && { face }), glued: false };
  },
  shelfPins: (meet, part, to) => {
    const kit = kitOf(part, to);
    const [diameter, length] = kit.shelfPin;
    const depth = Math.max(kit.shelfPinDepthStep, floorTo(Math.min(length, extents(to)[meet.axis]) / 2, kit.shelfPinDepthStep));
    return { count: 2, diameter, length, depth, gap: part.shape === 'board' ? kit.shelfPinGap : 0, holesAbove: 0, holesBelow: 0 };
  },
};


const longAndShort = (region) => Object.keys(region).sort((a, b) => region[b][1] - region[b][0] - (region[a][1] - region[a][0]));

const FIXING_INSET_MM = 25;
const sharedLines = new WeakMap();

function sharedWood(piece, other) {
  if (!sharedLines.has(piece)) sharedLines.set(piece, new WeakMap());
  const known = sharedLines.get(piece);
  if (!known.has(other)) known.set(other, findSharedWood(piece, other));
  return known.get(other);
}

function findSharedWood(piece, other) {
  const { axis, at: plane, region } = contact(other, piece);
  const [long, short] = longAndShort(region);
  const [low, high] = region[long];
  const lineStart = at({ [axis]: plane, [long]: low, [short]: middleOf(region[short]) });
  const [mine, theirs] = [piece, other].map((owner) => woodRuns(solidOf(owner), AXES.indexOf(long), lineStart));
  const snapped = (end, value) => (near(end, value) ? end : exactMm(value));
  const shared = mine
    .flatMap(([from, to]) => theirs.map(([start, stop]) => [snapped(low, Math.max(from, start, low)), snapped(high, Math.min(to, stop, high))]))
    .filter(([from, to]) => to - from > TOUCH_MM)
    .sort((a, b) => a[0] - b[0]);
  return shared.length ? shared : [[low, high]];
}

const lengthOf = (runs) => runs.reduce((sum, [from, to]) => sum + (to - from), 0);
const sharedLength = (part, to) => lengthOf(sharedWood(part, to));

function shareOut(runs, count) {
  const steps = runs.map(([from, to]) => mmSteps(to - from));
  const total = steps.reduce((sum, each) => sum + each, 0);
  const counts = steps.map((each) => Math.floor((count * each) / total));
  const byRemainder = steps.map((each, i) => [(count * each) % total, i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  const left = count - counts.reduce((sum, each) => sum + each, 0);
  for (const [, i] of byRemainder.slice(0, left)) counts[i] += 1;
  return counts;
}

function dowelSpots(piece, other, { count, diameter }) {
  const { region } = contact(other, piece);
  const [long, short] = longAndShort(region);
  const middle = middleOf(region[short]);
  const half = diameter / 2;
  const runs = sharedWood(piece, other);
  const counts = shareOut(runs, count);
  const centres = runs.flatMap((run, i) => (counts[i] ? spread(counts[i], ...run, FIXING_INSET_MM) : []));
  return centres.map((value) => ({ [long]: [value - half, value + half], [short]: [middle - half, middle + half] }));
}

function holeDepth(piece, other, dowels) {
  const shallowest = Math.min(...dowelSpots(piece, other, dowels).map((spot) => woodDepth(piece, other, spot)));
  return Math.floor((2 * shallowest) / 3);
}

const holeRoom = (part, to, dowels) => holeDepth(part, to, dowels) + holeDepth(to, part, dowels);

export const sideOf = (part, axis) => Object.entries(poseAxes(part.pose)).find(([, signed]) => signed[1] === axis)?.[0];
export const SIDE_WORDS = { length: 'end', width: 'edge', thickness: 'face' };
const housesIn = (kind, to, axis) => (kind === 'dado' ? sideOf(to, axis) === 'thickness' : sideOf(to, axis) !== 'length');

function onlyBoard(kind, piece) {
  const shape = SHAPES[piece.shape].toLowerCase();
  const only = kind === 'tenon' ? 'Only a board can have a tenon.' : 'Only a board can sit in a dado.';
  return `${only} ${nameOf(piece)} is ${/^[aeiou]/.test(shape) ? 'an' : 'a'} ${shape}.`;
}

function howTheyMeet(part, to, axis) {
  const [a, b] = [part, to].sort((one, two) => Object.keys(SIDE_WORDS).indexOf(sideOf(one, axis)) - Object.keys(SIDE_WORDS).indexOf(sideOf(two, axis)));
  const [sideA, sideB] = [sideOf(a, axis), sideOf(b, axis)];
  if (sideA === sideB) return sideA === 'thickness' ? 'these lie face to face' : `these meet ${SIDE_WORDS[sideA]} to ${SIDE_WORDS[sideA]}`;
  if (sideB === 'thickness') return `${nameOf(a)} meets ${nameOf(b)} with its ${SIDE_WORDS[sideA]}`;
  return `${nameOf(a)} meets the ${SIDE_WORDS[sideB]} of ${nameOf(b)} with its ${SIDE_WORDS[sideA]}`;
}

function cutRoles(kind, part, to) {
  const axis = contact(to, part).axis;
  const goesIn = (piece) => (piece.shape === 'board' ? GOES_IN[kind].includes(sideOf(piece, axis)) : sideOf(piece, axis) !== 'thickness');
  const able = [[part, to], [to, part]].filter(([piece, housing]) => goesIn(piece) && housesIn(kind, housing, axis));
  if (!able.length) {
    const needs = kind === 'tenon' ? 'A tenon needs the end' : 'A dado needs the end or edge';
    return { error: `${needs} of one piece against a face of the other, and ${howTheyMeet(part, to, axis)}.` };
  }
  const fit = able.find(([piece]) => piece.shape === 'board');
  if (!fit) return { error: onlyBoard(kind, able[0][0]) };
  return { part: fit[0], to: fit[1] };
}

export function cutJoint(project, joint) {
  if (!CUT_KINDS.includes(joint?.kind)) return null;
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(part, to);
  if (!touch) return null;
  const side = sideOf(part, touch.axis);
  if (GOES_IN[joint.kind] && (part.shape !== 'board' || !GOES_IN[joint.kind].includes(side) || !housesIn(joint.kind, to, touch.axis))) return null;
  const depth = joint.kind === 'tenon' ? tenonDepth(part, to, joint) : woodDepth(to, part);
  const reach = { dado: joint.depth, tenon: joint.through ? depth : joint.length, dowels: joint.length }[joint.kind];
  return { part, to, touch, side, depth, reach, room: GOES_IN[joint.kind] && tenonRoom(part, touch) };
}

export function joinedTo(project, id) {
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length) {
    const current = queue.shift();
    for (const joint of jointsOf(project)) {
      const other = joint.part === current ? joint.to : joint.to === current ? joint.part : null;
      if (other && !seen.has(other)) {
        seen.add(other);
        queue.push(other);
      }
    }
  }
  return seen;
}

const samePair = (joint, a, b) => (joint.part === a && joint.to === b) || (joint.part === b && joint.to === a);

function unionFind() {
  const parent = new Map();
  const find = (id) => {
    if (!parent.has(id)) parent.set(id, id);
    const up = parent.get(id);
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  return { find, union: (a, b) => parent.set(find(a), find(b)) };
}

const IDENTITY = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], o: [0, 0, 0] };

function multiply(a, b) {
  const m = [];
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      m.push(a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col]);
    }
  }
  return m;
}

const apply = (m, v) => [0, 1, 2].map((row) => m[row * 3] * v[0] + m[row * 3 + 1] * v[1] + m[row * 3 + 2] * v[2]);

export function transformPoint(placement, point) {
  return apply(placement.m, point).map((value, i) => value + placement.o[i]);
}

function compose(outer, inner) {
  return { m: multiply(outer.m, inner.m), o: transformPoint(outer, inner.o) };
}

function rotationAbout(point, direction, degrees) {
  const [x, y, z] = direction;
  const angle = (degrees * Math.PI) / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const m = [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
  const turned = apply(m, point);
  return { m, o: point.map((value, i) => value - turned[i]) };
}

const unit = (axis, sign = 1) => AXES.map((each) => (each === axis ? sign : 0));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const point = (record) => AXES.map((axis) => record[axis]);

function hingeLine(part, touch, edge) {
  const box = bounds(part);
  const along = hingeAxisOf(touch, edge);
  const origin = { [touch.axis]: touch.at, [edgeAxis(edge)]: edgeCoordinate(part, edge), [along]: box.min[along] };
  const centre = AXES.map((axis) => (box.min[axis] + box.max[axis]) / 2);
  const start = point(origin);
  const direction = unit(along);
  const away = dot(cross(direction, centre.map((value, i) => value - start[i])), unit(touch.axis, touch.sign));
  const length = box.max[along] - box.min[along];
  if (away >= 0) return { origin: start, direction, length };
  start[AXES.indexOf(along)] = box.max[along];
  return { origin: start, direction: direction.map((value) => -value), length };
}

function fixedPath(project, from, to, skip) {
  const previous = new Map([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const current = queue.shift();
    if (current === to) break;
    for (const joint of jointsOf(project)) {
      if (joint === skip || joint.kind === 'magnet') continue;
      const other = joint.part === current ? joint.to : joint.to === current ? joint.part : null;
      if (other && !previous.has(other)) {
        previous.set(other, { from: current, joint });
        queue.push(other);
      }
    }
  }
  if (!previous.has(to)) return null;
  const steps = [];
  for (let at = to; previous.get(at); at = previous.get(at).from) steps.unshift(previous.get(at));
  return steps;
}

function jamReason(project, mover, why) {
  const part = findPart(project, mover.part);
  const to = findPart(project, mover.to);
  const cant = mover.kind === 'runner' ? 'Can’t slide' : 'Can’t swing';
  if (why === 'apart') return `${cant}: ${nameOf(part)} no longer touches ${nameOf(to)}.`;
  const path = fixedPath(project, mover.part, mover.to, mover) ?? [];
  const between = path.slice(1).map((step) => nameOf(findPart(project, step.from)));
  const fixed = path.every((step) => !movesOn(step.joint));
  const verb = fixed ? 'fixed' : 'held';
  const through = between.length ? ` through ${between.join(' and ')}` : '';
  return `${cant}: ${nameOf(part)} is also ${verb} to ${nameOf(to)}${through}.`;
}

const translation = (direction, distance) => ({ m: IDENTITY.m, o: direction.map((value) => value * distance) });

export function mechanism(project) {
  const groups = unionFind();
  for (const joint of jointsOf(project)) if (fixes(joint)) groups.union(joint.part, joint.to);
  const tree = unionFind();
  const hangsOn = new Map();
  const movers = new Map();
  for (const joint of jointsOf(project)) {
    if (!movesOn(joint)) continue;
    const part = findPart(project, joint.part);
    const to = findPart(project, joint.to);
    if (!part || !to) continue;
    const touch = contact(to, part);
    const frame = groups.find(joint.to);
    const leaf = groups.find(joint.part);
    let jam = null;
    if (!touch) jam = 'apart';
    else if (frame === leaf || hangsOn.has(leaf) || tree.find(frame) === tree.find(leaf)) jam = 'held';
    const jammed = jam && jamReason(project, joint, jam);
    let info;
    if (joint.kind === 'runner') {
      const direction = touch && slideDirectionOf(joint, part, to, touch);
      info = { joint, direction, slide: direction && unit(edgeAxis(direction), edgeSign(direction)), jammed, frame };
    } else {
      const edge = touch && edgeAxis(joint.edge) !== touch.axis ? joint.edge : touch && defaultEdge(part, to, touch);
      info = { joint, line: touch && hingeLine(part, touch, edge), edge, jammed, frame };
    }
    movers.set(joint.id, info);
    if (jam) continue;
    hangsOn.set(leaf, info);
    tree.union(frame, leaf);
  }
  const placed = new Map();
  const placementOf = (group) => {
    if (placed.has(group)) return placed.get(group);
    const info = hangsOn.get(group);
    const motion = info && (info.slide ? translation(info.slide, info.joint.open) : rotationAbout(info.line.origin, info.line.direction, info.joint.open));
    const result = info ? compose(placementOf(info.frame), motion) : IDENTITY;
    placed.set(group, result);
    return result;
  };
  return {
    movers,
    placement: (id) => placementOf(groups.find(id)),
    hangsOn: (id) => hangsOn.get(groups.find(id))?.joint ?? null,
    frameOf: (info) => placementOf(info.frame),
    groupOf: (id) => groups.find(id),
  };
}

export function placements(project) {
  const mech = mechanism(project);
  return new Map(project.parts.map((part) => [part.id, mech.placement(part.id)]));
}


export function worldBounds(project, id, placement = mechanism(project).placement(id)) {
  const box = bounds(findPart(project, id));
  const corners = [];
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(transformPoint(placement, [x, y, z]));
  const pick = (fn) => Object.fromEntries(AXES.map((axis, i) => [axis, exactMm(fn(...corners.map((corner) => corner[i])))]));
  return { min: pick(Math.min), max: pick(Math.max) };
}

export function movingJoint(project, id) {
  return mechanism(project).hangsOn(id);
}

const hingeOf = (mech, id) => [...mech.movers.values()].find(({ joint }) => joint.kind === 'hinge' && mech.groupOf(joint.part) === mech.groupOf(id))?.joint ?? null;
const catchHinge = (mech, doorId, frameId) => (mech.groupOf(doorId) === mech.groupOf(frameId) ? null : hingeOf(mech, doorId));

function catchRefusal(project, part, to) {
  const mech = mechanism(project);
  if (catchHinge(mech, part.id, to.id) || catchHinge(mech, to.id, part.id)) return null;
  if (!hingeOf(mech, part.id) && !hingeOf(mech, to.id)) {
    return `Neither ${nameOf(part)} nor ${nameOf(to)} swings on a hinge. A magnetic catch holds a hinged door or arm shut: hang one of them on a hinge first.`;
  }
  return `${nameOf(part)} and ${nameOf(to)} swing as one, so a catch has nothing to hold shut.`;
}

function catchProblem(project, part, to) {
  const mech = mechanism(project);
  if (catchHinge(mech, part.id, to.id)) return null;
  if (hingeOf(mech, part.id)) return `${nameOf(part)} now swings as one with ${nameOf(to)}, so the catch has nothing to hold shut. Remove the joint.`;
  return `${nameOf(part)} no longer swings on a hinge, so the catch has nothing to hold shut. Hang it on a hinge again, or remove the joint.`;
}

export function catchHold(project, joint) {
  const mech = mechanism(project);
  const hinge = joint?.kind === 'magnet' && catchHinge(mech, joint.part, joint.to);
  if (!hinge) return null;
  return { holding: samePlacement(mech.placement(joint.part), mech.placement(joint.to)), open: hinge.open };
}

export function jointProblem(project, jointId) {
  const joint = jointsOf(project).find((each) => each.id === jointId);
  if (!joint) return null;
  if (movesOn(joint)) {
    const info = mechanism(project).movers.get(jointId);
    if (info?.jammed) return info.jammed;
    const stop = swingStop(project, jointId);
    if (stop && joint.open > stop.at) {
      const by = nameOf(findPart(project, stop.by));
      const moved = nameOf(findPart(project, joint.part));
      if (joint.kind === 'runner') return `${moved} is pulled out ${lenUnit(joint.open)}, past ${by} at ${lenUnit(stop.at)}. Push it in to ${lenUnit(stop.at)} or move ${by}.`;
      return `${moved} is open ${num(joint.open)}°, past ${by} at ${num(stop.at)}°. Close it to ${num(stop.at)}° or move ${by}.`;
    }
    if (joint.kind === 'runner') return info?.slide ? runnerProblem(project, joint, info) : null;
    const door = findPart(project, joint.part);
    const touch = door && findPart(project, joint.to) && contact(findPart(project, joint.to), door);
    if (joint.hingeType === 'concealed' && touch && thickness(door) < CONCEALED_DOOR_MM) {
      return `Concealed hinges need a door at least ${ceilLen(CONCEALED_DOOR_MM)} ${unitName()} thick; ${nameOf(door)} is ${lenUnit(thickness(door))}.`;
    }
    return null;
  }
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  if (!part || !to) return null;
  const meet = meeting(part, to);
  if (!meet) return `${nameOf(part)} no longer touches ${nameOf(to)}. Move them back together, or remove the joint.`;
  if (CUT_KINDS.includes(joint.kind)) return cutProblem(project, joint);
  if (joint.kind === 'magnet') return catchProblem(project, part, to);
  if (joint.kind === 'screws' || joint.kind === 'nails') return fixingTooLong(joint, part, to, meet);
  if (plateKind(joint.kind)) return plateProblem(joint, part, to, meet);
  if (joint.kind === 'pocketScrews') return pocketProblem(joint, part, to, meet);
  if (joint.kind === 'shelfPins') return pinProblem(project, joint, part, to, meet);
  if (joint.kind === 'bracket') {
    const corner = insideCorner(to, part);
    return corner && screwsTooLong(joint.screwLength, bracketHolds(corner, part, to));
  }
  return null;
}

export const SIDE_NAMES = { x: ['left', 'right'], y: ['bottom', 'top'], z: ['back', 'front'] };

function runnerRise(box, frame, up, height) {
  const hangsUnder = frame.min[up] >= box.max[up] - TOUCH_MM;
  return hangsUnder ? [box.max[up] - height, box.max[up]] : [box.min[up], box.min[up] + height];
}

function runnerFootprint(project, joint, info) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const pushedIn = mechanism(withJoint(project, { ...joint, open: 0 }));
  const box = worldBounds(project, part.id, pushedIn.placement(part.id));
  const frame = worldBounds(project, to.id, pushedIn.placement(to.id));
  const along = edgeAxis(info.direction);
  const up = contact(to, part).axis;
  const front = edgeSign(info.direction) > 0 ? box.max[along] : box.min[along];
  const back = front - edgeSign(info.direction) * joint.length;
  return { box, along, up, across: thirdAxis(along, up), run: [Math.min(front, back), Math.max(front, back)], rise: runnerRise(box, frame, up, joint.height) };
}

function runnerSides(project, joint, info) {
  const { box, along, up, across, run, rise } = runnerFootprint(project, joint, info);
  const moving = new Set(movingParts(project, joint.id).map((part) => part.id));
  const mech = mechanism(project);
  const beside = project.parts
    .filter((part) => !moving.has(part.id))
    .map((part) => ({ part, box: worldBounds(project, part.id, mech.placement(part.id)) }))
    .filter(({ box: other }) => overlapIn([other.min[along], other.max[along]], run) > TOUCH_MM && overlapIn([other.min[up], other.max[up]], rise) > TOUCH_MM);
  return [-1, 1].map((side, i) => {
    const face = side < 0 ? box.min[across] : box.max[across];
    const gaps = beside
      .map(({ part, box: other }) => ({ part, gap: exactMm(side < 0 ? face - other.max[across] : other.min[across] - face), reach: side < 0 ? other.min[across] < face - TOUCH_MM : other.max[across] > face + TOUCH_MM }))
      .filter(({ gap, reach }) => reach && gap > -TOUCH_MM);
    const nearest = gaps.sort((a, b) => a.gap - b.gap)[0];
    return { name: SIDE_NAMES[across][i], by: nearest?.part ?? null, gap: nearest ? Math.max(0, nearest.gap) : null };
  });
}

function runnerProblem(project, joint, info) {
  const part = findPart(project, joint.part);
  const depth = extents(part)[edgeAxis(info.direction)];
  if (joint.length > depth + TOUCH_MM) return `The runners (${lenUnit(joint.length)}) are longer than ${nameOf(part)} is deep (${lenUnit(depth)}). Use shorter runners.`;
  for (const side of runnerSides(project, joint, info)) {
    const needs = `the runners are ${lenUnit(joint.thickness)} thick`;
    if (!side.by) return `Nothing beside the ${side.name} of ${nameOf(part)} to fix a runner to: ${needs}.`;
    if (side.gap < joint.thickness - RUNNER_PLAY_MM) return `No room for the ${side.name} runner: ${nameOf(side.by)} is ${lenUnit(side.gap)} from ${nameOf(part)}, and ${needs}.`;
    if (side.gap > joint.thickness + RUNNER_PLAY_MM) return `The ${side.name} runner can’t reach ${nameOf(side.by)}: it is ${lenUnit(side.gap)} from ${nameOf(part)}, and ${needs}.`;
  }
  return overloadProblem(project, joint, part) ?? tipProblem(project, joint, info);
}

export function runnerLoad(project, jointId) {
  const allowances = cutAllowances(project);
  const carried = movingParts(project, jointId);
  return { kg: carried.reduce((sum, part) => sum + pieceWeight(part, allowances.get(part.id)), 0), carried, unweighed: carried.filter(unweighed) };
}

function unweighedNote(unweighed) {
  if (!unweighed.length) return '';
  return unweighed.length === 1 ? ` (${nameOf(unweighed[0])} has no weight set)` : ` (${unweighed.length} reference pieces have no weight set)`;
}

export function loadReading(project, joint) {
  const load = runnerLoad(project, joint.id);
  const over = load.kg > joint.load + 1e-9;
  const rated = massText(joint.load);
  const plain = massText(load.kg);
  const weighs = over && plain === rated ? massText(load.kg, { up: true }) : plain;
  return { over, carried: load.carried, weighs, rated, missing: unweighedNote(load.unweighed) };
}

function overloadProblem(project, joint, part) {
  const reading = loadReading(project, joint);
  if (!reading.over) return null;
  return `${nameOf(part)} carries ${reading.weighs}; its runners are rated ${reading.rated}${reading.missing}.`;
}

const LOOSE_KINDS = ['shelfPins', 'rests'];

function solidGroups(project) {
  const groups = unionFind();
  for (const joint of jointsOf(project)) if (fixes(joint) && !LOOSE_KINDS.includes(joint.kind)) groups.union(joint.part, joint.to);
  return groups.find;
}

function supportLinks(project, groupOf) {
  const links = [];
  const leans = [];
  for (const joint of jointsOf(project)) {
    const part = findPart(project, joint.part);
    const to = findPart(project, joint.to);
    if (!part || !to || groupOf(part.id) === groupOf(to.id) || !(movesOn(joint) || LOOSE_KINDS.includes(joint.kind))) continue;
    const touch = contact(to, part);
    if (joint.kind === 'rests' && touch && touch.axis !== 'y') {
      leans.push({ pieces: [part, to], groups: [groupOf(part.id), groupOf(to.id)] });
      continue;
    }
    const [on, under] = joint.kind === 'rests' && touch?.sign < 0 ? [to, part] : [part, to];
    const points = movesOn(joint) || !touch ? [] : supportPoints(project, joint, on, under);
    links.push({ joint, on, under, points, above: groupOf(on.id), below: groupOf(under.id) });
  }
  return { links, leans };
}

function supportPoints(project, joint, on, under) {
  if (joint.kind === 'rests') return meetingShapes(solidOf(under), solidOf(on), AXES.indexOf('y'), meetingPlane(under, on, 'y')).flat();
  const box = bounds(on);
  const onto = (value, axis) => Math.min(Math.max(value, box.min[axis]), box.max[axis]);
  return pinPieces(project, joint).flatMap(({ from, to }) => [from, to].map(([x, , z]) => [onto(x, 'x'), onto(z, 'z')]));
}

function standingGroups(project, groupOf) {
  const floor = projectBounds(project.parts).min.y;
  return new Set(project.parts.filter((part) => bounds(part).min.y < floor + TOUCH_MM).map((part) => groupOf(part.id)));
}

function grown(groups, next) {
  const all = new Set(groups);
  for (let size = -1; size !== all.size; ) {
    size = all.size;
    next(all).forEach((group) => all.add(group));
  }
  return all;
}

function supportMap(project) {
  const groupOf = solidGroups(project);
  const standing = standingGroups(project, groupOf);
  const { links, leans } = supportLinks(project, groupOf);
  const downFrom = (groups) => grown(groups, (all) => links.filter(({ above }) => all.has(above) && !standing.has(above)).map(({ below }) => below));
  const outsideOf = (groups) => {
    const lower = downFrom(groups);
    return (group) => standing.has(group) || (!groups.has(group) && lower.has(group));
  };
  const held = (groups) => {
    const outside = outsideOf(groups);
    return links.some(({ joint, above, below }) => movesOn(joint) && groups.has(above) !== groups.has(below) && (groups.has(above) || outside(above)));
  };
  const supportsOf = (group) => links.filter(({ above, points }) => above === group && points.length);
  const loose = (group) => !standing.has(group) && supportsOf(group).length > 0 && !held(new Set([group]));
  return { groupOf, standing, links, leans, downFrom, outsideOf, held, supportsOf, loose };
}

function carriedOn({ links, leans, outsideOf }, groups) {
  const outside = outsideOf(groups);
  const linksUp = (group) => links.filter(({ above }) => above === group);
  const resting = (all) => links.map(({ above }) => above).filter((group) => !outside(group) && linksUp(group).every(({ below }) => all.has(below)));
  const leaning = (all) => leans.filter((lean) => lean.groups.some((group) => all.has(group))).flatMap((lean) => lean.groups).filter((group) => !outside(group) && !linksUp(group).length);
  const carried = grown(groups, resting);
  return { carried, withLeaning: grown(carried, (all) => [...leaning(all), ...resting(all)]) };
}

function footing({ links, downFrom, loose }, group, between) {
  const lower = downFrom([group]);
  const sharing = grown(between, (all) => links.filter(({ above, below }) => above !== group && all.has(above) && !lower.has(below) && loose(below)).map(({ below }) => below));
  return links.filter(({ above, below }) => sharing.has(above) && !sharing.has(below)).flatMap(({ points }) => points);
}

function looseCarriers(project, joint) {
  const map = supportMap(project);
  const chain = [...map.downFrom([map.groupOf(joint.to)])].filter((group) => !map.standing.has(group));
  return chain.flatMap((group) => {
    const between = new Set(chain.filter((each) => map.downFrom([each]).has(group)));
    if (map.held(between)) return [];
    const { carried, withLeaning } = carriedOn(map, between);
    const pieces = project.parts.filter((part) => withLeaning.has(map.groupOf(part.id)));
    const inDoubt = pieces.filter((part) => !carried.has(map.groupOf(part.id)));
    const supports = map.supportsOf(group);
    if (supports.length) return [{ supports, points: footing(map, group, between), pieces, inDoubt }];
    const against = map.leans
      .map(({ pieces: [part, to], groups }) => (groups[0] === group ? { on: part, under: to } : { on: to, under: part }))
      .filter(({ on, under }) => map.groupOf(on.id) === group && !carried.has(map.groupOf(under.id)));
    return against.length ? [{ supports: against, unheld: true }] : [];
  });
}

const flatDot = (a, b) => a[0] * b[0] + a[1] * b[1];

function outlineEdges(points) {
  const corners = hull(points);
  const across = corners.map(([x, z], i) => {
    const [nextX, nextZ] = corners[(i + 1) % corners.length];
    const long = Math.hypot(nextX - x, nextZ - z);
    return long > TOUCH_MM ? [(nextZ - z) / long, (x - nextX) / long] : null;
  });
  return [...across.filter(Boolean), [1, 0], [-1, 0], [0, 1], [0, -1]].map((normal) => ({ normal, at: Math.max(...points.map((each) => flatDot(normal, each))) }));
}

function flatCentre(part) {
  let size = 0;
  const moment = [0, 0];
  for (const { middle } of solidOf(part).pieces) {
    const corners = Array.from({ length: middle.length / 3 }, (_, i) => [...middle.slice(3 * i, 3 * i + 3)]);
    const [first] = corners;
    for (let i = 2; i < corners.length; i++) {
      const [a, b] = [corners[i - 1], corners[i]];
      const area = Math.hypot(...cross(a.map((value, k) => value - first[k]), b.map((value, k) => value - first[k])));
      size += area;
      [0, 2].forEach((k, i) => (moment[i] += (area * (first[k] + a[k] + b[k])) / 3));
    }
  }
  return moment.map((value) => value / size);
}

function pullPast({ normal, at }, slide, bodies) {
  const facing = flatDot(normal, slide);
  const pull = (counted) => {
    const kg = counted.reduce((sum, body) => sum + body.kg, 0);
    const inside = counted.reduce((sum, body) => sum + body.kg * (at - flatDot(normal, body.centre)), 0);
    if (inside < -TOUCH_MM * kg) return 0;
    const moving = counted.reduce((sum, body) => sum + (body.moves ? body.kg : 0), 0);
    return moving > 0 && facing > 1e-6 ? Math.max(0, inside / (moving * facing)) : Infinity;
  };
  const inDoubt = bodies.filter((body) => body.inDoubt);
  const worst = inDoubt.reduce((counted, body) => (pull([...counted, body]) < pull(counted) ? [...counted, body] : counted), bodies.filter((body) => !body.inDoubt));
  return pull(worst);
}

function tipPoint(project, joint, info) {
  if (edgeAxis(info.direction) === 'y') return null;
  const slide = [info.slide[0], info.slide[2]];
  const load = runnerLoad(project, joint.id);
  const allowances = cutAllowances(project);
  const heavy = load.unweighed.map((part) => ({ kg: pieceVolume(part), centre: flatCentre(part), moves: true }));
  const tips = looseCarriers(project, joint).map(({ supports, unheld, points, pieces, inDoubt }) => {
    if (unheld) return { at: 0, supports, unheld };
    const staying = pieces.filter((part) => !load.carried.includes(part));
    const bodies = [...load.carried, ...staying].map((part) => ({
      kg: pieceWeight(part, allowances.get(part.id)),
      centre: flatCentre(part),
      moves: load.carried.includes(part),
      inDoubt: inDoubt.includes(part),
    }));
    const at = Math.min(...outlineEdges(points).flatMap((edge) => [pullPast(edge, slide, bodies), pullPast(edge, slide, heavy)]));
    return { at, supports, unweighed: [...load.unweighed, ...staying.filter(unweighed)] };
  });
  const soonest = tips.reduce((best, tip) => (best && best.at <= tip.at ? best : tip), null);
  return soonest && soonest.at <= runnerTravel(joint) - TOUCH_MM ? soonest : null;
}

function tipProblem(project, joint, info) {
  const tip = tipPoint(project, joint, info);
  if (!tip) return null;
  const { supports } = tip;
  const held = nameOf((supports.find(({ on }) => on.id === joint.to) ?? supports[0]).on);
  const drawer = nameOf(findPart(project, joint.part));
  const pinned = supports.some((link) => link.joint?.kind === 'shelfPins');
  const bases = [...new Set(supports.filter((link) => link.joint?.kind !== 'shelfPins').map(({ under }) => under))];
  const base = bases.length === 1 ? nameOf(bases[0]) : 'other pieces';
  const fixTo = pinned ? 'the back or a side' : bases.length === 1 ? base : 'one of them';
  if (tip.unheld) return `Nothing holds ${held} up: it only rests against ${base}, so pulling ${drawer} out can tip it. Fix ${held} to ${fixTo}.`;
  const sits = pinned ? `only sits on its pins${bases.length ? ` and on ${base}` : ''}` : `only rests on ${base}`;
  const least = inInches() ? floorLen(tip.at) : len(Math.floor(tip.at + 1e-6));
  const past = least === '0' ? '' : ` more than ${least} ${unitName()}`;
  const tips = tip.unweighed.length ? `can tip it${unweighedNote(tip.unweighed)}` : 'tips it';
  return `${held} ${sits}, so pulling ${drawer} out${past} ${tips}. Fix ${held} to ${fixTo}.`;
}

export function problemTexts(project, jointId) {
  const marked = withNamesMarked(() => jointProblem(project, jointId));
  if (!marked) return null;
  const unmarked = (text) => text.replaceAll(NAME_MARKS[0], '').replaceAll(NAME_MARKS[1], '');
  const end = marked.replace(MARKED_NAME, (name) => 'n'.repeat(name.length)).search(/\.(?=\s|$)|;/);
  return { full: unmarked(marked), first: unmarked(end < 0 ? marked : marked.slice(0, end)), nameless: marked.replace(MARKED_NAME, '') };
}

function cutProblem(project, joint) {
  const cut = cutJoint(project, joint);
  if (!cut) {
    const part = findPart(project, joint.part);
    const to = findPart(project, joint.to);
    if (part.shape !== 'board') return onlyBoard(joint.kind, part);
    if (GOES_IN[joint.kind].includes(sideOf(part, contact(part, to).axis))) return `${nameOf(to)} no longer offers a face to ${nameOf(part)}. Turn it back, or remove the joint.`;
    const end = joint.kind === 'tenon' ? 'end' : 'end or edge';
    return `${nameOf(part)} no longer meets ${nameOf(to)} with its ${end}. Turn it back, or remove the joint.`;
  }
  const { part, to, depth, reach, room } = cut;
  const size = blank(part);
  const where = `where ${nameOf(part)} meets ${nameOf(to)}`;
  if (joint.kind === 'dado') {
    if (reach >= depth) return `The dado (${len(reach)}) is as deep as ${nameOf(to)} is thick (${len(depth)}). Make it shallower.`;
    if (reach > depth / 2) return `The dado is deeper than half of ${nameOf(to)} (${len(depth / 2)}). That weakens it.`;
  }
  if (joint.kind === 'tenon') {
    if (reach > depth) return `The tenon (${len(reach)}) is longer than ${nameOf(to)} is deep there (${len(depth)}). Shorten it or tick Through tenon.`;
    if (joint.thickness >= size.thickness) return `The tenon (${len(joint.thickness)}) is as thick as ${nameOf(part)} (${len(size.thickness)}). Make it thinner.`;
    if (joint.width > size.width) return `The tenon (${len(joint.width)}) is wider than ${nameOf(part)} (${len(size.width)}). Make it narrower.`;
    if (joint.width > room.width) return `The tenon (${len(joint.width)}) is wider than ${where} (${len(room.width)}). Make it narrower.`;
    if (joint.thickness > room.thickness) return `The tenon (${len(joint.thickness)}) is thicker than ${where} (${len(room.thickness)}). Make it thinner.`;
    if (joint.thickness > size.thickness / 2) return `The tenon is thicker than half of ${nameOf(part)} (${len(size.thickness / 2)}). That leaves thin shoulders.`;
  }
  if (joint.kind === 'dowels') {
    const thinner = Math.min(thickness(part), thickness(to));
    const holes = holeRoom(part, to, joint);
    if (joint.diameter >= thinner) return `The dowels (⌀${len(joint.diameter)}) are as thick as the thinner piece (${len(thinner)}). Use thinner dowels.`;
    if (joint.length > holes) return `The dowels (${len(joint.length)}) are longer than the two holes can hold (${len(holes)}).`;
  }
  return null;
}

function cutLimit(project, joint, field, value) {
  const cut = cutJoint(project, joint);
  if (!cut) return null;
  const { part, to, depth, room } = cut;
  const size = blank(part);
  const where = `where ${nameOf(part)} meets ${nameOf(to)}`;
  if (joint.kind === 'dado' && field === 'depth' && value >= depth) return `Enter a depth under ${floorLen(depth)}, the thickness of ${nameOf(to)}.`;
  if (joint.kind === 'tenon') {
    if (field === 'length' && value > depth) return `Enter a length up to ${floorLen(depth)}, the depth of ${nameOf(to)} there, or tick Through tenon.`;
    if (field === 'thickness' && value >= size.thickness) return `Enter a thickness under ${floorLen(size.thickness)}, the thickness of ${nameOf(part)}.`;
    if (field === 'width' && value > size.width) return `Enter a width up to ${floorLen(size.width)}, the width of ${nameOf(part)}.`;
    if (field === 'width' && value > room.width) return `Enter a width up to ${floorLen(room.width)}, ${where}.`;
    if (field === 'thickness' && value > room.thickness) return `Enter a thickness up to ${floorLen(room.thickness)}, ${where}.`;
  }
  if (joint.kind === 'dowels' && field === 'diameter') {
    const thinner = Math.min(thickness(part), thickness(to));
    if (value >= thinner) return `Enter a diameter under ${floorLen(thinner)}, the thickness of the thinner piece.`;
  }
  return null;
}

function plateProblem(joint, part, to, touch) {
  const refusal = plateRefusal(joint.kind, part, to, touch);
  if (refusal) return refusal;
  const face = faceOf(joint, part, to, touch);
  const room = plateRoom(joint.kind, part, to, touch, face);
  const length = joint.kind === 'mendingPlate' ? joint.length : joint.leg;
  const size = plateSize(joint.kind, length, joint.width);
  if (joint.width > room.width) return `The plate (${size}) is wider than the face it sits on (${len(room.width)}).`;
  if (length > room.length(joint.width)) return `The plate (${size}) is longer than the pieces leave room for (${len(room.length(joint.width))}).`;
  const bare = bareUnder(plateFootprints(joint, part, to, touch, face), part, to, face);
  if (bare) return `The plate (${size}) hangs over the edge of ${nameOf(bare)}. Use a smaller plate.`;
  return screwsTooLong(joint.screwLength, [part, to].map((piece) => ({ piece, depth: extents(piece)[edgeAxis(face)] })));
}

function pinRefusal(part, to, touch) {
  if (touch.axis === 'y') {
    const [upper, lower] = touch.sign > 0 ? [part, to] : [to, part];
    return `Shelf pins hold a shelf beside a side, resting on pins under its end, and ${nameOf(upper)} sits on ${nameOf(lower)}. Use Rests on (no fixing) instead.`;
  }
  if (thicknessAxis(part) !== touch.axis && thicknessAxis(to) === touch.axis) return null;
  const how = howTheyMeet(part, to, touch.axis);
  return `Shelf pins hold the end or edge of a shelf against the face of a side, and ${how}.${how.endsWith('face to face') ? ' Use screws instead.' : ''}`;
}

function pinsBelowSide(diameter, part, to) {
  if (bounds(part).min.y - bounds(to).min.y >= diameter - TOUCH_MM) return null;
  return `The pins under ${nameOf(part)} would sit below the bottom of ${nameOf(to)}. Raise ${nameOf(part)} at least ${lenUnit(diameter)} above it.`;
}

export const leastWood = () => `${approx([LEAST_WOOD_MM])}${lenUnit(LEAST_WOOD_MM)}`;

function pinProblem(project, joint, part, to, touch) {
  const refusal = pinRefusal(part, to, touch) ?? pinsBelowSide(joint.diameter, part, to);
  if (refusal) return refusal;
  const thick = extents(to)[touch.axis];
  if (joint.diameter >= thick) return `The pins (⌀${len(joint.diameter)}) are as thick as ${nameOf(to)} (${len(thick)}). Use thinner pins.`;
  const { depth, trouble } = pinRow(project, joint);
  if (depth >= thick) return `The holes (${len(depth)}) go right through ${nameOf(to)} (${len(thick)} thick). Make them shallower.`;
  if (thick - depth < LEAST_WOOD_MM - CLOSE_ENOUGH_MM) return `The holes (${len(depth)}) leave less than ${leastWood()} of ${nameOf(to)} (${len(thick)} thick) behind them. Make them shallower.`;
  if (trouble === 'through') return `The holes (${len(depth)}) meet a hole or cut in the other face of ${nameOf(to)} (${len(thick)} thick), or leave less than ${leastWood()} of wood before it. Make them shallower, or move ${nameOf(part)}.`;
  if (trouble === 'clash') return `The holes come within ${leastWood()} of each other or of another hole or cut in ${nameOf(to)}. Move ${nameOf(part)}, or use fewer or thinner pins.`;
  if (depth >= joint.length) {
    const deep = depth > joint.length ? 'deeper than' : 'as deep as';
    return `The holes (${len(depth)}) are ${deep} the pins are long (${len(joint.length)}), so nothing is left to hold ${nameOf(part)}. Make them shallower.`;
  }
  if (joint.gap > 0 && part.shape !== 'board') return `Only a board can be cut shorter for a gap. Set the gap to 0 and shape ${nameOf(part)} to fit.`;
  const ends = gapsAtEnds(project, joint);
  if (!ends) return null;
  if (ends.nothingLeft) {
    const drawn = `${len(blank(part)[ends.side])} ${ends.side === 'width' ? 'wide' : 'long'}`;
    return joint.gap > 0 ? `${nameOf(part)} is only ${drawn}, so taking ${len(ends.total)} off it for the gap at its pins leaves nothing to cut. Make the gap smaller.` : null;
  }
  const reach = joint.length - depth;
  if (ends.gap > 0 && mmSteps(ends.gap) >= mmSteps(reach)) {
    if (ends.gap > joint.gap) return `The pins stand out ${len(reach)} and the largest gap set at this ${SIDE_WORDS[ends.side]} is ${len(ends.gap)}, so ${nameOf(part)} would not reach them. Make that gap smaller.`;
    return `The pins stand out ${len(reach)} and the gap is ${len(joint.gap)}, so ${nameOf(part)} would not reach them. Make the gap smaller.`;
  }
  return null;
}

function shelfEnd(project, joint) {
  const placed = joint.kind === 'shelfPins' && pinsPlaced(project, joint);
  if (!placed || placed.part.shape !== 'board' || placed.part.reference) return null;
  return { part: placed.part, side: sideOf(placed.part, placed.touch.axis), sign: placed.touch.sign };
}

function gapsAtEnds(project, joint) {
  const end = shelfEnd(project, joint);
  if (!end) return null;
  const { part, side, sign } = end;
  const gaps = { [sign]: [], [-sign]: [] };
  for (const other of jointsOf(project)) {
    const held = other.part === part.id && shelfEnd(project, other);
    if (held && held.side === side) gaps[held.sign].push(other.gap ?? 0);
  }
  const gap = Math.max(...gaps[sign]);
  const total = exactMm(gap + Math.max(0, ...gaps[-sign]));
  return { side, sign, gap, total, holders: gaps[sign].length, nothingLeft: total > 0 && exactMm(blank(part)[side] - total) < MIN_SIZE_MM };
}

export function shelfGap(project, joint) {
  const ends = gapsAtEnds(project, joint);
  if (!ends || ends.nothingLeft || !ends.gap) return null;
  const { side, sign, gap, holders } = ends;
  return { side, sign, gap, holders };
}

const PAIRED_KINDS = ['pocketScrews', 'rests', 'shelfPins'];

function orderedPair(project, kind, partId, toId) {
  if (kind === 'magnet') {
    const mech = mechanism(project);
    return !catchHinge(mech, partId, toId) && catchHinge(mech, toId, partId) ? [toId, partId] : [partId, toId];
  }
  const part = findPart(project, partId);
  const to = findPart(project, toId);
  const touch = PAIRED_KINDS.includes(kind) && part && to && contact(to, part);
  if (!touch) return [partId, toId];
  if (kind === 'rests') return touch.axis === 'y' && touch.sign < 0 ? [toId, partId] : [partId, toId];
  return thicknessAxis(part) === touch.axis && thicknessAxis(to) !== touch.axis ? [toId, partId] : [partId, toId];
}

export function orderCatches(project) {
  const joints = jointsOf(project).map((joint) => {
    if (joint.kind !== 'magnet') return joint;
    const [part, to] = orderedPair(project, joint.kind, joint.part, joint.to);
    return { ...joint, part, to };
  });
  return { ...project, joints };
}

export function pocketThicknesses(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  if (joint.kind !== 'pocketScrews' || !part || !to) return null;
  const axis = thicknessAxis(part);
  const [drilled, other] = [extents(part)[axis], extents(to)[axis]];
  return other < drilled - TOUCH_MM ? { drilled, other } : null;
}

export function joinParts(project, kind, pickedId, otherId) {
  const [partId, toId] = orderedPair(project, kind, pickedId, otherId);
  const part = findPart(project, partId);
  const to = findPart(project, toId);
  if (!part || !to || part === to || !Object.hasOwn(JOINT_KINDS, kind)) return { error: 'Pick two different pieces to join.' };
  const joints = jointsOf(project);
  if (joints.some((joint) => samePair(joint, partId, toId))) {
    return { error: `${nameOf(part)} and ${nameOf(to)} are already joined. Change that joint instead.` };
  }
  const mech = mechanism(project);
  for (const piece of [part, to]) {
    if (mech.hangsOn(piece.id) && !isIdentity(mech.placement(piece.id))) return { error: openRefusal(project, piece) };
  }
  if (movesOn({ kind }) && mech.hangsOn(partId)) {
    const mover = mech.hangsOn(partId);
    const on = nameOf(findPart(project, mover.to));
    if (kind === 'hinge' && mover.kind === 'hinge') return { error: `${nameOf(part)} already swings on a hinge on ${on}. A piece can swing on only one.` };
    const already = mover.kind === 'hinge' ? `swings on a hinge on ${on}` : `slides on runners in ${on}`;
    return { error: `${nameOf(part)} already ${already}. A piece can move on only one hinge or set of runners.` };
  }
  const meet = meeting(part, to);
  if (!meet) return { error: 'These pieces don’t touch. Move them together first.' };
  if (kind === 'bracket' && !insideCorner(to, part)) {
    return { error: 'An angle bracket needs an inside corner where the pieces meet, and these lie face to face.' };
  }
  if (plateKind(kind)) {
    const refusal = plateRefusal(kind, part, to, meet) ?? plateMissing(kind, part, to, meet);
    if (refusal) return { error: refusal };
  }
  if (kind === 'pocketScrews' && thicknessAxis(part) === meet.axis) return { error: pocketRefusal };
  if (kind === 'magnet') {
    const refusal = catchRefusal(project, part, to);
    if (refusal) return { error: refusal };
  }
  if (kind === 'shelfPins') {
    const refusal = pinRefusal(part, to, meet) ?? pinsBelowSide(kitOf(part, to).shelfPin[0], part, to);
    if (refusal) return { error: refusal };
  }
  const roles = GOES_IN[kind] ? cutRoles(kind, part, to) : { part, to };
  if (roles.error) return roles;
  const joint = { id: newId(), kind, part: roles.part.id, to: roles.to.id, ...DEFAULTS[kind](meeting(roles.part, roles.to), roles.part, roles.to) };
  return { project: { ...project, joints: [...joints, joint] }, joint };
}

function openRefusal(project, piece) {
  const mech = mechanism(project);
  const chain = [];
  for (let mover = mech.hangsOn(piece.id); mover; mover = mech.hangsOn(mover.to)) chain.push(mover);
  const angle = Math.max(0, ...chain.filter((mover) => mover.kind === 'hinge').map((mover) => mover.open));
  if (angle) return `${nameOf(piece)} is open ${num(angle)}°. Close it first to join anything to it.`;
  const out = Math.max(...chain.map((mover) => mover.open));
  return `${nameOf(piece)} is pulled out ${lenUnit(out)}. Push it in first to join anything to it.`;
}

export function jointRemoval(project, jointId) {
  return unlessLockedPieceMoves(project, { ...project, joints: jointsOf(project).filter((joint) => joint.id !== jointId) });
}

export function removeJoint(project, jointId) {
  return jointRemoval(project, jointId).project ?? project;
}

export function partRemoval(project, partId) {
  return unlessLockedPieceMoves(project, {
    ...project,
    parts: project.parts.filter((part) => part.id !== partId),
    joints: jointsOf(project).filter((joint) => joint.part !== partId && joint.to !== partId),
  });
}

export function removePart(project, partId) {
  return partRemoval(project, partId).project ?? project;
}

export function changePart(project, next) {
  return unlessLockedPieceMoves(project, { ...project, parts: project.parts.map((part) => (part.id === next.id ? next : part)) });
}

const whole = (most, least = 0) =>
  Object.assign(
    (raw) => {
      const value = Number(raw);
      return raw !== '' && Number.isInteger(value) && value >= least && value <= most ? value : undefined;
    },
    { range: { least, most } },
  );
const counted = (most) => whole(most, 1);
const millimetres = (most) =>
  Object.assign(
    (raw) => {
      const value = exactMm(Number(raw));
      return raw !== '' && Number.isFinite(value) && value >= MIN_SIZE_MM && value <= most ? value : undefined;
    },
    { most },
  );
const face = (raw) => (Object.hasOwn(FACES, raw) ? raw : undefined);
const degrees = (least, most) => (raw) => {
  const value = Math.round(Number(raw) * 10) / 10;
  return raw !== '' && Number.isFinite(value) && value >= least && value <= most ? value : undefined;
};

const tick = (raw) => (typeof raw === 'boolean' ? raw : undefined);
const kilograms = (most) =>
  Object.assign(
    (raw) => {
      const value = exactKg(Number(raw));
      return (typeof raw === 'number' || typeof raw === 'string') && raw !== '' && Number.isFinite(value) && value > 0 && value <= most ? value : undefined;
    },
    { most },
  );
const distance = (most) => (raw) => {
  const value = exactMm(Number(raw));
  return raw !== '' && Number.isFinite(value) && value >= 0 && value <= most ? value : undefined;
};

export const JOINT_FIELDS = {
  screws: { count: counted(500), diameter: millimetres(20), length: millimetres(500), glued: (raw) => (typeof raw === 'boolean' ? raw : undefined) },
  nails: { count: counted(500), diameter: millimetres(20), length: millimetres(500), glued: (raw) => (typeof raw === 'boolean' ? raw : undefined) },
  glue: {},
  rests: {},
  bracket: {
    count: counted(500),
    leg: millimetres(1000),
    width: millimetres(1000),
    screwsEach: whole(100),
    screwDiameter: millimetres(20),
    screwLength: millimetres(500),
    glued: (raw) => (typeof raw === 'boolean' ? raw : undefined),
  },
  hinge: {
    hingeType: (raw) => (Object.hasOwn(HINGE_TYPES, raw) ? raw : undefined),
    count: counted(100),
    size: millimetres(MAX_SIZE_MM),
    screwsEach: whole(500),
    screwDiameter: millimetres(20),
    screwLength: millimetres(500),
    opensTo: degrees(1, 270),
    open: degrees(0, 270),
    edge: (raw) => (Object.hasOwn(EDGES, raw) ? raw : undefined),
    stops: tick,
  },
  runner: {
    direction: (raw) => (Object.hasOwn(SLIDE_DIRECTIONS, raw) ? raw : undefined),
    length: millimetres(MAX_SIZE_MM),
    extension: (raw) => (Object.hasOwn(RUNNER_EXTENSIONS, raw) ? raw : undefined),
    thickness: millimetres(100),
    height: millimetres(1000),
    screwsEach: whole(100),
    screwDiameter: millimetres(20),
    screwLength: millimetres(500),
    load: kilograms(MAX_WEIGHT_KG),
    open: distance(MAX_SIZE_MM),
    stops: tick,
  },
  dado: { depth: millimetres(MAX_SIZE_MM), glued: tick },
  tenon: { length: millimetres(MAX_SIZE_MM), thickness: millimetres(MAX_SIZE_MM), width: millimetres(MAX_SIZE_MM), through: tick, glued: tick },
  dowels: { count: counted(500), diameter: millimetres(100), length: millimetres(1000), glued: tick },
  mendingPlate: {
    count: counted(100),
    length: millimetres(1000),
    width: millimetres(1000),
    screwsEach: whole(100),
    screwDiameter: millimetres(20),
    screwLength: millimetres(500),
    face,
    glued: tick,
  },
  pocketScrews: { count: counted(500), diameter: millimetres(20), length: millimetres(500), face, glued: tick },
  shelfPins: { count: counted(100), diameter: millimetres(20), length: millimetres(100), depth: millimetres(100), gap: distance(SHELF_GAP_MOST_MM), holesAbove: whole(EXTRA_HOLES_MOST), holesBelow: whole(EXTRA_HOLES_MOST) },
  magnet: { count: counted(100), force: kilograms(CATCH_MOST_KG), screwsEach: whole(100), screwDiameter: millimetres(20), screwLength: millimetres(500) },
  cornerPlate: {
    leg: millimetres(1000),
    width: millimetres(1000),
    screwsEach: whole(100),
    screwDiameter: millimetres(20),
    screwLength: millimetres(500),
    face,
    glued: tick,
  },
};

export const JOINT_FIELD_DEFAULTS = { hinge: { stops: true }, runner: { stops: true, load: (part, to) => kitOf(part, to).runnerLoad }, shelfPins: { gap: 0, holesAbove: 0, holesBelow: 0 } };

export function jointFieldValue(kind, field, raw) {
  return JOINT_FIELDS[kind]?.[field]?.(raw);
}

export const jointLimit = (kind, field) => JOINT_FIELDS[kind]?.[field]?.most;
export const jointCountRange = (kind, field) => JOINT_FIELDS[kind]?.[field]?.range;

export function suggestedSizes(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const meet = part && to && meeting(part, to);
  if (!meet || (plateKind(joint.kind) && plateRefusal(joint.kind, part, to, meet))) return null;
  if (joint.kind === 'runner') {
    const sizes = runnerSizes(part, to, slideDirectionOf(joint, part, to, meet));
    return { ...sizes, open: Math.min(joint.open, runnerTravel({ ...joint, ...sizes })) };
  }
  if (joint.kind !== 'hinge') {
    const kept = Object.fromEntries(['glued', 'through', 'force', 'gap', 'holesAbove', 'holesBelow'].filter((field) => field in joint).map((field) => [field, joint[field]]));
    return { ...DEFAULTS[joint.kind](meet, part, to, joint), ...kept };
  }
  const edge = hingeEdges(project, joint).includes(joint.edge) ? joint.edge : defaultEdge(part, to, meet);
  const sizes = hingeTypeDefaults(joint.hingeType, extents(part)[hingeAxisOf(meet, edge)], part, to);
  return { ...sizes, open: Math.min(joint.open, sizes.opensTo) };
}

function movingParts(project, jointId) {
  const mech = mechanism(project);
  return project.parts.filter((part) => {
    for (let hinge = mech.hangsOn(part.id); hinge; hinge = mech.hangsOn(hinge.to)) if (hinge.id === jointId) return true;
    return false;
  });
}

export function swingLocked(project, jointId) {
  return movingParts(project, jointId).some((part) => part.locked);
}

const withJoint = (project, joint) => ({ ...project, joints: jointsOf(project).map((each) => (each.id === joint.id ? joint : each)) });

const samePlacement = (a, b) => a.m.every((value, i) => Math.abs(value - b.m[i]) < 1e-9) && a.o.every((value, i) => Math.abs(value - b.o[i]) < 1e-6);

function lockedPieceMoved(before, after) {
  const was = mechanism(before);
  const now = mechanism(after);
  return after.parts.find((part) => part.locked && !samePlacement(was.placement(part.id), now.placement(part.id))) ?? null;
}

function unlessLockedPieceMoves(project, next) {
  const piece = lockedPieceMoved(project, next);
  return piece ? { refused: 'locked', piece } : { project: next };
}

function unlessLockedMoves(project, next) {
  const result = withJoint(project, next);
  const piece = lockedPieceMoved(project, result);
  return piece ? { refused: 'locked', piece } : { project: result };
}

export function changeJoint(project, jointId, field, raw) {
  const joint = jointsOf(project).find((each) => each.id === jointId);
  const value = joint && jointFieldValue(joint.kind, field, raw);
  if (value === undefined) {
    const typed = exactMm(Number(raw));
    const reason = joint && raw !== '' && typed > 0 && cutLimit(project, joint, field, typed);
    return reason ? { refused: 'invalid', reason } : { refused: 'invalid' };
  }
  const reason = cutLimit(project, joint, field, value);
  if (reason) return { refused: 'invalid', reason };
  let next = { ...joint, [field]: value };
  if (field === 'open' && value > openLimit(joint)) return { refused: 'limit' };
  if (field === 'open') {
    const stop = swingStop(project, jointId);
    const result = unlessLockedMoves(project, stop && value > stop.at ? { ...next, open: stop.at } : next);
    if (result.project) knownStops.set(result.project, new Map([[jointId, stop]]));
    return result.project && stop && value > stop.at ? { ...result, stopped: stop } : result;
  }
  if (field === 'edge' && !hingeEdges(project, joint).includes(value)) return { refused: 'invalid' };
  if (field === 'direction' && !slideDirections(project, joint).includes(value)) return { refused: 'invalid' };
  if (joint.kind === 'runner') next.open = Math.min(next.open, runnerTravel(next));
  if (field === 'face' && !jointFaces(project, joint).includes(value)) return { refused: 'invalid' };
  if (field === 'opensTo') next.open = Math.min(next.open, value);
  if (field === 'hingeType') next = { ...next, ...(suggestedSizes(withJoint(project, next), next) ?? {}) };
  return unlessLockedMoves(project, next);
}

export function updateJoint(project, jointId, field, raw) {
  return changeJoint(project, jointId, field, raw).project ?? null;
}

export function suggestSizes(project, jointId) {
  const joint = jointsOf(project).find((each) => each.id === jointId);
  const suggested = joint && suggestedSizes(project, joint);
  return suggested ? unlessLockedMoves(project, { ...joint, ...suggested }) : { refused: 'apart' };
}

export function applySuggestedSizes(project, jointId) {
  return suggestSizes(project, jointId).project ?? null;
}

function actualBoxes(project, members) {
  const mech = mechanism(project);
  const box = (part) => worldBounds(project, part.id, mech.placement(part.id));
  return {
    moving: project.parts.filter((part) => members.has(part.id)).map(box),
    fixed: project.parts.filter((part) => !members.has(part.id)).map(box),
  };
}

export function snapAssembly(project, id, proposed, options) {
  const mech = mechanism(project);
  const members = joinedTo(project, id);
  const bodies = (joined) => project.parts.filter((part) => members.has(part.id) === joined).map((part) => bodyOf(part, mech.placement(part.id)));
  return snapBodies(findPart(project, id), bodies(true), proposed, bodies(false), options);
}

function pieceOverLimit(before, after, members) {
  const was = actualBoxes(before, members).moving;
  const moving = before.parts.filter((part) => members.has(part.id));
  return moving[
    actualBoxes(after, members).moving.findIndex((box, i) =>
      AXES.some((axis) => Math.abs(box.min[axis]) > MAX_SIZE_MM && Math.abs(box.min[axis]) > Math.abs(was[i].min[axis])),
    )
  ];
}

const lockedMember = (parts, id) => parts.find((part) => part.id === id && part.locked) ?? parts.find((part) => part.locked);

export function changePosition(project, id, position) {
  const piece = findPart(project, id);
  if (!piece) return { refused: 'missing' };
  const members = joinedTo(project, id);
  const parts = project.parts.filter((part) => members.has(part.id));
  const locked = lockedMember(parts, id);
  if (locked) return { refused: 'locked', piece: locked };
  const delta = Object.fromEntries(Object.entries(position).map(([axis, value]) => [axis, value - piece[axis]]));
  const moved = new Map();
  for (const part of parts) {
    const target = Object.fromEntries(Object.entries(delta).map(([axis, change]) => [axis, part[axis] + change]));
    const next = movePart(part, target);
    if (next === part && Object.values(delta).some(Boolean)) return { refused: 'limit', piece: part };
    moved.set(part.id, next);
  }
  const next = { ...project, parts: project.parts.map((part) => moved.get(part.id) ?? part) };
  const past = pieceOverLimit(project, next, members);
  return past ? { refused: 'limit', piece: past } : { project: next };
}

export function moveAssembly(project, id, position) {
  return changePosition(project, id, position).project ?? project;
}

function turnVector(vector, axis) {
  const signed = (i) => `${vector[i] < 0 ? '-' : '+'}${AXES[i]}`;
  const result = [0, 0, 0];
  vector.forEach((value, i) => {
    if (!value) return;
    const turned = turnAxis(signed(i), axis);
    result[AXES.indexOf(turned[1])] += Math.abs(value) * edgeSign(turned);
  });
  return result;
}

export function turnAssembly(project, id, axis) {
  const members = joinedTo(project, id);
  const parts = project.parts.filter((part) => members.has(part.id));
  if (!parts.length) return { refused: 'missing' };
  const locked = lockedMember(parts, id);
  if (locked) return { refused: 'locked', piece: locked };
  if (parts.length === 1) {
    const turned = rotatePart(parts[0], axis);
    return turned === parts[0] ? { refused: 'limit', piece: parts[0] } : { project: { ...project, parts: project.parts.map((part) => (part.id === id ? turned : part)) } };
  }
  const before = projectBounds(parts);
  const origin = point(before.min);
  const turned = parts.map((part) => {
    const box = bounds(part);
    const corners = [box.min, box.max].map((corner) => turnVector(point(corner).map((value, i) => value - origin[i]), axis));
    const min = [0, 1, 2].map((i) => Math.min(corners[0][i], corners[1][i]));
    const { length, width, thickness } = poseAxes(part.pose);
    const pose = [length, width, thickness].map((signed) => turnAxis(signed, axis)).join('');
    return { ...part, pose, x: min[0], y: min[1], z: min[2] };
  });
  const after = projectBounds(turned);
  const span = (box, each) => box.max[each] - box.min[each];
  const corner = { y: before.min.y };
  for (const each of ['x', 'z']) corner[each] = before.min[each] + recentre(span(before, each), span(after, each));
  const placed = turned.map((part) => ({ ...part, ...Object.fromEntries(AXES.map((each) => [each, exactMm(corner[each] + part[each] - after.min[each])])) }));
  const outside = placed.find((part) => AXES.some((each) => Math.abs(part[each]) > MAX_SIZE_MM));
  if (outside) return { refused: 'limit', piece: findPart(project, outside.id) };
  const byId = new Map(placed.map((part) => [part.id, part]));
  const joints = jointsOf(project).map((joint) => {
    if (!members.has(joint.part)) return joint;
    if (joint.kind === 'hinge') return { ...joint, edge: turnAxis(joint.edge, axis) };
    if (joint.kind === 'runner') return { ...joint, direction: turnAxis(joint.direction, axis) };
    return joint.face ? { ...joint, face: turnAxis(joint.face, axis) } : joint;
  });
  const next = { ...project, parts: project.parts.map((part) => byId.get(part.id) ?? part), joints };
  const past = pieceOverLimit(project, next, members);
  return past ? { refused: 'limit', piece: past } : { project: next };
}

export function rotateAssembly(project, id, axis) {
  return turnAssembly(project, id, axis).project ?? project;
}

export function insideCorner(to, part) {
  const touch = contact(to, part);
  if (!touch) return null;
  const boxes = { [to.id]: bounds(to), [part.id]: bounds(part) };
  const candidates = [];
  for (const across of Object.keys(touch.region)) {
    const along = Object.keys(touch.region).find((axis) => axis !== across);
    for (const side of [-1, 1]) {
      const edge = touch.region[across][side < 0 ? 0 : 1];
      for (const [base, standing] of [[to.id, part.id], [part.id, to.id]]) {
        const end = (id) => (side < 0 ? boxes[id].min[across] : boxes[id].max[across]);
        if (!near(end(standing), edge) || side * (end(base) - edge) < TOUCH_MM) continue;
        candidates.push({ axis: touch.axis, at: touch.at, across, edge, side, along, span: touch.region[along], base, standing });
      }
    }
  }
  const rank = (corner) => (corner.across === 'y' ? (corner.side < 0 ? 0 : 1) : 2);
  return candidates.sort((a, b) => rank(a) - rank(b) || b.span[1] - b.span[0] - (a.span[1] - a.span[0]))[0] ?? null;
}

function aroundLine(point, origin, direction) {
  const offset = point.map((value, i) => value - origin[i]);
  const along = dot(offset, direction);
  return { along, distance: Math.hypot(...offset.map((value, i) => value - along * direction[i])) };
}

const gapTo = (solids, solid) => Math.min(...solids.map((each) => solidsGap(each, solid)));

const STOP_TRAVEL_MM = 0.5;
const GRAZE_MM = 1;
const STOP_REFINE_STEPS = 30;
const STOPS_KEPT = 32;
const knownStops = new WeakMap();
const stopsByLayout = new Map();

export function swingStop(project, jointId) {
  if (!knownStops.has(project)) knownStops.set(project, new Map());
  const known = knownStops.get(project);
  if (!known.has(jointId)) known.set(jointId, stopForLayout(project, jointId));
  return known.get(jointId);
}

function stopForLayout(project, jointId) {
  const shut = jointsOf(project).map((joint) => (joint.id === jointId ? { ...joint, open: 0 } : joint));
  const key = JSON.stringify([jointId, project.parts, shut]);
  const stop = stopsByLayout.has(key) ? stopsByLayout.get(key) : findStop(project, jointId);
  stopsByLayout.delete(key);
  stopsByLayout.set(key, stop);
  if (stopsByLayout.size > STOPS_KEPT) stopsByLayout.delete(stopsByLayout.keys().next().value);
  return stop;
}

const grazes = (shutGap) => shutGap >= -TOUCH_MM && shutGap < GRAZE_MM;

function shutSwing(project, joint) {
  const mech = mechanism(project);
  const info = mech.movers.get(joint.id);
  if (!(info?.line || info?.slide) || info.jammed) return null;
  const shut = mechanism(withJoint(project, { ...joint, open: 0 }));
  const moving = new Set(movingParts(project, joint.id).map((part) => part.id));
  const doors = project.parts.filter((part) => moving.has(part.id)).map((part) => ({ part, placement: shut.placement(part.id) }));
  const closed = doors.map(({ part, placement }) => solidOf(part, placement));
  const passed = (part) => !moving.has(part.id) && part.id !== joint.to;
  const shutGap = (solid) => gapTo(closed, solid);
  return { mech, info, moving, doors, closed, passed, shutGap };
}

function swingMotion(info, frame, closed) {
  const origin = transformPoint(frame, info.line.origin);
  const direction = apply(frame.m, info.line.direction);
  const reach = closed.flatMap((solid) => solid.pieces.flatMap((piece) => piece.corners)).map((corner) => aroundLine(corner, origin, direction));
  const radius = Math.max(...reach.map((each) => each.distance));
  const [low, high] = [Math.min(...reach.map((each) => each.along)), Math.max(...reach.map((each) => each.along))];
  return {
    move: (angle) => rotationAbout(origin, direction, angle),
    within: ({ box }) => {
      const size = Math.hypot(...box.max.map((value, i) => (value - box.min[i]) / 2));
      const centre = aroundLine(box.max.map((value, i) => (value + box.min[i]) / 2), origin, direction);
      return centre.distance <= radius + size && centre.along >= low - size && centre.along <= high + size;
    },
    fromMm: (mm) => (mm / Math.max(radius, 1)) * (180 / Math.PI),
  };
}

function slideMotion(info, frame, closed, limit) {
  const direction = apply(frame.m, info.slide);
  const corners = closed.flatMap((solid) => solid.pieces.flatMap((piece) => piece.corners));
  const swept = [0, 1, 2].map((i) => {
    const values = corners.flatMap((corner) => [corner[i], corner[i] + direction[i] * limit]);
    return [Math.min(...values), Math.max(...values)];
  });
  return {
    move: (distance) => translation(direction, distance),
    within: ({ box }) => swept.every(([low, high], i) => box.max[i] >= low - TOUCH_MM && box.min[i] <= high + TOUCH_MM),
    fromMm: (mm) => mm,
  };
}

function findStop(project, jointId) {
  const joint = jointsOf(project).find((each) => each.id === jointId);
  if (!movesOn(joint) || joint.stops === false) return null;
  const swing = shutSwing(project, joint);
  if (!swing) return null;
  const { mech, info, doors, closed, passed, shutGap } = swing;
  const frame = mech.frameOf(info);
  const limit = openLimit(joint);
  const motion = info.slide ? slideMotion(info, frame, closed, limit) : swingMotion(info, frame, closed);
  const swung = (amount) => {
    const move = motion.move(amount);
    return doors.map(({ part, placement }) => solidOf(part, compose(move, placement)));
  };
  const obstacles = project.parts
    .filter(passed)
    .map((part) => ({ part, solid: solidOf(part, mech.placement(part.id)) }))
    .filter(({ solid }) => motion.within(solid))
    .map((obstacle) => ({ ...obstacle, gap: shutGap(obstacle.solid) }))
    .filter(({ gap }) => gap >= -TOUCH_MM)
    .map(({ part, solid, gap }) => ({ part, solid, give: grazes(gap) ? GRAZE_MM : TOUCH_MM }));
  if (!obstacles.length) return null;
  const blocker = (angle) => {
    const solids = swung(angle);
    return obstacles.find(({ solid, give }) => gapTo(solids, solid) < -give) ?? null;
  };
  const due = obstacles.map(() => 0);
  let clear = 0;
  for (let amount = 0; ; amount = Math.min(limit, ...due)) {
    const solids = swung(amount);
    let hit = false;
    obstacles.forEach(({ solid, give }, i) => {
      if (due[i] > amount) return;
      const gap = gapTo(solids, solid);
      if (gap < -give) hit = true;
      else due[i] = amount + motion.fromMm(Math.max(STOP_TRAVEL_MM, gap + give));
    });
    if (!hit) {
      clear = amount;
      if (amount >= limit) return null;
      continue;
    }
    let reached = amount;
    for (let i = 0; i < STOP_REFINE_STEPS; i++) {
      const middle = (clear + reached) / 2;
      if (blocker(middle)) reached = middle;
      else clear = middle;
    }
    const at = info.slide ? floorTo(clear + 1e-6, 0.1) : Math.floor(clear + 1e-6);
    return { at, by: blocker(reached).part.id };
  }
}

export function assemblyOverlaps(project) {
  const mech = mechanism(project);
  const clashes = overlaps(project.parts, mech.placement);
  if (!clashes.length) return clashes;
  const swings = new Map();
  const swingOf = (joint) => {
    if (!swings.has(joint.id)) swings.set(joint.id, shutSwing(project, joint));
    return swings.get(joint.id);
  };
  const solid = (id) => solidOf(findPart(project, id), mech.placement(id));
  const grazing = (door, other) =>
    jointsOf(project).some((joint) => {
      if (!movesOn(joint) || !joint.open) return false;
      const swing = swingOf(joint);
      if (!swing?.moving.has(door) || !swing.passed(findPart(project, other))) return false;
      const now = solid(other);
      return grazes(swing.shutGap(now)) && solidsGap(solid(door), now) >= -GRAZE_MM;
    });
  return clashes.filter(([a, b]) => !grazing(a, b) && !grazing(b, a));
}

const article = (text) => (/^(8|1[18](?!\d))/.test(text) ? 'an' : 'a');
const listed = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

function tally(keys) {
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts];
}

function addedText(adds) {
  return listed(
    adds.map(([key, count]) => {
      const [kind, reach] = key.split('|');
      const size = len(Number(reach));
      if (kind === 'tenon') return count === 1 ? `${article(size)} ${size} tenon` : `${count} × ${size} tenons`;
      return count === 1 ? `${size} for a dado` : `${count} × ${size} for dados`;
    }),
  );
}

function drilledHoles(holes) {
  const drilled = new Map();
  for (const [diameter, count] of holes) drilled.set(diameter, (drilled.get(diameter) ?? 0) + count);
  return [...drilled];
}

function cutText({ mortises, grooves, holes, pinHoles, gaps }) {
  const notes = mortises.map(([depth, count]) => {
    if (depth === 'through') return count === 1 ? 'Through mortise' : `${count} through mortises`;
    return count === 1 ? `Mortise ${len(depth)} deep` : `${count} mortises ${len(depth)} deep`;
  });
  notes.push(
    ...grooves.map(([size, count]) => {
      const text = size.split('|').map((each) => len(Number(each))).join(' × ');
      return count === 1 ? `Dado ${text}` : `${count} dados ${text}`;
    }),
  );
  notes.push(...holes.map(([diameter, count]) => (count === 1 ? `Dowel hole ⌀${len(diameter)}` : `${count} dowel holes ⌀${len(diameter)}`)));
  notes.push(...pinHoles.map(([diameter, count]) => (count === 1 ? `Shelf pin hole ⌀${len(diameter)}` : `${count} shelf pin holes ⌀${len(diameter)}`)));
  if (gaps?.length) notes.push(`${len(gaps.length)} shorter than drawn, to fit on its shelf pins`);
  if (gaps?.width) notes.push(`${len(gaps.width)} narrower than drawn, to fit on its shelf pins`);
  return notes.join(' · ');
}

function allowanceOf(info) {
  const bothEnds = (ends) => exactMm(Object.values(ends).reduce((sum, gap) => sum + gap, 0));
  const gaps = { length: bothEnds(info.gaps.length), width: bothEnds(info.gaps.width) };
  const tallied = {
    length: tally(info.adds.length),
    width: tally(info.adds.width),
    mortises: tally(info.mortises),
    grooves: tally(info.grooves),
    holes: drilledHoles(info.holes),
    pinHoles: drilledHoles(info.pinHoles),
    ...((gaps.length || gaps.width) && { gaps }),
  };
  return {
    length: exactMm(info.length - gaps.length),
    width: exactMm(info.width - gaps.width),
    lengthItems: addedText(tallied.length),
    widthItems: addedText(tallied.width),
    cuts: cutText(tallied),
    key: JSON.stringify(tallied),
  };
}

export function cutAllowances(project, { gaps = true } = {}) {
  const pieces = new Map();
  const entry = (id) => {
    if (!pieces.has(id)) pieces.set(id, { length: 0, width: 0, adds: { length: [], width: [] }, mortises: [], grooves: [], holes: [], pinHoles: [], gaps: { length: {}, width: {} } });
    return pieces.get(id);
  };
  for (const joint of jointsOf(project)) {
    if (joint.kind === 'shelfPins') {
      const taken = gaps && shelfGap(project, joint);
      if (taken) entry(joint.part).gaps[taken.side][taken.sign] = taken.gap;
      continue;
    }
    const cut = cutJoint(project, joint);
    if (!cut) continue;
    if (joint.kind === 'dowels') {
      for (const id of [joint.part, joint.to]) entry(id).holes.push([exactMm(joint.diameter), joint.count]);
      continue;
    }
    const into = entry(joint.part);
    const reach = exactMm(cut.reach);
    into[cut.side] += cut.reach;
    into.adds[cut.side].push(`${joint.kind}|${reach}`);
    const housing = entry(joint.to);
    if (joint.kind === 'tenon') housing.mortises.push(joint.through ? 'through' : reach);
    else housing.grooves.push(`${exactMm(blank(cut.part).thickness)}|${reach}`);
  }
  for (const hole of shelfPinHoles(project)) entry(hole.owner).pinHoles.push([exactMm(hole.diameter), 1]);
  const cut = new Set(cutParts(project.parts).map((part) => part.id));
  return new Map([...pieces].filter(([id]) => cut.has(id)).map(([id, info]) => [id, allowanceOf(info)]));
}

const HARDWARE_ORDER = ['Butt hinge', 'Concealed hinge', 'Piano hinge', ...Object.values(RUNNER_ITEMS), 'Magnetic catch', 'Angle bracket', 'Mending plate', 'Corner plate', 'Screw', 'Pocket screw', 'Nail', 'Dowel pin', 'Shelf pin', 'Wood glue'];
const SCREWED_HARDWARE = ['hinge', 'magnet', 'bracket', 'mendingPlate', 'cornerPlate'];

export function hardwareList(project) {
  const rows = new Map();
  const add = (item, size, count, usedOn, load) => {
    const key = `${item}|${size?.join('×') ?? ''}|${load === undefined ? '' : massText(load)}`;
    const row = rows.get(key) ?? { item, size, ...(load === undefined ? {} : { load }), count: count === null ? null : 0, usedOn: [] };
    if (count !== null) row.count += count;
    if (!row.usedOn.includes(usedOn)) row.usedOn.push(usedOn);
    rows.set(key, row);
  };
  for (const joint of jointsOf(project)) {
    const part = findPart(project, joint.part);
    const to = findPart(project, joint.to);
    if (!part || !to) continue;
    const usedOn = `${nameOf(part)} – ${nameOf(to)}`;
    if (joint.kind === 'hinge') {
      const item = `${HINGE_TYPES[joint.hingeType].split(' ')[0]} hinge`;
      add(item, [joint.size], joint.count, usedOn);
    }
    if (joint.kind === 'bracket') add('Angle bracket', [joint.leg, joint.leg, joint.width], joint.count, usedOn);
    if (joint.kind === 'mendingPlate') add('Mending plate', [joint.length, joint.width], joint.count, usedOn);
    if (joint.kind === 'cornerPlate') add('Corner plate', [joint.leg, joint.leg, joint.width], 1, usedOn);
    if (joint.kind === 'magnet') add('Magnetic catch', null, joint.count, usedOn, joint.force);
    if (joint.kind === 'runner') {
      add(RUNNER_ITEMS[joint.extension], [joint.length], 2, usedOn, joint.load);
      if (joint.screwsEach > 0) add('Screw', [joint.screwDiameter, joint.screwLength], 2 * joint.screwsEach, usedOn);
    }
    if (SCREWED_HARDWARE.includes(joint.kind) && joint.screwsEach > 0) {
      add('Screw', [joint.screwDiameter, joint.screwLength], (joint.count ?? 1) * joint.screwsEach, usedOn);
    }
    if (joint.kind === 'pocketScrews') add('Pocket screw', [joint.diameter, joint.length], joint.count, usedOn);
    if (joint.kind === 'screws') add('Screw', [joint.diameter, joint.length], joint.count, usedOn);
    if (joint.kind === 'nails') add('Nail', [joint.diameter, joint.length], joint.count, usedOn);
    if (joint.kind === 'dowels') add('Dowel pin', [joint.diameter, joint.length], joint.count, usedOn);
    if (joint.kind === 'shelfPins') add('Shelf pin', [joint.diameter, joint.length], joint.count, usedOn);
    if (joint.kind === 'glue' || joint.glued) add('Wood glue', null, null, usedOn);
  }
  const bySize = (a, b) => (a.size ?? []).reduce((order, value, i) => order || value - b.size[i], 0);
  return [...rows.values()].sort((a, b) => HARDWARE_ORDER.indexOf(a.item) - HARDWARE_ORDER.indexOf(b.item) || bySize(a, b) || (a.load ?? 0) - (b.load ?? 0));
}

function spread(count, low, high, inset) {
  if (count <= 1) return [(low + high) / 2];
  const margin = Math.min(inset, (high - low) / 4);
  const step = (high - low - 2 * margin) / (count - 1);
  return Array.from({ length: count }, (_, i) => low + margin + i * step);
}

const PLATE_MM = 2;
const KNUCKLE_INSET_MM = 100;

function at(record) {
  return AXES.map((axis) => record[axis]);
}

const FIXING_KINDS = ['screws', 'nails', 'pocketScrews'];

function fixingSide(joint, part, to, touch) {
  if (joint.kind === 'pocketScrews') {
    const face = faceOf(joint, part, to, touch);
    return face && { through: part, other: to, axis: edgeAxis(face), outward: edgeSign(face) };
  }
  if (goesThroughPart(part, to, touch)) return { through: part, other: to, axis: touch.axis, outward: touch.sign };
  return { through: to, other: part, axis: touch.axis, outward: -touch.sign };
}

function headsFor(joint, part, to, touch) {
  const { through, other, outward } = fixingSide(joint, part, to, touch);
  const radius = Math.max(joint.kind === 'nails' ? 2.5 : 4, joint.diameter * (joint.kind === 'nails' ? 1.25 : 1));
  return dowelSpots(part, to, { count: joint.count, diameter: 0 }).map((spot) => ({
    type: 'head',
    kind: joint.kind,
    joint: joint.id,
    owner: through.id,
    centre: at({ ...Object.fromEntries(Object.entries(spot).map(([axis, span]) => [axis, middleOf(span)])), [touch.axis]: touch.at + outward * woodDepth(through, other, spot) }),
    normal: unit(touch.axis, outward),
    radius,
  }));
}

export function drivenFrom(project, joint) {
  if (!FIXING_KINDS.includes(joint.kind)) return null;
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  const side = touch && fixingSide(joint, part, to, touch);
  return side ? { through: side.through.id, face: `${side.outward < 0 ? '-' : '+'}${side.axis}` } : null;
}

const DRIVER_ROOM_MM = { screws: 60, pocketScrews: 60, nails: 40 };
const DRIVER_HALF_WIDTH_MM = 3.5;
const POCKET_TILT = (15 * Math.PI) / 180;

function driverSpace(head, room) {
  const direction = head.type === 'pocket' ? head.normal.map((out, i) => out * Math.sin(POCKET_TILT) - head.along[i] * Math.cos(POCKET_TILT)) : head.normal;
  const u = head.type === 'pocket' ? cross(head.normal, head.along) : [direction[1], direction[2], direction[0]];
  const half = DRIVER_HALF_WIDTH_MM;
  const square = [[-half, -half], [half, -half], [half, half], [-half, half]];
  const origin = head.centre.map((value, i) => value + (direction[i] * room) / 2);
  return placeSolid([prism(square, room)], { origin, u, v: cross(direction, u), w: direction });
}

function fixingHeads(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  if (!touch) return [];
  return joint.kind === 'pocketScrews' ? pocketPieces(joint, part, to, touch) : headsFor(joint, part, to, touch);
}

export function piecesInTheWay(project) {
  const solids = cutParts(project.parts).map((part) => ({ id: part.id, solid: solidOf(part) }));
  const inTheWay = new Map();
  for (const joint of jointsOf(project).filter(({ kind }) => FIXING_KINDS.includes(kind))) {
    const spaces = fixingHeads(project, joint).map((head) => driverSpace(head, DRIVER_ROOM_MM[joint.kind]));
    const covering = solids.filter(({ id, solid }) => id !== joint.part && id !== joint.to && spaces.some((space) => solidsClash(space, solid)));
    if (covering.length) inTheWay.set(joint.id, covering.map(({ id }) => id));
  }
  return inTheWay;
}

function hingePieces(project, joint, part, info) {
  const { origin, direction, length } = info.line;
  const axis = AXES[direction.findIndex(Boolean)];
  const index = AXES.indexOf(axis);
  const low = Math.min(origin[index], origin[index] + direction[index] * length);
  const along = (value) => origin.map((coordinate, i) => (AXES[i] === axis ? value : coordinate));
  const knuckle = (centre, size, radius) => ({
    type: 'knuckle',
    joint: joint.id,
    owner: joint.to,
    from: along(centre - size / 2),
    to: along(centre + size / 2),
    radius,
  });
  if (joint.hingeType === 'concealed') {
    const touch = contact(findPart(project, joint.to), part);
    const inward = -edgeSign(info.edge);
    const cupFromEdge = 22;
    return spread(joint.count, low, low + length, KNUCKLE_INSET_MM).flatMap((value) => {
      const centre = along(value);
      centre[AXES.indexOf(edgeAxis(info.edge))] += inward * cupFromEdge;
      const cup = { type: 'head', kind: 'cup', joint: joint.id, owner: part.id, centre, normal: unit(touch.axis, -touch.sign), radius: CONCEALED_CUP_MM / 2 };
      const size = Math.min(CONCEALED_CUP_MM, length);
      return [cup, knuckle(Math.min(Math.max(value, low + size / 2), low + length - size / 2), size, 3)];
    });
  }
  const size = Math.min(joint.size, length);
  if (joint.hingeType === 'piano') return [knuckle(low + length / 2, size, 3)];
  return spread(joint.count, low + size / 2, low + length - size / 2, KNUCKLE_INSET_MM).map((centre) => knuckle(centre, size, 5));
}

function bracketPieces(joint, corner, part, to) {
  const standingSide = corner.standing === part.id ? contact(to, part).sign : -contact(to, part).sign;
  const plates = [];
  for (const centre of spread(joint.count, ...corner.span, 50)) {
    const half = joint.width / 2;
    const lying = {
      [corner.axis]: [corner.at, corner.at + standingSide * PLATE_MM],
      [corner.across]: [corner.edge, corner.edge + corner.side * joint.leg],
      [corner.along]: [centre - half, centre + half],
    };
    const standing = {
      [corner.axis]: [corner.at, corner.at + standingSide * joint.leg],
      [corner.across]: [corner.edge, corner.edge + corner.side * PLATE_MM],
      [corner.along]: [centre - half, centre + half],
    };
    for (const box of [lying, standing]) {
      const min = at(Object.fromEntries(AXES.map((axis) => [axis, Math.min(...box[axis])])));
      const max = at(Object.fromEntries(AXES.map((axis) => [axis, Math.max(...box[axis])])));
      plates.push({ type: 'plate', joint: joint.id, owner: corner.standing, min, max });
    }
  }
  return plates;
}

const middleOf = ([low, high]) => (low + high) / 2;
const corners = (box) => ({ min: AXES.map((axis) => Math.min(...box[axis])), max: AXES.map((axis) => Math.max(...box[axis])) });

function dowelTraces(joint, { part, to, touch }) {
  const { axis, sign, at: plane, region } = touch;
  const [long, short] = longAndShort(region);
  const intoTo = Math.min(holeDepth(to, part, joint), Math.max(joint.length / 2, joint.length - holeDepth(part, to, joint)));
  const ends = [plane - sign * (joint.length - intoTo), plane + sign * intoTo];
  return dowelSpots(part, to, { count: joint.count, diameter: 0 }).map((spot) => {
    const [from, end] = ends.map((coordinate) => at({ [axis]: coordinate, [long]: middleOf(spot[long]), [short]: middleOf(region[short]) }));
    return { type: 'dowel', owner: part.id, from, to: end, radius: joint.diameter / 2 };
  });
}

function onEnd(span, size, end) {
  const low = middleOf(span) - size / 2;
  const shift = size > end[1] - end[0] ? 0 : Math.max(0, end[0] - low) - Math.max(0, low + size - end[1]);
  return [low + shift, low + shift + size];
}

const overlapIn = ([from, end], [low, high]) => Math.min(end, high) - Math.max(from, low);

function edgeRun(runs, span) {
  const middle = middleOf(span);
  const inside = runs.filter((run) => overlapIn(run, span) > 0);
  return inside.find(([from, end]) => from <= middle && end >= middle) ?? inside.sort((a, b) => overlapIn(b, span) - overlapIn(a, span))[0] ?? null;
}

function grooveSpan({ to, touch, room, reach }) {
  const { axis, sign, at: plane, region } = touch;
  const span = region[room.along];
  const runs = region[room.across].map((edge) => {
    const point = at({ [axis]: plane + (sign * reach) / 2, [room.across]: edge, [room.along]: middleOf(span) });
    return edgeRun(woodRuns(solidOf(to), AXES.indexOf(room.along), point), span);
  });
  if (runs.some((run) => !run)) return null;
  const shared = [Math.max(...runs.map(([from]) => from)) + 0, Math.min(...runs.map(([, end]) => end)) + 0];
  return overlapIn(shared, span) > 0 ? shared : null;
}

function cutPieces(project, joint) {
  const cut = cutJoint(project, joint);
  if (!cut) return { wood: [], xray: [] };
  if (joint.kind === 'dowels') return { wood: [], xray: dowelTraces(joint, cut) };
  const { part, to, touch, reach } = cut;
  const { axis, sign, at: plane, region } = touch;
  const { across, along } = cut.room;
  const box = { [axis]: [plane, plane + sign * reach], [across]: region[across], [along]: region[along] };
  if (joint.kind === 'tenon') {
    const end = corners({ ...box, ...tenonSpot(part, touch, joint) });
    return { wood: [{ type: 'wood', joint: joint.id, owner: part.id, species: part.species, ...end }], xray: [{ type: 'box', owner: part.id, ...end }] };
  }
  const length = grooveSpan(cut);
  if (!length) return { wood: [], xray: [] };
  box[along] = [Math.max(region[along][0], length[0]), Math.min(region[along][1], length[1])];
  const wood = [{ type: 'wood', joint: joint.id, owner: part.id, species: part.species, ...corners(box) }];
  return { wood, xray: [{ type: 'box', owner: to.id, ...corners({ ...box, [along]: length }) }] };
}

export function joineryXray(project, id) {
  return jointsOf(project)
    .filter((joint) => joint.part === id || joint.to === id)
    .flatMap((joint) => cutPieces(project, joint).xray);
}

const spots = (count, low, high, inset) => (count > 0 ? spread(count, low, high, inset) : []);

function boxBetween(owner, joint, ranges) {
  const ends = Object.fromEntries(AXES.map((axis) => [axis, [Math.min(...ranges[axis]), Math.max(...ranges[axis])]]));
  return { type: 'plate', joint: joint.id, owner, min: AXES.map((axis) => ends[axis][0]), max: AXES.map((axis) => ends[axis][1]) };
}

function plateHead(joint, owner, face, coordinate, spot) {
  return {
    type: 'head',
    kind: 'plateScrew',
    joint: joint.id,
    owner,
    centre: at({ [edgeAxis(face)]: coordinate, ...spot }),
    normal: unit(edgeAxis(face), edgeSign(face)),
    radius: Math.max(2.5, joint.screwDiameter * 0.9),
  };
}

function plateFootprints(joint, part, to, touch, face) {
  if (joint.kind === 'mendingPlate') {
    const along = thirdAxis(touch.axis, edgeAxis(face));
    const half = joint.length / 2;
    return spread(joint.count, ...touch.region[along], joint.width).map((centre) => ({
      [touch.axis]: [touch.at - half, touch.at + half],
      [along]: [centre - joint.width / 2, centre + joint.width / 2],
    }));
  }
  const { along, end, out, into } = plateCorner(part, to, touch, face);
  const { leg, width } = joint;
  const inner = end - out * width;
  return [
    { [touch.axis]: [touch.at, touch.at + into * width], [along]: [inner, inner + out * leg] },
    { [touch.axis]: [touch.at - into * (leg - width), touch.at], [along]: [inner, end] },
  ];
}

function platePieces(joint, part, to, touch) {
  const face = faceOf(joint, part, to, touch);
  if (!face || plateRefusal(joint.kind, part, to, touch)) return [];
  const across = edgeAxis(face);
  const surface = edgeCoordinate(part, face);
  const outside = surface + edgeSign(face) * PLATE_MM;
  const sheet = [surface, outside];
  const pieces = plateFootprints(joint, part, to, touch, face).map((footprint) => boxBetween(to.id, joint, { ...footprint, [across]: sheet }));
  if (joint.kind === 'mendingPlate') {
    const along = thirdAxis(touch.axis, across);
    const half = joint.length / 2;
    for (const centre of spread(joint.count, ...touch.region[along], joint.width)) {
      const screws = spots(joint.screwsEach, touch.at - half, touch.at + half, joint.length / 8);
      for (const spot of screws) pieces.push(plateHead(joint, to.id, face, outside, { [touch.axis]: spot, [along]: centre }));
    }
    return pieces;
  }
  const { along, end, out, into } = plateCorner(part, to, touch, face);
  const { leg, width } = joint;
  const inner = end - out * width;
  const onGoing = Math.ceil(joint.screwsEach / 2);
  for (const spot of spots(onGoing, end, inner + out * leg, width / 2)) {
    pieces.push(plateHead(joint, to.id, face, outside, { [touch.axis]: touch.at + (into * width) / 2, [along]: spot }));
  }
  for (const spot of spots(joint.screwsEach - onGoing, touch.at - into * (leg - width), touch.at, width / 2)) {
    pieces.push(plateHead(joint, to.id, face, outside, { [touch.axis]: spot, [along]: end - (out * width) / 2 }));
  }
  return pieces;
}

const POCKET = { fromEnd: 22, length: 24, width: 10 };

function pocketPieces(joint, part, to, touch) {
  const side = fixingSide(joint, part, to, touch);
  if (!side || !joint.count) return [];
  const { axis, outward } = side;
  const along = thirdAxis(touch.axis, axis);
  const back = Math.min(POCKET.fromEnd, extents(part)[touch.axis] / 2);
  return spread(joint.count, ...touch.region[along], 25).map((spot) => ({
    type: 'pocket',
    joint: joint.id,
    owner: part.id,
    centre: at({ [touch.axis]: touch.at + touch.sign * back, [axis]: edgeCoordinate(part, `${outward < 0 ? '-' : '+'}${axis}`), [along]: spot }),
    normal: unit(axis, outward),
    along: unit(touch.axis, -touch.sign),
    length: POCKET.length,
    width: POCKET.width,
  }));
}

function pinsPlaced(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  return touch && !pinRefusal(part, to, touch) && !pinsBelowSide(joint.diameter, part, to) ? { part, to, touch } : null;
}

function pinPieces(project, joint, { lift = 0, depth = joint.depth } = {}) {
  const placed = pinsPlaced(project, joint);
  if (!placed || !joint.count) return [];
  const { part, to, touch } = placed;
  const along = thirdAxis(touch.axis, 'y');
  const under = bounds(part).min.y - joint.diameter / 2 + lift;
  const ends = [touch.at - touch.sign * depth, touch.at + touch.sign * (joint.length - depth)];
  return spread(joint.count, ...touch.region[along], kitOf(part, to).shelfPinInset).map((spot) => {
    const [from, end] = ends.map((coordinate) => at({ [touch.axis]: coordinate, y: under, [along]: spot }));
    return { type: 'pin', joint: joint.id, owner: to.id, from, to: end, radius: joint.diameter / 2 };
  });
}

const signedAxis = (axis, sign) => `${sign < 0 ? '-' : '+'}${axis}`;
const facing = (face) => unit(edgeAxis(face), edgeSign(face));

function holesFor(project, joint, { lift = 0, depth }) {
  const { axis, sign, at: plane } = contact(findPart(project, joint.to), findPart(project, joint.part));
  return pinPieces(project, joint, { lift, depth }).map((pin) => ({
    joint: joint.id,
    sharers: [joint.id],
    owner: pin.owner,
    face: signedAxis(axis, sign),
    centre: pin.from.map((value, i) => exactMm(AXES[i] === axis ? plane : value)),
    diameter: joint.diameter,
    depth,
    extra: lift !== 0,
  }));
}

function roomForHole(side, { face, centre, diameter }) {
  const axis = AXES.indexOf(edgeAxis(face));
  const along = AXES.indexOf(thirdAxis(edgeAxis(face), 'y'));
  const inside = centre.map((value, i) => (i === axis ? value - edgeSign(face) * (extents(side)[edgeAxis(face)] / 2) : value));
  const clear = diameter * HOLE_FROM_END_DIAMETERS;
  return [-diameter / 2, 0, diameter / 2].every((aside) =>
    woodRuns(solidOf(side), AXES.indexOf('y'), inside.map((value, i) => (i === along ? value + aside : value))).some(
      ([low, high]) => low <= centre[1] - clear + TOUCH_MM && high >= centre[1] + clear - TOUCH_MM,
    ),
  );
}

const HOLE_CELL_MM = 25;
const NEAREST_TURNS = 100;

function boreOf({ face, centre, diameter, depth }) {
  const axis = AXES.indexOf(edgeAxis(face));
  const ends = [centre[axis], centre[axis] - edgeSign(face) * depth];
  const reach = (way, pick) => centre.map((value, i) => (i === axis ? pick(...ends) : value + (way * diameter) / 2));
  return { axis, centre, radius: diameter / 2, min: reach(-1, Math.min), max: reach(1, Math.max) };
}

function nearestIn({ axis, centre, radius, min, max }, point) {
  const boxed = point.map((value, i) => Math.min(max[i], Math.max(min[i], value)));
  if (!radius) return boxed;
  const aside = point.map((value, i) => (i === axis ? 0 : value - centre[i]));
  const pull = Math.min(1, radius / (Math.hypot(...aside) || radius));
  return boxed.map((value, i) => (i === axis ? value : centre[i] + aside[i] * pull));
}

const apart = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));

function tooClose(bore, other) {
  const least = LEAST_WOOD_MM - CLOSE_ENOUGH_MM;
  if (Math.hypot(...AXES.map((_, i) => Math.max(0, bore.min[i] - other.max[i], other.min[i] - bore.max[i]))) >= least) return false;
  let point = bore.centre;
  for (let turn = 0; turn < NEAREST_TURNS; turn++) {
    const there = nearestIn(other, point);
    point = nearestIn(bore, there);
    if (apart(point, there) < least) return true;
  }
  return false;
}

function cutsIn(project, sides) {
  const cuts = new Map([...sides].map((id) => [id, []]));
  for (const joint of jointsOf(project)) {
    if (!sides.has(joint.part) && !sides.has(joint.to)) continue;
    const work = joint.kind === 'pocketScrews' ? pocketWork(project, joint) : cutWork(project, joint);
    for (const each of work) if (each.kind !== 'tenon') cuts.get(each.owner)?.push({ face: each.face, body: each.kind === 'dowelHole' ? boreOf(each) : each.kind === 'pocket' ? pocketBody(project, each) : each });
  }
  return cuts;
}

function pocketBody(project, { owner, face, end, centre, length, width }) {
  const piece = findPart(project, owner);
  const axis = edgeAxis(face);
  const deep = [edgeCoordinate(piece, face), edgeCoordinate(piece, face) - (edgeSign(face) * extents(piece)[axis]) / 2];
  const middle = centre[AXES.indexOf(edgeAxis(end))];
  const ranges = {
    [axis]: deep,
    [edgeAxis(end)]: [middle - (edgeSign(end) * length) / 2, edgeCoordinate(piece, end)],
    [thirdAxis(axis, edgeAxis(end))]: [-1, 1].map((way) => centre[AXES.indexOf(thirdAxis(axis, edgeAxis(end)))] + (way * width) / 2),
  };
  return corners(ranges);
}

function drilledSides(cuts) {
  const cells = new Map();
  const key = (hole, step = 0) => `${hole.owner}|${Math.floor(hole.centre[1] / HOLE_CELL_MM) + step}`;
  const nearby = (hole) => [-1, 0, 1].flatMap((step) => cells.get(key(hole, step)) ?? []);
  const all = [];
  return {
    all,
    at: (hole) => nearby(hole).find((other) => other.face === hole.face && other.diameter === hole.diameter && apart(hole.centre, other.centre) < TOUCH_MM),
    add: (hole) => {
      all.push(hole);
      cells.set(key(hole), [...(cells.get(key(hole)) ?? []), hole]);
    },
    trouble: (hole, others = []) => {
      const bore = boreOf(hole);
      const close = [...nearby(hole), ...others].filter((other) => other !== hole && tooClose(bore, boreOf(other)));
      const faces = [...close, ...cuts.get(hole.owner).filter(({ body }) => tooClose(bore, body))].map(({ face }) => face);
      return faces.includes(oppositeFace(hole.face)) ? 'through' : faces.length ? 'clash' : null;
    },
  };
}

const oppositeFace = (face) => signedAxis(edgeAxis(face), -edgeSign(face));

const pinDrilling = new WeakMap();

function drillForPins(project) {
  if (!pinDrilling.has(project)) pinDrilling.set(project, findPinDrilling(project));
  return pinDrilling.get(project);
}

function findPinDrilling(project) {
  const joints = jointsOf(project).filter((joint) => joint.kind === 'shelfPins' && pinsPlaced(project, joint));
  const cuts = cutsIn(project, new Set(joints.map(({ to }) => to)));
  let depths = new Map(joints.map((joint) => [joint.id, { depth: joint.depth, like: joint.id }]));
  for (;;) {
    const found = drillAt(project, joints, cuts, depths);
    const shared = sharedDepths(joints, found.holes, depths);
    if (joints.every(({ id }) => shared.get(id).depth === depths.get(id).depth)) return found;
    depths = shared;
  }
}

function sharedDepths(joints, holes, depths) {
  const rows = unionFind();
  for (const { sharers } of holes) for (const id of sharers) rows.union(sharers[0], id);
  const least = new Map();
  for (const { id } of joints) {
    const row = rows.find(id);
    if (!least.has(row) || depths.get(id).depth < least.get(row).depth) least.set(row, depths.get(id));
  }
  return new Map(joints.map(({ id }) => [id, least.get(rows.find(id))]));
}

function drillAt(project, joints, cuts, depths) {
  const drilled = drilledSides(cuts);
  const holesOf = (joint, lift) => holesFor(project, joint, { lift, depth: depths.get(joint.id).depth });
  const drill = (hole) => {
    const there = drilled.at(hole);
    if (there) there.sharers.push(hole.joint);
    else drilled.add(hole);
  };
  const rows = new Map();
  for (const joint of joints) holesOf(joint).forEach(drill);
  for (const joint of joints) {
    const troubles = holesOf(joint).map((hole) => drilled.trouble(drilled.at(hole)));
    rows.set(joint.id, { ...depths.get(joint.id), trouble: ['through', 'clash'].find((each) => troubles.includes(each)) ?? null });
  }
  for (const joint of joints) {
    const side = findPart(project, joint.to);
    const row = rows.get(joint.id);
    row.every = kitOf(findPart(project, joint.part), side).shelfPinEvery;
    const thin = extents(side)[thicknessAxis(side)] - row.depth < LEAST_WOOD_MM - CLOSE_ENOUGH_MM;
    for (const [field, way] of [['holesBelow', -1], ['holesAbove', 1]]) {
      row[field] = { off: 0, through: 0, clash: 0 };
      for (let step = 1; step <= (joint[field] ?? 0); step++) {
        const level = holesOf(joint, way * step * row.every);
        const troubles = level.filter((hole) => !drilled.at(hole)).map((hole) => drilled.trouble(hole, level));
        if (!level.every((hole) => roomForHole(side, hole))) row[field].off += 1;
        else if (thin || troubles.includes('through')) row[field].through += 1;
        else if (troubles.includes('clash')) row[field].clash += 1;
        else level.forEach(drill);
      }
    }
  }
  return { holes: drilled.all, rows };
}

export const shelfPinHoles = (project) => drillForPins(project).holes;
export const pinRow = (project, joint) => drillForPins(project).rows.get(joint.id) ?? null;
export const pinHoleDepth = (project, joint) => pinRow(project, joint)?.depth ?? joint.depth;

export const holeMark = ({ joint, owner, face, centre, diameter }) => ({ type: 'hole', joint, owner, centre, normal: facing(face), radius: diameter / 2 });

function dowelHoles(project, joint) {
  const { part, to, touch } = cutJoint(project, joint);
  const axis = AXES.indexOf(touch.axis);
  return cutPieces(project, joint).xray.flatMap((dowel) => {
    const centre = dowel.from.map((value, i) => exactMm(i === axis ? touch.at : value));
    const hole = (piece, sign, end) => ({ kind: 'dowelHole', joint: joint.id, owner: piece.id, face: signedAxis(touch.axis, sign), centre, diameter: joint.diameter, depth: exactMm(Math.abs(end[axis] - touch.at)) });
    return [hole(part, touch.sign, dowel.from), hole(to, -touch.sign, dowel.to)];
  });
}

function cutWork(project, joint) {
  const cut = cutJoint(project, joint);
  if (!cut) return [];
  if (joint.kind === 'dowels') return dowelHoles(project, joint);
  const { part, to, touch, reach } = cut;
  const [box] = cutPieces(project, joint).xray;
  if (!box) return [];
  const shape = { joint: joint.id, min: box.min.map(exactMm), max: box.max.map(exactMm), depth: exactMm(reach) };
  const housing = { ...shape, owner: to.id, face: signedAxis(touch.axis, -touch.sign) };
  if (joint.kind === 'dado') return [{ ...housing, kind: 'dado', across: cut.room.across }];
  return [
    { ...housing, kind: 'mortise', through: joint.through },
    { ...shape, kind: 'tenon', owner: part.id, face: signedAxis(touch.axis, touch.sign) },
  ];
}

function pocketWork(project, joint) {
  const part = findPart(project, joint.part);
  const to = findPart(project, joint.to);
  const touch = part && to && contact(to, part);
  if (!touch) return [];
  return pocketPieces(joint, part, to, touch).map(({ centre, length, width }) => ({
    kind: 'pocket',
    joint: joint.id,
    owner: part.id,
    face: faceOf(joint, part, to, touch),
    end: signedAxis(touch.axis, -touch.sign),
    centre: centre.map(exactMm),
    length,
    width,
    screw: [joint.diameter, joint.length],
  }));
}

export function cutBounds(project, id) {
  const { min, max } = bounds(findPart(project, id));
  const grown = { min: { ...min }, max: { ...max } };
  const ends = {};
  const reachOut = (axis, sign, by, kind) => {
    const key = `${kind}${axis}${sign}`;
    const more = by - (ends[key] ?? 0);
    if (more * Math.sign(by) <= 0) return;
    ends[key] = by;
    grown[sign < 0 ? 'min' : 'max'][axis] = exactMm(grown[sign < 0 ? 'min' : 'max'][axis] + sign * more);
  };
  for (const joint of jointsOf(project)) {
    if (joint.part !== id) continue;
    const gap = joint.kind === 'shelfPins' && shelfGap(project, joint);
    if (gap) reachOut(pinsPlaced(project, joint).touch.axis, -gap.sign, -gap.gap, 'gap');
    const cut = GOES_IN[joint.kind] && cutJoint(project, joint);
    if (cut) reachOut(cut.touch.axis, cut.touch.sign, cut.reach, 'cut');
  }
  return grown;
}

export function flatMarks(project) {
  const joints = jointsOf(project);
  return {
    hardware: hardwarePieces({ ...project, joints: joints.filter((joint) => joint.kind === 'pocketScrews') }),
    xray: joints.filter((joint) => CUT_KINDS.includes(joint.kind)).flatMap((joint) => cutPieces(project, joint).xray),
  };
}

export function flatWork(project) {
  const cut = new Set(cutParts(project.parts).map((part) => part.id));
  const work = [
    ...shelfPinHoles(project).map((hole) => ({ ...hole, kind: 'pinHole' })),
    ...jointsOf(project).flatMap((joint) => (joint.kind === 'pocketScrews' ? pocketWork(project, joint) : CUT_KINDS.includes(joint.kind) ? cutWork(project, joint) : [])),
  ];
  const done = new Set([...drillForPins(project).rows.keys(), ...work.map((each) => each.joint)]);
  return { work: work.filter((each) => cut.has(each.owner)), joints: done };
}

const CATCH = { length: 30, width: 12, depth: 10, proud: 1, strike: 1, inset: 50 };

function catchPieces(joint, part, to, touch) {
  if (!joint.count) return [];
  const { axis, sign, at: plane, region } = touch;
  const [long, short] = longAndShort(region);
  const length = Math.min(CATCH.length, span(region[long]) / 2);
  const width = Math.min(CATCH.width, span(region[short]) / 2);
  const middle = middleOf(region[short]);
  const into = Math.min(CATCH.depth, extents(to)[axis]);
  return spread(joint.count, ...region[long], CATCH.inset).flatMap((centre) => {
    const footprint = { [long]: [centre - length / 2, centre + length / 2], [short]: [middle - width / 2, middle + width / 2] };
    return [
      { ...boxBetween(to.id, joint, { ...footprint, [axis]: [plane - sign * into, plane + sign * CATCH.proud] }), kind: 'catch' },
      boxBetween(part.id, joint, { ...footprint, [axis]: [plane, plane - sign * CATCH.strike] }),
    ];
  });
}

function runnerPieces(project, joint, info) {
  if (!info?.slide) return [];
  const { box, along, up, across, run, rise } = runnerFootprint(project, joint, info);
  const half = joint.thickness / 2;
  return [-1, 1].flatMap((side) => {
    const face = side < 0 ? box.min[across] : box.max[across];
    const member = (owner, from, to) => boxBetween(owner, joint, { [along]: run, [up]: rise, [across]: [face + side * from, face + side * to] });
    return [member(joint.part, 0, half), member(joint.to, half, joint.thickness)];
  });
}

export function hardwarePieces(project) {
  const mech = mechanism(project);
  return jointsOf(project).flatMap((joint) => {
    const part = findPart(project, joint.part);
    const to = findPart(project, joint.to);
    const touch = part && to && contact(to, part);
    if (!touch) return [];
    if (joint.kind === 'screws' || joint.kind === 'nails') return headsFor(joint, part, to, touch);
    if (joint.kind === 'hinge') return hingePieces(project, joint, part, mech.movers.get(joint.id));
    if (joint.kind === 'runner') return runnerPieces(project, joint, mech.movers.get(joint.id));
    if (joint.kind === 'magnet') return catchPieces(joint, part, to, touch);
    if (CUT_KINDS.includes(joint.kind)) return cutPieces(project, joint).wood;
    if (joint.kind === 'bracket') {
      const corner = insideCorner(to, part);
      return corner ? bracketPieces(joint, corner, part, to) : [];
    }
    if (plateKind(joint.kind)) return platePieces(joint, part, to, touch);
    if (joint.kind === 'pocketScrews') return pocketPieces(joint, part, to, touch);
    if (joint.kind === 'shelfPins') return [...pinPieces(project, joint, { depth: pinHoleDepth(project, joint) }), ...shelfPinHoles(project).filter((hole) => hole.extra && hole.joint === joint.id).map(holeMark)];
    return [];
  });
}

export function hingeAxis(project, jointId) {
  const mech = mechanism(project);
  const info = mech.movers.get(jointId);
  if (!info?.line) return null;
  const frame = mech.frameOf(info);
  const clean = (value) => Math.round(value * 1000) / 1000 + 0;
  return {
    origin: transformPoint(frame, info.line.origin).map(clean),
    direction: apply(frame.m, info.line.direction).map(clean),
    length: info.line.length,
  };
}

export function slideAxis(project, jointId) {
  const mech = mechanism(project);
  const info = mech.movers.get(jointId);
  if (!info?.slide) return null;
  return { direction: apply(mech.frameOf(info).m, info.slide).map((value) => Math.round(value * 1000) / 1000 + 0) };
}

export function dragMode(project, id) {
  const mover = movingJoint(project, id);
  if (mover) return movingParts(project, mover.id).some((part) => part.locked) ? 'none' : mover.kind === 'runner' ? 'slide' : 'swing';
  const members = joinedTo(project, id);
  return project.parts.some((part) => members.has(part.id) && part.locked) ? 'none' : 'move';
}

export function useDragMode(project, id) {
  const mode = dragMode(project, id);
  return mode === 'move' ? 'none' : mode;
}

const withoutOpens = ({ buildMoves, aroundScrews, ...project }) => JSON.stringify({ ...project, joints: jointsOf(project).map(({ open, ...joint }) => joint) });

export const sameDesign = (before, after) => withoutOpens(before) === withoutOpens(after);

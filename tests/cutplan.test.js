import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SPECIES, cutList, legacyPose, makePart, makeShape, partFromFile, updatePart } from '../docs/app/src/model.js';
import { DEFAULT_CUTTING, STOCK_PRESETS, cuttingFromFile, cuttingPlan, defaultStock, misfitIds, newCutting, nominalName, planPieces, presetsOf, projectPieces } from '../docs/app/src/cutplan.js';
import { joinParts } from '../docs/app/src/joints.js';
import { point } from '../docs/app/src/free.js';
import { parseProject, serialize, starterProject } from '../docs/app/src/project.js';

const settings = (fields = {}) => ({ ...DEFAULT_CUTTING, ...fields });
const piecesOf = (parts) => planPieces(cutList(parts));
const planOf = (parts, fields) => cuttingPlan(piecesOf(parts), settings(fields));
const board = (fields) => makePart({ species: 'pine', thickness: 18, ...fields });
const own = (length, width) => [{ length, width, own: true }];
const listed = (...list) => list.map(([length, width]) => ({ length, width, own: false }));

function tenonedFrame() {
  const leg = (x) => makePart({ name: 'Leg', length: 700, width: 45, thickness: 45, pose: legacyPose('yzx'), x });
  const left = leg(0);
  const right = leg(645);
  const rail = makePart({ name: 'Rail', length: 600, width: 80, thickness: 24, pose: legacyPose('xyz'), x: 45, y: 600, z: 10 });
  let project = { name: 'Frame', parts: [left, rail, right], joints: [] };
  project = joinParts(project, 'tenon', left.id, rail.id).project;
  project = joinParts(project, 'tenon', right.id, rail.id).project;
  return { project, rail };
}

function assertSound(plan, { kerf, trim }) {
  for (const group of plan.groups) {
    for (const sheet of group.sheets) {
      const { length, width } = sheet.stock;
      for (const piece of sheet.placements) {
        assert.ok(piece.x >= trim - 1e-9 && piece.y >= trim - 1e-9, `${piece.name} starts inside the trim`);
        assert.ok(piece.x + piece.length <= length - trim + 1e-9, `${piece.name} runs past the end`);
        assert.ok(piece.y + piece.width <= width - trim + 1e-9, `${piece.name} runs past the edge`);
      }
      sheet.placements.forEach((a, i) => {
        for (const b of sheet.placements.slice(i + 1)) {
          const apart = Math.max(b.x - (a.x + a.length), a.x - (b.x + b.length), b.y - (a.y + a.width), a.y - (b.y + b.width));
          assert.ok(apart >= kerf - 1e-9, `${a.name} and ${b.name} are ${apart} apart, less than the ${kerf} kerf`);
        }
      });
    }
  }
}

test('sheet woods and board woods are told apart, and MDF has no grain', () => {
  assert.deepEqual(
    Object.keys(SPECIES).filter((key) => SPECIES[key].stock === 'sheet'),
    ['birchPlywood', 'mdf'],
  );
  assert.ok(Object.values(SPECIES).every((wood) => wood.stock === 'sheet' || wood.stock === 'board'));
  assert.deepEqual(Object.keys(SPECIES).filter((key) => !SPECIES[key].grain), ['mdf']);
});

test('a piece keeps its grain along the length by default, except in MDF', () => {
  assert.equal(makePart().grain, true);
  assert.equal(makePart({ species: 'mdf' }).grain, false);
  assert.equal(partFromFile({ species: 'mdf' }, 0).grain, false);
  assert.equal(partFromFile({ species: 'oak' }, 0).grain, true);
  assert.equal(partFromFile({ species: 'oak', grain: false }, 0).grain, false);
  assert.throws(() => partFromFile({ grain: 'yes' }, 0), /Part 1 has an invalid grain/);
});

test('the grain tick changes on a locked piece and follows a switch to or from MDF', () => {
  const locked = makePart({ locked: true });
  assert.equal(updatePart(locked, 'grain', false).grain, false);
  const unticked = updatePart(makePart(), 'grain', false);
  assert.equal(updatePart(unticked, 'species', 'oak').grain, false, 'a wood with grain keeps the choice');
  assert.equal(updatePart(makePart(), 'species', 'mdf').grain, false);
  assert.equal(updatePart(makePart({ species: 'mdf' }), 'species', 'pine').grain, true);
});

test('each cut-list row names the pieces it stands for', () => {
  const a = makePart({ name: 'Shelf' });
  const b = makePart({ name: 'Shelf' });
  const c = makePart({ name: 'Top', length: 900 });
  const rows = cutList([a, b, c]);
  assert.deepEqual(rows.map((row) => row.parts.map((part) => part.id)), [[c.id], [a.id, b.id]]);
});

test('one piece goes on one board at its top-left corner, and the rest counts as waste', () => {
  const shelf = board({ name: 'Shelf', length: 764, width: 244 });
  const plan = planOf([shelf]);
  assert.equal(plan.boards, 1);
  assert.equal(plan.sheets, 0);
  const [group] = plan.groups;
  assert.deepEqual([group.stocks[0].length, group.stocks[0].width], [2400, 244]);
  assert.equal(group.sheets.length, 1);
  assert.deepEqual(group.sheets[0].placements, [{ id: shelf.id, name: 'Shelf', number: 1, x: 0, y: 0, length: 764, width: 244, turned: false }]);
  assert.equal(Math.round(group.waste * 1000) / 1000, Math.round((1 - 764 / 2400) * 1000) / 1000);
  assert.equal(plan.waste, group.waste);
});

test('the saw kerf is left between neighbours, so four 600 pieces need two 2400 boards', () => {
  const parts = Array.from({ length: 4 }, (_, i) => board({ name: `Rail ${i + 1}`, length: 600, width: 200 }));
  assert.equal(planOf(parts, { kerf: 0 }).boards, 1);
  const plan = planOf(parts, { kerf: 3 });
  assert.equal(plan.boards, 2);
  assertSound(plan, { kerf: 3, trim: 0 });
  const xs = plan.groups[0].sheets[0].placements.map((piece) => piece.x).sort((a, b) => a - b);
  assert.deepEqual(xs, [0, 603, 1206]);
});

test('edge trim is cut off every edge before anything is laid out', () => {
  const parts = [board({ length: 1000, width: 100 }), board({ length: 1000, width: 100 })];
  const plan = planOf(parts, { trim: 10, kerf: 3, stock: { 'pine:18': own(2400, 244) } });
  assertSound(plan, { kerf: 3, trim: 10 });
  assert.deepEqual([plan.groups[0].sheets[0].placements[0].x, plan.groups[0].sheets[0].placements[0].y], [10, 10]);
  assert.equal(plan.boards, 1);
  const exact = planOf([board({ length: 2400, width: 244 })], { trim: 1 });
  assert.equal(exact.groups[0].misfits.length, 1);
});

test('a piece keeping its grain is never turned; one that may turn is turned when that is the only way it fits', () => {
  const stock = { 'pine:18': own(1000, 600) };
  const kept = board({ name: 'Panel', length: 500, width: 900 });
  const keptPlan = planOf([kept], { stock });
  assert.deepEqual(keptPlan.groups[0].misfits, [{ id: kept.id, name: 'Panel', length: 500, width: 900, reason: 'grain' }]);
  assert.equal(keptPlan.groups[0].sheets.length, 0);
  const free = { ...kept, grain: false };
  const [placed] = planOf([free], { stock }).groups[0].sheets[0].placements;
  assert.deepEqual([placed.length, placed.width, placed.turned], [900, 500, true]);
  const many = Array.from({ length: 30 }, (_, i) => board({ name: `P${i}`, length: 300 + i * 10, width: 120 + i }));
  for (const sheet of planOf(many, { stock: { 'pine:18': own(2400, 600) } }).groups[0].sheets) {
    assert.ok(sheet.placements.every((piece) => !piece.turned), 'a piece keeping its grain was turned');
  }
});

test('a piece bigger than its stock is reported, left out of the diagrams and counted', () => {
  const side = board({ name: 'Side', length: 3100, width: 244 });
  const shelf = board({ name: 'Shelf', length: 764, width: 244 });
  const plan = planOf([side, shelf]);
  const [group] = plan.groups;
  assert.deepEqual(group.misfits, [{ id: side.id, name: 'Side', length: 3100, width: 244, reason: 'big' }]);
  assert.deepEqual([group.stocks[0].length, group.stocks[0].width], [2400, 244]);
  assert.deepEqual(group.sheets.flatMap((sheet) => sheet.placements.map((piece) => piece.name)), ['Shelf']);
  assert.equal(plan.misfits, 1);
  const alone = planOf([side]);
  assert.equal(alone.boards, 0);
  assert.equal(alone.groups[0].sheets.length, 0);
});

test('offcuts worth keeping are listed with both sides at least 100', () => {
  const plan = planOf([board({ length: 764, width: 244 })], { stock: { 'pine:18': own(2400, 244) } });
  assert.deepEqual(plan.groups[0].sheets[0].offcuts, [{ x: 767, y: 0, length: 1633, width: 244 }]);
  const thin = planOf([board({ length: 2400, width: 150 })], { stock: { 'pine:18': own(2400, 244) } });
  assert.deepEqual(thin.groups[0].sheets[0].offcuts, []);
});

test('a hundred pieces nest soundly on sheets in well under a second, the same way every time', () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const parts = Array.from({ length: 100 }, (_, i) =>
    makePart({
      name: `Piece ${i + 1}`,
      species: i % 3 ? 'birchPlywood' : 'mdf',
      thickness: 18,
      length: Math.round(100 + random() * 1100),
      width: Math.round(60 + random() * 500),
      grain: i % 2 === 0,
    }),
  );
  const started = performance.now();
  const plan = planOf(parts, { kerf: 4, trim: 5 });
  const took = performance.now() - started;
  assert.ok(took < 1000, `took ${took.toFixed(0)} ms`);
  assertSound(plan, { kerf: 4, trim: 5 });
  const placed = plan.groups.flatMap((group) => group.sheets.flatMap((sheet) => sheet.placements));
  assert.equal(placed.length, 100);
  assert.equal(new Set(placed.map((piece) => piece.id)).size, 100);
  const area = parts.reduce((sum, part) => sum + part.length * part.width, 0);
  assert.ok(plan.sheets <= Math.ceil(area / (2430 * 1210) / 0.8) + 2, `${plan.sheets} sheets for ${(area / 1e6).toFixed(1)} m²`);
  assert.deepEqual(planOf(parts, { kerf: 4, trim: 5 }), plan);
});

test('the example bookshelf needs one plywood sheet and three pine boards', () => {
  const plan = planOf(starterProject().parts);
  assert.deepEqual(plan.groups.map((group) => [group.key, group.kind, group.sheets.length]), [['birchPlywood:6', 'sheet', 1], ['pine:18', 'board', 3]]);
  assert.deepEqual([plan.sheets, plan.boards, plan.misfits], [1, 3, 0]);
  assert.deepEqual([plan.groups[1].stocks[0].length, plan.groups[1].stocks[0].width], [2400, 244]);
  assertSound(plan, { kerf: 3, trim: 0 });
  const stockArea = 2440 * 1220 + 3 * 2400 * 244;
  const pieces = 1000 * 800 + 2 * 1000 * 244 + 4 * 764 * 244;
  assert.equal(plan.waste.toFixed(4), ((stockArea - pieces) / stockArea).toFixed(4));
});

test('dowels are not laid out', () => {
  const plan = planOf([makeShape('dowel'), board({ length: 500, width: 100 })]);
  assert.deepEqual(plan.groups.map((group) => group.key), ['pine:18']);
});

test('a free shape is laid out as the box round its outline, bent edges included, and keeps its grain tick', () => {
  const bulging = [point(0, 0), point(800, 0), point(800, 200, 100), point(0, 200)];
  const free = updatePart(makeShape('free'), 'points', bulging);
  assert.equal(free.grain, true);
  const [piece] = piecesOf([free]);
  assert.deepEqual([piece.length, piece.width, piece.thickness, piece.grain], [800, 300, 18, true]);
  const stock = { 'pine:18': own(400, 1000) };
  assert.deepEqual(planOf([free], { stock }).groups[0].misfits.map((misfit) => misfit.reason), ['grain']);
  const [placed] = planOf([updatePart(free, 'grain', false)], { stock }).groups[0].sheets[0].placements;
  assert.deepEqual([placed.length, placed.width, placed.turned], [300, 800, true]);
  const unticked = updatePart(makePart({ length: 600, width: 300 }), 'grain', false);
  assert.equal(updatePart(unticked, 'shape', 'free').grain, false, 'switching to a free shape keeps the tick');
  assert.equal(updatePart(makeShape('free'), 'species', 'mdf').grain, false);
  const [loaded] = parseProject(serialize({ name: 'n', parts: [updatePart(free, 'grain', false)] })).parts;
  assert.deepEqual([loaded.shape, loaded.grain, piecesOf([loaded])[0].width], ['free', false, 300]);
});

test('sheets come first, then boards, each by wood name and then thickness', () => {
  const parts = [
    board({ species: 'walnut', thickness: 20 }),
    board({ species: 'oak', thickness: 25 }),
    board({ species: 'oak', thickness: 18 }),
    board({ species: 'mdf', thickness: 12 }),
    board({ species: 'birchPlywood', thickness: 18 }),
  ];
  assert.deepEqual(planOf(parts).groups.map((group) => group.key), ['birchPlywood:18', 'mdf:12', 'oak:18', 'oak:25', 'walnut:20']);
});

test('a board group defaults to the smallest preset every piece fits on; a sheet group to 2440 × 1220', () => {
  const size = (stock) => [stock.length, stock.width];
  const pieces = (...list) => list.map(([length, width, grain = true]) => ({ length, width, grain }));
  assert.deepEqual(size(defaultStock('board', pieces([100, 80]))), [2400, 94]);
  assert.deepEqual(size(defaultStock('board', pieces([764, 244], [1000, 244]))), [2400, 244]);
  assert.deepEqual(size(defaultStock('board', pieces([2600, 150]))), [3000, 194]);
  assert.deepEqual(size(defaultStock('board', pieces([1500, 300]))), [2000, 400]);
  assert.deepEqual(size(defaultStock('board', pieces([300, 1500]))), [2400, 244], 'nothing fits with the grain kept');
  assert.deepEqual(size(defaultStock('board', pieces([300, 1500, false]))), [2000, 400]);
  assert.deepEqual(size(defaultStock('board', pieces([5000, 100]))), [2400, 244]);
  assert.deepEqual(size(defaultStock('sheet', pieces([2600, 1500]))), [2440, 1220]);
});

test('presetsOf lists every preset of a kind in menu order, the group thickness system first', () => {
  const size = (stock) => [stock.length, stock.width];
  const metricBoards = [[2400, 94], [2400, 144], [2400, 194], [2400, 244], [3000, 194], [3000, 244], [2000, 400], [2000, 600]];
  const inchBoards = [
    [2438.4, 38.1], [2438.4, 63.5], [2438.4, 88.9], [2438.4, 139.7], [2438.4, 184.15], [2438.4, 234.95], [2438.4, 285.75],
    [3048, 184.15], [3048, 234.95], [3048, 285.75], [1828.8, 387.35], [1828.8, 488.95], [1219.2, 590.55],
  ];
  const metricSheets = [[2440, 1220], [2500, 1250], [1525, 1525], [1220, 610], [2800, 2070]];
  const inchSheets = [[2438.4, 1219.2], [1212.85, 1212.85], [1212.85, 603.25], [1524, 1524], [2463.8, 1244.6]];
  assert.deepEqual(presetsOf('board').map(size), [...metricBoards, ...inchBoards]);
  assert.deepEqual(presetsOf('board', 18).map(size), [...metricBoards, ...inchBoards]);
  assert.deepEqual(presetsOf('board', 19.05).map(size), [...inchBoards, ...metricBoards]);
  assert.deepEqual(presetsOf('sheet').map(size), [...metricSheets, ...inchSheets]);
  assert.deepEqual(presetsOf('sheet', 6.35).map(size), [...inchSheets, ...metricSheets]);
});

test('a board group with a piece no preset fits takes the smallest preset that fits the most of the rest', () => {
  const door = board({ name: 'Door', length: 1000, width: 800 });
  const side = board({ name: 'Side', length: 900, width: 300 });
  const shelf = board({ name: 'Shelf', length: 600, width: 280 });
  const plan = planOf([door, side, shelf]);
  const [group] = plan.groups;
  assert.deepEqual([group.stocks[0].length, group.stocks[0].width], [2000, 400]);
  assert.deepEqual(group.misfits.map((piece) => piece.name), ['Door']);
  assert.equal(plan.boards, 1);
  assert.deepEqual([...misfitIds(piecesOf([door, side, shelf]), settings())], [door.id]);
  const pieces = (...list) => list.map(([length, width]) => ({ length, width, grain: true }));
  const size = (stock) => [stock.length, stock.width];
  assert.deepEqual(size(defaultStock('board', pieces([1000, 800], [900, 300], [600, 280]))), [2000, 400]);
  assert.deepEqual(size(defaultStock('board', pieces([2600, 150], [1500, 300]))), [3000, 194], 'a tie goes to the smaller preset');
  assert.deepEqual(size(defaultStock('board', pieces([2600, 150], [1500, 300], [1600, 350]))), [2000, 400]);
});

test('an inch-sized group defaults to inch presets and a millimetre group never does', () => {
  const size = (stock) => [stock.length, stock.width];
  const pieces = (...list) => list.map(([length, width, grain = true]) => ({ length, width, grain }));
  const inches = (...list) => pieces(...list.map(([length, width, grain]) => [length * 25.4, width * 25.4, grain]));
  assert.deepEqual(size(defaultStock('board', inches([96, 9.25], [30.5, 9.25]), 0, 19.05)), [2438.4, 234.95]);
  assert.deepEqual(size(defaultStock('board', inches([30.5, 3.5]), 0, 19.05)), [2438.4, 88.9]);
  assert.deepEqual(size(defaultStock('board', inches([110, 7]), 0, 19.05)), [3048, 184.15]);
  assert.deepEqual(size(defaultStock('board', inches([60, 18]), 0, 15.875)), [1828.8, 488.95]);
  assert.deepEqual(size(defaultStock('board', pieces([2000, 590]), 0, 19.05)), [2438.4, 234.95], 'a metric preset is never the default of an inch-sized group');
  assert.deepEqual(size(defaultStock('board', inches([96, 9.25]), 0, 18)), [3000, 244], 'an inch preset is never the default of a millimetre group');
  assert.deepEqual(size(defaultStock('sheet', inches([40, 32]), 0, 6.35)), [2438.4, 1219.2]);
  assert.deepEqual(size(defaultStock('sheet', pieces([1000, 800]), 0, 18)), [2440, 1220]);
});

test('inch presets are kept in exact millimetres, boards carry their nominal width and every group names its system', () => {
  const labels = (kind) => STOCK_PRESETS[kind].map((group) => [group.label, group.system]);
  assert.deepEqual(labels('sheet'), [['Sheets', 'mm'], ['Sheets (inches)', 'in']]);
  assert.deepEqual(labels('board'), [['Boards', 'mm'], ['Glued panels', 'mm'], ['Boards (inches)', 'in'], ['Glued panels (inches)', 'in']]);
  const inchSheets = STOCK_PRESETS.sheet[1].sizes.map((each) => [each.length, each.width]);
  assert.deepEqual(inchSheets, [[2438.4, 1219.2], [1212.85, 1212.85], [1212.85, 603.25], [1524, 1524], [2463.8, 1244.6]]);
  const boards = STOCK_PRESETS.board[2].sizes;
  assert.deepEqual(boards.map((each) => each.nominal), [2, 3, 4, 6, 8, 10, 12, 8, 10, 12]);
  assert.deepEqual(boards.map((each) => each.width), [38.1, 63.5, 88.9, 139.7, 184.15, 234.95, 285.75, 184.15, 234.95, 285.75]);
  assert.equal(nominalName(boards[5], 19.05), '1×10');
  assert.equal(nominalName(boards[5], 38.1), '2×10');
  assert.equal(nominalName(boards[5], 25.4), null);
  assert.equal(nominalName(STOCK_PRESETS.board[0].sizes[0], 19.05), null);
});

test('a new project in inches has a 1/8 in kerf and one in millimetres 3 mm; a file with no cutting settings still opens at 3 mm', () => {
  assert.deepEqual(newCutting(true), { kerf: 3.175, trim: 0, stock: {} });
  assert.deepEqual(newCutting(false), { kerf: 3, trim: 0, stock: {} });
  assert.equal(cuttingFromFile(undefined).kerf, 3);
});

test('a tenoned rail is laid out, counted and checked at its cut-list length', () => {
  const { project, rail } = tenonedFrame();
  const plan = cuttingPlan(projectPieces(project), settings());
  const group = plan.groups.find((each) => each.key === 'pine:24');
  const [placed] = group.sheets.flatMap((sheet) => sheet.placements);
  assert.deepEqual([placed.name, placed.length, placed.width], ['Rail', 660, 80]);
  assert.equal(group.used, 660 * 80);
  assert.equal(plan.boards, 2);
  const short = settings({ stock: { 'pine:24': own(640, 100) } });
  assert.equal(cuttingPlan(planPieces(cutList(project.parts)), short).boards, 2, 'the bare rail would fit');
  const tight = cuttingPlan(projectPieces(project), short);
  assert.deepEqual([tight.boards, tight.misfits], [1, 1]);
  assert.deepEqual([...misfitIds(projectPieces(project), short)], [rail.id]);
});

test('a chosen stock size is used for its group only', () => {
  const parts = [board({ length: 764, width: 244 }), board({ species: 'oak', length: 764, width: 244 })];
  const plan = planOf(parts, { stock: { 'pine:18': own(3000, 244) } });
  const sizes = Object.fromEntries(plan.groups.map((group) => [group.key, [group.stocks[0].length, group.stocks[0].width, group.stocks[0].own]]));
  assert.deepEqual(sizes, { 'oak:18': [2400, 244, false], 'pine:18': [3000, 244, true] });
});

test('identical layouts are told apart from the rest so they can be drawn once', () => {
  const parts = [
    ...Array.from({ length: 6 }, () => board({ name: 'Slat', length: 1100, width: 244 })),
    board({ name: 'Cleat', length: 300, width: 244 }),
  ];
  const [group] = planOf(parts).groups;
  assert.equal(group.sheets.length, 4);
  assert.deepEqual(group.runs.map((run) => [run.first, run.last, run.sheet.placements.length]), [[1, 3, 2], [4, 4, 1]]);
});

test('placements are numbered from the top-left, row by row', () => {
  const parts = Array.from({ length: 4 }, (_, i) => makePart({ name: `P${i}`, species: 'mdf', length: 1000, width: 500 }));
  const [sheet] = planOf(parts).groups[0].sheets;
  const ordered = [...sheet.placements].sort((a, b) => a.y - b.y || a.x - b.x);
  assert.deepEqual(ordered.map((piece) => piece.number), [1, 2, 3, 4]);
});

test('the fit check for the parts list matches the plan without laying anything out', () => {
  const side = board({ name: 'Side', length: 3100, width: 244 });
  const top = board({ name: 'Top', length: 600, width: 1300 });
  const shelf = board({ name: 'Shelf', length: 764, width: 244 });
  const pieces = piecesOf([side, top, shelf]);
  assert.deepEqual([...misfitIds(pieces, settings())].sort(), [side.id, top.id].sort());
  assert.deepEqual([...misfitIds(pieces, settings({ stock: { 'pine:18': own(4000, 1400) } }))], []);
});

test('saw settings and stock choices load from a file, with defaults when missing', () => {
  assert.deepEqual(cuttingFromFile(undefined), DEFAULT_CUTTING);
  const raw = { kerf: 2.5, trim: 10, stock: { 'pine:18': [{ length: 3000, width: 244, own: false }], 'oak:20': [{ length: 1234, width: 321, own: true }] } };
  assert.deepEqual(cuttingFromFile(raw), raw);
  assert.throws(() => cuttingFromFile({ kerf: 11 }), /invalid saw kerf/);
  assert.throws(() => cuttingFromFile({ trim: -1 }), /invalid edge trim/);
  assert.throws(() => cuttingFromFile({ stock: { 'teak:18': { length: 2400, width: 244 } } }), /invalid stock size/);
  assert.throws(() => cuttingFromFile({ stock: { 'pine:18': { length: 99, width: 244 } } }), /invalid stock size/);
});

test('a file whose cutting settings are not an object is refused like any other broken file', () => {
  for (const cutting of [null, 3, 'plan', [], { stock: null }, { stock: [] }]) {
    assert.throws(() => cuttingFromFile(cutting), { name: 'Error', message: 'This project has invalid cutting settings.' });
  }
  const file = JSON.stringify({ format: 'woodworking-planner', version: 4, parts: [], joints: [], cutting: null });
  assert.throws(() => parseProject(file), { name: 'Error', message: 'This project has invalid cutting settings.' });
});

test('saving drops stock choices that no piece uses any more', () => {
  const dowel = { ...makeShape('dowel'), species: 'oak' };
  const [rod] = cutList([dowel]);
  const project = {
    ...starterProject(),
    cutting: { kerf: 3, trim: 0, stock: { 'pine:18': own(3000, 244), 'oak:20': own(1234, 321), [`oak:${rod.thickness}`]: own(2000, 400) } },
  };
  project.parts = [...project.parts, dowel];
  const saved = JSON.parse(serialize(project));
  assert.deepEqual(Object.keys(saved.cutting.stock), ['pine:18']);
  assert.deepEqual(project.cutting.stock['oak:20'], own(1234, 321));
});

test('a project saves its cutting settings and grain ticks, which files carry from format version 6 on, and older files still open', () => {
  const project = { ...starterProject(), cutting: { kerf: 4, trim: 5, stock: { 'pine:18': own(3000, 244) } } };
  project.parts[1] = { ...project.parts[1], grain: false };
  const text = serialize(project);
  assert.match(text, /"version": 12/);
  const loaded = parseProject(text);
  assert.deepEqual(loaded.cutting, project.cutting);
  assert.equal(loaded.parts[1].grain, false);
  assert.equal(loaded.parts[2].grain, true);
  const old = parseProject('{"format":"woodworking-planner","version":3,"parts":[{"species":"mdf"}],"joints":[]}');
  assert.deepEqual(old.cutting, DEFAULT_CUTTING);
  assert.equal(old.parts[0].grain, false);
});

test('a version 4 file, saved before cutting settings, opens with the cutting defaults and each wood grain', () => {
  const outline = [point(0, 0), point(400, 0), point(400, 300)];
  const file = JSON.stringify({
    format: 'woodworking-planner',
    version: 4,
    parts: [{ species: 'oak', shape: 'free', points: outline }, { species: 'mdf' }],
    joints: [],
  });
  const loaded = parseProject(file);
  assert.deepEqual(loaded.cutting, DEFAULT_CUTTING);
  assert.deepEqual(loaded.parts.map((part) => part.grain), [true, false]);
  assert.match(serialize(loaded), /"version": 12/);
});

test('a version 5 file with cut joints and no cutting settings opens with the cutting defaults and saves as the current version', () => {
  const { project } = tenonedFrame();
  const data = JSON.parse(serialize(project));
  data.version = 5;
  delete data.cutting;
  for (const part of data.parts) delete part.grain;
  const loaded = parseProject(JSON.stringify(data));
  assert.deepEqual(loaded.cutting, DEFAULT_CUTTING);
  assert.deepEqual(loaded.joints.map((joint) => joint.kind), ['tenon', 'tenon']);
  assert.ok(loaded.parts.every((part) => part.grain === true));
  assert.ok(projectPieces(loaded).some((piece) => piece.name === 'Rail' && piece.length === 660));
  const saved = JSON.parse(serialize(loaded));
  assert.equal(saved.version, 12);
  assert.deepEqual(saved.cutting, DEFAULT_CUTTING);
});

const sheetsOf = (group) => group.sheets.map((sheet) => [sheet.stock.length, sheet.stock.width, sheet.placements.map((piece) => piece.name).sort().join(',')]);
const pineStock = (...list) => ({ stock: { 'pine:18': listed(...list) } });
const percentOf = (share) => Math.round(share * 100);

test('one listed stock size lays pieces out exactly as a single stock size always has', () => {
  const plan = planOf(starterProject().parts, pineStock([2400, 244]));
  const shown = plan.groups.map((group) => [
    group.key,
    group.sheets.map((sheet) => [
      sheet.waste.toFixed(6),
      sheet.placements.map((p) => [p.name, p.x, p.y, p.length, p.width, p.turned, p.number].join(':')).join(' '),
      sheet.offcuts.map((o) => [o.x, o.y, o.length, o.width].join(':')).join(' '),
    ]),
  ]);
  assert.deepEqual(shown, [
    ['birchPlywood:6', [['0.731255', 'Back panel:0:0:1000:800:false:1', '1003:0:1437:1220 0:803:1000:417']]],
    ['pine:18', [
      ['0.045000', 'Bottom:0:0:764:244:false:1 Shelf:767:0:764:244:false:2 Shelf:1534:0:764:244:false:3', ''],
      ['0.166667', 'Side:0:0:1000:244:false:1 Side:1003:0:1000:244:false:2', '2006:0:394:244'],
      ['0.681667', 'Top:0:0:764:244:false:1', '767:0:1633:244'],
    ]],
  ]);
  assert.deepEqual(plan.groups[1].stocks.map((stock) => [stock.length, stock.width, stock.chosen]), [[2400, 244, true]]);
});

test('a long piece and a wide piece of one wood both fit once a second stock size is listed', () => {
  const long = board({ name: 'Long', length: 2600, width: 90 });
  const wide = board({ name: 'Wide', length: 500, width: 300 });
  const alone = planOf([long, wide], pineStock([3000, 194])).groups[0];
  assert.deepEqual(alone.misfits.map((misfit) => [misfit.name, misfit.reason]), [['Wide', 'big']]);
  const both = planOf([long, wide], pineStock([3000, 194], [2000, 400]));
  assert.deepEqual(both.groups[0].misfits, []);
  assert.deepEqual(sheetsOf(both.groups[0]), [[3000, 194, 'Long'], [2000, 400, 'Wide']]);
  assertSound(both, { kerf: 3, trim: 0 });
  const reversed = planOf([long, wide], pineStock([2000, 400], [3000, 194]));
  assert.deepEqual(sheetsOf(reversed.groups[0]), [[2000, 400, 'Wide'], [3000, 194, 'Long']]);
  assert.equal(both.groups[0].stockArea, 3000 * 194 + 2000 * 400);
});

test('narrow rails go on narrow boards when that buys less wood', () => {
  const parts = [
    ...Array.from({ length: 2 }, () => board({ name: 'Side', length: 1000, width: 244 })),
    ...Array.from({ length: 4 }, () => board({ name: 'Rail', length: 700, width: 70 })),
  ];
  const one = planOf(parts, pineStock([2400, 244]));
  assert.deepEqual([one.boards, percentOf(one.waste)], [2, 42]);
  const two = planOf(parts, pineStock([2400, 244], [2400, 94]));
  assert.deepEqual([two.boards, percentOf(two.waste)], [3, 34]);
  assert.deepEqual(sheetsOf(two.groups[0]), [[2400, 244, 'Side,Side'], [2400, 94, 'Rail,Rail,Rail'], [2400, 94, 'Rail']]);
  assertSound(two, { kerf: 3, trim: 0 });
});

test('small panels go on quarter sheets, and a size no sheet needs is left unused', () => {
  const panels = Array.from({ length: 9 }, (_, i) => makePart({ name: `Panel ${i + 1}`, species: 'birchPlywood', thickness: 18, length: 400, width: 300 }));
  const sheetStock = (...list) => ({ stock: { 'birchPlywood:18': listed(...list) } });
  const full = planOf(panels, sheetStock([2440, 1220]));
  assert.deepEqual([full.sheets, percentOf(full.waste)], [1, 64]);
  const quarters = planOf(panels, sheetStock([2440, 1220], [1220, 610]));
  assert.deepEqual([quarters.sheets, percentOf(quarters.waste)], [2, 27]);
  assert.deepEqual(quarters.groups[0].sheets.map((sheet) => [sheet.stock.length, sheet.stock.width, sheet.placements.length]), [[1220, 610, 6], [1220, 610, 3]]);
  assertSound(quarters, { kerf: 3, trim: 0 });
  const big = planOf([makePart({ species: 'birchPlywood', thickness: 18, length: 2000, width: 1000 })], sheetStock([2440, 1220], [1220, 610]));
  assert.deepEqual(big.groups[0].sheets.map((sheet) => [sheet.stock.length, sheet.stock.width]), [[2440, 1220]]);
  assert.ok(!big.groups[0].sheets.some((sheet) => sheet.stock.length === 1220));
});

test('many pieces on two sheet sizes buy few sheets rather than the very least wood', () => {
  const parts = Array.from({ length: 100 }, (_, i) =>
    makePart({ name: `P${i}`, species: 'birchPlywood', thickness: 18, length: 150 + ((i * 37) % 900), width: 100 + ((i * 53) % 500) }),
  );
  const plan = planOf(parts, { stock: { 'birchPlywood:18': listed([2440, 1220], [1220, 610]) } });
  assert.equal(plan.misfits, 0);
  assert.ok(plan.sheets <= 8, `${plan.sheets} sheets`);
  assertSound(plan, { kerf: 3, trim: 0 });
});

test('with several sizes a piece too big for all of them is big, and one that fits only turned is grain', () => {
  const huge = board({ name: 'Huge', length: 3500, width: 100 });
  const across = board({ name: 'Across', length: 300, width: 2000 });
  const plan = planOf([huge, across], pineStock([3000, 194], [2000, 400]));
  assert.deepEqual(plan.groups[0].misfits.map((misfit) => [misfit.name, misfit.reason]), [['Huge', 'big'], ['Across', 'grain']]);
  const pieces = piecesOf([huge, across, board({ length: 500, width: 300 })]);
  const fields = settings(pineStock([3000, 194], [2000, 400]));
  const planned = cuttingPlan(pieces, fields).groups[0].misfits.map((misfit) => misfit.id).sort();
  assert.deepEqual([...misfitIds(pieces, fields)].sort(), planned);
});

test('every size keeps its pieces inside its trim and a kerf apart, the same way every time, quickly', () => {
  let seed = 3;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const parts = Array.from({ length: 300 }, (_, i) =>
    board({ name: `P${i}`, length: Math.round(150 + random() * 2200), width: Math.round(40 + random() * 330), grain: i % 4 !== 0 }),
  );
  const fields = { kerf: 4, trim: 5, ...pineStock([2400, 94], [2400, 194], [3000, 244], [2000, 400]) };
  const started = performance.now();
  const plan = planOf(parts, fields);
  const took = performance.now() - started;
  assert.ok(took < 1000, `took ${took.toFixed(0)} ms`);
  assertSound(plan, { kerf: 4, trim: 5 });
  const placed = plan.groups[0].sheets.flatMap((sheet) => sheet.placements).length;
  assert.equal(placed + plan.misfits, 300);
  assert.deepEqual(planOf(parts, fields), plan);
  assert.ok(new Set(plan.groups[0].sheets.map((sheet) => sheet.stock.width)).size > 1, 'only one size was used');
});

test('one listed size still gives the single-size layouts for random sets', async () => {
  const { createHash } = await import('node:crypto');
  let seed = 11;
  const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sets = Array.from({ length: 10 }, (_, k) =>
    Array.from({ length: 5 + k * 6 }, (_, i) =>
      makePart({ name: `P${i}`, species: k % 2 ? 'pine' : 'birchPlywood', thickness: 18, length: Math.round(100 + random() * 1500), width: Math.round(50 + random() * 400), grain: i % 3 !== 0 }),
    ),
  );
  const fields = { kerf: 3, trim: 2, stock: { 'pine:18': listed([3000, 244]), 'birchPlywood:18': listed([2500, 1250]) } };
  const shown = sets.map((parts) =>
    planOf(parts, fields).groups.map((group) => [
      group.key,
      group.sheets.map((sheet) => [
        sheet.waste.toFixed(6),
        sheet.placements.map((p) => [p.name, p.x, p.y, p.length, p.width, p.turned, p.number].join(':')).join(' '),
        sheet.offcuts.map((o) => [o.x, o.y, o.length, o.width].join(':')).join(' '),
      ]),
    ]),
  );
  assert.equal(createHash('sha256').update(JSON.stringify(shown)).digest('hex'), '3e698ca2743736da57e1175e90f60e8cd43ff4fd8451c9e7eba4582131ea23c3');
});

test('stock lists load from a file: an old single size, up to four sizes, no repeats', () => {
  const one = { length: 3000, width: 244, own: false };
  const two = { length: 2000, width: 150, own: true };
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:18': one } }).stock, { 'pine:18': [one] });
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:18': [one, two] } }).stock, { 'pine:18': [one, two] });
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:18': [one, two, { ...one, own: true }] } }).stock, { 'pine:18': [one, two] });
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:18': [] } }).stock, {});
  const narrow = { length: 2400, width: 94, own: false };
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:18': [narrow] } }).stock, { 'pine:18': [narrow] }, 'the narrowest board preset opens again');
  assert.throws(() => cuttingFromFile({ stock: { 'birchPlywood:18': [narrow] } }), /invalid stock size/);
  const inchNarrow = [{ length: 2438.4, width: 38.1, own: false }, { length: 2438.4, width: 63.5, own: false }];
  assert.deepEqual(cuttingFromFile({ stock: { 'pine:19.05': inchNarrow } }).stock, { 'pine:19.05': inchNarrow }, 'the narrow inch board presets open again');
  const five = [[2400, 94], [2400, 144], [2400, 194], [2400, 244], [3000, 194]].map(([length, width]) => ({ length, width }));
  for (const bad of [five, [one, { length: 99, width: 244 }], 'big', 7, null, true]) {
    assert.throws(() => cuttingFromFile({ stock: { 'pine:18': bad } }), { message: 'This project has an invalid stock size for pine:18.' }, JSON.stringify(bad));
  }
  const project = { ...starterProject(), cutting: { kerf: 3, trim: 0, stock: { 'pine:18': [one, two] } } };
  const text = serialize(project);
  assert.match(text, /"version": 12/);
  assert.deepEqual(parseProject(text).cutting.stock, { 'pine:18': [one, two] });
  const newer = JSON.stringify({ ...JSON.parse(text), version: 13 });
  assert.throws(() => parseProject(newer), /saved by a newer version/);
});

test('inch glued panels are a default only for wood 5/8 to 11/16 in thick, as they are sold', () => {
  const size = (stock) => [stock.length, stock.width];
  const wide = (thickness) => board({ name: 'Top', length: 60 * 25.4, width: 14 * 25.4, thickness });
  const threeQuarter = planOf([wide(19.05)]).groups[0];
  assert.deepEqual(size(threeQuarter.stocks[0]), [2438.4, 234.95]);
  assert.deepEqual(threeQuarter.misfits.map((piece) => [piece.name, piece.reason]), [['Top', 'big']]);
  assert.deepEqual(size(planOf([wide(15.875)]).groups[0].stocks[0]), [1828.8, 387.35]);
  assert.deepEqual(size(planOf([wide(17.4625)]).groups[0].stocks[0]), [1828.8, 387.35]);
  assert.deepEqual(size(planOf([wide(12.7)]).groups[0].stocks[0]), [2438.4, 234.95]);
  assert.deepEqual(
    presetsOf('board', 19.05).map(size).slice(10, 13),
    [[1828.8, 387.35], [1828.8, 488.95], [1219.2, 590.55]],
    'the panels are still listed for every thickness',
  );
  assert.deepEqual(size(planOf([board({ length: 1500, width: 500, thickness: 18 })]).groups[0].stocks[0]), [2000, 600]);
});

import { SPECIES, cutList } from './model.js';
import { exactMm, inchSize } from './format.js';
import { cutAllowances } from './joints.js';

export const KERF_LIMITS = { min: 0, max: 10 };
export const TRIM_LIMITS = { min: 0, max: 100 };
export const STOCK_LIMITS = { min: 100, max: 10000 };
export const KEEP_OFFCUT_MM = 100;
export const DEFAULT_CUTTING = { kerf: 3, trim: 0, stock: {} };
export const newCutting = (inches) => ({ kerf: inches ? 3.175 : 3, trim: 0, stock: {} });

const INCH = 25.4;
const sizes = (list) => list.map(([length, width]) => ({ length, width }));
const inches = (list) =>
  list.map(([length, width, nominal]) => ({ length: exactMm(length * INCH), width: exactMm(width * INCH), ...(nominal && { nominal }) }));

export const STOCK_PRESETS = {
  sheet: [
    { label: 'Sheets', system: 'mm', sizes: sizes([[2440, 1220], [2500, 1250], [1525, 1525], [1220, 610], [2800, 2070]]) },
    { label: 'Sheets (inches)', system: 'in', sizes: inches([[96, 48], [47.75, 47.75], [47.75, 23.75], [60, 60], [97, 49]]) },
  ],
  board: [
    { label: 'Boards', system: 'mm', sizes: sizes([[2400, 94], [2400, 144], [2400, 194], [2400, 244], [3000, 194], [3000, 244]]) },
    { label: 'Glued panels', system: 'mm', sizes: sizes([[2000, 400], [2000, 600]]) },
    {
      label: 'Boards (inches)',
      system: 'in',
      sizes: inches([
        [96, 1.5, 2], [96, 2.5, 3], [96, 3.5, 4], [96, 5.5, 6], [96, 7.25, 8], [96, 9.25, 10], [96, 11.25, 12],
        [120, 7.25, 8], [120, 9.25, 10], [120, 11.25, 12],
      ]),
    },
    { label: 'Glued panels (inches)', system: 'in', sizes: inches([[72, 15.25], [72, 19.25], [48, 23.25]]), soldThick: { min: 15.875, max: 17.4625 } },
  ],
};

const FALLBACK_STOCK = {
  mm: { sheet: { length: 2440, width: 1220 }, board: { length: 2400, width: 244 } },
  in: { sheet: { length: 2438.4, width: 1219.2 }, board: { length: 2438.4, width: 234.95 } },
};
const NOMINAL_THICKNESS = [[19.05, 1], [38.1, 2]];

export const stockSystem = (thickness) => (inchSize(thickness) ? 'in' : 'mm');

export function nominalName(size, thickness) {
  const named = NOMINAL_THICKNESS.find(([mm]) => Math.abs(mm - thickness) < 1e-4);
  return named && size.nominal ? `${named[1]}×${size.nominal}` : null;
}

const EPSILON = 1e-6;

export const stockKind = (species) => SPECIES[species].stock;
export const groupKey = (piece) => `${piece.species}:${piece.thickness}`;

export function planPieces(rows) {
  return rows
    .filter((row) => row.shape !== 'dowel')
    .flatMap((row) =>
      row.parts.map((part) => ({
        id: part.id,
        name: part.name || 'Unnamed',
        species: row.species,
        length: row.length,
        width: row.width,
        thickness: row.thickness,
        grain: part.grain ?? SPECIES[row.species].grain,
      })),
    );
}

const usable = (stock, trim) => ({ length: stock.length - 2 * trim, width: stock.width - 2 * trim });
const fitsAs = (length, width, room) => length <= room.length + EPSILON && width <= room.width + EPSILON;

function fit(piece, stock, trim) {
  const room = usable(stock, trim);
  if (fitsAs(piece.length, piece.width, room)) return null;
  const turnedFits = fitsAs(piece.width, piece.length, room);
  if (turnedFits && !piece.grain) return null;
  return turnedFits ? 'grain' : 'big';
}

const systemFirst = (groups, system) => [...groups.filter((group) => group.system === system), ...groups.filter((group) => group.system !== system)];

export const presetGroups = (kind, thickness = 0) => systemFirst(STOCK_PRESETS[kind], stockSystem(thickness));

export const presetsOf = (kind, thickness = 0) => presetGroups(kind, thickness).flatMap((group) => group.sizes);

const soldIn = (group, thickness) => !group.soldThick || (thickness >= group.soldThick.min - EPSILON && thickness <= group.soldThick.max + EPSILON);
const defaultPresets = (kind, thickness) =>
  STOCK_PRESETS[kind].filter((group) => group.system === stockSystem(thickness) && soldIn(group, thickness)).flatMap((group) => group.sizes);

export function defaultStock(kind, pieces, trim = 0, thickness = 0) {
  const system = stockSystem(thickness);
  const fallback = FALLBACK_STOCK[system][kind];
  if (kind === 'sheet') return fallback;
  let best = null;
  for (const stock of defaultPresets(kind, thickness)) {
    const fitting = pieces.filter((piece) => !fit(piece, stock, trim)).length;
    const smaller = best && fitting === best.fitting && stock.length * stock.width < best.stock.length * best.stock.width;
    if (!best || fitting > best.fitting || smaller) best = { stock, fitting };
  }
  return best?.fitting ? best.stock : fallback;
}

function stocksFor(group, settings) {
  const chosen = settings.stock?.[group.key];
  if (chosen?.length) return chosen.map((each) => ({ length: each.length, width: each.width, own: Boolean(each.own), chosen: true }));
  return [{ ...defaultStock(group.kind, group.pieces, settings.trim, group.thickness), own: false, chosen: false }];
}

export const MAX_STOCK_SIZES = 4;
export const sameSize = (a, b) => a.length === b.length && a.width === b.width;

function fitAny(piece, stocks, trim) {
  const reasons = stocks.map((stock) => fit(piece, stock, trim));
  if (reasons.includes(null)) return null;
  return reasons.includes('grain') ? 'grain' : 'big';
}

export function stockGroups(pieces, settings = DEFAULT_CUTTING) {
  const byKey = new Map();
  for (const piece of pieces) {
    const key = groupKey(piece);
    if (!byKey.has(key)) byKey.set(key, { key, species: piece.species, kind: stockKind(piece.species), thickness: piece.thickness, pieces: [] });
    byKey.get(key).pieces.push(piece);
  }
  const kindOrder = { sheet: 0, board: 1 };
  return [...byKey.values()]
    .map((group) => ({ ...group, stocks: stocksFor(group, settings) }))
    .sort(
      (a, b) =>
        kindOrder[a.kind] - kindOrder[b.kind] ||
        SPECIES[a.species].label.localeCompare(SPECIES[b.species].label) ||
        a.thickness - b.thickness,
    );
}

export function misfitIds(pieces, settings = DEFAULT_CUTTING) {
  return new Set(
    stockGroups(pieces, settings).flatMap((group) => group.pieces.filter((piece) => fitAny(piece, group.stocks, settings.trim)).map((piece) => piece.id)),
  );
}

const ORDERS = [
  (a, b) => b.length * b.width - a.length * a.width,
  (a, b) => Math.max(b.length, b.width) - Math.max(a.length, a.width) || b.length * b.width - a.length * a.width,
  (a, b) => b.width - a.width || b.length - a.length,
];

const SPLITS = [
  (rect, w, h) => rect.w - w < rect.h - h,
  (rect, w, h) => rect.w - w >= rect.h - h,
  (rect, w, h) => (rect.w - w) * rect.h < rect.w * (rect.h - h),
];

const NEAR_LEAST_AREA = 1.05;

function splitRect(rect, w, h, kerf, alongLength) {
  const right = { x: exactMm(rect.x + w + kerf), y: rect.y, w: exactMm(rect.w - w - kerf), h: alongLength ? h : rect.h };
  const below = { x: rect.x, y: exactMm(rect.y + h + kerf), w: alongLength ? rect.w : w, h: exactMm(rect.h - h - kerf) };
  return [right, below].filter((part) => part.w > EPSILON && part.h > EPSILON);
}

function bestSpot(sheets, piece) {
  let best = null;
  const turns = piece.grain || piece.length === piece.width ? [false] : [false, true];
  sheets.forEach((sheet, s) =>
    sheet.free.forEach((rect, r) => {
      for (const turned of turns) {
        const w = turned ? piece.width : piece.length;
        const h = turned ? piece.length : piece.width;
        if (w > rect.w + EPSILON || h > rect.h + EPSILON) continue;
        const spare = rect.w * rect.h - w * h;
        const side = Math.min(rect.w - w, rect.h - h);
        if (!best || spare < best.spare - EPSILON || (Math.abs(spare - best.spare) <= EPSILON && side < best.side - EPSILON)) {
          best = { s, r, w, h, turned, spare, side };
        }
      }
    }),
  );
  return best;
}

const areaOf = (stock) => stock.length * stock.width;
const leastArea = (stocks, start = null) => stocks.reduce((best, each) => (!best || areaOf(each) < areaOf(best) ? each : best), start);

function openingRules(stocks, trim) {
  const smallest = (piece) => leastArea(stocks.filter((stock) => !fit(piece, stock, trim)));
  if (stocks.length === 1) return [smallest];
  return [smallest, ...stocks.map((stock) => (piece) => (fit(piece, stock, trim) ? smallest(piece) : stock))];
}

function pack(pieces, opening, { kerf, trim }, order, split) {
  const fresh = (stock) => {
    const room = usable(stock, trim);
    return { stock, placements: [], free: [{ x: trim, y: trim, w: room.length, h: room.width }] };
  };
  const sheets = [];
  for (const piece of [...pieces].sort((a, b) => order(a, b) || a.index - b.index)) {
    let spot = bestSpot(sheets, piece);
    if (!spot) {
      sheets.push(fresh(opening(piece)));
      spot = bestSpot(sheets.slice(-1), piece);
      spot.s = sheets.length - 1;
    }
    const sheet = sheets[spot.s];
    const rect = sheet.free[spot.r];
    sheet.placements.push({ id: piece.id, name: piece.name, x: rect.x, y: rect.y, length: spot.w, width: spot.h, turned: spot.turned });
    sheet.free.splice(spot.r, 1, ...splitRect(rect, spot.w, spot.h, kerf, split(rect, spot.w, spot.h)));
  }
  return sheets;
}

function shrunk(sheet, stocks, trim) {
  const end = { length: Math.max(...sheet.placements.map((p) => p.x + p.length)), width: Math.max(...sheet.placements.map((p) => p.y + p.width)) };
  const holds = (stock) =>
    stock.length <= sheet.stock.length && stock.width <= sheet.stock.width && end.length <= stock.length - trim + EPSILON && end.width <= stock.width - trim + EPSILON;
  const stock = leastArea(stocks.filter(holds), sheet.stock);
  if (stock === sheet.stock) return sheet;
  const free = sheet.free
    .map((rect) => ({ ...rect, w: exactMm(Math.min(rect.x + rect.w, stock.length - trim) - rect.x), h: exactMm(Math.min(rect.y + rect.h, stock.width - trim) - rect.y) }))
    .filter((rect) => rect.w > EPSILON && rect.h > EPSILON);
  return { stock, placements: sheet.placements, free };
}

const spreadOut = (sheets) => sheets.reduce((sum, sheet) => sum + sheet.free.reduce((each, rect) => each + (rect.w * rect.h) ** 2, 0), 0);
const bought = (sheets) => sheets.reduce((sum, sheet) => sum + areaOf(sheet.stock), 0);

function better(sheets, best) {
  if (sheets.length !== best.length) return sheets.length < best.length;
  const [area, bestArea] = [bought(sheets), bought(best)];
  if (Math.abs(area - bestArea) > EPSILON) return area < bestArea;
  return spreadOut(sheets) > spreadOut(best);
}

function bestPacking(pieces, stocks, settings) {
  const tries = [];
  for (const opening of openingRules(stocks, settings.trim)) {
    for (const order of ORDERS) {
      for (const split of SPLITS) tries.push(pack(pieces, opening, settings, order, split).map((sheet) => shrunk(sheet, stocks, settings.trim)));
    }
  }
  const least = Math.min(...tries.map(bought));
  let best = null;
  for (const sheets of tries) {
    if (bought(sheets) > least * NEAR_LEAST_AREA + EPSILON) continue;
    if (!best || better(sheets, best)) best = sheets;
  }
  return best ?? [];
}

const area = (items) => items.reduce((sum, item) => sum + item.length * item.width, 0);
const wasteOf = (stockArea, used) => (stockArea > 0 ? (stockArea - used) / stockArea : 0);
const signature = (sheet) =>
  [`${sheet.stock.length}x${sheet.stock.width}`, ...sheet.placements.map((p) => [p.x, p.y, p.length, p.width, p.name].join(':'))].join('|');

function finish(sheet) {
  const placements = [...sheet.placements]
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((placement, i) => ({ ...placement, number: i + 1 }));
  const offcuts = sheet.free
    .filter((rect) => rect.w >= KEEP_OFFCUT_MM && rect.h >= KEEP_OFFCUT_MM)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map((rect) => ({ x: rect.x, y: rect.y, length: rect.w, width: rect.h }));
  return { stock: sheet.stock, placements, offcuts, waste: wasteOf(areaOf(sheet.stock), area(placements)) };
}

function runsOf(sheets) {
  const runs = [];
  sheets.forEach((sheet, i) => {
    const last = runs.at(-1);
    if (last && signature(last.sheet) === signature(sheet)) last.last = i + 1;
    else runs.push({ first: i + 1, last: i + 1, sheet });
  });
  return runs;
}

function planGroup(group, settings) {
  const misfits = [];
  const fitting = [];
  group.pieces.forEach((piece, index) => {
    const reason = fitAny(piece, group.stocks, settings.trim);
    if (reason) misfits.push({ id: piece.id, name: piece.name, length: piece.length, width: piece.width, reason });
    else fitting.push({ ...piece, index });
  });
  const place = (sheet) => group.stocks.indexOf(sheet.stock);
  const sheets = bestPacking(fitting, group.stocks, settings)
    .map(finish)
    .sort((a, b) => place(a) - place(b) || a.waste - b.waste || signature(a).localeCompare(signature(b)));
  const stockArea = bought(sheets);
  const used = area(sheets.flatMap((sheet) => sheet.placements));
  return {
    key: group.key,
    species: group.species,
    kind: group.kind,
    thickness: group.thickness,
    stocks: group.stocks,
    sheets,
    runs: runsOf(sheets),
    misfits,
    stockArea,
    used,
    waste: wasteOf(stockArea, used),
  };
}

export function cuttingPlan(pieces, settings = DEFAULT_CUTTING) {
  const groups = stockGroups(pieces, settings).map((group) => planGroup(group, settings));
  const count = (kind) => groups.filter((group) => group.kind === kind).reduce((sum, group) => sum + group.sheets.length, 0);
  const stockArea = groups.reduce((sum, group) => sum + group.stockArea, 0);
  const used = groups.reduce((sum, group) => sum + group.used, 0);
  return {
    groups,
    sheets: count('sheet'),
    boards: count('board'),
    misfits: groups.reduce((sum, group) => sum + group.misfits.length, 0),
    waste: wasteOf(stockArea, used),
  };
}

const within = (value, { min, max }) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function sizeFromFile(key, raw) {
  const [species, thickness] = key.split(':');
  const sound =
    Object.hasOwn(SPECIES, species) &&
    Number(thickness) > 0 &&
    ((within(raw?.length, STOCK_LIMITS) && within(raw?.width, STOCK_LIMITS)) || presetsOf(stockKind(species)).some((preset) => sameSize(preset, raw ?? {}))) &&
    (raw.own === undefined || typeof raw.own === 'boolean');
  if (!sound) throw new Error(`This project has an invalid stock size for ${key}.`);
  return { length: exactMm(raw.length), width: exactMm(raw.width), own: Boolean(raw.own) };
}

function stockFromFile(key, raw) {
  if (isRecord(raw)) return [sizeFromFile(key, raw)];
  if (!Array.isArray(raw) || raw.length > MAX_STOCK_SIZES) throw new Error(`This project has an invalid stock size for ${key}.`);
  const list = [];
  for (const size of raw.map((each) => sizeFromFile(key, each))) {
    if (!list.some((kept) => sameSize(kept, size))) list.push(size);
  }
  return list;
}

export function cuttingFromFile(raw) {
  if (raw === undefined) return { ...DEFAULT_CUTTING, stock: {} };
  if (!isRecord(raw) || (raw.stock !== undefined && !isRecord(raw.stock))) throw new Error('This project has invalid cutting settings.');
  const kerf = raw.kerf ?? DEFAULT_CUTTING.kerf;
  const trim = raw.trim ?? DEFAULT_CUTTING.trim;
  if (!within(kerf, KERF_LIMITS)) throw new Error('This project has an invalid saw kerf.');
  if (!within(trim, TRIM_LIMITS)) throw new Error('This project has an invalid edge trim.');
  const stock = Object.fromEntries(
    Object.entries(raw.stock ?? {})
      .map(([key, value]) => [key, stockFromFile(key, value)])
      .filter(([, list]) => list.length),
  );
  return { kerf: exactMm(kerf), trim: exactMm(trim), stock };
}

export const cuttingOf = (project) => project.cutting ?? DEFAULT_CUTTING;

export const projectPieces = (project) => planPieces(cutList(project.parts, cutAllowances(project)));

export function cuttingToFile(project) {
  const cutting = cuttingOf(project);
  const used = new Set(projectPieces(project).map(groupKey));
  return { ...cutting, stock: Object.fromEntries(Object.entries(cutting.stock).filter(([key]) => used.has(key))) };
}

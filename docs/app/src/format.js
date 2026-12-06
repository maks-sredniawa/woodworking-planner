const INCH = 25.4;

export const UNITS = {
  mm: { id: 'mm', label: 'mm', name: 'mm', fine: 0.1, snap: 10, nudge: 10, fineNudge: 1, outline: 100, floor: 100, block: 10, gap: 50 },
  in16: { id: 'in16', label: 'in · 1/16', name: 'in', fine: INCH / 16, snap: INCH / 2, nudge: INCH / 2, fineNudge: INCH / 16, outline: 6 * INCH, floor: 6 * INCH, block: 8, gap: 2 * INCH, den: 16 },
  in32: { id: 'in32', label: 'in · 1/32', name: 'in', fine: INCH / 32, snap: INCH / 2, nudge: INCH / 2, fineNudge: INCH / 32, outline: 6 * INCH, floor: 6 * INCH, block: 8, gap: 2 * INCH, den: 32 },
};

const EXACT_MM = { ...UNITS.mm, exact: true };

let current = UNITS.mm;

export function setUnits(id) {
  current = Object.hasOwn(UNITS, id) ? UNITS[id] : UNITS.mm;
}

export const units = () => current;
export const unitName = () => current.name;
export const inInches = () => Boolean(current.den);

export function inExactMm(work) {
  const kept = current;
  current = EXACT_MM;
  try {
    return work();
  } finally {
    current = kept;
  }
}

const STEPS_PER_MM = 1e5;
export const mmSteps = (value) => Math.round(value * STEPS_PER_MM);
export const exactMm = (value) => mmSteps(value) / STEPS_PER_MM + 0;

const wholeOf = (value, step, reach) => Math.abs(value / step - Math.round(value / step)) * step < reach;
export const inchSize = (mm) => wholeOf(mm, INCH / 32, 1e-4) && !wholeOf(mm, 1, 1e-4);
export const inchGridValue = (mm) => (wholeOf(mm, INCH / 32, 1e-5) ? exactMm(Math.round(mm / (INCH / 32)) * (INCH / 32)) : null);

const roundAway = (value) => Math.sign(value) * Math.floor(Math.abs(value) + 0.5 + 1e-9);
const tenths = (value) => roundAway(exactMm(value * 10)) / 10 + 0;
const sixteenths = (value, den) => roundAway(exactMm((value / INCH) * den));

export const num = (value) => String(tenths(Number(value)));

function gcd(a, b) {
  return b ? gcd(b, a % b) : a;
}

function fraction(value, den, gap) {
  const count = sixteenths(value, den);
  if (!count) return '0';
  const whole = Math.floor(Math.abs(count) / den);
  const rest = Math.abs(count) % den;
  const sign = count < 0 ? '-' : '';
  if (!rest) return `${sign}${whole}`;
  const common = gcd(rest, den);
  const part = `${rest / common}/${den / common}`;
  return whole ? `${sign}${whole}${gap}${part}` : `${sign}${part}`;
}

export function len(value) {
  if (current.exact) return String(exactMm(value));
  return current.den ? fraction(value, current.den, ' ') : num(value);
}
export const lenUnit = (value) => `${len(value)} ${current.name}`;

const shownMm = (value) => (current.den ? (sixteenths(value, current.den) / current.den) * INCH : tenths(value));
export const isRounded = (value) => !current.exact && Math.abs(shownMm(value) - value) > 0.005;
export const approx = (values) => (values.some(isRounded) ? '≈ ' : '');
export const dims = (values, lead = '') => `${approx(values)}${lead}${values.map(len).join(' × ')}`;

const steps = (value) => exactMm(value / current.fine);
export const floorLen = (value) => len(floorToGrid(value));
export const ceilLen = (value) => len(Math.ceil(steps(value) - 1e-6) * current.fine + 0);

export function fieldText(value, unit = current.id) {
  const den = UNITS[unit]?.den;
  return den ? fraction(value, den, ' ') : String(tenths(value));
}

export const floorToGrid = (value) => Math.floor(steps(value) + 1e-6) * current.fine + 0;

export function lengthField(input) {
  const inches = current.den && !('mmOnly' in input.dataset);
  Object.assign(input, { type: 'text', inputMode: inches ? 'text' : 'decimal', autocomplete: 'off', spellcheck: false });
  input.setAttribute('autocapitalize', 'off');
  input.dataset.length = '';
  return input;
}

const MESSAGES = {
  inches: 'Enter a length such as 3 1/2, 3.5, 6\' 3" or 89mm.',
  mm: 'Enter a length such as 89, 89.5 or 3 1/2".',
  fixed: 'Enter a diameter in millimetres, such as 2.',
  zero: 'That fraction divides by 0. Enter one such as 1/2.',
  penny: 'Enter a nail length such as 2 or 6d. Penny sizes run 2d to 10d, then 12d, 16d and 20d.',
};

const PENNY = { 2: 1, 3: 1.25, 4: 1.5, 5: 1.75, 6: 2, 7: 2.25, 8: 2.5, 9: 2.75, 10: 3, 12: 3.25, 16: 3.5, 20: 4 };

export function pennyOf(mm) {
  const found = Object.entries(PENNY).find(([, inches]) => Math.abs(inches * INCH - mm) < 1e-4);
  return found ? Number(found[0]) : null;
}

function pennyReading(text, { most, typing }) {
  const named = text.match(/^(\d+) ?d$/);
  if (named) return Object.hasOwn(PENNY, named[1]) ? { mm: exactMm(PENNY[named[1]] * INCH) } : { error: MESSAGES.penny };
  const bare = /^\d+$/.test(text) && Object.hasOwn(PENNY, text);
  return typing && bare && Number(text) * INCH > most ? { incomplete: true } : null;
}

const VULGAR = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
const DECIMAL = String.raw`(?:\d+(?:\.\d*)?|\.\d+)`;
const METRIC = { mm: 1, cm: 10, m: 1000 };
const ZERO = Symbol('zero');

function normalise(text) {
  return String(text)
    .toLowerCase()
    .replace(/[″”“]|''/g, '"')
    .replace(/[′’‘]/g, "'")
    .replace(/−/g, '-')
    .replace(/[½¼¾⅛⅜⅝⅞]/g, (glyph) => ` ${VULGAR[glyph]}`)
    .replace(/,(?=\d{3}(?!\d))/g, '')
    .replace(/,/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function plainNumber(text) {
  let match = text.match(/^(\d+)[ -](\d+)\/(\d+)$/);
  if (match) return Number(match[3]) ? Number(match[1]) + Number(match[2]) / Number(match[3]) : ZERO;
  match = text.match(/^(\d+)\/(\d+)$/);
  if (match) return Number(match[2]) ? Number(match[1]) / Number(match[2]) : ZERO;
  return new RegExp(`^${DECIMAL}$`).test(text) ? Number(text) : null;
}

const INCH_MARK = / ?(?:"|inches|inch|in)$/;

function reading(text) {
  let match = text.match(new RegExp(`^(${DECIMAL}) ?(mm|cm|m)$`));
  if (match) return { value: Number(match[1]) * METRIC[match[2]], system: 'mm' };
  match = text.match(new RegExp(`^(${DECIMAL}) ?(?:'|ft)(?: ?(?:- ?)?(.+))?$`));
  if (match) {
    const rest = (match[2] ?? '').replace(INCH_MARK, '');
    const inches = rest === '' ? 0 : plainNumber(rest);
    if (inches === ZERO) return ZERO;
    return inches === null ? null : { value: (Number(match[1]) * 12 + inches) * INCH, system: 'in' };
  }
  if (INCH_MARK.test(text)) {
    const inches = plainNumber(text.replace(INCH_MARK, ''));
    return inches === null || inches === ZERO ? inches : { value: inches * INCH, system: 'in' };
  }
  const bare = plainNumber(text);
  return bare === null || bare === ZERO ? bare : { value: bare, system: null };
}

const UNFINISHED = [/\/$/, /(?:^|[ '-])\d+[ -]\d*$/, /^[+-]$/, /(?:^|[^.])\.$/, /[\d.] ?(?:m|c|i|inc|inche|f)$/, /(?:'|ft) ?-$/];
const unfinished = (text) => UNFINISHED.some((pattern) => pattern.test(text));

function onGrid(value, unit) {
  if (!unit.den) return tenths(value);
  return exactMm((sixteenths(value, unit.den) / unit.den) * INCH);
}

export function parseLength(text, { unit = current.id, typing = false, fixed = false, penny = false, most = Infinity } = {}) {
  const field = UNITS[unit] ?? UNITS.mm;
  const refusal = fixed ? MESSAGES.fixed : field.den ? MESSAGES.inches : MESSAGES.mm;
  const clean = normalise(text);
  if (clean === '') return { empty: true };
  const named = penny && field.den && pennyReading(clean, { most, typing });
  if (named) return named;
  if (typing && unfinished(clean)) return { incomplete: true };
  const signed = clean.match(/^([+-]) ?(.*)$/);
  const body = signed ? signed[2] : clean;
  const read = body === '' || /^[+-]/.test(body) ? null : reading(body);
  if (read === ZERO) return { error: MESSAGES.zero };
  if (!read) return { error: refusal };
  const sign = signed?.[1] === '-' ? -1 : 1;
  const system = field.den ? 'in' : 'mm';
  const inField = read.system === null || read.system === system;
  const value = sign * (read.system === null && field.den ? read.value * INCH : read.value);
  return { mm: inField ? onGrid(value, field) : exactMm(value) };
}

const GAUGES = [[2.5, 3], [3, 4], [3.5, 6], [4, 8], [4.5, 9], [5, 10], [5.5, 12], [6.5, 14]];
const GAUGE_REACH_MM = 0.25;
const GAUGE_LIST = `${GAUGES.slice(0, -1).map(([, gauge]) => `#${gauge}`).join(', ')} or #${GAUGES.at(-1)[1]}`;
export const gaugeError = (most) => `Enter a gauge ${GAUGE_LIST}, or a diameter ${most === undefined ? 'such as 4mm' : `above 0, up to ${num(most)} mm`}.`;
const GAUGE_ERROR = gaugeError();

export function gaugeOf(diameter) {
  const nearest = GAUGES.reduce((best, each) => (Math.abs(each[0] - diameter) < Math.abs(best[0] - diameter) ? each : best));
  return Math.abs(nearest[0] - diameter) <= GAUGE_REACH_MM + 1e-9 ? nearest[1] : null;
}

export function gaugeText(diameter) {
  const gauge = gaugeOf(diameter);
  return gauge ? `#${gauge}` : `${fieldText(diameter)} ${current.name}`;
}

export function parseGauge(text, { typing = false } = {}) {
  const clean = normalise(text);
  if (clean === '') return { empty: true };
  if (typing && clean === '#') return { incomplete: true };
  const gauge = clean.match(/^(#)? ?(\d+)(\.)?$/);
  if (gauge) {
    const size = GAUGES.find(([, each]) => each === Number(gauge[2]));
    if (gauge[3] && typing) return size || !gauge[1] ? { incomplete: true } : { error: GAUGE_ERROR };
    if (size) return { mm: size[0] };
    if (gauge[3]) return { error: GAUGE_ERROR };
    const startsGauge = GAUGES.some(([, each]) => String(each).startsWith(gauge[2]));
    return typing && (!gauge[1] || startsGauge) ? { incomplete: true } : { error: GAUGE_ERROR };
  }
  const length = parseLength(clean, { unit: current.id, typing });
  if (length.incomplete) return length;
  const read = reading(clean);
  if (typing && read && read !== ZERO && read.system === null) return { incomplete: true };
  if (!read || read === ZERO || read.system === null || length.error) return { error: GAUGE_ERROR };
  return { mm: exactMm(read.value) };
}

export function screwSize(diameter, length) {
  if (!current.den) return `${len(diameter)} × ${len(length)}`;
  const gauge = gaugeOf(diameter);
  return `${gauge ? `#${gauge}` : `⌀${len(diameter)}`} × ${len(length)}`;
}

export function nailSize(diameter, length) {
  if (!current.den) return `${len(diameter)} × ${len(length)}`;
  const penny = pennyOf(length);
  return `${num(diameter)} mm × ${len(length)}${penny ? ` (${penny}d)` : ''}`;
}

const BOARD_FEET_PER_M3 = 423.776;
const SQUARE_FEET_PER_M2 = 10.7639;
export const KG_PER_LB = 0.45359237;
const POUNDS_PER_KG = 1 / KG_PER_LB;

const KG_STEPS = 1e8;
export const exactKg = (value) => Math.round(value * KG_STEPS) / KG_STEPS + 0;
export const lbToKg = (lb) => exactKg(lb * KG_PER_LB);
export const massUnit = () => (current.den ? 'lb' : 'kg');
export const massStep = () => (current.den ? KG_PER_LB : 1);
const inMassUnit = (kg) => (current.den ? kg * POUNDS_PER_KG : kg);
const tenthsUp = (value) => Math.ceil(exactMm(value * 10) - 1e-6) / 10 + 0;
const tenthsDown = (value) => Math.floor(exactMm(value * 10) + 1e-6) / 10 + 0;

export const massText = (kg, { up = false } = {}) => `${up ? tenthsUp(inMassUnit(kg)) : num(inMassUnit(kg))} ${massUnit()}`;
export const massLimitText = (kg) => `${tenthsDown(inMassUnit(kg))} ${massUnit()}`;
export const massField = (kg) => (kg === null || kg === undefined ? '' : num(inMassUnit(kg)));

const MASS_ERRORS = { kg: 'Enter a weight such as 30, 30.5 or 66lb.', lb: 'Enter a weight such as 66, 66.5 or 30kg.' };
const MASS_UNFINISHED = new RegExp(`^(?:\\.|${DECIMAL} ?(?:k|l))$`);

export function parseMass(text, { typing = false } = {}) {
  const clean = normalise(text);
  if (clean === '') return { empty: true };
  if (typing && MASS_UNFINISHED.test(clean)) return { incomplete: true };
  const match = clean.match(new RegExp(`^(${DECIMAL}) ?(kg|lbs?)?$`));
  if (!match) return { error: MASS_ERRORS[massUnit()] };
  const system = match[2] ? match[2].slice(0, 2) : massUnit();
  const value = system === massUnit() ? tenths(Number(match[1])) : Number(match[1]);
  return { kg: system === 'lb' ? lbToKg(value) : exactKg(value) };
}

export function volume(m3, total = false) {
  if (!current.den) return { value: m3.toFixed(4), unit: 'm³' };
  return { value: (m3 * BOARD_FEET_PER_M3).toFixed(total ? 1 : 2), unit: 'bd ft' };
}

export function area(m2, total = false) {
  if (!current.den) return { value: m2.toFixed(2), unit: 'm²' };
  return { value: (m2 * SQUARE_FEET_PER_M2).toFixed(total ? 1 : 2), unit: 'ft²' };
}

export function weight(kg) {
  return current.den ? { value: `≈ ${(kg * POUNDS_PER_KG).toFixed(1)}`, unit: 'lb' } : { value: `≈ ${kg.toFixed(1)}`, unit: 'kg' };
}

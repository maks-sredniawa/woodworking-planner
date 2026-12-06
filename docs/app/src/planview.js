import { SPECIES, cutList, darkWood } from './model.js';
import { ceilLen, dims, fieldText, floorLen, inExactMm, isRounded, len, lenUnit, lengthField, parseLength, unitName } from './format.js';
import { KERF_LIMITS, MAX_STOCK_SIZES, STOCK_LIMITS, TRIM_LIMITS, cuttingOf, cuttingPlan, nominalName, presetGroups, presetsOf, projectPieces, sameSize } from './cutplan.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const OWN = 'own';
const MARGIN_PX = 1;
const FULL_LABEL = { width: 96, height: 30 };
const NUMBER_LABEL = { width: 18, height: 16 };
const CHIP_PAD_PX = 4;
const LINE_PX = 13;

const WORDS = {
  sheet: { one: 'sheet', many: 'sheets' },
  board: { one: 'board', many: 'boards' },
};
const counted = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const stockWord = (kind, count) => (count === 1 ? WORDS[kind].one : WORDS[kind].many);
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const percent = (share) => `${Math.round(share * 100)}%`;
const presetValue = (size) => `${size.length}x${size.width}`;

function svgNode(tag, attributes = {}, className) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
  if (className) node.setAttribute('class', className);
  return node;
}

const ADD_LIMIT = `A wood can have ${MAX_STOCK_SIZES} stock sizes at most. Remove one first.`;
const DUPLICATE_SIZE = 'That size is already in the list.';
const NO_PIECES = 'No pieces yet. Add a piece and its cutting plan shows here.';
const ALL_REFERENCE = 'Every piece is a reference, so there is nothing to cut. Untick Reference only on a piece to lay it out here.';

export function createPlanView({ root, element, visible, getProject, onPick, onChange, announce, refuse, offWithReason, whyOff }) {
  const $ = (id) => root.querySelector(`#${id}`);
  const nodes = {
    empty: $('plan-empty'),
    totals: $('plan-totals'),
    groups: $('plan-groups'),
    rods: $('plan-rods'),
    kerf: $('kerf'),
    trim: $('trim'),
  };
  const sections = new Map();
  const drawings = new Map();
  let cached = { parts: null, joints: null, cutting: null, plan: null };
  let selected = null;
  let roundedSizes = false;
  const size = (length, width) => dims([length, width]);
  const stockSizes = (group) => group.stocks.flatMap((stock) => [stock.length, stock.width]);
  const sizeOf = (stock) => size(stock.length, stock.width);
  const usedStocks = (group) => group.stocks.filter((stock) => group.sheets.some((sheet) => sheet.stock === stock));
  const sizeCount = (count) => counted(count, 'stock size', 'stock sizes');

  const measure = (() => {
    const context = document.createElement('canvas').getContext('2d');
    const fonts = {};
    return (text, mono = false) => {
      const family = mono ? 'mono' : 'sans';
      fonts[family] ??= getComputedStyle(document.documentElement).getPropertyValue(`--${family}`).trim() || family;
      context.font = `11px ${fonts[family]}`;
      return context.measureText(text).width;
    };
  })();

  function planOf(project) {
    const cutting = cuttingOf(project);
    if (cached.parts !== project.parts || cached.joints !== project.joints || cached.cutting !== cutting) {
      cached = { parts: project.parts, joints: project.joints, cutting, plan: cuttingPlan(projectPieces(project), cutting) };
    }
    return cached.plan;
  }

  const held = new Map();

  const errorNote = (input) => input.closest('.field').querySelector(`[id="${input.id}-error"]`);

  function showError(input, message) {
    const note = errorNote(input);
    if (note.textContent !== (message ?? '')) note.textContent = message ?? '';
    if (message) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', note.id);
    } else {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  }

  const readLength = (input) => parseLength(input.value, { typing: !('final' in input.dataset) });

  const rangeError = (limits, word) => `Enter a ${word} from ${ceilLen(limits.min)} to ${floorLen(limits.max)}.`;

  function lengthWithin(input, limits, word) {
    const read = readLength(input);
    if (read.incomplete) return { mm: null, incomplete: true };
    const value = read.empty ? NaN : read.mm;
    if (read.error || !(value >= limits.min && value <= limits.max)) return { mm: null, error: read.error ?? rangeError(limits, word) };
    return { mm: value };
  }

  function readWithin(input, limits, word) {
    const off = whyOff();
    if (off) {
      showError(input, off);
      return null;
    }
    const { mm, incomplete, error } = lengthWithin(input, limits, word);
    if (!incomplete) showError(input, error ?? null);
    return mm;
  }

  function refusedWhileOff(note) {
    const off = whyOff();
    if (off) refuse(note, off);
    return Boolean(off);
  }

  function sawField(input, field, limits, word) {
    input.addEventListener('input', () => {
      const value = readWithin(input, limits, word);
      if (value === null) return;
      const cutting = cuttingOf(getProject());
      if (cutting[field] !== value) onChange({ ...cutting, [field]: value }, field);
    });
  }
  sawField(nodes.kerf, 'kerf', KERF_LIMITS, 'kerf');
  sawField(nodes.trim, 'trim', TRIM_LIMITS, 'trim');

  function setStock(key, list, mergeKey = null) {
    const cutting = cuttingOf(getProject());
    onChange({ ...cutting, stock: { ...cutting.stock, [key]: list } }, mergeKey);
  }

  const listOf = (key) => cachedGroup(key)?.stocks.map(({ length, width, own }) => ({ length, width, own }));

  const rereadable = (input) => input.getAttribute('aria-invalid') !== 'true' || errorNote(input).textContent === DUPLICATE_SIZE;

  function pairedValue(input, saved) {
    const typed = input.value !== fieldText(saved) && rereadable(input);
    if (typed) return readWithin(input, STOCK_LIMITS, input.dataset.side);
    if (saved >= STOCK_LIMITS.min && saved <= STOCK_LIMITS.max) return saved;
    showError(input, rangeError(STOCK_LIMITS, input.dataset.side));
    return null;
  }

  function ownField(key, row, side, label) {
    const wrap = element('div', 'field');
    const input = lengthField(element('input', 'num'));
    input.id = `own-${side}-${key}-${row}`;
    input.dataset.side = side;
    input.dataset.group = key;
    input.dataset.row = String(row);
    const text = element('label', '', `${label} `);
    text.append(input);
    const note = Object.assign(element('p', 'field-error'), { id: `${input.id}-error` });
    note.setAttribute('aria-live', 'polite');
    wrap.append(text, note);
    input.addEventListener('input', () => {
      const value = readWithin(input, STOCK_LIMITS, side);
      const list = listOf(key);
      if (value === null || !list?.[row]) return;
      const pair = input.closest('.own').querySelector(`input:not([data-side="${side}"])`);
      const paired = pairedValue(pair, list[row][pair.dataset.side]);
      if (paired === null) return;
      const sides = { [side]: value, [pair.dataset.side]: paired };
      const next = { length: sides.length, width: sides.width, own: true };
      if (list.some((other, i) => i !== row && sameSize(other, next))) {
        showError(input, DUPLICATE_SIZE);
        return;
      }
      list[row] = next;
      held.clear();
      for (const field of refusedFields(key, input)) {
        const freed = freedSize(list, field);
        if (freed) list[Number(field.dataset.row)] = freed;
        else held.set(field.id, { text: field.value, message: errorNote(field).textContent });
      }
      setStock(key, list, `own-${side}-${key}-${row}`);
      held.clear();
    });
    return wrap;
  }

  const refusedFields = (key, typed) =>
    [...document.querySelectorAll('.own input')].filter((field) => field !== typed && field.dataset.group === key && field.getAttribute('aria-invalid') === 'true');

  function freedSize(list, field) {
    const row = Number(field.dataset.row);
    if (errorNote(field).textContent !== DUPLICATE_SIZE || !list[row]) return null;
    const { mm } = lengthWithin(field, STOCK_LIMITS, field.dataset.side);
    if (mm === null) return null;
    const next = { length: list[row].length, width: list[row].width, [field.dataset.side]: mm, own: true };
    return list.some((other, i) => i !== row && sameSize(other, next)) ? null : next;
  }

  const cachedGroup = (key) => cached.plan?.groups.find((group) => group.key === key);

  function presetOptions(group) {
    const text = (each) => [size(each.length, each.width), nominalName(each, group.thickness)].filter(Boolean).join(' · ');
    return presetGroups(group.kind, group.thickness).map((preset) => {
      const node = Object.assign(document.createElement('optgroup'), { label: preset.label });
      node.append(...preset.sizes.map((each) => new Option(text(each), presetValue(each))));
      return node;
    });
  }

  function stockSelect(controls, group, row) {
    const { key } = group;
    const select = document.createElement('select');
    select.append(...presetOptions(group), new Option('Own size…', OWN));
    select.addEventListener('change', () => {
      const list = listOf(key);
      if (!list?.[row]) return;
      if (refusedWhileOff(controls.note)) {
        render(getProject(), selected);
        return;
      }
      if (select.value === OWN) {
        list[row] = { ...list[row], own: true };
      } else {
        const [length, width] = select.value.split('x').map(Number);
        list[row] = { length, width, own: false };
      }
      setStock(key, list);
    });
    return select;
  }

  function addStock(controls, key) {
    const group = cachedGroup(key);
    if (!group || refusedWhileOff(controls.note)) return;
    if (group.stocks.length >= MAX_STOCK_SIZES) {
      refuse(controls.note, ADD_LIMIT);
      return;
    }
    const list = listOf(key);
    const added = presetsOf(group.kind, group.thickness).find((preset) => !list.some((stock) => sameSize(stock, preset)));
    setStock(key, [...list, { length: added.length, width: added.width, own: false }]);
    controls.rows.at(-1)?.select.focus();
    announce(controls.note, `Added ${sizeOf(added)}. ${sizeCount(list.length + 1)}.`);
  }

  function removeStock(controls, key, row) {
    const list = listOf(key);
    if (!list?.[row] || list.length < 2 || refusedWhileOff(controls.note)) return;
    const [removed] = list.splice(row, 1);
    setStock(key, list);
    controls.rows[Math.max(0, row - 1)]?.select.focus();
    announce(controls.note, `Removed ${sizeOf(removed)}. ${sizeCount(list.length)} left.`);
  }

  function stockRow(controls, group, row, count) {
    const node = element('div', 'stock-row');
    const select = stockSelect(controls, group, row);
    node.append(select);
    let remove = null;
    if (count > 1) {
      remove = element('button', '', 'Remove');
      remove.type = 'button';
      remove.addEventListener('click', () => removeStock(controls, group.key, row));
      node.append(remove);
    }
    const own = element('div', 'duo own');
    own.append(ownField(group.key, row, 'length', `Length (${unitName()})`), ownField(group.key, row, 'width', `Width (${unitName()})`));
    const unused = element('p', 'help', 'Not needed for this plan.');
    node.append(own, unused);
    return { node, select, remove, own, unused };
  }

  function section(group) {
    if (sections.has(group.key)) return sections.get(group.key);
    const node = element('section', 'stock-group');
    node.dataset.group = group.key;
    const heading = element('h3', 'stock-h');
    heading.append(element('span', 'jn'), ' ', element('span', 'dim'));
    const list = element('fieldset', 'stock-list');
    const legend = element('legend');
    const add = element('button', 'stock-add', 'Add a stock size');
    add.type = 'button';
    const note = element('p', 'help stock-note');
    note.setAttribute('aria-live', 'polite');
    const warnings = element('div', 'stock-warnings');
    warnings.setAttribute('role', 'status');
    const diagrams = element('div', 'stock-diagrams');
    node.append(heading, list, warnings, diagrams);
    const controls = { node, heading, list, legend, rows: [], add, note, warnings, warned: null, diagrams };
    add.addEventListener('click', () => addStock(controls, group.key));
    sections.set(group.key, controls);
    return controls;
  }

  function misfitText(misfit, group) {
    const piece = `${misfit.name} (${size(misfit.length, misfit.width)})`;
    if (group.stocks.length > 1) {
      const bigger = group.stocks.length >= MAX_STOCK_SIZES ? 'replace one with a bigger stock size' : 'add a bigger stock size';
      if (misfit.reason === 'grain') {
        return `${piece} is too wide for every stock size listed with its grain along the length. Untick Keep the grain along the length for it, or ${bigger}.`;
      }
      return `${piece} is bigger than every stock size listed. ${capital(bigger)} or make the piece smaller.`;
    }
    const word = stockWord(group.kind, 1);
    const stock = sizeOf(group.stocks[0]);
    if (misfit.reason === 'grain') {
      return `${piece} is too wide for the ${stock} ${word} with its grain along the length. Untick Keep the grain along the length for it, or pick a bigger stock size.`;
    }
    return `${piece} is bigger than the ${stock} ${word}. Pick a bigger stock size or make the piece smaller.`;
  }

  function groupTitle(group) {
    const title = `${SPECIES[group.species].label} · ${dims([group.thickness])} ${unitName()}`;
    const twin = cached.plan?.groups.some((other) => other.key !== group.key && other.species === group.species && len(other.thickness) === len(group.thickness));
    return twin && isRounded(group.thickness) ? `${title} (${inExactMm(() => lenUnit(group.thickness))})` : title;
  }

  function buyLine(group) {
    const count = group.sheets.length;
    const waste = count ? ` · ${percent(group.waste)} waste` : '';
    const used = usedStocks(group);
    const sizes = used.length > 1
      ? used.map((stock) => `${group.sheets.filter((sheet) => sheet.stock === stock).length} of ${sizeOf(stock)}`).join(', ')
      : sizeOf(used[0] ?? group.stocks[0]);
    return `Buy ${count} ${stockWord(group.kind, count)} · ${sizes}${waste}`;
  }

  function fillStockList(controls, group) {
    const count = group.stocks.length;
    controls.legend.textContent = `${count > 1 ? 'Stock sizes' : 'Stock size'} (${unitName()})`;
    if (controls.rows.length !== count) {
      controls.rows = group.stocks.map((_, row) => stockRow(controls, group, row, count));
      controls.list.replaceChildren(controls.legend, ...controls.rows.map((row) => row.node), controls.add, controls.note);
    }
    const used = usedStocks(group);
    const presets = presetsOf(group.kind);
    const off = whyOff();
    group.stocks.forEach((stock, row) => {
      const each = controls.rows[row];
      for (const control of [each.select, each.remove, ...each.own.querySelectorAll('input')]) if (control) offWithReason(control, off);
      const preset = presets.some((one) => sameSize(one, stock));
      each.select.value = stock.own || !preset ? OWN : presetValue(stock);
      const name = count > 1 ? `Stock size ${row + 1} of ${count}` : 'Stock size';
      each.select.setAttribute('aria-label', name);
      if (count > 1) {
        each.node.setAttribute('role', 'group');
        each.node.setAttribute('aria-label', name);
      } else {
        each.node.removeAttribute('role');
        each.node.removeAttribute('aria-label');
      }
      for (const option of each.select.options) {
        option.disabled = option.value !== OWN && group.stocks.some((other, i) => i !== row && presetValue(other) === option.value);
      }
      each.own.hidden = each.select.value !== OWN;
      for (const input of each.own.querySelectorAll('input')) {
        if (input === document.activeElement) continue;
        const kept = held.get(input.id);
        input.value = kept ? kept.text : fieldText(stock[input.dataset.side]);
        showError(input, kept ? kept.message : null);
      }
      each.remove?.setAttribute('aria-label', `Remove stock size ${sizeOf(stock)}`);
      each.unused.hidden = count < 2 || used.includes(stock);
    });
    offWithReason(controls.add, off ?? (count >= MAX_STOCK_SIZES ? ADD_LIMIT : null));
  }

  function fillSection(controls, group) {
    const [name, summary] = controls.heading.querySelectorAll('span');
    name.textContent = groupTitle(group);
    summary.textContent = buyLine(group);
    fillStockList(controls, group);
    const warned = group.misfits.map((misfit) => misfitText(misfit, group));
    if (warned.join('\n') !== controls.warned) {
      controls.warned = warned.join('\n');
      controls.warnings.replaceChildren(...warned.map((text) => element('p', 'warn', text)));
    }
    const focused = controls.diagrams.contains(document.activeElement) ? document.activeElement.dataset.pick : null;
    controls.diagrams.replaceChildren(...group.runs.map((run) => figure(run, group)));
    if (focused) controls.diagrams.querySelector(`[data-pick="${focused}"]`)?.focus();
  }

  function caption(run, group) {
    const total = group.sheets.length;
    const where = sizeOf(run.sheet.stock);
    const pieces = run.sheet.placements.length;
    const waste = `${percent(run.sheet.waste)} waste`;
    if (run.first === run.last) {
      return `${capital(stockWord(group.kind, 1))} ${run.first} of ${total} · ${where} · ${counted(pieces, 'piece', 'pieces')} · ${waste}`;
    }
    const copies = run.last - run.first + 1;
    const sizes = usedStocks(group).length > 1 ? ` · ${where}` : '';
    return `${capital(stockWord(group.kind, 2))} ${run.first}–${run.last} of ${total}${sizes} · same layout, ${copies} × · ${counted(pieces, 'piece', 'pieces')} each · ${waste}`;
  }

  function figure(run, group) {
    const node = element('figure', 'stock-sheet');
    const svg = svgNode('svg', { 'aria-hidden': 'true', focusable: 'false' });
    svg.addEventListener('click', (event) => {
      const id = event.target.closest('[data-id]')?.dataset.id;
      if (id) onPick(id);
    });
    const copies = group.sheets.slice(run.first - 1, run.last);
    const key = element('ol', 'stock-key');
    for (const [copy, sheet] of copies.entries()) {
      for (const placement of sheet.placements) {
        const item = element('li');
        const button = element('button', '', `${placement.number} ${placement.name} ${size(placement.length, placement.width)}`);
        button.type = 'button';
        button.dataset.pick = placement.id;
        button.setAttribute('aria-pressed', String(placement.id === selected));
        if (copies.length > 1) button.setAttribute('aria-label', `${button.textContent}, ${stockWord(group.kind, 1)} ${run.first + copy}`);
        button.addEventListener('click', () => onPick(placement.id));
        item.append(button);
        key.append(item);
      }
    }
    const picked = copies.flatMap((sheet) => sheet.placements).find((placement) => placement.id === selected)?.number ?? null;
    node.append(svg, element('figcaption', 'dim', caption(run, group)), key);
    drawings.set(svg, { sheet: run.sheet, group, picked });
    return node;
  }

  const overlapping = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  function chip(x, y, lines, box, keepClear) {
    const label = svgNode('g', {}, 'piece-label');
    const width = Math.max(...lines.map((line) => line.width)) + 2 * CHIP_PAD_PX;
    const height = lines.length * LINE_PX + 2;
    if (keepClear && overlapping({ x: x - width / 2, y: y - height / 2, width, height }, keepClear)) {
      x = keepClear.x + keepClear.width + 4 + width / 2;
      if (x + width / 2 > box.x + box.width - 2) return null;
    }
    label.append(svgNode('rect', { x: x - width / 2, y: y - height / 2, width, height, rx: 4 }, 'chip'));
    lines.forEach((line, i) => {
      const text = svgNode('text', { x: x - width / 2 + CHIP_PAD_PX, y: y - height / 2 + 1 + LINE_PX * (i + 1) - 3 }, line.mono ? 'mono' : '');
      text.textContent = line.text;
      label.append(text);
    });
    return label;
  }

  function clipped(text, room) {
    if (measure(text) <= room) return text;
    let kept = text;
    while (kept.length > 1 && measure(`${kept}…`) > room) kept = kept.slice(0, -1);
    return `${kept.trimEnd()}…`;
  }

  const drawnSizes = (sheet) => [...sheet.placements, ...sheet.offcuts].flatMap((each) => [each.length, each.width]);

  function offcutLabel(offcut, box) {
    const text = dims([offcut.length, offcut.width]);
    if (measure(text, true) + 2 * CHIP_PAD_PX > box.width || LINE_PX + 4 > box.height) return null;
    const label = svgNode('text', { x: box.x + box.width / 2, y: box.y + box.height / 2 + 4, 'text-anchor': 'middle' }, 'mono muted note');
    label.textContent = text;
    return label;
  }

  function pieceLabel(placement, box, keepClear) {
    const centre = [box.x + box.width / 2, box.y + box.height / 2];
    const room = box.width - 2 * CHIP_PAD_PX - 4;
    if (box.width >= FULL_LABEL.width && box.height >= FULL_LABEL.height) {
      const title = clipped(`${placement.number} ${placement.name}`, room);
      const sizes = dims([placement.length, placement.width]);
      const lines = [{ text: title, width: measure(title) }];
      if (measure(sizes, true) <= room) lines.push({ text: sizes, width: measure(sizes, true), mono: true });
      return chip(...centre, lines, box, keepClear);
    }
    if (box.width >= NUMBER_LABEL.width && box.height >= NUMBER_LABEL.height) {
      const number = String(placement.number);
      return chip(...centre, [{ text: number, width: measure(number) }], box, keepClear);
    }
    return null;
  }

  function pieceRect(placement, box, group, picked) {
    const className = ['piece', darkWood(group.species) && 'dark-wood', placement.number === picked && 'sel'].filter(Boolean).join(' ');
    return svgNode('rect', { ...box, fill: SPECIES[group.species].color, 'data-id': placement.id }, className);
  }

  function draw(svg, { sheet, group, picked }) {
    const available = Math.floor(svg.parentElement.clientWidth);
    if (!available) return;
    const { kerf, trim } = cuttingOf(getProject());
    const { stock } = sheet;
    const longest = Math.max(...group.sheets.map((each) => each.stock.length));
    const scale = (available - 2 * MARGIN_PX) / longest;
    const height = stock.width * scale + 2 * MARGIN_PX;
    const at = (mmValue) => MARGIN_PX + mmValue * scale;
    Object.entries({ width: available, height: height.toFixed(1), viewBox: `0 0 ${available} ${height.toFixed(1)}` }).forEach(([name, value]) =>
      svg.setAttribute(name, value),
    );
    const outline = { x: MARGIN_PX, y: MARGIN_PX, width: stock.length * scale, height: stock.width * scale };
    const layers = [svgNode('rect', outline, trim > 0 ? 'trim' : 'stock')];
    if (trim > 0) {
      layers.push(svgNode('rect', { x: at(trim), y: at(trim), width: (stock.length - 2 * trim) * scale, height: (stock.width - 2 * trim) * scale }, 'usable'));
    }
    const inset = kerf > 0 ? Math.max(0, (2 - kerf * scale) / 2) : 0;
    const boxes = sheet.placements.map((placement) => ({
      placement,
      box: {
        x: at(placement.x) + inset,
        y: at(placement.y) + inset,
        width: Math.max(0.5, placement.length * scale - 2 * inset),
        height: Math.max(0.5, placement.width * scale - 2 * inset),
      },
    }));
    const ordered = [...boxes].sort((a, b) => (a.placement.number === picked) - (b.placement.number === picked));
    for (const { placement, box } of ordered) layers.push(pieceRect(placement, box, group, picked));
    for (const offcut of sheet.offcuts) {
      const box = { x: at(offcut.x), y: at(offcut.y), width: offcut.length * scale, height: offcut.width * scale };
      layers.push(svgNode('rect', box, 'offcut'));
      const label = offcutLabel(offcut, box);
      if (label) layers.push(label);
    }
    let grainBox = null;
    if (SPECIES[group.species].grain && outline.height >= LINE_PX + 6) {
      const text = '→ grain';
      grainBox = { x: outline.x + 3, y: outline.y + outline.height - LINE_PX - 4, width: measure(text) + 2 * CHIP_PAD_PX, height: LINE_PX + 2 };
      const grain = svgNode('g', {}, 'note');
      grain.append(svgNode('rect', { ...grainBox, rx: 4 }, 'chip'));
      const label = svgNode('text', { x: grainBox.x + CHIP_PAD_PX, y: grainBox.y + LINE_PX - 2 }, 'muted');
      label.textContent = text;
      grain.append(label);
      layers.push(grain);
    }
    for (const { placement, box } of boxes) {
      const label = pieceLabel(placement, box, grainBox);
      if (label) layers.push(label);
    }
    layers.push(svgNode('rect', outline, 'edge'));
    svg.replaceChildren(...layers);
  }

  function redraw() {
    for (const [svg, data] of drawings) {
      if (svg.isConnected) draw(svg, data);
      else drawings.delete(svg);
    }
  }

  function savedValue(input) {
    if (input === nodes.kerf || input === nodes.trim) return cuttingOf(getProject())[input === nodes.kerf ? 'kerf' : 'trim'];
    return input.dataset.group ? cachedGroup(input.dataset.group)?.stocks[Number(input.dataset.row)]?.[input.dataset.side] : undefined;
  }

  function showSaved(input) {
    const saved = savedValue(input);
    if (saved !== undefined) input.value = fieldText(saved);
  }

  const heldWhileOff = (input) => 'length' in input.dataset && input.getAttribute('aria-invalid') === 'true' && Boolean(whyOff());

  function dropHeldEntry(input) {
    showSaved(input);
    showError(input, null);
  }

  root.addEventListener('focusout', (event) => {
    const input = event.target;
    if (heldWhileOff(input)) return dropHeldEntry(input);
    if (!('length' in input.dataset) || input.getAttribute('aria-invalid') === 'true') return;
    if (input.closest('.own')?.querySelector('[aria-invalid=true]')) return;
    showSaved(input);
  });

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !heldWhileOff(event.target)) return;
    event.preventDefault();
    dropHeldEntry(event.target);
  });

  let lastWidth = 0;
  new ResizeObserver(() => {
    if (root.clientWidth === lastWidth) return;
    const wasHidden = lastWidth === 0;
    lastWidth = root.clientWidth;
    if (wasHidden) render(getProject(), selected);
    else redraw();
  }).observe(root);

  function totals(plan) {
    const stat = (value, label, className) => {
      const span = element('span', className);
      span.append(element('b', '', value), ` ${label}`);
      return span;
    };
    const kinds = ['sheet', 'board'].filter((kind) => plan.groups.some((group) => group.kind === kind));
    const buy = element('span');
    buy.append('Buy ');
    kinds.forEach((kind, i) => {
      if (i) buy.append(' and ');
      const count = kind === 'sheet' ? plan.sheets : plan.boards;
      buy.append(element('b', '', String(count)), ` ${stockWord(kind, count)}`);
    });
    const items = [buy];
    if (plan.sheets + plan.boards) items.push(stat(percent(plan.waste), 'waste'));
    if (plan.misfits) items.push(stat(String(plan.misfits), plan.misfits === 1 ? 'piece doesn’t fit' : 'pieces don’t fit', 'misfit'));
    nodes.totals.replaceChildren(...items);
    nodes.totals.hidden = kinds.length === 0;
  }

  function rods(project) {
    const rows = cutList(project.parts).filter((row) => row.shape === 'dowel');
    nodes.rods.hidden = rows.length === 0;
    nodes.rods.textContent = rows.length
      ? `Dowels are bought as rod and are not laid out: ${rows.map((row) => `${row.count} × ${dims([row.width, row.length], '⌀')}`).join(', ')}.`
      : '';
  }

  function render(project, selectedId) {
    if (!visible(root)) return;
    selected = selectedId;
    const cutting = cuttingOf(project);
    for (const [input, field] of [[nodes.kerf, 'kerf'], [nodes.trim, 'trim']]) {
      offWithReason(input, whyOff());
      if (input === document.activeElement && input.getAttribute('aria-invalid') === 'true') continue;
      if (input === document.activeElement && readLength(input).mm === cutting[field]) continue;
      input.value = fieldText(cutting[field]);
      showError(input, null);
    }
    const empty = cutList(project.parts).length === 0;
    nodes.empty.hidden = !empty;
    if (empty) nodes.empty.textContent = project.parts.length ? ALL_REFERENCE : NO_PIECES;
    const plan = planOf(project);
    roundedSizes = plan.groups.some((group) => [group.thickness, ...stockSizes(group), ...group.sheets.flatMap(drawnSizes)].some(isRounded))
      || cutList(project.parts).some((row) => row.shape === 'dowel' && [row.width, row.length].some(isRounded));
    totals(plan);
    if (empty) nodes.totals.hidden = true;
    rods(project);
    const keys = new Set(plan.groups.map((group) => group.key));
    for (const [key, each] of sections) {
      if (!keys.has(key)) {
        each.node.remove();
        sections.delete(key);
      }
    }
    drawings.clear();
    plan.groups.forEach((group, i) => {
      const each = section(group);
      const shown = each.node.isConnected;
      if (!shown) fillSection(each, group);
      if (nodes.groups.children[i] !== each.node) nodes.groups.insertBefore(each.node, nodes.groups.children[i] ?? null);
      if (shown) fillSection(each, group);
    });
    redraw();
  }

  function reset() {
    for (const each of sections.values()) each.node.remove();
    sections.clear();
    drawings.clear();
  }

  return { render, reset, rounded: () => roundedSizes };
}

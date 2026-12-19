import {
  MAX_RADIUS_MM,
  MAX_SIZE_MM,
  LIES,
  SHAPES,
  MAX_WEIGHT_KG,
  SPECIES,
  blank,
  cornerCount,
  cornerLayout,
  cutList,
  cutParts,
  cutSize,
  darkWood,
  describePose,
  freeSwitchProblem,
  poseHalfTurn,
  duplicatePart,
  newPartBeside,
  outline,
  projectBounds,
  storedWeight,
  stretchProblem,
  totals,
  updatePart,
  weighedReferences,
} from './model.js';
import {
  EDGES,
  FACES,
  HINGE_TYPES,
  JOINT_GROUPS,
  JOINT_KINDS,
  RUNNER_EXTENSIONS,
  SLIDE_DIRECTIONS,
  catchHold,
  changeJoint,
  changePart,
  changePosition,
  SHELF_GAP_MOST_MM,
  assemblyOverlaps,
  cutAllowances,
  cutJoint,
  dragMode,
  flatMarks,
  hardwareList,
  hardwarePieces,
  hingeAxis,
  hingeEdges,
  holeMark,
  joinParts,
  joinedTo,
  joineryXray,
  jointCountRange,
  jointFace,
  jointFaces,
  jointLimit,
  jointProblem,
  jointRemoval,
  leastWood,
  moveAssembly,
  movesOn,
  openLimit,
  partRemoval,
  pinHoleDepth,
  pinRow,
  placements,
  pocketThicknesses,
  loadReading,
  problemTexts,
  removePart,
  sameDesign,
  shelfGap,
  shelfPinHoles,
  shoulderSizes,
  slideAxis,
  slideDirections,
  snapAssembly,
  suggestedSizes,
  suggestSizes,
  swingStop,
  movingJoint,
  touchingParts,
  turnAssembly,
  updateJoint,
  useDragMode,
} from './joints.js';
import { starterProject } from './project.js';
import { buildSteps, withBuildMoves } from './build.js';
import { faceDrawing } from './facedrawing.js';
import { cuttingOf, misfitIds, newCutting, projectPieces } from './cutplan.js';
import { createPlanView } from './planview.js';
import { createScene } from './scene.js';
import {
  approx,
  ceilLen,
  dims,
  fieldText,
  exactMm,
  floorLen,
  gaugeError,
  area,
  gaugeOf,
  gaugeText,
  inExactMm,
  inInches,
  isRounded,
  len,
  lenUnit,
  lengthField,
  massField,
  massLimitText,
  massStep,
  massText,
  massUnit,
  nailSize,
  num,
  parseGauge,
  parseLength,
  parseMass,
  screwSize,
  setUnits,
  unitName,
  units,
  volume,
  weight,
} from './format.js';
import {
  download,
  loadCutView,
  loadDebug,
  loadPaneHidden,
  loadPotato,
  loadSaved,
  loadSnap,
  loadUnits,
  loadUse,
  readFile,
  save,
  saveCutView,
  saveDebug,
  savePaneHidden,
  savePotato,
  saveSnap,
  saveUnits,
  saveUse,
  startingUnits,
} from './storage.js';
import { createDebugPanel } from './debug.js';
import { createOutlineEditor } from './outline-editor.js';

const isParsedField = (input) => Boolean(input?.dataset && ('length' in input.dataset || 'gauge' in input.dataset || 'mass' in input.dataset));
const typing = (input) => !('final' in input.dataset);
const mmOnly = (input) => 'mmOnly' in input.dataset;

function readField(input, text = input.value) {
  if ('mass' in input.dataset) return parseMass(text, { typing: typing(input) });
  if ('gauge' in input.dataset) return parseGauge(text, { typing: typing(input) });
  const penny = 'penny' in input.dataset && { penny: true, most: Number(input.dataset.penny) };
  return parseLength(text, { unit: mmOnly(input) ? 'mm' : units().id, typing: typing(input), fixed: mmOnly(input), ...penny });
}

const parsedRaw = (read) => (read.empty ? '' : read.mm ?? read.kg);

function shownValue(input, value) {
  if (!isParsedField(input)) return String(value);
  if ('mass' in input.dataset) return massField(value);
  if ('gauge' in input.dataset) return gaugeText(value);
  return fieldText(value, mmOnly(input) ? 'mm' : units().id);
}

const HISTORY_LIMIT = 100;
const TYPING_MERGE_MS = 1200;
const $ = (id) => document.getElementById(id);

const saved = loadSaved();
const chosenUnits = loadUnits();
const firstVisit = !chosenUnits && !saved.project && !saved.error;
setUnits(chosenUnits ?? (firstVisit ? startingUnits(navigator.language) : 'mm'));
if (firstVisit) saveUnits(units().id);
let project = saved.project ?? starterProject({ inches: inInches() });
let untouchedExample = saved.project ? null : project;
let unreadableStored = Boolean(saved.error);
let selectedId = null;
const undoStack = [];
const redoStack = [];
let lastEdit = null;

let dragStart = null;
let snapOn = loadSnap();
let useOn = loadUse();
let buildOn = false;
let buildAt = 0;
let liftOn = false;
let addingJoint = false;
let openJointId = null;

function showDragModes(lifting, snapping) {
  $('mode-floor').setAttribute('aria-pressed', String(!lifting));
  $('mode-height').setAttribute('aria-pressed', String(lifting));
  $('snap').setAttribute('aria-pressed', String(snapping));
}

const view = createScene($('viewport'), {
  onSelect: (id) => select(id),
  onDrag: (event) => handleDrag(event),
  dragKind: (id) => {
    const mode = dragModeOf(id);
    if (mode === 'swing') return { mode, axis: hingeAxis(project, movingJoint(project, id).id) };
    if (mode === 'slide') return { mode, axis: slideAxis(project, movingJoint(project, id).id) };
    return { mode };
  },
});

const dragModeOf = (id) => (buildOn ? 'none' : useOn ? useDragMode(project, id) : dragMode(project, id));
const frozen = () => useOn || buildOn;
const lockName = () => (buildOn ? 'Build' : 'Use');
const useOff = (to) => `${lockName()} mode is on. Turn ${lockName()} off to ${to}.`;
const nameOf = (part) => part.name || 'Unnamed';

const SWING_STEP_DEG = 5;
const SWING_CATCH_DEG = 3;

function swingTo(angle, limit, snapping, stop = null) {
  const most = stop === null ? limit : Math.min(limit, stop);
  const clamp = (value) => Math.min(most, Math.max(0, value));
  if (!snapping) return Math.round(clamp(angle) * 10) / 10;
  const caught = [0, 90, limit, stop].find((each) => each !== null && each <= most && Math.abs(angle - each) <= SWING_CATCH_DEG);
  return clamp(caught ?? Math.round(angle / SWING_STEP_DEG) * SWING_STEP_DEG);
}

function slideTo(distance, limit, snapping, stop = null) {
  const most = stop === null ? limit : Math.min(limit, stop);
  const clamp = (value) => Math.min(most, Math.max(0, value));
  const onGrid = (value, step) => exactMm(Math.round(value / step) * step);
  if (!snapping) return clamp(onGrid(distance, units().fine));
  const step = units().snap;
  const caught = [0, limit, stop].find((each) => each !== null && each <= most && Math.abs(distance - each) <= step / 2);
  return clamp(caught ?? onGrid(distance, step));
}

const jointById = (state, id) => (state.joints ?? []).find((joint) => joint.id === id);

function swingDrag(motion, invertSnap) {
  const start = jointById(dragStart.project, dragStart.mover.id);
  const moveTo = start.kind === 'runner' ? slideTo : swingTo;
  const amount = moveTo(start.open + motion, openLimit(start), snapOn !== invertSnap, dragStart.stop?.at ?? null);
  if (amount === jointById(project, start.id).open) return;
  const next = updateJoint(dragStart.project, start.id, 'open', amount);
  if (!next) return;
  project = next;
  forgetSuggested();
  placeView();
  const card = $('joints').querySelector(`[data-joint-card="${start.id}"]`);
  if (card) fillJointCard(card, jointById(project, start.id), selectedPart());
  renderSelectionChip();
  dropStaleStop();
}

const handleDrag = timed(({ phase, id, delta, vertical, invertSnap, swing, slide }) => {
  if (phase === 'start') {
    const mover = movingJoint(project, id);
    dragStart = { project, base: project, part: project.parts.find((part) => part.id === id), mover, stop: mover && swingStop(project, mover.id) };
    showDragModes(vertical, snapOn !== invertSnap);
    return;
  }
  if (!dragStart) return;
  if (phase === 'rebase') {
    dragStart.base = project;
    dragStart.part = selectedPart();
    return;
  }
  if (phase === 'move' && (swing ?? slide) !== undefined) {
    if (dragStart.mover) swingDrag(swing ?? slide, invertSnap);
    return;
  }
  if (phase === 'move') {
    showDragModes(vertical, snapOn !== invertSnap);
    const from = dragStart.part;
    const proposed = Object.fromEntries(Object.entries(delta).map(([axis, change]) => [axis, from[axis] + change]));
    const target = snapAssembly(dragStart.base, id, proposed, { snap: snapOn !== invertSnap, grid: units().snap, fine: units().fine });
    const next = moveAssembly(dragStart.base, id, target);
    const same = next.parts.every((part, i) => ['x', 'y', 'z'].every((axis) => part[axis] === project.parts[i][axis]));
    if (same) return;
    project = next;
    placeView();
    renderEditor();
    return;
  }
  const { project: before, mover } = dragStart;
  dragStart = null;
  showDragModes(liftOn, snapOn);
  if (project === before) return;
  undoStack.push(before);
  if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  redoStack.length = 0;
  lastEdit = null;
  persist();
  render();
  if (mover) sayArrival(mover.id);
  else sayArrivedStops(shownStops(before));
});

function rotateSelected(axis, origin) {
  const part = selectedPart();
  if (!part) return;
  if (frozen()) {
    showRefusal(useOff(`turn ${nameOf(part)}`), origin);
    return;
  }
  const turned = turnAssembly(project, part.id, axis);
  if (turned.refused) showRefusal(moveRefusal(part, turned, 'turn'), origin);
  else if (turned.project !== project) commit(turned.project);
}

function setSnap(on) {
  snapOn = on;
  saveSnap(on);
  showDragModes(liftOn, snapOn);
}

function setUse(on, origin) {
  if (dragStart) {
    showRefusal(`Finish the drag first to turn Use ${on ? 'on' : 'off'}.`, origin);
    return;
  }
  useOn = on;
  saveUse(on);
  if (on) {
    addingJoint = false;
    buildOn = false;
  }
  render();
  announce($('view-note'), on ? 'Use mode on. Only doors and drawers move, and nothing can be changed.' : 'Use mode off.');
}

let guide = { project: null, units: null, steps: [] };

function guideSteps() {
  if (guide.project !== project || guide.units !== units().id) guide = { project, units: units().id, steps: buildSteps(project) };
  return guide.steps;
}

function currentStep() {
  const steps = guideSteps();
  buildAt = Math.max(0, Math.min(buildAt, steps.length - 1));
  return steps[buildAt] ?? null;
}

const stepOf = (step) => `Step ${step.number} of ${guideSteps().length}`;
const stepJobs = (step) => step.prep?.entries.flatMap(({ jobs }) => jobs.map(({ say }) => say)) ?? [];
const stepSay = (step) => (step ? `${stepOf(step)}. ${[...step.lines, ...stepJobs(step)].join(' ')}` : 'Nothing to build yet.');

function stepTitle(step) {
  if (step.prep) return 'Prepare the pieces';
  const names = step.names;
  const shown = names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ');
  if (step.hang) return `Fit ${shown}`;
  return step.bench ? `${step.bench}: ${shown}` : shown;
}

function setBuild(on, origin) {
  if (dragStart) {
    showRefusal(`Finish the drag first to turn Build ${on ? 'on' : 'off'}.`, origin);
    return;
  }
  const from = document.activeElement;
  buildOn = on;
  if (on) buildAt = 0;
  if (on) {
    addingJoint = false;
    if (useOn) {
      useOn = false;
      saveUse(false);
    }
  }
  render();
  keepFocusThroughBuild(from);
  announce($('view-note'), on ? `Build guide on. Nothing can be changed. ${stepSay(currentStep())}` : 'Build guide off.');
}

function keepFocusThroughBuild(from) {
  if (!from || from === document.body || (document.activeElement === from && from.isConnected && visible(from))) return;
  const place = buildOn ? $('steps').querySelector('.sel button') : rowMain(selectedId);
  (place && visible(place) ? place : $('build')).focus();
}

function goStep(index) {
  const steps = guideSteps();
  if (!buildOn || !steps.length) return;
  const next = Math.max(0, Math.min(index, steps.length - 1));
  if (next === buildAt) {
    if (index !== buildAt) announce($('view-note'), index < buildAt ? 'This is the first step.' : `This is the last step: ${stepOf(currentStep())}.`);
    return;
  }
  buildAt = next;
  render();
  announce($('view-note'), stepSay(currentStep()));
}

const STEP_KEYS = {
  ArrowLeft: (at) => at - 1,
  ArrowRight: (at) => at + 1,
  PageUp: (at) => at - 1,
  PageDown: (at) => at + 1,
  Home: () => 0,
  End: (_, count) => count - 1,
};

function cells(row, values, labels) {
  values.forEach(([text, className], i) => {
    const td = element('td', className, text);
    td.setAttribute('role', 'cell');
    td.dataset.label = labels[i];
    row.append(td);
  });
}

function renderBuild() {
  document.body.classList.toggle('building', buildOn);
  document.querySelector('.view').classList.toggle('building', buildOn);
  $('build').setAttribute('aria-pressed', String(buildOn));
  const steps = buildOn ? guideSteps() : [];
  const step = buildOn ? currentStep() : null;
  $('parts-name').textContent = buildOn ? 'Steps' : 'Parts';
  if (buildOn) $('part-count').textContent = String(steps.length);
  $('editor-title').textContent = buildOn ? (step ? stepOf(step) : 'Build guide') : 'Selected piece';
  document.querySelector('.tabs [data-tab="parts"]').textContent = buildOn ? 'Steps' : 'Parts';
  document.querySelector('.tabs [data-tab="edit"]').textContent = buildOn ? 'Step' : 'Edit';
  $('steps').hidden = !buildOn || !steps.length;
  $('steps-empty').hidden = !buildOn || steps.length > 0;
  $('build-reset').hidden = !steps.some((each) => each.pieces.some((piece) => piece.move.by !== 0));
  $('build-print-wrap').hidden = !buildOn || !steps.length;
  $('step-nav').hidden = !buildOn;
  $('build-bar').hidden = !buildOn;
  $('step-card').hidden = !step;
  for (const id of ['step-prev', 'bar-step-prev']) $(id).setAttribute('aria-disabled', String(!step || buildAt === 0));
  for (const id of ['step-next', 'bar-step-next']) $(id).setAttribute('aria-disabled', String(!step || buildAt === steps.length - 1));
  $('bar-step-of').textContent = step ? `${step.number} of ${steps.length}` : '';
  if (!buildOn) return;
  const stepFocused = $('steps').contains(document.activeElement);
  $('steps').replaceChildren(
    ...steps.map((each, index) => {
      const li = element('li', `row${index === buildAt ? ' sel' : ''}`);
      const button = element('button', `step-row${each.bench ? ' on-bench' : ''}`);
      button.type = 'button';
      button.dataset.step = String(index);
      if (index === buildAt) button.setAttribute('aria-current', 'step');
      const items = each.hardware.filter((row) => row.count !== null).reduce((sum, row) => sum + row.count, 0);
      const sub = [each.prep ? `Before assembly · ${each.prep.tally}` : '', each.bench ? `Built on its own: ${each.bench}` : '', items ? `${items} hardware item${items === 1 ? '' : 's'}` : '']
        .filter(Boolean)
        .join(' · ');
      button.append(element('span', 'step-num', String(each.number)), element('span', 'step-title', stepTitle(each)));
      if (sub) button.append(element('span', 'step-sub', sub));
      button.addEventListener('click', () => goStep(index));
      li.append(button);
      return li;
    }),
  );
  $('steps').querySelector('.sel')?.scrollIntoView?.({ block: 'nearest' });
  if (stepFocused) $('steps').querySelector('.sel button')?.focus();
  if (!step) return;
  showText($('step-bench'), benchNote(step));
  $('step-lines').replaceChildren(...step.lines.map((line) => element('li', '', line)));
  showPreparation(step.prep);
  const byId = new Map(project.parts.map((part) => [part.id, part]));
  const pieceLabels = headings('.step-pieces');
  $('step-piece-rows').replaceChildren(
    ...step.pieces.map((piece) => {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      const part = byId.get(piece.id);
      cells(tr, [[piece.name], [blankText(part, piece.cut)]], pieceLabels);
      tr.children[0].append(element('span', 'step-wood', SPECIES[part.species].label));
      const acts = element('span', 'step-acts');
      for (const [label, change, allowed, by] of [
        ['Earlier step', -1, piece.move.earlier, piece.move.earlierBy],
        ['Later step', 1, piece.move.later, piece.move.laterBy],
      ]) {
        const button = element('button', '', label);
        button.type = 'button';
        button.dataset.move = String(change);
        button.dataset.piece = piece.id;
        button.disabled = !allowed;
        button.setAttribute('aria-label', `${label}: ${piece.name}`);
        button.addEventListener('click', () => moveInBuild(piece.id, by, change));
        acts.append(button);
      }
      tr.children[0].append(acts);
      return tr;
    }),
  );
  document.querySelector('.step-pieces').closest('.table-wrap').hidden = !step.pieces.length;
  $('step-pieces-title').hidden = $('step-hardware-title').hidden = Boolean(step.prep);
  $('step-pieces-none').hidden = Boolean(step.prep) || step.pieces.length > 0;
  const hardwareLabels = headings('.step-hardware');
  $('step-hardware-rows').replaceChildren(
    ...step.hardware.map((row) => {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      cells(tr, [[row.count === null ? '–' : `${row.count}×`, 'num'], [row.item], [hardwareSize(row).text]], hardwareLabels);
      return tr;
    }),
  );
  document.querySelector('.step-hardware').closest('.table-wrap').hidden = !step.hardware.length;
  $('step-hardware-none').hidden = Boolean(step.prep) || step.hardware.length > 0;
  $('step-tools').replaceChildren(...step.tools.map((tool) => element('li', '', tool)));
  $('step-tools').hidden = !step.tools.length;
  $('step-tools-none').hidden = step.tools.length > 0;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const FACE_DRAWING = { narrowest: 240, widest: 420, highest: 120 };
const PRINTED_DRAWING = { alone: { width: 680, most: 130, least: 90 }, paired: { width: 340, most: 80, least: 45 }, pairedFrom: 3 };
const printedEntries = new WeakMap();

function svgNode(tag, attributes, text = '') {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.textContent = text;
  return node;
}

function drawFace(figure, { face, caption }, size) {
  const { width, height, marks, stretched } = faceDrawing(face, size);
  const svg = svgNode('svg', { class: 'face-drawing', width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Drawing. ${caption}` });
  svg.append(...marks.map(({ tag, text, ...attributes }) => svgNode(tag, attributes, text)));
  figure.replaceChildren(svg, element('figcaption', '', stretched ? `${caption} Not to scale.` : caption));
}

function prepEntry(entry) {
  const li = element('li', 'prep-entry');
  for (const { say, detail } of entry.jobs) li.append(element('p', 'prep-say', say), element('p', 'prep-detail', detail));
  const figure = element('figure', 'prep-figure');
  li.append(figure);
  return { li, figure };
}

let prepDrawings = [];

function showPreparation(prep) {
  const shown = (prep?.entries ?? []).map((entry) => ({ entry, ...prepEntry(entry) }));
  $('step-prep').hidden = !prep;
  $('step-prep').replaceChildren(...shown.map(({ li }) => li));
  prepDrawings = shown;
  drawPreparation();
}

function drawPreparation() {
  const room = Math.floor($('step-prep').clientWidth);
  if (!room) return;
  const width = Math.max(FACE_DRAWING.narrowest, Math.min(FACE_DRAWING.widest, room));
  for (const { entry, figure } of prepDrawings) drawFace(figure, entry, { width, most: FACE_DRAWING.highest });
}

new ResizeObserver(drawPreparation).observe($('step-prep'));

function printedPreparation(prep) {
  const paired = prep.entries.length >= PRINTED_DRAWING.pairedFrom;
  const list = element('ol', `prep-sheet${paired ? ' paired' : ''}`);
  const size = paired ? PRINTED_DRAWING.paired : PRINTED_DRAWING.alone;
  for (const entry of prep.entries) {
    const { li, figure } = prepEntry(entry);
    printedEntries.set(figure, { entry, size });
    drawFace(figure, entry, size);
    list.append(li);
  }
  return list;
}

function drawSmaller(sheet) {
  for (const figure of sheet.querySelectorAll('.prep-figure')) {
    const { entry, size } = printedEntries.get(figure);
    drawFace(figure, entry, { width: size.width, most: size.least });
  }
}

function moveInBuild(id, by, change) {
  const moves = { ...(project.buildMoves ?? {}) };
  if (by === 0) delete moves[id];
  else moves[id] = by;
  commit(withBuildMoves(project, moves));
  const landed = guideSteps().findIndex((step) => step.pieces.some((piece) => piece.id === id));
  if (landed >= 0 && landed !== buildAt) {
    buildAt = landed;
    render();
  }
  const buttons = [...document.querySelectorAll(`#step-piece-rows button[data-piece="${id}"]`)];
  (buttons.find((button) => button.dataset.move === String(change) && !button.disabled) ?? buttons.find((button) => !button.disabled))?.focus();
  const name = currentStep().pieces.find((piece) => piece.id === id)?.name ?? partName(id);
  announce($('view-note'), `${name} is now in step ${buildAt + 1} of ${guideSteps().length}.`);
}

function resetBuildOrder() {
  if (!project.buildMoves) return;
  commit(withBuildMoves(project, {}));
  $('steps').querySelector('.sel button')?.focus();
  announce($('view-note'), `Build order reset to the one worked out from the joints. ${stepSay(currentStep())}`);
}

const SHOT = { width: 1600, height: 1000 };

function sheetTable(heads, rows) {
  const table = document.createElement('table');
  const head = document.createElement('tr');
  for (const [text, className] of heads) head.append(element('th', className ?? '', text));
  table.append(element('thead'), element('tbody'));
  table.tHead.append(head);
  for (const row of rows) {
    const tr = document.createElement('tr');
    for (const [text, className, note] of row) {
      const cell = element('td', className ?? '', text);
      if (note) cell.append(element('span', 'cell-note', note));
      tr.append(cell);
    }
    table.tBodies[0].append(tr);
  }
  return table;
}

function shot({ src, from }, alt) {
  const figure = element('figure', 'shot-box');
  const image = document.createElement('img');
  Object.assign(image, { className: 'shot', src, alt, ...SHOT });
  figure.append(image);
  if (from !== 'right') figure.append(element('figcaption', '', `Seen from the ${from}`));
  return figure;
}

const hardwareRows = (rows, tick) =>
  rows.map((row) => [...(tick ? [['☐', 'tick']] : []), [row.count === null ? '–' : `${row.count}×`, 'num'], [row.item], [hardwareSize(row).text, 'mono']]);

function bookletPictures(steps) {
  const all = project.parts.filter((part) => !part.reference);
  const finished = { parts: all, extras: { placements: placements(project), hardware: hardwarePieces(project).filter((piece) => all.some((part) => part.id === piece.owner)) } };
  return view.snapshots([finished, ...steps.map((_, index) => stepScene(steps, index))], { box: projectBounds(all), ...SHOT });
}

function coverSheet(steps, picture) {
  const sheet = element('section', 'sheet cover');
  const wood = project.parts.filter((part) => !part.reference);
  const references = project.parts.filter((part) => part.reference);
  const box = projectBounds(wood);
  sheet.append(
    element('h1', '', project.name),
    element('p', 'sub', `Build guide · ${steps.length} ${steps.length === 1 ? 'step' : 'steps'} · ${countText(wood)}${box ? ` · ${overallText(box)}` : ''}`),
    shot(picture, `${project.name}, finished`),
    element('h2', '', 'Cut list'),
    sheetTable(
      [['Qty', 'num'], [`Cut from (${unitName()})`], ['Parts'], ['Wood']],
      cutList(project.parts, cutAllowances(project)).map((row) => [[`${row.count} ×`, 'num'], [blankText(row.piece, row), 'mono', cutNote(row)], [row.names.join(', ')], [SPECIES[row.species].label]]),
    ),
  );
  const hardware = hardwareList(project);
  if (hardware.length) sheet.append(element('h2', '', 'Hardware'), sheetTable([['Qty', 'num'], ['Item'], [`Size (${unitName()})`]], hardwareRows(hardware, false)));
  const tools = [...new Set(steps.flatMap((step) => step.tools))];
  if (tools.length) {
    const list = element('ul', 'tools-list');
    list.append(...tools.map((tool) => element('li', '', tool)));
    sheet.append(element('h2', '', 'Tools'), list);
  }
  if (references.length) {
    const list = element('ul', '');
    list.append(...references.map((part) => element('li', '', part.name || 'Unnamed')));
    sheet.append(element('h2', '', 'You already have (not cut)'), list);
  }
  return sheet;
}

function stepSheet(step, count, picture) {
  const sheet = element('section', `sheet step${step.prep ? ' prep' : ''}`);
  const head = element('header', 'step-head');
  const number = element('h2', 'big');
  number.append(element('span', 'vh', 'Step '), String(step.number));
  const lines = element('ul', '');
  lines.append(...step.lines.map((line) => element('li', '', line)));
  head.append(number, lines);
  sheet.append(head);
  if (step.bench) sheet.append(element('p', 'bench-note', benchNote(step)));
  sheet.append(shot(picture, `Step ${step.number}: ${stepTitle(step)}`));
  if (step.prep) sheet.append(printedPreparation(step.prep));
  const columns = element('div', 'step-cols');
  const left = element('div', '');
  const byId = new Map(project.parts.map((part) => [part.id, part]));
  if (step.pieces.length) {
    left.append(
      element('h3', '', 'New pieces'),
      ...(step.countedFrom ? [element('p', 'counted-from', step.countedFrom)] : []),
      sheetTable(
        [['', 'tick'], ['Piece'], [`Cut from (${unitName()})`], ['Wood']],
        step.pieces.map((piece) => [['☐', 'tick'], [piece.shortName], [blankText(byId.get(piece.id), piece.cut), 'mono'], [SPECIES[byId.get(piece.id).species].label]]),
      ),
    );
  }
  const right = element('div', '');
  if (step.hardware.length) right.append(element('h3', '', 'Hardware'), sheetTable([['', 'tick'], ['Qty', 'num'], ['Item'], [`Size (${unitName()})`]], hardwareRows(step.hardware, true)));
  if (step.tools.length) {
    const list = element('ul', 'tools-list');
    list.append(...step.tools.map((tool) => element('li', '', tool)));
    right.append(element('h3', '', 'Tools'), list);
  }
  if (step.prep) columns.replaceChildren(...right.childNodes);
  else columns.append(left, right);
  if (step.prep) columns.className = 'prep-tools';
  sheet.append(columns, element('footer', '', `${project.name} · Step ${step.number} of ${count}`));
  return sheet;
}

const MM_PX = 96 / 25.4;
const PAGE_MARGIN_MM = 12;
const PAGES = { A4: [210, 297], letter: [215.9, 279.4] };
const SHOT_LEAST_MM = 55;
const PREP_SHOT_LEAST_MM = { roomy: 40, compact: 20 };
const PAGE_SLACK_MM = 2;

function fitPicture(sheet, high) {
  const image = sheet.querySelector('.shot');
  const least = sheet.classList.contains('prep') ? PREP_SHOT_LEAST_MM[sheet.classList.contains('compact') ? 'compact' : 'roomy'] : SHOT_LEAST_MM;
  image.style.maxHeight = '';
  const over = sheet.getBoundingClientRect().height / MM_PX - (high - PAGE_SLACK_MM);
  if (over <= 0) return true;
  const room = image.getBoundingClientRect().height / MM_PX - over;
  image.style.maxHeight = `${Math.max(least, room)}mm`;
  return room >= least;
}

function fitPictures(paper) {
  const [wide, high] = PAGES[paper].map((size) => size - 2 * PAGE_MARGIN_MM);
  const booklet = $('booklet');
  try {
    booklet.classList.add('measuring');
    booklet.style.width = `${wide}mm`;
    for (const sheet of booklet.querySelectorAll('.step')) {
      if (fitPicture(sheet, high)) continue;
      sheet.classList.add('compact');
      drawSmaller(sheet);
      fitPicture(sheet, high);
    }
  } finally {
    booklet.classList.remove('measuring');
    booklet.style.width = '';
  }
}

function clearBooklet() {
  $('booklet').hidden = true;
  $('booklet').replaceChildren();
  $('page-size').textContent = '';
}

function printBooklet() {
  const steps = guideSteps();
  if (!steps.length) return;
  const paper = inInches() ? 'letter' : 'A4';
  announce($('print-error'), '');
  try {
    const [finished, ...pictures] = bookletPictures(steps);
    $('booklet').replaceChildren(coverSheet(steps, finished), ...steps.map((step, index) => stepSheet(step, steps.length, pictures[index])));
  } catch (error) {
    console.warn('The booklet could not be drawn:', error);
    clearBooklet();
    announce($('print-error'), 'The pictures could not be drawn, so nothing was printed. Reload the page and try again.');
    return;
  }
  $('page-size').textContent = `@page { size: ${paper} portrait; margin: ${PAGE_MARGIN_MM}mm; }`;
  $('booklet').hidden = false;
  fitPictures(paper);
  render();
  window.print();
}

window.addEventListener('afterprint', clearBooklet);

function stepScene(steps, index) {
  const step = steps[index];
  const done = new Set(steps.slice(0, index + 1).flatMap((each) => each.joints));
  const shown = new Set(step.shown);
  const fitted = hardwarePieces({ ...project, joints: project.joints.filter((joint) => done.has(joint.id) && joint.kind !== 'shelfPins') });
  const pins = hardwarePieces(project).filter((piece) => piece.type === 'pin' && done.has(piece.joint));
  const open = shelfPinHoles(project).filter((hole) => hole.extra || !done.has(hole.joint)).map(holeMark);
  const marks = step.prep ? flatMarks(project) : { hardware: [], xray: [] };
  const onShown = (pieces) => pieces.filter((piece) => shown.has(piece.owner));
  return {
    parts: project.parts.filter((part) => shown.has(part.id)),
    extras: {
      placements: placements(project),
      hardware: onShown([...fitted, ...pins, ...open, ...marks.hardware]),
      xray: onShown(marks.xray),
      build: { fresh: step.prep ? step.shown : step.adds },
    },
  };
}

function benchNote(step) {
  return step.bench ? `Build this part on its own, away from the rest: ${step.bench} and what joins it.` : '';
}

function scenePieces() {
  if (!buildOn) return project.parts;
  return currentStep() ? stepScene(guideSteps(), buildAt).parts : [];
}

function buildExtras() {
  if (!currentStep()) return { placements: placements(project), hardware: [], build: { fresh: [] } };
  return stepScene(guideSteps(), buildAt).extras;
}

function setLift(on) {
  liftOn = on;
  view.setLiftMode(on);
  showDragModes(liftOn, snapOn);
}

function nudge(axis, amount, origin) {
  const part = selectedPart();
  if (!part) return;
  if (frozen()) {
    showRefusal(useOff(`move ${nameOf(part)}`), origin);
    return;
  }
  const moved = changePosition(project, part.id, { [axis]: part[axis] + amount });
  if (moved.refused) showRefusal(moveRefusal(part, moved, 'move'), origin);
  else commit(moved.project, `${part.id}:nudge`);
}

function commit(next, editKey = null, sayStops = sayArrivedStops) {
  const stopsBefore = shownStops(project);
  untouchedExample = null;
  const now = Date.now();
  const sameEdit = editKey && lastEdit?.key === editKey && now - lastEdit.at < TYPING_MERGE_MS;
  lastEdit = editKey ? { key: editKey, at: now } : null;
  if (!sameEdit) {
    undoStack.push(project);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
  }
  redoStack.length = 0;
  project = next;
  if (!project.parts.some((part) => part.id === selectedId)) selectedId = null;
  persist();
  render();
  sayStops(stopsBefore);
}

function persist() {
  unreadableStored = false;
  const saved = save(project);
  writeStatus($('save-state'), saved ? 'Saved in this browser' : 'Could not save in this browser');
  $('save-state').classList.toggle('failed', !saved);
}

const stepRefusal = (stack, verb) => (frozen() && stack.length && !sameDesign(project, stack.at(-1)) ? useOff(`${verb} a change to the design`) : null);

function stepHistory(from, to, verb) {
  if (!from.length) return;
  const refusal = stepRefusal(from, verb);
  if (refusal) {
    refuse($('bar-note'), refusal);
    return;
  }
  to.push(project);
  project = from.pop();
  afterHistoryMove();
}

const undo = keepingFocus(() => stepHistory(undoStack, redoStack, 'undo'));
const redo = keepingFocus(() => stepHistory(redoStack, undoStack, 'redo'));

function afterHistoryMove() {
  untouchedExample = null;
  lastEdit = null;
  if (!project.parts.some((part) => part.id === selectedId)) selectedId = null;
  persist();
  render();
}

const select = keepingFocus((id) => {
  if (id !== selectedId) addingJoint = false;
  selectedId = id;
  view.setSelected(id);
  placeView();
  renderParts();
  renderEditor();
  renderSelectionChip();
  renderButtons();
  renderPlan();
  if (id) $(`part-${id}`)?.scrollIntoView({ block: 'nearest' });
});

const visible = (node) => (node.checkVisibility ? node.checkVisibility() : node.getClientRects().length > 0);
const usable = (node) => Boolean(node?.isConnected && !node.disabled && visible(node));
let focusGuards = 0;

function keepingFocus(action) {
  return (...args) => {
    const before = document.activeElement;
    const partId = selectedId;
    const index = project.parts.findIndex((part) => part.id === partId);
    focusGuards += 1;
    try {
      return action(...args);
    } finally {
      focusGuards -= 1;
      const now = document.activeElement;
      const lost = !now || now === document.body || !usable(now);
      if (!focusGuards && lost && before && before !== document.body && !usable(before)) focusNear(before, partId, index);
    }
  };
}

function focusNear(before, partId, index) {
  const rows = [...$('parts').querySelectorAll('.row-main')];
  const candidates = [
    before.closest('.view') && view.canvas,
    $(`part-${partId}`)?.querySelector('.row-main'),
    $(`part-${selectedId}`)?.querySelector('.row-main'),
    rows[index] ?? rows.at(-1),
    $('add'),
    $('add-phone'),
    document.querySelector(`.tabs [data-tab="${$('main').dataset.tab}"]`),
  ];
  candidates.find(usable)?.focus();
}

function selectedPart() {
  return project.parts.find((part) => part.id === selectedId) ?? null;
}

function replacePart(next, mergeKey = null, sayStops = sayArrivedStops) {
  const result = changePart(project, next);
  if (result.project) commit(result.project, mergeKey && `${next.id}:${mergeKey}`, sayStops);
  return result;
}

function addPart(shape = 'board') {
  const part = newPartBeside(project.parts, shape, { gap: units().gap, inches: inInches() });
  commit({ ...project, parts: [...project.parts, part] });
  select(part.id);
}

function duplicateSelected(origin) {
  const part = selectedPart();
  if (!part) return;
  if (frozen()) {
    showRefusal(useOff(`duplicate ${nameOf(part)}`), origin);
    return;
  }
  const copy = duplicatePart(part, project.parts, units().gap);
  if (copy === part) return;
  const index = project.parts.indexOf(part);
  commit({ ...project, parts: [...project.parts.slice(0, index + 1), copy, ...project.parts.slice(index + 1)] });
  select(copy.id);
}

const deleteSelected = keepingFocus((origin) => {
  if (!selectedId) return;
  const refusal = deleteRefusal(selectedId);
  if (refusal) {
    showRefusal(refusal, origin);
    return;
  }
  commit(removePart(project, selectedId));
  select(null);
});

function deleteRefusal(id) {
  if (frozen()) return useOff(`delete ${partName(id)}`);
  if (project.parts.find((part) => part.id === id)?.locked) return `${partName(id)} is locked. Unlock it first to delete it.`;
  const removal = partRemoval(project, id);
  return removal.refused ? lockedMoveMessage(removal.piece) : null;
}

const pendingAnnouncements = new WeakMap();

function announce(note, message) {
  cancelAnimationFrame(pendingAnnouncements.get(note));
  note.textContent = '';
  if (message) pendingAnnouncements.set(note, requestAnimationFrame(() => (note.textContent = message)));
}

const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);
let keyRepeating = false;
let lastRefusal = null;
window.addEventListener('keydown', (event) => {
  if (MODIFIER_KEYS.has(event.key)) return;
  keyRepeating = event.repeat;
  if (!event.repeat) forgetRefusal();
}, true);
window.addEventListener('keyup', () => (keyRepeating = false), true);
window.addEventListener('blur', () => (keyRepeating = false));
window.addEventListener('pointerdown', forgetRefusal, true);

function forgetRefusal() {
  lastRefusal = null;
  announce($('bar-note'), '');
}

const sayingAgain = (note, message) => keyRepeating && lastRefusal?.note === note && lastRefusal.message === message;

function refuse(note, message) {
  if (sayingAgain(note, message)) return;
  lastRefusal = { note, message };
  announce(note, message);
}

function showRefusal(message, origin) {
  const notes = [$('editor-note'), $('parts-note')];
  if (origin?.closest('.parts')) notes.reverse();
  const shown = notes.find(visible) ?? $('bar-note');
  for (const note of notes) if (note !== shown) announce(note, '');
  refuse(shown, message);
}

function moveRefusal(part, { refused, piece }, verb) {
  const name = (each) => each.name || 'Unnamed';
  if (refused === 'limit') return `That would ${verb} ${piece.id === part.id ? name(piece) : `${name(piece)}, joined to it,`} past ±${floorLen(MAX_SIZE_MM)} ${unitName()}.`;
  if (piece.id === part.id) return `${name(part)} is locked. Unlock it first to ${verb} it.`;
  return `${name(part)} is joined to ${name(piece)}, which is locked. Unlock ${name(piece)} first.`;
}

function turnLock(part) {
  const members = joinedTo(project, part.id);
  const piece = part.locked ? part : project.parts.find((each) => members.has(each.id) && each.locked);
  return piece && moveRefusal(part, { refused: 'locked', piece }, 'turn');
}

function offWithReason(button, reason) {
  if (reason) {
    button.setAttribute('aria-disabled', 'true');
    button.title = reason;
  } else {
    button.removeAttribute('aria-disabled');
    button.removeAttribute('title');
  }
}

const HINTS = new Map([...document.querySelectorAll('button[title]')].map((button) => [button, button.title]));

function offOrHint(button, reason) {
  offWithReason(button, reason);
  if (!reason && HINTS.has(button)) button.title = HINTS.get(button);
}

const toggleRefusal = (part, field) => useOff(field === 'locked' ? `${part.locked ? 'unlock' : 'lock'} ${nameOf(part)}` : `change ${nameOf(part)}`);

const toggler = (field) => (event) => {
  const part = selectedPart();
  if (!part) return;
  if (frozen()) {
    showRefusal(toggleRefusal(part, field), event.currentTarget);
    return;
  }
  const toggled = updatePart(part, field, !part[field]);
  commit({ ...project, parts: project.parts.map((each) => (each.id === part.id ? toggled : each)) });
};
const toggleLock = toggler('locked');

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const trio = (part) => [part.length, part.width, part.thickness];

const blankSizes = (part, size) => (part.shape === 'dowel' ? [size.width, size.length] : trio(size));

function blankText(part, size = blank(part)) {
  return dims(blankSizes(part, size), part.shape === 'dowel' ? '⌀' : '');
}

function cornerSizes(part) {
  const count = cornerCount(part);
  if (!count) return { values: [], text: '' };
  if (part.corners === 'rounded') return { values: [part.cornerRadius], text: ` · R${len(part.cornerRadius)} ×${count}` };
  return { values: [part.cutLength, part.cutWidth], text: ` · cut ${len(part.cutLength)} × ${len(part.cutWidth)} ×${count}` };
}

const chain = (values) => values.map(len).join(' × ');

function sizeText(part) {
  if (part.shape === 'disc') return dims([part.diameter, part.thickness], '⌀');
  if (part.shape === 'dowel') return `${dims([part.dowelDiameter, part.length], '⌀')} dowel`;
  if (part.shape === 'arc') {
    const { outerRadius, bandWidth, thickness } = part;
    return `Arc ${approx([outerRadius, bandWidth, thickness])}R${len(outerRadius)} × ${len(bandWidth)} × ${num(part.sweep)}° × ${len(thickness)}`;
  }
  if (part.shape === 'triangle') return `Triangle ${dims(trio(part))}`;
  if (part.shape === 'free') return `Free ${dims(trio(part))}`;
  const corners = cornerSizes(part);
  return `${approx([...trio(part), ...corners.values])}${chain(trio(part))}${corners.text}`;
}

function shapeNote(part) {
  if (part.shape === 'disc') return `Disc ⌀${len(part.diameter)}`;
  if (part.shape === 'dowel') return 'Dowel rod';
  if (part.shape === 'arc') return `Arc R${len(part.outerRadius)} × ${len(part.bandWidth)} × ${num(part.sweep)}°`;
  if (part.shape === 'triangle') return `Triangle ${len(part.length)} × ${len(part.width)}`;
  if (part.shape === 'free') return `Free shape, ${part.points.length} points`;
  const count = cornerCount(part);
  if (!count) return null;
  const corners = count === 1 ? 'corner' : 'corners';
  const layout = cornerLayout(part) ? ` (${cornerLayout(part)})` : '';
  if (part.corners === 'rounded') return `R${len(part.cornerRadius)} ×${count} ${corners}${layout}`;
  return `${count} ${corners} cut ${len(part.cutLength)} × ${len(part.cutWidth)}${layout}`;
}

const SHAPE_PLURALS = { board: 'boards', disc: 'discs', dowel: 'dowels', arc: 'arcs', triangle: 'triangles', free: 'free shapes' };
const onlyBoards = (parts) => parts.every((part) => part.shape === 'board');

function pieceWord(parts) {
  const one = parts.length === 1;
  if (onlyBoards(parts)) return one ? 'board' : 'boards';
  return one ? 'piece' : 'pieces';
}

function countText(parts) {
  const wood = parts.filter((part) => !part.reference);
  const references = parts.length - wood.length;
  if (!references) return woodCountText(wood);
  const referenceText = `${references} reference ${references === 1 ? 'piece' : 'pieces'}`;
  return wood.length ? `${woodCountText(wood)} and ${referenceText}` : referenceText;
}

function woodCountText(parts) {
  const total = `${parts.length} ${pieceWord(parts)}`;
  if (onlyBoards(parts)) return total;
  const kinds = Object.keys(SHAPES)
    .map((shape) => [shape, parts.filter((part) => part.shape === shape).length])
    .filter(([, count]) => count)
    .map(([shape, count]) => `${count} ${count === 1 ? SHAPES[shape].toLowerCase() : SHAPE_PLURALS[shape]}`);
  return `${total} (${kinds.join(', ')})`;
}


function outlinePath(part, { width, height, smallest }) {
  const { points, holes } = outline(part);
  const size = blank(part);
  const scale = Math.min(width / size.length, height / size.width);
  const sx = Math.max(scale, (width * smallest) / size.length);
  const sy = Math.max(scale, (height * smallest) / size.width);
  const ring = (list) => `M${list.map(([u, v]) => `${(width / 2 + u * sx).toFixed(2)} ${(height / 2 - v * sy).toFixed(2)}`).join('L')}Z`;
  return [points, ...holes].map(ring).join('');
}

const SILHOUETTE_PX = 14;

const GRAIN_NOTE_SHAPES = new Set(['board', 'triangle', 'free']);

function grainNote(part) {
  if (!part.grain || !SPECIES[part.species].grain || !GRAIN_NOTE_SHAPES.has(part.shape)) return '';
  const cut = cutSize(part, cutAllowances(project).get(part.id));
  return cut.width > cut.length ? `The grain runs along the length (${lenUnit(cut.length)}), this piece’s shorter side. If it should run the long way, make the longer side the length.` : '';
}

function showText(node, text) {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = !text;
}

function writeStatus(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function silhouette(part) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', part.reference ? 'sil reference' : darkWood(part.species) ? 'sil dark-wood' : 'sil');
  svg.setAttribute('viewBox', `-1 -1 ${SILHOUETTE_PX + 2} ${SILHOUETTE_PX + 2}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', outlinePath(part, { width: SILHOUETTE_PX, height: SILHOUETTE_PX, smallest: 0.4 }));
  if (!part.reference) path.setAttribute('fill', SPECIES[part.species].color);
  svg.append(path);
  return svg;
}

const partName = (id) => project.parts.find((part) => part.id === id)?.name || 'Unnamed';
const jointsOn = (id) => (project.joints ?? []).filter((joint) => joint.part === id || joint.to === id);
const assemblyPinned = (id) => project.parts.some((part) => joinedTo(project, id).has(part.id) && part.locked);

function openTextOf(id) {
  const mover = movingJoint(project, id);
  if (mover?.part !== id) return null;
  if (mover.kind === 'runner') return mover.open ? `pulled out ${lenUnit(mover.open)}` : 'pushed in';
  return mover.open ? `open ${num(mover.open)}°` : 'closed';
}

function jointTag(part) {
  const joints = jointsOn(part.id);
  if (!joints.length) return null;
  const mover = movingJoint(project, part.id);
  if (mover?.part === part.id && mover.kind === 'runner') return `Slides in ${partName(mover.to)}${mover.open ? ` · out ${lenUnit(mover.open)}` : ''}`;
  if (mover?.part === part.id) return `Swings on ${partName(mover.to)}${mover.open ? ` · open ${num(mover.open)}°` : ''}`;
  const partners = new Set(joints.map((joint) => (joint.part === part.id ? joint.to : joint.part)));
  return partners.size === 1 ? `Joined to ${partName([...partners][0])}` : `Joined to ${partners.size} pieces`;
}

const CUT_WARNINGS = { dado: 'Dado too deep', tenon: 'Tenon too big', dowels: 'Dowels too big' };
const RUNNER_WARNINGS = [
  [/Can’t slide/, 'Runners can’t slide'],
  [/longer than/, 'Runners too long'],
  [/its runners are rated/, 'Runners overloaded'],
  [/ tips? it/, 'Drawer can tip its shelf'],
  [/./, 'Runners don’t fit the gap'],
];
const PIN_WARNINGS = [
  [/below the bottom/, 'No room for the pins'],
  [/would not reach them/, 'Gap too big for the pins'],
  [/leaves nothing to cut/, 'Gap too big for the piece'],
  [/^Only a board/, 'Gap needs a board'],
  [/^The pins/, 'Shelf pins too thick'],
  [/^The holes come within/, 'Pin holes too close together'],
  [/^The holes \(.*\) meet/, 'Pin holes meet through the piece'],
  [/^The holes/, 'Pin holes too deep'],
  [/./, 'Joint doesn’t suit how the pieces meet'],
];

function jointWarnings(part) {
  const words = new Set();
  for (const joint of jointsOn(part.id)) {
    const problem = problemTexts(project, joint.id)?.nameless;
    if (!problem) continue;
    if (joint.kind === 'runner' && /, past .* at /.test(problem)) words.add('Pulled out past a piece in its way');
    else if (joint.kind === 'runner') words.add(RUNNER_WARNINGS.find(([pattern]) => pattern.test(problem))[1]);
    else if (joint.kind === 'hinge' && /, past .* at \d+°/.test(problem)) words.add('Open past a piece in its way');
    else if (joint.kind === 'hinge') words.add(/thick/.test(problem) ? 'Too thin for concealed hinges' : 'Hinge can’t swing');
    else if (/no longer touches/.test(problem)) words.add('Joint no longer touches');
    else if (joint.kind === 'shelfPins') words.add(PIN_WARNINGS.find(([pattern]) => pattern.test(problem))[1]);
    else if (joint.kind === 'magnet') words.add('Catch needs a hinged piece');
    else if (/^Only a board/.test(problem)) words.add('Not a board');
    else if (/no longer meets|no longer offers a face/.test(problem)) words.add('Joint no longer fits');
    else if (joint.kind in CUT_WARNINGS) words.add(CUT_WARNINGS[joint.kind]);
    else if (/wider than the face/.test(problem)) words.add('Plate too wide');
    else if (/^The plate .* longer than the pieces leave room/.test(problem)) words.add('Plate too long');
    else if (/^The plate .* hangs over the edge/.test(problem)) words.add('Plate hangs over an edge');
    else if (/flat face|in line|face to face|lie flat/.test(problem)) words.add('Joint doesn’t suit how the pieces meet');
    else words.add('Fixing too long');
  }
  return [...words];
}

function renderParts() {
  const clashing = new Set(assemblyOverlaps(project).flat());
  const misfits = misfitIds(projectPieces(project), cuttingOf(project));
  const focusKey = $('parts').contains(document.activeElement) ? document.activeElement.dataset.focus : null;
  $('parts').replaceChildren(
    ...project.parts.map((part) => {
      const selected = part.id === selectedId;
      const item = element('li', selected ? 'row sel' : 'row');
      item.id = `part-${part.id}`;
      const main = element('button', 'row-main');
      main.type = 'button';
      main.dataset.focus = `main:${part.id}`;
      main.setAttribute('aria-pressed', String(selected));
      main.addEventListener('click', () => select(selected ? null : part.id));
      main.append(silhouette(part), element('span', 'nm', part.name || 'Unnamed'), element('span', 'dim', sizeText(part)));
      const tags = [part.locked && '🔒 Locked', part.reference && 'Reference', jointTag(part)].filter(Boolean);
      if (tags.length) main.append(element('span', 'tag', tags.join(' · ')));
      const warnings = [clashing.has(part.id) && 'Overlaps another piece', ...jointWarnings(part), misfits.has(part.id) && 'Doesn’t fit its stock'].filter(Boolean);
      if (warnings.length) main.append(element('span', 'warn', warnings.join(' · ')));
      item.append(main);
      if (selected) {
        const actions = element('div', 'row-acts');
        const lock = element('button', '', part.locked ? 'Unlock' : 'Lock');
        lock.type = 'button';
        lock.dataset.focus = `lock:${part.id}`;
        lock.setAttribute('aria-pressed', String(part.locked));
        lock.title = part.locked ? 'Let this board be moved, rotated and resized again' : 'Stop this board from being moved, rotated, resized or deleted';
        lock.addEventListener('click', toggleLock);
        if (frozen()) offWithReason(lock, toggleRefusal(part, 'locked'));
        const copy = element('button', '', 'Duplicate');
        copy.type = 'button';
        copy.dataset.focus = `copy:${part.id}`;
        copy.addEventListener('click', () => duplicateSelected(copy));
        if (frozen()) offWithReason(copy, useOff(`duplicate ${nameOf(part)}`));
        const remove = element('button', 'danger', 'Delete');
        remove.type = 'button';
        remove.dataset.focus = `delete:${part.id}`;
        remove.addEventListener('click', () => deleteSelected(remove));
        offWithReason(remove, deleteRefusal(part.id));
        actions.append(lock, copy, remove);
        item.append(actions);
      }
      return item;
    }),
  );
  $('parts-empty').hidden = project.parts.length > 0;
  $('part-count').textContent = String(project.parts.length);
  if (focusKey) restoreListFocus(focusKey);
}

const rowMain = (id) => $(`part-${id}`)?.querySelector('.row-main');

function restoreListFocus(focusKey) {
  const [, partId] = focusKey.split(':');
  const target = $('parts').querySelector(`[data-focus="${focusKey}"]`) ?? rowMain(selectedId) ?? rowMain(partId);
  target?.focus();
}

function renderSelectionChip() {
  const part = selectedPart();
  const chip = $('view-sel');
  chip.hidden = !part;
  if (!part) return;
  const open = openTextOf(part.id);
  const stop = open === null ? null : restingStop(movingJoint(project, part.id));
  chip.replaceChildren(
    ...(part.locked ? ['🔒 '] : []),
    element('b', '', part.name || 'Unnamed'),
    ` · ${open ?? sizeText(part)}${stop ? ` · stopped by ${partName(stop.by)}` : ''}`,
  );
}

function describeView() {
  const box = projectBounds(project.parts);
  const count = countText(project.parts);
  const size = box ? `, ${overallText(box)}` : '';
  const part = selectedPart();
  const picked = part ? `. Picked: ${part.name || 'Unnamed'}, ${sizeText(part)}` : '';
  const use = buildOn ? `. Build guide, ${guideSteps().length ? `step ${buildAt + 1} of ${guideSteps().length}` : 'nothing to build yet'}` : useOn ? '. Use mode: only doors and drawers move' : '';
  view.canvas.setAttribute('aria-label', `${project.name}: ${count}${size}${picked}${use}`);
}

function renderEditor() {
  const part = selectedPart();
  const form = $('editor');
  form.hidden = !part;
  $('editor-empty').hidden = Boolean(part);
  $('editor-empty').textContent = frozen() ? USE_EMPTY : EDIT_EMPTY;
  if (!part) {
    jointsPart = null;
    return;
  }
  showText($('use-note'), frozen() ? useNote(part) : '');
  $('move-help').hidden = frozen();
  showPose(part.pose);
  for (const input of form.querySelectorAll('[name]')) {
    if (input.type === 'radio' || input.type === 'checkbox') {
      input.checked = input.type === 'radio' ? part[input.name] === input.value : Boolean(part[input.name]);
      showFieldError(input, null);
      continue;
    }
    if (input.tagName === 'INPUT' && document.activeElement === input && input.dataset.partId === part.id) continue;
    input.value = shownValue(input, part[input.name]);
    input.dataset.partId = part.id;
    showFieldError(input, null);
  }
  for (const input of form.querySelectorAll('[data-geometry]')) input.disabled = part.locked;
  if (assemblyPinned(part.id)) for (const name of ['x', 'y', 'z', 'pose']) form.querySelector(`[name="${name}"]`).disabled = true;
  for (const input of form.querySelectorAll('input[name], select[name]')) offWithReason(input, frozen() ? useOff(`change ${nameOf(part)}`) : null);
  $('lock').setAttribute('aria-pressed', String(part.locked));
  $('lock').textContent = part.locked ? '🔒 Locked · unlock' : 'Lock in place';
  offOrHint($('lock'), frozen() ? toggleRefusal(part, 'locked') : null);
  $('locked-note').hidden = !part.locked;
  $('reference').setAttribute('aria-pressed', String(part.reference));
  offOrHint($('reference'), frozen() ? toggleRefusal(part, 'reference') : null);
  $('reference-note').hidden = !part.reference;
  $('weight-box').hidden = !part.reference;
  $('wood-swatch').style.background = SPECIES[part.species].color;
  $('wood-swatch').classList.toggle('dark-wood', darkWood(part.species));
  $('grain-box').hidden = part.shape === 'dowel' || part.reference;
  showText($('grain-note'), grainNote(part));
  renderShapeFields(part);
  renderJoints(part);
  const focused = document.activeElement;
  if (focused?.type === 'radio' && form.contains(focused) && !focused.checked) {
    form.querySelector(`[name="${focused.name}"]:checked`)?.focus();
  }
}

const EDIT_EMPTY = $('editor-empty').textContent;
const USE_EMPTY = 'Use mode is on. Pick a door or a drawer in the list or in the 3D view, then drag it to open it. Nothing can be changed until you turn Use off.';

function useNote(part) {
  const mover = movingJoint(project, part.id);
  const mode = dragModeOf(part.id);
  if (mode === 'none') {
    const why = mover ? 'it, or a piece that moves with it, is locked' : 'dragging it turns the view';
    return `Use mode is on. ${nameOf(part)} stays where it is: ${why}. Nothing can be changed until you turn Use off.`;
  }
  const rest = 'Nothing else can be changed until you turn Use off.';
  if (mover.part !== part.id) return `Use mode is on. ${nameOf(part)} still moves with ${partName(mover.part)}: drag it in the 3D view. ${rest}`;
  const moves = mode === 'slide' ? 'slides on its runners' : 'swings on its hinge';
  return `Use mode is on. ${nameOf(part)} still ${moves}: drag it in the 3D view, or use ${mode === 'slide' ? 'Pulled out' : 'Open'} under Joints. ${rest}`;
}

function showPose(pose) {
  const select = $('field-pose');
  const extra = select.querySelector('[data-turned]');
  const half = poseHalfTurn(pose);
  $('pose-note').hidden = !half;
  if (!half) {
    extra?.remove();
    return;
  }
  $('pose-note').textContent = `${half.turn[0].toUpperCase()}${half.turn.slice(1)} from “${half.lies}”.`;
  const option = extra ?? new Option();
  option.dataset.turned = '';
  option.value = pose;
  option.textContent = describePose(pose);
  if (!extra) select.prepend(option);
}

const SHAPE_FIELDS = {
  board: ['length', 'width', 'thickness'],
  disc: ['diameter', 'thickness'],
  dowel: ['dowelDiameter', 'length'],
  arc: ['outerRadius', 'bandWidth', 'sweep', 'thickness'],
  triangle: ['length', 'width', 'thickness'],
  free: ['length', 'width', 'thickness'],
};

// The checkbox's outer corner in sketch units at the widest stretch .corner-pick's max-width allows.
const PREVIEW = { width: 256, height: 88, box: { x: 12.8, y: 16 }, gap: 3 };

function sketchCut(cutLength, cutWidth) {
  const { box, gap } = PREVIEW;
  const fit = (box.x / cutLength + box.y / cutWidth) - gap * Math.hypot(1 / cutLength, 1 / cutWidth);
  const scale = Math.min(1, fit);
  return { cutLength: cutLength * scale, cutWidth: cutWidth * scale };
}

function cornerPreview(part) {
  const { width, height } = PREVIEW;
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const sketch = {
    ...part,
    length: width,
    width: height,
    cornerRadius: clamp((part.cornerRadius / Math.min(part.length, part.width)) * height, 16, height / 2),
    ...sketchCut(clamp((part.cutLength / part.length) * width, 18, width / 2), clamp((part.cutWidth / part.width) * height, 18, height / 2)),
  };
  return outlinePath(sketch, { width, height, smallest: 0 });
}

function renderShapeFields(part) {
  const wanted = SHAPE_FIELDS[part.shape];
  const sizes = $('sizes');
  for (const field of sizes.children) field.hidden = !wanted.includes(field.dataset.field);
  const shown = [...sizes.children].filter((field) => !field.hidden).map((field) => field.dataset.field);
  if (shown.join() !== wanted.join()) {
    for (const name of wanted) sizes.append(sizes.querySelector(`[data-field="${name}"]`));
  }
  $('arc-inner').hidden = part.shape !== 'arc';
  $('arc-inner').textContent = `Inner radius ${lenUnit(part.outerRadius - part.bandWidth)} (outer radius less the band width).`;
  const lines = part.reference ? [NOT_CUT] : cutFromLines(part);
  $('cut-from').replaceChildren(...lines.flatMap((line, i) => [...(i ? [element('span', 'cut-sep', ' · ')] : []), element('span', 'cut-line', line)]));
  $('corners-box').hidden = part.shape !== 'board';
  $('free-box').hidden = part.shape !== 'free';
  if (part.shape === 'free') showFreePreview(part);
  $('corner-pick').hidden = part.corners === 'square';
  $('radius-field').hidden = part.corners !== 'rounded';
  $('cut-fields').hidden = part.corners !== 'cut';
  $('corner-shape').setAttribute('viewBox', `0 0 ${PREVIEW.width} ${PREVIEW.height}`);
  $('corner-shape').querySelector('path').setAttribute('d', cornerPreview(part));
}

const NOT_CUT = 'Not cut: left out of the cut list and the cutting plan.';

function cutFromLines(part) {
  const allowance = cutAllowances(project).get(part.id);
  const extras = allowance ? [includesText(allowance, true), allowance.cuts].filter(Boolean) : [];
  return [`Cut from ${blankText(part, cutSize(part, allowance))}${part.shape === 'dowel' ? ' dowel rod' : ''}`, ...extras.flatMap((extra) => extra.split(' · '))];
}

const outlineRefusal = (part) => {
  if (frozen()) return useOff(`change the outline of ${nameOf(part)}`);
  return part.locked ? `${nameOf(part)} is locked. Unlock it first to change its outline.` : null;
};

function showFreePreview(part) {
  const { points } = outline(part);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => -y);
  const [left, top] = [Math.min(...xs), Math.min(...ys)];
  const preview = $('free-preview');
  preview.setAttribute('viewBox', `${left} ${top} ${Math.max(...xs) - left} ${Math.max(...ys) - top}`);
  const path = preview.querySelector('path');
  path.setAttribute('d', `M${points.map(([x, y]) => `${x.toFixed(1)} ${(-y).toFixed(1)}`).join('L')}Z`);
  if (part.reference) path.removeAttribute('fill');
  else path.setAttribute('fill', SPECIES[part.species].color);
  preview.classList.toggle('reference', part.reference);
  preview.classList.toggle('dark-wood', !part.reference && darkWood(part.species));
  offWithReason($('edit-outline'), outlineRefusal(part));
}

const outlineEditor = createOutlineEditor({
  maxSize: MAX_SIZE_MM,
  announce,
  refuse,
  offWithReason,
  snap: { get: () => snapOn, set: (on) => setSnap(on) },
  onDone: (points) => {
    const part = selectedPart();
    const next = part && updatePart(part, 'points', points);
    if (!next) return (part && outlineRefusal(part)) ?? 'This outline can’t be used. Check its points.';
    const result = replacePart(next);
    return result.refused ? lockedMoveMessage(result.piece) : null;
  },
});

function editOutline(returnFocus) {
  const part = selectedPart();
  if (!part || part.shape !== 'free') return;
  const refusal = outlineRefusal(part);
  if (refusal) {
    refuse($('editor-note'), refusal);
    return;
  }
  outlineEditor.open({ name: part.name, color: SPECIES[part.species].color, dark: darkWood(part.species), points: part.points, returnFocus });
}

$('edit-outline').addEventListener('click', () => editOutline(() => $('edit-outline')));

function includesText({ lengthItems, widthItems }, short = false) {
  if (short && lengthItems && !widthItems) return `includes ${lengthItems}`;
  const sentences = [lengthItems && `Length includes ${lengthItems}`, widthItems && `Width includes ${widthItems}`].filter(Boolean);
  return short ? sentences.map((each) => each[0].toLowerCase() + each.slice(1)).join(' · ') : sentences.join(' · ');
}

const measured = ({ value, unit }) => `${value} ${unit}`;
const headings = (table) => [...document.querySelectorAll(`${table} thead th`)].map((th) => th.textContent);

function exactLines(rows, exactTexts, shownTexts) {
  const keys = rows.map((cells) => cells?.map((text) => text.replace(/^≈ /, '')).join('\n'));
  if (!keys.some((key) => key !== undefined && keys.indexOf(key) !== keys.lastIndexOf(key))) return [];
  const exact = exactTexts();
  const tellsApart = (key, index) => key !== undefined && keys.some((other, at) => other === key && exact[at] !== exact[index]);
  const saysMore = (index) => inInches() || exact[index] !== shownTexts[index];
  return keys.map((key, index) => (tellsApart(key, index) && saysMore(index) ? exact[index] : undefined));
}

const exactLine = (text) => element('span', 'shape-note', `Exact, in mm: ${text}`);
const cutNote = (row) => [shapeNote(row.piece), includesText(row), row.cuts].filter(Boolean).join(' · ');
const cutFromLine = (cutFrom, note) => [cutFrom, note].filter(Boolean).join(' · ');
const exactCutFrom = () => cutList(project.parts, cutAllowances(project)).map((row) => cutFromLine(blankText(row.piece, row), cutNote(row)));

function renderCutList() {
  const allowances = cutAllowances(project);
  const labels = headings('.cut-list:not(.hardware-list)');
  const rows = cutList(project.parts, allowances);
  rounded.list = rows.some((row) => blankSizes(row.piece, row).some(isRounded));
  const texts = rows.map((row) => {
    const cubic = (row.count * row.volume) / 1e9;
    const face = (row.count * row.area) / 1e6;
    return { cutFrom: blankText(row.piece, row), note: cutNote(row), wood: SPECIES[row.species].label, volume: measured(volume(cubic)), area: measured(area(face)) };
  });
  const exact = exactLines(
    texts.map((text) => [text.cutFrom + text.note, text.wood, text.volume, text.area]),
    () => inExactMm(exactCutFrom),
    texts.map((text) => cutFromLine(text.cutFrom, text.note)),
  );
  $('cut-rows').replaceChildren(
    ...rows.map((row, index) => {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      const text = texts[index];
      const cells = [
        [`${row.count} ×`, 'num'],
        [text.cutFrom],
        [row.names.join(', ')],
        [text.wood],
        [text.volume, 'num'],
        [text.area, 'num'],
      ];
      cells.forEach(([content, className], i) => {
        const td = element('td', className, content);
        td.setAttribute('role', 'cell');
        td.dataset.label = labels[i];
        tr.append(td);
      });
      if (text.note) tr.children[1].append(element('span', 'shape-note', text.note));
      if (exact[index]) tr.children[1].append(exactLine(exact[index]));
      return tr;
    }),
  );
  const sum = totals(project.parts, allowances);
  const stat = (value, label) => {
    const span = element('span');
    span.append(element('b', '', value), ` ${label}`);
    return span;
  };
  $('totals').replaceChildren(
    stat(String(sum.count), pieceWord(cutParts(project.parts))),
    stat(volume(sum.volume, true).value, `${volume(sum.volume, true).unit} volume`),
    stat(area(sum.area, true).value, `${area(sum.area, true).unit} face`),
    stat(weight(sum.weight).value, weight(sum.weight).unit),
  );
  if (weighedReferences(project.parts)) {
    const stored = weight(storedWeight(project.parts));
    $('totals').append(stat(stored.value, `${stored.unit} stored`));
  }
  const fixings = hardwareList(project).reduce((count, row) => count + (row.count ?? 0), 0);
  if (fixings) $('totals').append(stat(String(fixings), fixings === 1 ? 'hardware item' : 'hardware items'));
  const box = projectBounds(project.parts);
  $('overall').textContent = box ? `Overall ${approx(overallSizes(box))}${overallText(box)}` : '';
}

const rounded = { list: false, hardware: false };

function renderRoundedNote() {
  const box = projectBounds(project.parts);
  const inPane = cutView === 'plan' ? planView.rounded() : rounded.list || rounded.hardware;
  const note = $('rounded-note');
  note.hidden = !(inPane || (box && overallSizes(box).some(isRounded)));
  const unit = units();
  note.textContent = `≈ marks a size rounded to the nearest ${unit.den ? `1/${unit.den} in` : '0.1 mm'}.`;
}

const overallSizes = (box) => ['x', 'y', 'z'].map((axis) => box.max[axis] - box.min[axis]);

function overallText(box) {
  const [wide, high, deep] = overallSizes(box).map(len);
  return `${wide} wide × ${high} high × ${deep} deep (${unitName()})`;
}

const sizeError = () => `Enter a size above 0, up to ${floorLen(MAX_SIZE_MM)} ${unitName()}.`;
const positionError = () => `Enter a number from −${floorLen(MAX_SIZE_MM)} to ${floorLen(MAX_SIZE_MM)} ${unitName()}.`;
const half = (value) => floorLen(value / 2);
const CLOSE_TEXT = { mm: '1 mm', in: 'about 1/32 in' };
const together = () => CLOSE_TEXT[unitName()];

function cornersNeed(part, side) {
  if (!cornerCount(part)) return 0;
  if (part.corners === 'rounded') return 2 * part.cornerRadius;
  return 2 * (side === 'length' ? part.cutLength : part.cutWidth);
}

const FIELD_ERRORS = {
  length: (part, value) => sideError(part, 'length', value),
  width: (part, value) => sideError(part, 'width', value),
  thickness: () => sizeError(),
  diameter: () => `Enter a diameter above 0, up to ${floorLen(MAX_SIZE_MM)} ${unitName()}.`,
  dowelDiameter: () => `Enter a diameter above 0, up to ${floorLen(MAX_SIZE_MM)} ${unitName()}.`,
  outerRadius: (part, value) =>
    value > 0 && value <= part.bandWidth
      ? `Outer radius must be more than the band width (${lenUnit(part.bandWidth)}).`
      : `Enter an outer radius above 0, up to ${floorLen(MAX_RADIUS_MM)} ${unitName()}.`,
  bandWidth: (part, value) =>
    value >= part.outerRadius
      ? `Band width must be less than the outer radius (${lenUnit(part.outerRadius)}).`
      : `Enter a band width above 0, less than the outer radius (${lenUnit(part.outerRadius)}).`,
  sweep: () => 'Enter a sweep from 1° to 360°.',
  cornerRadius: (part) => {
    const side = part.width <= part.length ? 'width' : 'length';
    return `Enter a radius above 0, up to ${half(part[side])} ${unitName()} (half the ${side}).`;
  },
  cutLength: (part) => `Enter a cut above 0, up to ${half(part.length)} ${unitName()} (half the length).`,
  cutWidth: (part) => `Enter a cut above 0, up to ${half(part.width)} ${unitName()} (half the width).`,
  x: () => positionError(),
  y: () => positionError(),
  z: () => positionError(),
  weight: () => `Enter a weight above 0, up to ${massLimitText(MAX_WEIGHT_KG)}, or leave it empty if you don’t know it.`,
};

const STRETCH_ERRORS = {
  together: (side) => `Enter a bigger ${side}: at this one, points of the outline come within ${together()} of each other.`,
  flat: (side) => `Enter a bigger ${side}: at this one, the outline has no area.`,
  crossing: (side) => `At this ${side} the outline crosses itself. Enter another ${side} or change the outline.`,
  big: (side) => `At this ${side} the outline is over ${floorLen(MAX_SIZE_MM)} ${unitName()} across.`,
};

function sideError(part, side, value) {
  if (part.shape === 'free' && value > 0 && value <= MAX_SIZE_MM) {
    return STRETCH_ERRORS[stretchProblem(part, side, value)]?.(side) ?? `This ${side} can’t be used for this outline.`;
  }
  const need = cornersNeed(part, side);
  if (value > 0 && value <= MAX_SIZE_MM && value < need) {
    return `Enter at least ${ceilLen(need)} ${unitName()}: twice the corner ${part.corners === 'rounded' ? 'radius' : 'cut'}.`;
  }
  return sizeError();
}

const FREE_SWITCH_ERRORS = {
  ring: () => 'A full ring has a hole, and a free shape can’t. Make the sweep less than 360° first.',
  together: () => `This piece is too small for a free shape: points of its outline would be less than ${together()} apart.`,
  flat: () => 'This piece has no area to make a free shape from.',
};

function fieldError(part, input) {
  const read = isParsedField(input) ? readField(input) : null;
  if (read?.error) return read.error;
  const value = read ? read.mm ?? read.kg ?? NaN : Number(input.value);
  return FIELD_ERRORS[input.name]?.(part, value) ?? 'This value is not allowed.';
}

function pendingFields(changed) {
  return [...$('editor').querySelectorAll('[name][aria-invalid="true"]')]
    .filter((field) => field !== changed)
    .map((field) => ({ field, typed: field.value }));
}

function recheckPendingFields(pending, sayStops) {
  const stillInvalid = [];
  for (const { field, typed } of pending) {
    const part = selectedPart();
    if (!part) return;
    if (!usable(field)) {
      field.value = shownValue(field, part[field.name]);
      showFieldError(field, null);
      continue;
    }
    const next = updatePart(part, field.name, isParsedField(field) ? parsedRaw(readField(field, typed)) : typed);
    const result = next && replacePart(next, field.name, sayStops);
    if (!result?.project) stillInvalid.push({ field, typed, refusal: result?.refused && lockedMoveMessage(result.piece) });
  }
  for (const { field, typed, refusal } of stillInvalid) {
    field.value = typed;
    announceFieldError(field, refusal || fieldError(selectedPart(), field));
  }
}

function showFieldError(input, message) {
  const note = $(`${input.name}-error`);
  if (!note) return;
  cancelAnimationFrame(pendingAnnouncements.get(note));
  if (note.textContent !== (message ?? '')) note.textContent = message ?? '';
  markInvalid(input, note, message);
}

function markInvalid(input, note, message) {
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  const describedBy = [message && note.id, input.dataset.help].filter(Boolean).join(' ');
  if (describedBy) input.setAttribute('aria-describedby', describedBy);
  else input.removeAttribute('aria-describedby');
}

function dadoHelp(joint) {
  const cut = cutJoint(project, joint);
  if (!cut) return '';
  const grows = cut.side === 'width' ? 'wider at this edge' : 'longer at this end';
  return `A groove ${len(blank(cut.part).thickness)} wide and ${len(cut.reach)} deep across ${partName(cut.to.id)}. ${partName(cut.part.id)} is cut ${len(cut.reach)} ${grows}.`;
}

function shoulderPair([smaller, larger], side) {
  return len(smaller) === len(larger) ? `${len(smaller)} on each ${side}` : `${len(smaller)} and ${len(larger)} on the ${side}s`;
}

function gapHelp(joint) {
  const taken = shelfGap(project, joint);
  if (!taken) return '';
  const [less, end] = taken.side === 'width' ? ['narrower', 'edge'] : ['shorter', 'end'];
  const why = taken.holders > 1 ? `, once for the ${taken.holders} pieces that hold this ${end}: the largest of their gaps` : ' so it goes in between the sides';
  return `${partName(joint.part)} is cut ${lenUnit(taken.gap)} ${less} here${why}. It is drawn without the gap.`;
}

const holesHelp = (joint) => [sharedDepthHelp(joint), extraHolesHelp(joint)].filter(Boolean).join(' ');

function sharedDepthHelp(joint) {
  const row = pinRow(project, joint);
  if (!row || row.depth === joint.depth) return '';
  const like = partName(project.joints.find(({ id }) => id === row.like).part);
  return `The holes are drilled ${lenUnit(row.depth)} deep here, not ${lenUnit(joint.depth)}: they share rows with the holes for ${like}, so one depth has to fit both. The pins stand out ${lenUnit(joint.length - row.depth)}.`;
}

function extraHolesHelp(joint) {
  const row = pinRow(project, joint);
  if (!row || !(joint.holesAbove || joint.holesBelow)) return '';
  const side = partName(joint.to);
  const leftOut = [['holesAbove', 'above'], ['holesBelow', 'below']].flatMap(([field, where]) =>
    [
      [row[field].off, `would be off ${side} or too near its end`],
      [row[field].through, `would leave less than ${leastWood()} of wood before the other face of ${side}, or before a hole or cut in it`],
      [row[field].clash, `would come within ${leastWood()} of another hole or cut in ${side}`],
    ]
      .filter(([count]) => count)
      .map(([count, why]) => `${count} of the ${joint[field]} extra ${joint[field] === 1 ? 'hole' : 'holes'} ${where} ${count === 1 ? 'is' : 'are'} left out: ${count === 1 ? 'it' : 'they'} ${why}.`),
  );
  const uneven = project.joints.find((other) => other.kind === 'shelfPins' && other.part === joint.part && (other.holesAbove !== joint.holesAbove || other.holesBelow !== joint.holesBelow));
  const match = uneven ? [`Set the same on ${partName(uneven.to)}, so ${partName(joint.part)} stays level when you move it.`] : [];
  return [`Extra holes every ${lenUnit(row.every)} in each row, so ${partName(joint.part)} can be moved up or down.`, ...leftOut, ...match].join(' ');
}

function tenonHelp(joint) {
  const cut = cutJoint(project, joint);
  const shoulders = shoulderSizes(project, joint);
  if (!cut || !shoulders) return '';
  return `Shoulders: ${shoulderPair(shoulders.faces, 'face')}, ${shoulderPair(shoulders.edges, 'edge')}. ${partName(cut.part.id)} is cut ${len(cut.reach)} longer at this end.`;
}

const JOINT_FORMS = {
  screws: [
    { group: 'trio', fields: [['count', 'Screws', 'count'], ['diameter', 'Diameter (mm)', 'gauge'], ['length', 'Length (mm)', 'length']] },
    { check: ['glued', 'Also glued'] },
  ],
  nails: [
    { group: 'trio', fields: [['count', 'Nails', 'count'], ['diameter', 'Diameter (mm)', 'fixed'], ['length', 'Length (mm)', 'penny']] },
    { help: 'Length also takes a penny size, such as 6d.', inches: true, describes: 'length' },
    { check: ['glued', 'Also glued'] },
  ],
  glue: [{ help: 'Nothing to set. Counts as one glued joint in the hardware list.' }],
  rests: [{ help: 'Nothing to set and nothing to buy. The two pieces move as one, so whatever rests on a drawer slides out with it.' }],
  bracket: [
    { group: 'trio', fields: [['count', 'Brackets', 'count'], ['leg', 'Leg (mm)', 'length'], ['width', 'Width (mm)', 'length']] },
    { legend: 'Screws for each bracket', group: 'trio', fields: [['screwsEach', 'Screws', 'whole'], ['screwDiameter', 'Diameter (mm)', 'gauge'], ['screwLength', 'Length (mm)', 'length']] },
    { check: ['glued', 'Also glued'] },
  ],
  dado: [
    { group: 'duo', fields: [['depth', 'Depth (mm)', 'length']] },
    { live: dadoHelp },
    { check: ['glued', 'Glued'] },
  ],
  tenon: [
    { group: 'trio', fields: [['length', 'Tenon length (mm)', 'length'], ['thickness', 'Thickness (mm)', 'length'], ['width', 'Width (mm)', 'length']] },
    { check: ['through', 'Through tenon'] },
    { live: tenonHelp },
    { check: ['glued', 'Glued'] },
  ],
  dowels: [
    { group: 'trio', fields: [['count', 'Dowels', 'count'], ['diameter', 'Diameter (mm)', 'length'], ['length', 'Length (mm)', 'length']] },
    { check: ['glued', 'Glued'] },
  ],
  pocketScrews: [
    { group: 'trio', fields: [['count', 'Screws', 'count'], ['diameter', 'Diameter (mm)', 'gauge'], ['length', 'Length (mm)', 'length']] },
    { live: pocketHelp },
    { select: ['face', 'Pockets on the', faceOptions] },
    { check: ['glued', 'Also glued'] },
  ],
  shelfPins: [
    { group: 'trio', fields: [['count', 'Pins', 'count'], ['diameter', 'Diameter (mm)', 'length'], ['length', 'Length (mm)', 'length']] },
    { group: 'duo', fields: [['depth', 'Hole depth (mm)', 'length'], ['gap', 'Gap at this end (mm)', 'length']] },
    { group: 'duo', fields: [['holesAbove', 'Extra holes above', 'whole'], ['holesBelow', 'Extra holes below', 'whole']] },
    { live: gapHelp, describes: ['gap'] },
    { live: holesHelp, describes: ['holesAbove', 'holesBelow'], status: true },
  ],
  mendingPlate: [
    { group: 'trio', fields: [['count', 'Plates', 'count'], ['length', 'Length (mm)', 'length'], ['width', 'Width (mm)', 'length']] },
    { legend: 'Screws for each plate', group: 'trio', fields: [['screwsEach', 'Screws', 'whole'], ['screwDiameter', 'Diameter (mm)', 'gauge'], ['screwLength', 'Length (mm)', 'length']] },
    { select: ['face', 'On the', faceOptions] },
    { check: ['glued', 'Also glued'] },
  ],
  cornerPlate: [
    { group: 'duo', fields: [['leg', 'Leg (mm)', 'length'], ['width', 'Width (mm)', 'length']] },
    { legend: 'Screws for each plate', group: 'trio', fields: [['screwsEach', 'Screws', 'whole'], ['screwDiameter', 'Diameter (mm)', 'gauge'], ['screwLength', 'Length (mm)', 'length']] },
    { select: ['face', 'On the', faceOptions] },
    { check: ['glued', 'Also glued'] },
  ],
  hinge: [
    { swing: true },
    { select: ['hingeType', 'Type', () => HINGE_TYPES] },
    { group: 'trio', fields: [['count', 'Hinges', 'count'], ['size', 'Length (mm)', 'length'], ['screwsEach', 'Screws each', 'whole']] },
    { group: 'duo', fields: [['screwDiameter', 'Screw diameter (mm)', 'gauge'], ['screwLength', 'Screw length (mm)', 'length']] },
    { group: 'duo', select: ['edge', 'Hinge edge', (joint) => Object.fromEntries(hingeEdges(project, joint).map((edge) => [edge, EDGES[edge]]))], fields: [['opensTo', 'Opens up to (°)', 'deg']] },
    { check: ['stops', 'Stops at the first piece in its way'] },
  ],
  runner: [
    { swing: true },
    {
      group: 'duo',
      select: ['direction', 'Slides out', (joint) => Object.fromEntries(slideDirections(project, joint).map((direction) => [direction, SLIDE_DIRECTIONS[direction]]))],
      fields: [['length', 'Runner length (mm)', 'length']],
    },
    { select: ['extension', 'Extension', () => RUNNER_EXTENSIONS] },
    { group: 'duo', fields: [['thickness', 'Thickness (mm)', 'length'], ['height', 'Height (mm)', 'length']] },
    { group: 'duo', fields: [['load', 'Load rating (kg)', 'mass']] },
    { live: loadHelp, describes: 'load' },
    { legend: 'Screws for each runner', group: 'trio', fields: [['screwsEach', 'Screws', 'whole'], ['screwDiameter', 'Diameter (mm)', 'gauge'], ['screwLength', 'Length (mm)', 'length']] },
    { check: ['stops', 'Stops at the first piece in its way'] },
  ],
  magnet: [
    { group: 'duo', fields: [['count', 'Catches', 'count'], ['force', 'Pull force (kg)', 'mass']] },
    { live: catchHelp },
    { legend: 'Screws for each catch', group: 'trio', fields: [['screwsEach', 'Screws', 'whole'], ['screwDiameter', 'Diameter (mm)', 'gauge'], ['screwLength', 'Length (mm)', 'length']] },
  ],
};

function catchHelp(joint) {
  const hold = catchHold(project, joint);
  if (!hold) return '';
  const door = partName(joint.part);
  if (hold.holding) return `Holding: ${door} is closed.`;
  return hold.open ? `Not holding: ${door} is open ${num(hold.open)}°.` : `Not holding: ${door} is not shut against ${partName(joint.to)}.`;
}

function loadHelp(joint) {
  const reading = loadReading(project, joint);
  if (!reading.carried.length) return '';
  return `Rated per pair. ${partName(joint.part)} and what moves with it weigh ${reading.weighs}${reading.missing}.`;
}

function pocketHelp(joint) {
  const sizes = pocketThicknesses(project, joint);
  if (!sizes) return '';
  return `Sized for ${partName(joint.part)}, the drilled piece (${lenUnit(sizes.drilled)}). ${partName(joint.to)} is thinner (${lenUnit(sizes.other)}): use a shorter screw if this one would come through it.`;
}

const NO_FACE = 'No face fits';

function faceOptions(joint) {
  const faces = jointFaces(project, joint);
  return faces.length ? Object.fromEntries(faces.map((face) => [face, FACES[face]])) : { '': NO_FACE };
}

const faceWord = (joint) => FACES[jointFace(project, joint)]?.replace(' face', '').toLowerCase();

function restingStop(mover) {
  const stop = mover && swingStop(project, mover.id);
  return stop && mover.open === stop.at ? stop : null;
}

const stopWhere = (joint, stop) => (joint.kind === 'runner' ? lenUnit(stop.at) : `${num(stop.at)}°`);

function stopNote(joint) {
  const stop = movesOn(joint) && restingStop(joint);
  if (!stop) return '';
  if (stop.at === 0) return `Can’t ${joint.kind === 'runner' ? 'pull out' : 'open'}: ${partName(stop.by)} is in the way.`;
  const limit = joint.kind === 'runner' ? `The runners themselves pull out ${lenUnit(openLimit(joint))}.` : `The hinge itself opens to ${num(joint.opensTo)}°.`;
  return `Stopped by ${partName(stop.by)} at ${stopWhere(joint, stop)}. ${limit}`;
}

function stopAnnouncement(joint) {
  const stop = movesOn(joint) && restingStop(joint);
  if (!stop) return '';
  const moved = partName(joint.part);
  if (stop.at === 0) return `${moved} can’t ${joint.kind === 'runner' ? 'pull out' : 'open'}: ${partName(stop.by)} is in the way.`;
  return `${moved} stopped by ${partName(stop.by)} at ${stopWhere(joint, stop)}.`;
}

const JOINT_ERRORS = {
  deg: 'Enter an angle from 1° to 270°.',
  open: 'Enter an angle from 0° up to how far it opens.',
  pulled: 'Enter a distance from 0 up to how far the runners pull out.',
  apart: 'These pieces no longer touch, so there are no sizes to suggest.',
};

function lockedMoveMessage(piece) {
  const verb = movingJoint(project, piece.id)?.kind === 'runner' ? 'slide' : 'swing';
  return `That would ${verb} ${piece.name || 'Unnamed'}, which is locked. Unlock ${piece.name || 'Unnamed'} first.`;
}

function jointTitle(joint, part) {
  const other = partName(joint.part === part.id ? joint.to : joint.part);
  if (joint.kind === 'hinge') return joint.part === part.id ? `Hinge · swings on ${other}` : `Hinge · carries ${other}`;
  if (joint.kind === 'runner') return joint.part === part.id ? `Drawer runners · slides in ${other}` : `Drawer runners · carries ${other}`;
  if (joint.kind === 'rests') return joint.part === part.id ? `Rests on ${other}` : `Carries ${other}`;
  if (joint.kind === 'magnet') return joint.part === part.id ? `Magnetic catch · on ${other}` : `Magnetic catch · holds ${other} shut`;
  const goesIn = joint.part === part.id;
  if (joint.kind === 'dado') return goesIn ? `Dado · into ${other}` : `Dado · houses ${other}`;
  if (joint.kind === 'tenon') return goesIn ? `Mortise and tenon · into ${other}` : `Mortise and tenon · takes ${other}`;
  if (joint.kind === 'pocketScrews') return goesIn ? `Pocket screws · into ${other}` : `Pocket screws · from ${other}`;
  if (joint.kind === 'shelfPins') return goesIn ? `Shelf pins · rests on ${other}` : `Shelf pins · carries ${other}`;
  return `${JOINT_KINDS[joint.kind]} · to ${other}`;
}

function extraHolesText({ holesAbove, holesBelow }) {
  const said = [[holesAbove, 'above'], [holesBelow, 'below']].filter(([count]) => count).map(([count, where]) => `${count} ${where}`);
  return said.length ? ` · extra holes ${said.join(', ')}` : '';
}

function jointSummary(joint) {
  const glued = joint.glued ? ' · glued' : '';
  if (joint.kind === 'screws') return `${joint.count} × ${screwSize(joint.diameter, joint.length)}${glued}`;
  if (joint.kind === 'nails') return `${joint.count} × ${nailSize(joint.diameter, joint.length)}${glued}`;
  if (joint.kind === 'bracket') return `${joint.count} × ${chain([joint.leg, joint.leg, joint.width])}${glued}`;
  if (joint.kind === 'dado') return `${len(joint.depth)} deep${glued}`;
  if (joint.kind === 'tenon') {
    const length = cutJoint(project, joint)?.reach ?? joint.length;
    return `${chain([length, joint.thickness, joint.width])} ${joint.through ? 'through tenon' : 'tenon'}${glued}`;
  }
  if (joint.kind === 'dowels') return `${joint.count} × ⌀${chain([joint.diameter, joint.length])}${glued}`;
  if (joint.kind === 'shelfPins') return `${joint.count} × ⌀${chain([joint.diameter, joint.length])} · holes ${len(pinHoleDepth(project, joint))} deep${joint.gap ? ` · gap ${len(joint.gap)}` : ''}${extraHolesText(joint)}`;
  if (joint.kind === 'magnet') return `${joint.count} × ${massText(joint.force)}`;
  const face = faceWord(joint);
  if (joint.kind === 'mendingPlate') return `${joint.count} × ${chain([joint.length, joint.width])}${face ? ` · ${face} face` : ''}${glued}`;
  if (joint.kind === 'cornerPlate') return `${chain([joint.leg, joint.leg, joint.width])}${face ? ` · ${face} face` : ''}${glued}`;
  if (joint.kind === 'pocketScrews') return `${joint.count} × ${screwSize(joint.diameter, joint.length)}${face ? ` · pockets on ${face}` : ''}${glued}`;
  if (joint.kind === 'hinge') {
    const type = joint.hingeType === 'concealed' ? 'concealed, 35 mm cup' : `${joint.hingeType} ${lenUnit(joint.size)}`;
    return `${joint.count} × ${type} · open ${num(joint.open)}°${restingStop(joint) ? ' · stopped' : ''}`;
  }
  if (joint.kind === 'runner') {
    const extension = joint.extension === 'full' ? 'full extension' : '3/4 extension';
    return `${lenUnit(joint.length)} ${extension} · ${massText(joint.load)} · ${joint.open ? `out ${lenUnit(joint.open)}` : 'pushed in'}${restingStop(joint) ? ' · stopped' : ''}`;
  }
  return '';
}

const NUMBER_INPUTS = {
  deg: { step: 'any', inputMode: 'decimal', min: '1', max: '270' },
  count: { step: '1', inputMode: 'numeric' },
  whole: { step: '1', inputMode: 'numeric' },
};

function countLimits(joint, field, kind) {
  if (kind !== 'count' && kind !== 'whole') return {};
  const { least, most } = jointCountRange(joint.kind, field);
  return { min: String(least), max: String(most) };
}

const gauged = (kind) => kind === 'gauge' && inInches();
const fieldKind = (kind) => ((kind === 'gauge' && !inInches()) || kind === 'penny' ? 'length' : kind);

function jointInput(joint, field, kind) {
  const input = element('input', 'num');
  if (kind === 'fixed') input.dataset.mmOnly = '';
  if (gauged(kind)) {
    lengthField(input);
    delete input.dataset.length;
    input.dataset.gauge = '';
  } else if (['length', 'gauge', 'fixed', 'penny'].includes(kind)) lengthField(input);
  else if (kind === 'mass') massInput(input);
  else Object.assign(input, { type: 'number', ...NUMBER_INPUTS[kind], ...countLimits(joint, field, kind) });
  if (kind === 'penny') input.dataset.penny = String(jointLimit(joint.kind, field));
  input.dataset.jf = field;
  input.dataset.joint = joint.id;
  input.dataset.check = fieldKind(kind);
  return input;
}

function massInput(input) {
  Object.assign(input, { type: 'text', inputMode: 'decimal', autocomplete: 'off', spellcheck: false });
  input.setAttribute('autocapitalize', 'off');
  input.dataset.mass = '';
  return input;
}

function jointLabel(text, kind) {
  if (kind === 'mass') return text.replace('(kg)', `(${massUnit()})`);
  if (gauged(kind)) return text.replace(/(d)iameter \(mm\)/i, (_, d) => (d === 'D' ? 'Gauge' : 'gauge'));
  return fieldKind(kind) === 'length' ? text.replace('(mm)', `(${unitName()})`) : text;
}

function jointSelect(joint, field, options) {
  const select = document.createElement('select');
  fillSelect(select, options);
  select.dataset.jf = field;
  select.dataset.joint = joint.id;
  return select;
}

function labelled(text, control) {
  const label = element('label', '', `${text} `);
  label.append(control);
  return label;
}

function jointButton(joint, act, text, className = '') {
  const button = element('button', className, text);
  button.type = 'button';
  button.dataset.jfAct = act;
  button.dataset.joint = joint.id;
  return button;
}

function swingControls(joint) {
  const slides = joint.kind === 'runner';
  const box = element('div', 'swing');
  const range = Object.assign(document.createElement('input'), { type: 'range', min: '0', step: slides ? String(units().fine) : '1' });
  Object.assign(range.dataset, { jf: 'open', joint: joint.id });
  const number = jointInput(joint, 'open', slides ? 'length' : 'deg');
  if (!slides) number.min = '0';
  const label = slides ? `Pulled out (${unitName()})` : 'Open (°)';
  range.setAttribute('aria-label', slides ? label : 'Open angle');
  number.setAttribute('aria-label', label);
  const buttons = element('div', 'duo');
  buttons.append(jointButton(joint, 'close', slides ? 'Push in' : 'Close'), jointButton(joint, 'open-full', slides ? 'Pull out fully' : 'Open fully'));
  box.append(element('label', '', label), range, number, buttons, element('p', 'help stop-note'));
  return box;
}

function jointHelp(joint, row, body) {
  const help = element('p', 'help', row.help);
  for (const field of [row.describes ?? []].flat()) {
    const input = body.querySelector(`[data-jf="${field}"]`);
    if (!input) continue;
    help.id ||= `joint-help-${joint.id}-${field}`;
    input.dataset.help = help.id;
    input.setAttribute('aria-describedby', help.id);
  }
  return help;
}

function jointBody(joint) {
  const body = element('div', 'joint-body');
  const warning = element('p', 'warn');
  warning.setAttribute('role', 'status');
  body.append(warning);
  for (const row of JOINT_FORMS[joint.kind]) {
    if (row.swing) {
      body.append(swingControls(joint));
      continue;
    }
    if (row.help) {
      if (!row.inches || inInches()) body.append(jointHelp(joint, row, body));
      continue;
    }
    if (row.live) {
      const live = jointHelp(joint, row, body);
      live.dataset.live = '';
      if (row.status) live.setAttribute('role', 'status');
      body.append(live);
      continue;
    }
    if (row.check) {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
      Object.assign(box.dataset, { jf: row.check[0], joint: joint.id });
      const label = element('label', 'check');
      label.append(box, row.check[1]);
      body.append(label);
      continue;
    }
    const holder = row.legend ? element('fieldset') : body;
    if (row.legend) holder.append(element('legend', '', row.legend));
    const group = row.group ? element('div', row.group) : holder;
    if (row.select) {
      const [field, text, options] = row.select;
      group.append(labelled(text, jointSelect(joint, field, options(joint))));
    }
    for (const [field, text, kind] of row.fields ?? []) {
      const wrap = element('div', 'field');
      wrap.dataset.jfField = field;
      wrap.append(labelled(jointLabel(text, kind), jointInput(joint, field, kind)));
      group.append(wrap);
    }
    if (group !== holder) holder.append(group);
    if (holder !== body) body.append(holder);
  }
  const error = Object.assign(element('p', 'field-error joint-error'), { id: `joint-error-${joint.id}` });
  error.setAttribute('aria-live', 'polite');
  body.append(error);
  const said = element('p', 'vh joint-said');
  said.setAttribute('aria-live', 'polite');
  body.append(said);
  const actions = element('div', 'duo');
  actions.append(jointButton(joint, 'suggest', 'Use suggested sizes'), jointButton(joint, 'remove', 'Remove joint', 'danger'));
  body.append(actions);
  return body;
}

function jointCard(joint, part) {
  const card = element('details', 'joint');
  card.name = 'joint';
  card.dataset.jointCard = joint.id;
  card.open = joint.id === openJointId;
  const summary = element('summary');
  summary.append(element('span', 'jn'), element('span', 'dim'), element('span', 'warn'));
  card.append(summary, jointBody(joint));
  card.addEventListener('toggle', () => {
    if (card.open) openJointId = joint.id;
    else if (openJointId === joint.id) openJointId = null;
  });
  fillJointCard(card, joint, part);
  return card;
}

function differsFromSuggestion(joint) {
  const suggested = suggestedSizes(project, joint);
  return Boolean(suggested) && Object.entries(suggested).some(([field, value]) => field !== 'open' && joint[field] !== value);
}

function fillCardHead(card, joint, part, problem) {
  const [title, summary, warn] = card.querySelector('summary').children;
  title.textContent = jointTitle(joint, part);
  summary.textContent = jointSummary(joint);
  summary.hidden = !summary.textContent;
  showText(warn, problem ? problemTexts(project, joint.id).first : '');
  const warning = cardWarning(card);
  cancelAnimationFrame(pendingAnnouncements.get(warning));
  writeStatus(warning, problem ?? '');
}

function cardWarning(card) {
  return card.querySelector('.joint-body > .warn');
}

function cardWarnings(list) {
  return new Map([...list.querySelectorAll('[data-joint-card]')].map((card) => [card.dataset.jointCard, cardWarning(card).textContent]));
}

function rereadChangedWarnings(list, before) {
  for (const card of list.querySelectorAll('[data-joint-card]')) {
    const text = cardWarning(card).textContent;
    if ((before.get(card.dataset.jointCard) ?? '') !== text) announce(cardWarning(card), text);
  }
}

function fillCardFields(card, joint) {
  const stuck = movesOn(joint) && dragMode(project, joint.part) !== (joint.kind === 'runner' ? 'slide' : 'swing');
  for (const control of card.querySelectorAll('[data-jf]')) {
    const field = control.dataset.jf;
    if (field === 'open') {
      control.max = String(openLimit(joint));
      control.disabled = stuck;
      if (control.type === 'range' && joint.kind === 'runner') control.setAttribute('aria-valuetext', lenUnit(joint.open));
    } else {
      offWithReason(control, jointOff());
    }
    if (joint.kind === 'tenon' && field === 'length') control.disabled = joint.through;
    if (control === document.activeElement && control.getAttribute('aria-invalid') === 'true') continue;
    if (control === document.activeElement && 'check' in control.dataset) continue;
    showJointValue(control, joint);
    if (control.getAttribute('aria-invalid') === 'true') showJointError(control, null);
  }
  const size = card.querySelector('[data-jf-field="size"]');
  if (size) size.hidden = joint.hingeType === 'concealed';
  for (const button of card.querySelectorAll('[data-jf-act="close"], [data-jf-act="open-full"]')) button.disabled = stuck;
}

function showJointValue(control, joint) {
  const field = control.dataset.jf;
  const through = joint.kind === 'tenon' && field === 'length' && joint.through;
  if (control.type === 'checkbox') control.checked = Boolean(joint[field]);
  else control.value = field === 'face' ? jointFace(project, joint) ?? '' : shownValue(control, through ? cutJoint(project, joint)?.reach ?? joint.length : joint[field]);
}

function fillCardHelp(card, joint) {
  const rows = JOINT_FORMS[joint.kind].filter((row) => row.live);
  card.querySelectorAll('[data-live]').forEach((live, i) => (rows[i].status ? writeStatus : showText)(live, rows[i].live(joint)));
}

function fillCardStop(card, joint) {
  const stop = card.querySelector('.stop-note');
  if (stop) showText(stop, stopNote(joint));
}

function fillCardFace(card, joint, problem) {
  const faceSelect = card.querySelector('select[data-jf="face"]');
  if (!faceSelect) return;
  const refused = !jointFace(project, joint);
  offWithReason(faceSelect, jointOff() ?? (refused ? problem ?? NO_FACE : null));
  const warning = cardWarning(card);
  warning.id = `joint-warning-${joint.id}`;
  if (refused && problem) faceSelect.setAttribute('aria-describedby', warning.id);
  else faceSelect.removeAttribute('aria-describedby');
}

function showSuggest(card, joint) {
  const refused = Boolean(card.querySelector('[data-jf][aria-invalid="true"]'));
  card.querySelector('[data-jf-act="suggest"]').hidden = !differsFromSuggestion(joint) && !(refused && !frozen() && suggestedSizes(project, joint));
}

const jointOff = () => (frozen() ? useOff('change this joint') : null);

function fillCardActions(card, joint) {
  showSuggest(card, joint);
  offWithReason(card.querySelector('[data-jf-act="suggest"]'), jointOff());
  const removal = jointRemoval(project, joint.id);
  offWithReason(card.querySelector('[data-jf-act="remove"]'), frozen() ? useOff('remove this joint') : removal.refused && lockedMoveMessage(removal.piece));
}

function fillJointCard(card, joint, part) {
  const problem = jointProblem(project, joint.id);
  fillCardHead(card, joint, part, problem);
  fillCardFields(card, joint);
  fillCardHelp(card, joint);
  fillCardStop(card, joint);
  fillCardFace(card, joint, problem);
  fillCardActions(card, joint);
}

let jointsShape = '';
let jointsPart = null;
let suggestedIn = null;
let jointAddSaid = null;

function forgetSuggested() {
  if (!suggestedIn || suggestedIn === project) return;
  suggestedIn = null;
  for (const note of $('joints').querySelectorAll('.joint-said')) announce(note, '');
}

function renderJoints(part) {
  const joints = jointsOn(part.id);
  const shape = [part.id, ...joints.map((joint) => `${joint.id}:${joint.hingeType ?? ''}:${hingeEdges(project, joint).join()}:${slideDirections(project, joint).join()}:${jointFaces(project, joint).join()}`)].join('|');
  const list = $('joints');
  if (shape !== jointsShape) {
    jointsShape = shape;
    const focusKey = list.contains(document.activeElement) ? focusKeyOf(document.activeElement) : null;
    const before = jointsPart === part.id && cardWarnings(list);
    list.replaceChildren(...joints.map((joint) => jointCard(joint, part)));
    if (before) rereadChangedWarnings(list, before);
    if (focusKey) list.querySelector(focusKey)?.focus();
  } else {
    for (const joint of joints) fillJointCard(list.querySelector(`[data-joint-card="${joint.id}"]`), joint, part);
  }
  jointsPart = part.id;
  forgetSuggested();
  $('joints-empty').hidden = joints.length > 0;
  const touching = touchingParts(project.parts, part.id);
  const mode = dragMode(project, part.id);
  const passes = movingJoint(project, part.id)?.stops === false;
  $('swing-help').hidden = mode !== 'swing' && mode !== 'slide';
  $('swing-help').textContent = dragHelp(mode === 'slide', passes);
  $('joints-none').hidden = touching.length > 0 || joints.length > 0;
  $('joint-add-open').hidden = touching.length === 0;
  offWithReason($('joint-add-open'), frozen() ? useOff('add a joint') : null);
  $('joint-add-open').setAttribute('aria-expanded', String(addingJoint));
  $('joint-add').hidden = !addingJoint || touching.length === 0;
  if (addingJoint) renderJointAdd(part, touching);
  else jointAddSaid = null;
}

function dragHelp(slides, passes) {
  const drag = `Drag this piece in the 3D view to ${slides ? 'pull it out on its runners' : 'swing it'}`;
  const both = frozen() ? '' : `; drag the piece it ${slides ? 'runs in' : 'hangs on'} to move both`;
  const stop = passes ? `The ${slides ? 'slide' : 'swing'} is not checked against other pieces: any it passes through are flagged as overlapping.` : 'It stops at the first piece in its way.';
  return `${drag}${both}. ${stop}`;
}

function focusKeyOf(node) {
  if (node.dataset.jf) return `[data-jf="${node.dataset.jf}"][data-joint="${node.dataset.joint}"]${node.type === 'range' ? '[type="range"]' : ''}`;
  if (node.dataset.jfAct) return `[data-jf-act="${node.dataset.jfAct}"][data-joint="${node.dataset.joint}"]`;
  if (node.closest('[data-joint-card]')) return `[data-joint-card="${node.closest('[data-joint-card]').dataset.jointCard}"] summary`;
  return null;
}

function renderJointAdd(part, touching) {
  const kind = $('joint-kind');
  if (!kind.options.length) fillGroupedSelect(kind, JOINT_GROUPS, JOINT_KINDS);
  const other = $('joint-other');
  const chosen = other.value;
  const joined = new Set(jointsOn(part.id).map((joint) => (joint.part === part.id ? joint.to : joint.part)));
  other.replaceChildren(
    ...touching.map((piece) => {
      const option = new Option(joined.has(piece.id) ? `${piece.name || 'Unnamed'} (already joined)` : piece.name || 'Unnamed', piece.id);
      option.disabled = joined.has(piece.id);
      return option;
    }),
  );
  const free = touching.find((piece) => piece.id === chosen && !joined.has(piece.id)) ?? touching.find((piece) => !joined.has(piece.id));
  if (free) other.value = free.id;
  const result = free ? joinParts(project, kind.value, part.id, free.id) : { error: 'Every piece it touches is already joined to it.' };
  sayJointAdd(result.error ?? joinNote(result.joint, part, free));
  $('joint-add-ok').disabled = Boolean(result.error);
}

function joinNote(joint, part, other) {
  if (joint.kind === 'hinge') return `${part.name || 'This piece'} will swing on ${other.name || 'it'}.`;
  if (joint.kind === 'runner') return `${part.name || 'This piece'} will slide out of ${other.name || 'it'} on a pair of runners.`;
  if (joint.kind === 'rests') return `${partName(joint.part)} will rest on ${partName(joint.to)}, unfixed, and move with it.`;
  if (joint.kind === 'pocketScrews') return `Pockets are drilled in ${partName(joint.part)}; the screws go into ${partName(joint.to)}.`;
  if (joint.kind === 'dowels') return 'Holes are drilled in both pieces.';
  if (joint.kind === 'shelfPins') return `${partName(joint.part)} rests on pins in holes drilled in ${partName(joint.to)}.`;
  if (joint.kind === 'magnet') return `The magnet goes on ${partName(joint.to)} and holds ${partName(joint.part)} shut when it closes.`;
  if (joint.kind === 'tenon') return `${partName(joint.part)} gets the tenon. The mortise is cut in ${partName(joint.to)}.`;
  if (joint.kind === 'dado') return `The ${cutJoint(project, joint)?.side === 'width' ? 'edge' : 'end'} of ${partName(joint.part)} sits in a groove cut across ${partName(joint.to)}.`;
  return '';
}

function sayJointAdd(text) {
  if (text === jointAddSaid) return;
  jointAddSaid = text;
  announce($('joint-add-note'), text);
}

function setAddingJoint(on) {
  addingJoint = on;
  renderEditor();
  if (on) $('joint-kind').focus();
  else $('joint-add-open').focus();
}

$('joint-add-open').addEventListener('click', () => {
  if (frozen()) refuse($('editor-note'), useOff('add a joint'));
  else setAddingJoint(!addingJoint);
});
$('joint-add-cancel').addEventListener('click', () => setAddingJoint(false));
for (const id of ['joint-kind', 'joint-other']) $(id).addEventListener('change', () => renderEditor());
$('joint-add-ok').addEventListener('click', () => {
  const part = selectedPart();
  if (!part) return;
  const result = joinParts(project, $('joint-kind').value, part.id, $('joint-other').value);
  if (result.error) {
    sayJointAdd(result.error);
    return;
  }
  addingJoint = false;
  openJointId = result.joint.id;
  commit(result.project);
  $('joint-add-open').focus();
});

function jointNote(control) {
  return control.closest('[data-joint-card]')?.querySelector('.joint-error') ?? null;
}

function showJointError(control, message) {
  const note = jointNote(control);
  if (!note) return;
  if (message) {
    control.dataset.error = message;
    control.setAttribute('aria-invalid', 'true');
  } else {
    delete control.dataset.error;
    control.removeAttribute('aria-invalid');
  }
  const describedBy = [message && note.id, control.dataset.help].filter(Boolean).join(' ');
  if (describedBy) control.setAttribute('aria-describedby', describedBy);
  else control.removeAttribute('aria-describedby');
  const card = control.closest('[data-joint-card]');
  const messages = [...card.querySelectorAll('[data-error]')].map((each) => each.dataset.error);
  writeStatus(note, [...new Set(messages)].join(' '));
  const joint = jointById(project, control.dataset.joint);
  if (joint) showSuggest(card, joint);
}

const jointKind = (control) => jointById(project, control.dataset.joint)?.kind;

function jointCountError(control) {
  const { least, most } = jointCountRange(jointKind(control), control.dataset.jf);
  return `Enter a whole number from ${least} to ${most}.`;
}

function jointSizeError(control) {
  const most = jointLimit(jointKind(control), control.dataset.jf);
  if (most === undefined) return `Enter a size above 0 ${unitName()}.`;
  if (control.dataset.check === 'fixed') return `Enter a size above 0, up to ${num(most)} mm.`;
  return `Enter a size above 0, up to ${floorLen(most)} ${unitName()}.`;
}

const massFieldError = (control) =>
  `Enter ${control.dataset.jf === 'force' ? 'a pull force' : 'a load rating'} above 0, up to ${massLimitText(jointLimit(jointKind(control), control.dataset.jf))}.`;

function refusalMessage({ refused, piece, reason }, control) {
  if (refused === 'locked') return lockedMoveMessage(piece);
  if (refused === 'apart') return JOINT_ERRORS.apart;
  if (reason) return reason;
  if (control.dataset.jf === 'gap') return `Enter a gap from 0 to ${floorLen(SHELF_GAP_MOST_MM)} ${unitName()}.`;
  if (control.dataset.jf === 'open') return jointKind(control) === 'runner' ? JOINT_ERRORS.pulled : JOINT_ERRORS.open;
  if (['count', 'whole'].includes(control.dataset.check)) return jointCountError(control);
  if (control.dataset.check === 'gauge') return gaugeError(jointLimit(jointKind(control), control.dataset.jf));
  if (control.dataset.check === 'mass') return massFieldError(control);
  return JOINT_ERRORS[control.dataset.check] ?? jointSizeError(control);
}

$('joints').addEventListener('input', (event) => {
  const control = event.target;
  const { jf: field, joint: jointId } = control.dataset;
  if (!field || !jointId) return;
  if (frozen() && field !== 'open') {
    refuseJointEdit(control, jointOff());
    return;
  }
  clearSaid(jointId);
  let raw = control.type === 'checkbox' ? control.checked : control.value;
  if (isParsedField(control)) {
    const read = readField(control);
    if (read.incomplete) return;
    if (read.error) {
      showJointError(control, 'mass' in control.dataset ? massFieldError(control) : read.error);
      return;
    }
    raw = parsedRaw(read);
  }
  const result = changeJoint(project, jointId, field, raw);
  const typed = 'check' in control.dataset || control.type === 'range';
  if (result.refused) {
    refuseJointEdit(control, refusalMessage(result, control));
    return;
  }
  showJointError(control, null);
  commit(result.project, typed ? `${jointId}:${field}` : null);
  if (field === 'open') sayArrival(jointId, result.stopped && control !== slidByPointer);
});

function refuseJointEdit(control, message) {
  if ('check' in control.dataset || control.type === 'range') {
    showJointError(control, message);
    return;
  }
  renderEditor();
  refuse(jointNote(control), message);
}

function sayInCard(jointId, message) {
  const note = $('joints').querySelector(`[data-joint-card="${jointId}"] .joint-said`);
  if (note) announce(note, message);
}

function saySuggested(jointId) {
  suggestedIn = project;
  sayInCard(jointId, 'Set to the suggested sizes.');
}
const clearSaid = (jointId) => sayInCard(jointId, '');

let slidByPointer = null;

$('joints').addEventListener('pointerdown', (event) => {
  if (event.target.matches('input[type=range]')) slidByPointer = event.target;
});
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => (slidByPointer = null));

let stopSaid = null;

function sayArrival(jointId, heldBack = false) {
  const said = stopAnnouncement(jointById(project, jointId));
  const sayingIt = stopSaid?.jointId === jointId && stopSaid.said === said;
  if (said && ((heldBack && !keyRepeating) || !sayingIt)) sayStop(jointId);
}

function shownStops(state) {
  const movers = (state.joints ?? []).filter((joint) => movesOn(joint) && (joint.part === selectedId || joint.to === selectedId));
  return new Map(movers.map((mover) => {
    const stop = swingStop(state, mover.id);
    return [mover.id, stop && mover.open === stop.at ? `${stop.by}@${stop.at}` : null];
  }));
}

function sayArrivedStops(before) {
  const arrived = [...shownStops(project)].find(([id, stop]) => stop && stop !== before.get(id));
  if (arrived) sayStop(arrived[0]);
}

let typedStops = null;

function sayStopsOnceTyped(before) {
  clearTimeout(typedStops?.timer);
  typedStops = { before: typedStops?.before ?? before, picked: selectedId, timer: setTimeout(sayTypedStops, TYPING_MERGE_MS) };
}

function sayTypedStops() {
  if (!typedStops) return;
  const { before, picked, timer } = typedStops;
  clearTimeout(timer);
  typedStops = null;
  if (picked === selectedId) sayArrivedStops(before);
}

function sayStop(jointId) {
  const said = stopAnnouncement(jointById(project, jointId));
  if (!said) return;
  stopSaid = { jointId, said };
  announce($('view-note'), said);
}

function dropStaleStop() {
  if (!stopSaid || stopAnnouncement(jointById(project, stopSaid.jointId)) === stopSaid.said) return;
  stopSaid = null;
  announce($('view-note'), '');
}

$('joints').addEventListener('focusout', (event) => {
  const control = event.target;
  if (!('check' in control.dataset) || control.getAttribute('aria-invalid') === 'true') return;
  const joint = jointById(project, control.dataset.joint);
  if (joint && control.dataset.jf in joint) control.value = shownValue(control, joint[control.dataset.jf]);
});

$('joints').addEventListener('click', keepingFocus((event) => {
  const button = event.target.closest('[data-jf-act]');
  if (!button) return;
  const joint = jointById(project, button.dataset.joint);
  if (!joint) return;
  const act = button.dataset.jfAct;
  if (frozen() && (act === 'remove' || act === 'suggest')) {
    refuse(jointNote(button), button.title);
    return;
  }
  if (act === 'remove') {
    const removal = jointRemoval(project, joint.id);
    if (removal.refused) {
      refuse(jointNote(button), lockedMoveMessage(removal.piece));
      return;
    }
    commit(removal.project);
    $('joint-add-open').hidden ? $('editor').querySelector('[name="name"]').focus() : $('joint-add-open').focus();
    return;
  }
  if (act === 'suggest') {
    const result = suggestSizes(project, joint.id);
    if (result.refused) {
      refuse(jointNote(button), refusalMessage(result, button));
      return;
    }
    if (differsFromSuggestion(joint)) commit(result.project);
    else renderEditor();
    if (!usable(button)) button.closest('[data-joint-card]')?.querySelector('summary').focus();
    saySuggested(joint.id);
    return;
  }
  const result = changeJoint(project, joint.id, 'open', act === 'close' ? 0 : openLimit(joint));
  if (result.project && jointById(result.project, joint.id).open !== joint.open) commit(result.project);
  sayArrival(joint.id, result.stopped);
}));

const FASTENERS = { Screw: screwSize, 'Pocket screw': screwSize, Nail: nailSize };
const PINS = ['Dowel pin', 'Shelf pin'];

function hardwareSize({ item, size, load }) {
  if (!size) return { values: [], text: load === undefined ? '–' : massText(load) };
  const rated = load === undefined ? '' : ` · ${massText(load)}`;
  if (!FASTENERS[item]) return { values: size, text: `${dims(size, PINS.includes(item) ? '⌀' : '')}${rated}` };
  const [diameter, length] = size;
  const labelled = inInches() && (item === 'Nail' || gaugeOf(diameter));
  const values = labelled ? [length] : size;
  return { values, text: `${approx(values)}${FASTENERS[item](diameter, length)}` };
}

const USED_ON_SHOWN = 2;

function renderHardware() {
  const rows = hardwareList(project);
  const labels = headings('.hardware-list');
  const exact = exactLines(
    rows.map((row) => (row.size ? [row.item, hardwareSize(row).text] : undefined)),
    () => inExactMm(() => rows.map((row) => hardwareSize(row).text)),
    rows.map((row) => hardwareSize(row).text),
  );
  $('hardware-rows').replaceChildren(
    ...rows.map((row, index) => {
      const tr = document.createElement('tr');
      tr.setAttribute('role', 'row');
      const more = row.usedOn.length - USED_ON_SHOWN;
      const usedOn = row.usedOn.slice(0, USED_ON_SHOWN).join(', ') + (more > 0 ? ` +${more} more` : '');
      const cells = [
        [row.count === null ? '–' : `${row.count} ×`, 'num'],
        [row.item],
        [hardwareSize(row).text],
        [usedOn],
      ];
      cells.forEach(([text, className], i) => {
        const td = element('td', className, text);
        td.setAttribute('role', 'cell');
        td.dataset.label = labels[i];
        tr.append(td);
      });
      if (exact[index]) tr.children[2].append(exactLine(exact[index]));
      return tr;
    }),
  );
  rounded.hardware = rows.some((row) => hardwareSize(row).values.some(isRounded));
  $('hardware-empty').hidden = rows.length > 0;
  document.querySelector('.hardware-list').hidden = rows.length === 0;
}

const debug = createDebugPanel($('debug'), view);

function timed(work) {
  return (...args) => {
    const started = performance.now();
    try {
      return work(...args);
    } finally {
      debug.addAppTime(performance.now() - started);
    }
  };
}

const render = timed(renderAll);

function renderAll() {
  if (document.activeElement !== $('project-name')) $('project-name').value = project.name;
  document.title = `${project.name} · Woodworking planner`;
  view.setParts(scenePieces(), sceneExtras());
  view.setSelected(selectedId);
  renderParts();
  renderBuild();
  renderEditor();
  renderSelectionChip();
  renderCutList();
  renderHardware();
  renderPlan();
  renderButtons();
  describeView();
  dropStaleStop();
}

const planView = createPlanView({
  root: $('plan'),
  element,
  visible,
  getProject: () => project,
  onPick: (id) => select(id),
  onChange: (cutting, field) => commit({ ...project, cutting }, field && `cutting:${field}`),
  announce,
  refuse,
  offWithReason,
  whyOff: () => (frozen() ? useOff('change the cutting plan') : null),
});

function renderPlan() {
  planView.render(project, selectedId);
  renderRoundedNote();
}

let cutView = loadCutView();

function setCutView(view) {
  cutView = view;
  saveCutView(view);
  $('view-list').setAttribute('aria-pressed', String(view === 'list'));
  $('view-plan').setAttribute('aria-pressed', String(view === 'plan'));
  document.querySelector('.cut').classList.toggle('plan-open', view === 'plan');
  $('plan').hidden = view !== 'plan';
  renderPlan();
}
$('view-list').addEventListener('click', () => setCutView('list'));
$('view-plan').addEventListener('click', () => setCutView('plan'));

function renderButtons() {
  const picked = selectedPart();
  $('undo').disabled = undoStack.length === 0;
  $('redo').disabled = redoStack.length === 0;
  offOrHint($('undo'), stepRefusal(undoStack, 'undo'));
  offOrHint($('redo'), stepRefusal(redoStack, 'redo'));
  for (const [id, to] of Object.entries(USE_REPLACES)) offOrHint($(id), frozen() ? useOff(to) : null);
  offWithReason($('project-name'), frozen() ? useOff('rename the project') : null);
  $('duplicate').disabled = !selectedId;
  offWithReason($('duplicate'), picked && frozen() ? useOff(`duplicate ${nameOf(picked)}`) : null);
  $('delete').disabled = !selectedId;
  offWithReason($('delete'), selectedId && deleteRefusal(selectedId));
  for (const note of [$('editor-note'), $('parts-note')]) announce(note, '');
  for (const button of ADD_BUTTONS) offWithReason(button, frozen() ? useOff('add a piece') : null);
  for (const button of MODE_BUTTONS) {
    button.disabled = !selectedId;
    offOrHint(button, frozen() ? useStays() : null);
  }
  const turnOff = picked && (frozen() ? useOff(`turn ${nameOf(picked)}`) : turnLock(picked));
  for (const button of TURN_BUTTONS) {
    button.disabled = !selectedId;
    offOrHint(button, turnOff);
  }
  $('use').setAttribute('aria-pressed', String(useOn));
  document.querySelector('.view').classList.toggle('using', frozen());
  showViewHint(selectedId ? dragModeOf(selectedId) : 'none');
}

function showViewHint(mode) {
  const hint = $('view-hint');
  if (buildOn) {
    hint.replaceChildren(element('b', '', 'Build guide'), ' · editing is off', element('span', 'hint-more', ' · ← → change step · drag to turn the view'));
    return;
  }
  if (!useOn) {
    hint.textContent = mode === 'swing' ? SWING_HINT : mode === 'slide' ? SLIDE_HINT : MOVE_HINT;
    return;
  }
  const drag = mode === 'swing' ? USE_SWING_HINT : mode === 'slide' ? USE_SLIDE_HINT : USE_PICK_HINT;
  hint.replaceChildren(element('b', '', 'Use mode'), ' · editing is off', element('span', 'hint-more', ` · ${drag} · drag anything else to turn the view`));
}

const MOVE_HINT = document.querySelector('.view-hint').textContent;
new ResizeObserver(() => document.querySelector('.view').style.setProperty('--hint-h', `${$('view-hint').offsetHeight}px`)).observe($('view-hint'));
const TURN_BUTTONS = [...document.querySelectorAll('.move-tools [data-rotate]')];
const MODE_BUTTONS = [...document.querySelectorAll('.move-tools [data-mode]')];
const ADD_BUTTONS = [...document.querySelectorAll('[data-add-shape]')];
const SWING_HINT = 'Drag the picked piece to swing it on its hinge · drag the piece it hangs on to move both · drag elsewhere to turn the view';
const SLIDE_HINT = 'Drag the picked piece to pull it out on its runners · drag the piece it runs in to move both · drag elsewhere to turn the view';
const USE_PICK_HINT = 'pick a door or a drawer, then drag it to open it';
const USE_SWING_HINT = 'drag the picked piece to swing it on its hinge';
const USE_SLIDE_HINT = 'drag the picked piece to pull it out on its runners';
const useStays = () => useOff('move pieces along the floor or up and down');
const USE_REPLACES = { 'new-project': 'start a new project', starter: 'load the example', 'open-file': 'open a file' };

function sceneExtras() {
  if (buildOn) return buildExtras();
  const hinge = selectedId && movingJoint(project, selectedId);
  return {
    placements: placements(project),
    hardware: hardwarePieces(project),
    hingeLine: hinge ? hingeAxis(project, hinge.id) : null,
    xray: selectedId ? joineryXray(project, selectedId) : [],
    stopper: restingStop(hinge)?.by ?? null,
  };
}

function placeView() {
  view.place(scenePieces(), sceneExtras());
}

function fillSelect(select, options) {
  select.replaceChildren(...Object.entries(options).map(([value, label]) => new Option(label, value)));
}

function fillGroupedSelect(select, groups, labels) {
  select.replaceChildren(
    ...Object.entries(groups).map(([name, values]) => {
      const group = document.createElement('optgroup');
      group.label = name;
      group.append(...values.map((value) => new Option(labels[value], value)));
      return group;
    }),
  );
}
fillSelect($('field-species'), Object.fromEntries(Object.entries(SPECIES).map(([key, { label }]) => [key, label])));
fillSelect($('field-pose'), LIES);

$('editor').addEventListener('input', (event) => {
  const input = event.target;
  const part = selectedPart();
  if (!part || !input.name) return;
  if (input.type === 'radio' && !input.checked) return;
  const typed = input.tagName === 'INPUT' && input.type !== 'radio' && input.type !== 'checkbox';
  if (frozen()) {
    refuseEditInUse(input, part, typed);
    return;
  }
  let raw = input.type === 'checkbox' ? input.checked : input.value;
  if (isParsedField(input)) {
    const read = readField(input);
    if (read.incomplete) return;
    if (read.error) {
      showFieldError(input, read.error);
      return;
    }
    raw = parsedRaw(read);
  }
  const next = updatePart(part, input.name, raw);
  if (!next && input.name === 'shape' && input.value === 'free' && !part.locked) {
    renderEditor();
    announce($('shape-error'), FREE_SWITCH_ERRORS[freeSwitchProblem(part)]?.() ?? 'This piece can’t become a free shape.');
    return;
  }
  if (!next && typed) {
    showFieldError(input, fieldError(part, input));
    return;
  }
  const pending = pendingFields(input);
  const sayStops = typed ? sayStopsOnceTyped : sayArrivedStops;
  if (next && ['x', 'y', 'z'].includes(input.name)) {
    const move = changePosition(project, part.id, { [input.name]: next[input.name] });
    if (move.refused) {
      showFieldError(input, moveRefusal(part, move, 'move'));
      return;
    }
    showFieldError(input, null);
    commit(move.project, `${part.id}:${input.name}`, sayStops);
  } else if (next) {
    const result = replacePart(next, typed ? input.name : null, sayStops);
    if (result.refused) {
      refusePartEdit(input, lockedMoveMessage(result.piece), typed);
      return;
    }
    showFieldError(input, null);
  } else {
    renderEditor();
  }
  recheckPendingFields(pending, sayStops);
});
$('editor').addEventListener('change', sayTypedStops);
$('editor').addEventListener('submit', (event) => event.preventDefault());
$('editor').addEventListener('focusout', (event) => {
  const input = event.target;
  if (heldInUse(input)) return dropUseEntry(input);
  const part = selectedPart();
  if (part && input.name in part && isParsedField(input) && input.getAttribute('aria-invalid') !== 'true') input.value = shownValue(input, part[input.name]);
});
$('editor').addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !heldInUse(event.target)) return;
  event.preventDefault();
  dropUseEntry(event.target);
});

const heldInUse = (field) => frozen() && field.getAttribute?.('aria-invalid') === 'true';

function dropUseEntry(field) {
  if ('joint' in field.dataset) {
    const joint = jointById(project, field.dataset.joint);
    if (joint) showJointValue(field, joint);
    showJointError(field, null);
    return;
  }
  const part = selectedPart();
  if (!part || !(field.name in part)) return;
  const typed = field.tagName === 'INPUT' && field.type !== 'radio' && field.type !== 'checkbox';
  if (typed) field.value = shownValue(field, part[field.name]);
  showFieldError(field, null);
}

document.addEventListener(
  'focusout',
  (event) => {
    const input = event.target;
    if (!isParsedField(input) || !readField(input).incomplete) return;
    input.dataset.final = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    delete input.dataset.final;
  },
  true,
);

document.addEventListener(
  'keydown',
  (event) => {
    const input = event.target;
    const up = event.key === 'ArrowUp';
    if ((!up && event.key !== 'ArrowDown') || !isParsedField(input) || 'gauge' in input.dataset || event.altKey || event.ctrlKey || event.metaKey) return;
    const read = readField(input);
    const value = read.mm ?? read.kg;
    if (value === undefined) return;
    event.preventDefault();
    const step = 'mass' in input.dataset ? massStep() : mmOnly(input) ? 1 : units().fineNudge;
    input.value = shownValue(input, value + (up ? step : -step));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  },
  true,
);

function refuseEditInUse(input, part, typed) {
  const message = useOff(`change ${nameOf(part)}`);
  if (!typed) renderEditor();
  const note = $(`${input.name}-error`);
  refuse(note ?? $('editor-note'), message);
  if (note) markInvalid(input, note, message);
}

function refusePartEdit(input, message, typed) {
  if (!typed) renderEditor();
  if (!$(`${input.name}-error`)) return announce($('editor-note'), message);
  announceFieldError(input, message);
}

function announceFieldError(input, message) {
  const note = $(`${input.name}-error`);
  if (!note) return;
  announce(note, message);
  markInvalid(input, note, message);
}

$('project-name').addEventListener('change', (event) => {
  const name = event.target.value.trim().slice(0, 80) || 'Untitled project';
  if (name === project.name) return;
  if (frozen()) {
    event.target.value = project.name;
    refuse($('bar-note'), event.target.title);
    return;
  }
  commit({ ...project, name });
});

for (const shapes of document.querySelectorAll('.add-shapes')) {
  const onPhone = Boolean(shapes.closest('.add-bar'));
  shapes.addEventListener('click', (event) => {
    const button = event.target.closest('[data-add-shape]');
    if (!button) return;
    if (frozen()) {
      showRefusal(button.title, button);
      return;
    }
    addPart(button.dataset.addShape);
    if (onPhone) showTab('edit');
    if (button.dataset.addShape === 'free') {
      const id = selectedId;
      editOutline(() => [$(`part-${id}`)?.querySelector('.row-main'), $('edit-outline'), button].find(usable));
    }
  });
}

function showTab(name) {
  $('main').dataset.tab = name;
  for (const tab of document.querySelectorAll('.tabs [data-tab]')) tab.setAttribute('aria-pressed', String(tab.dataset.tab === name));
  renderPlan();
}
for (const tab of document.querySelectorAll('.tabs [data-tab]')) tab.addEventListener('click', () => showTab(tab.dataset.tab));

const PANE_TOGGLES = [...document.querySelectorAll('.pane-toggle')];

function setPaneHidden(toggle, hidden) {
  $('main').classList.toggle(`hide-${toggle.dataset.pane}`, hidden);
  toggle.setAttribute('aria-expanded', String(!hidden));
  toggle.querySelector('.pane-verb').textContent = hidden ? 'Show' : 'Hide';
  toggle.title = toggle.textContent;
}

for (const toggle of PANE_TOGGLES) {
  toggle.addEventListener('click', () => {
    const hidden = toggle.getAttribute('aria-expanded') === 'true';
    savePaneHidden(toggle.dataset.pane, hidden);
    setPaneHidden(toggle, hidden);
    if (hidden) return;
    if (toggle.dataset.pane === 'cut') renderPlan();
    if (toggle.dataset.pane === 'parts') $(`part-${selectedId}`)?.scrollIntoView({ block: 'nearest' });
  });
}

document.addEventListener('focusin', (event) => {
  if (!event.target.closest('.parts, .inspector, .cut') || !document.querySelector('.tabs').getBoundingClientRect().height) return;
  const page = getComputedStyle(document.documentElement);
  const box = event.target.getBoundingClientRect();
  if (box.top < parseFloat(page.scrollPaddingTop) || box.bottom > innerHeight - parseFloat(page.scrollPaddingBottom)) {
    event.target.scrollIntoView({ block: 'nearest' });
  }
});

for (const button of document.querySelectorAll('.view-tools [data-view]')) {
  button.addEventListener('click', () => {
    view.look(button.dataset.view);
    for (const other of document.querySelectorAll('.view-tools [data-view]')) other.setAttribute('aria-pressed', String(other === button));
  });
}

function setMenu(open) {
  $('bar').classList.toggle('menu-open', open);
  $('menu-toggle').setAttribute('aria-expanded', String(open));
}
$('menu-toggle').addEventListener('click', () => setMenu(!$('bar').classList.contains('menu-open')));
$('bar-actions').addEventListener('click', (event) => {
  if (!event.target.closest('button')) return;
  const wasOpen = $('bar').classList.contains('menu-open');
  setMenu(false);
  if (wasOpen && usable($('menu-toggle'))) $('menu-toggle').focus();
});
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('#bar')) setMenu(false);
});
$('duplicate').addEventListener('click', () => duplicateSelected($('duplicate')));
$('lock').addEventListener('click', toggleLock);
$('reference').addEventListener('click', toggler('reference'));
$('delete').addEventListener('click', () => deleteSelected($('delete')));
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);
$('fit').addEventListener('click', () => view.fit());
$('save-file').addEventListener('click', () => download(project));
function refusedInUse(button) {
  if (frozen()) refuse($('bar-note'), button.title);
  return frozen();
}
$('open-file').addEventListener('click', () => refusedInUse($('open-file')) || $('file-input').click());
$('file-input').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  try {
    commit(await readFile(file));
    view.fit();
    $('file-error').hidden = true;
  } catch (error) {
    $('file-error').textContent = error.message;
    $('file-error').hidden = false;
  }
});
$('new-project').addEventListener('click', () => {
  if (refusedInUse($('new-project'))) return;
  commit({ name: 'Untitled project', parts: [], joints: [], cutting: newCutting(inInches()) });
  view.fit();
  $('file-error').hidden = true;
});
$('starter').addEventListener('click', () => {
  if (refusedInUse($('starter'))) return;
  const example = starterProject({ inches: inInches() });
  commit(example);
  untouchedExample = example;
  view.fit();
  $('file-error').hidden = true;
});

const ROTATE_KEYS = { r: 'y', t: 'x', l: 'z' };

$('snap').addEventListener('click', () => setSnap(!snapOn));
$('use').addEventListener('click', () => setUse(!useOn, $('use')));
$('build').addEventListener('click', () => setBuild(!buildOn, $('build')));
$('build-reset').addEventListener('click', resetBuildOrder);
$('build-print').addEventListener('click', printBooklet);
for (const [id, change] of [['step-prev', -1], ['step-next', 1], ['bar-step-prev', -1], ['bar-step-next', 1]]) {
  $(id).addEventListener('click', () => goStep(buildAt + change));
}
for (const button of MODE_BUTTONS) {
  button.addEventListener('click', () => {
    if (frozen()) showRefusal(useStays(), button);
    else setLift(button.dataset.mode === 'height');
  });
}
for (const button of TURN_BUTTONS) button.addEventListener('click', () => rotateSelected(button.dataset.rotate, button));
setSnap(snapOn);
setLift(false);

function renderUnitTexts() {
  const unit = units();
  for (const node of document.querySelectorAll('[data-unit]')) node.textContent = unit.name;
  for (const node of document.querySelectorAll('[data-mass-unit]')) node.textContent = massUnit();
  const steps = { grid: unit.snap, nudge: unit.nudge, fine: unit.fineNudge };
  for (const node of document.querySelectorAll('[data-step]')) node.textContent = lenUnit(steps[node.dataset.step]);
  $('snap').title = `Snap to other boards and a ${lenUnit(unit.snap)} grid while dragging (hold Alt for the opposite)`;
  for (const input of document.querySelectorAll('input[data-length]')) lengthField(input);
  $('units').value = unit.id;
}

function swapUntouchedExample() {
  if (project !== untouchedExample) return false;
  project = starterProject({ inches: inInches() });
  untouchedExample = project;
  selectedId = null;
  if (!unreadableStored) persist();
  return true;
}

function changeUnits(id) {
  const wasInches = inInches();
  setUnits(id);
  saveUnits(units().id);
  const swapped = !frozen() && wasInches !== inInches() && swapUntouchedExample();
  renderUnitTexts();
  jointsShape = '';
  planView.reset();
  view.setFloorGrid(units().floor, units().block);
  render();
  if (swapped) view.fit();
  announce($('units-note'), swapped ? `Switched to the ${inInches() ? 'inch' : 'millimetre'} example.` : '');
}
$('units').addEventListener('change', (event) => changeUnits(event.target.value));
renderUnitTexts();
view.setFloorGrid(units().floor, units().block);

function setDebug(on) {
  saveDebug(on);
  debug.show(on);
  $('debug-toggle').setAttribute('aria-pressed', String(on));
}
$('debug-toggle').addEventListener('click', () => setDebug($('debug-toggle').getAttribute('aria-pressed') !== 'true'));
setDebug(loadDebug());

function setPotato(on) {
  savePotato(on);
  view.setPotato(on);
  $('potato-toggle').setAttribute('aria-pressed', String(on));
}
$('potato-toggle').addEventListener('click', () => setPotato($('potato-toggle').getAttribute('aria-pressed') !== 'true'));

const ARROWS = {
  ArrowLeft: () => ['x', -1],
  ArrowRight: () => ['x', 1],
  ArrowUp: (alt) => (alt ? ['z', -1] : ['y', 1]),
  ArrowDown: (alt) => (alt ? ['z', 1] : ['y', -1]),
};

const onBoardKeys = (target) => Boolean(target.closest('.view, #parts, #steps'));
const onPieceKeys = (target) => target === document.body || Boolean(target.closest?.('.view, .parts, .inspector, .add-bar'));

document.addEventListener('keydown', (event) => {
  if (outlineEditor.isOpen() || event.target.closest?.('#outline-dialog')) return;
  const typing = event.target.closest('textarea, input:not([type="radio"], [type="checkbox"])');
  const inField = event.target.closest('input, select, textarea');
  const bare = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  if (buildOn && bare && !inField && event.key in STEP_KEYS) {
    event.preventDefault();
    goStep(STEP_KEYS[event.key](buildAt, guideSteps().length));
    return;
  }
  if (event.key in ARROWS && selectedId && !event.ctrlKey && !event.metaKey && !inField && onPieceKeys(event.target)) {
    event.preventDefault();
    const [axis, sign] = ARROWS[event.key](event.altKey);
    nudge(axis, sign * (event.shiftKey ? units().fineNudge : units().nudge), event.target);
    return;
  }
  const plainKey = !event.ctrlKey && !event.metaKey && !event.altKey;
  if (event.key.toLowerCase() === 'u' && onBoardKeys(event.target) && plainKey && !event.repeat) {
    event.preventDefault();
    setUse(!useOn, event.target);
    return;
  }
  if (event.key.toLowerCase() === 'b' && onBoardKeys(event.target) && plainKey && !event.repeat) {
    event.preventDefault();
    setBuild(!buildOn, event.target);
    return;
  }
  const rotateAxis = ROTATE_KEYS[event.key.toLowerCase()];
  if (rotateAxis && selectedId && onBoardKeys(event.target) && plainKey) {
    event.preventDefault();
    rotateSelected(rotateAxis, event.target);
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z' && !typing) {
    event.preventDefault();
    if (event.shiftKey) redo();
    else undo();
  } else if (mod && event.key.toLowerCase() === 'y' && !typing) {
    event.preventDefault();
    redo();
  } else if (event.key === 'Escape' && selectedId && !event.defaultPrevented) {
    select(null);
  } else if ((event.key === 'Delete' || event.key === 'Backspace') && !inField && selectedId && onPieceKeys(event.target)) {
    event.preventDefault();
    deleteSelected(event.target);
  }
});

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => view.setTheme(darkQuery.matches);
darkQuery.addEventListener('change', applyTheme);
applyTheme();

view.canvas.tabIndex = 0;
view.canvas.setAttribute('role', 'application');
view.canvas.setAttribute('aria-roledescription', '3D view');
for (const toggle of PANE_TOGGLES) setPaneHidden(toggle, loadPaneHidden(toggle.dataset.pane));
setCutView(cutView);
render();
setPotato(loadPotato());
if (saved.error) showUnreadableSave(saved.error, saved.kept);
else persist();

function showUnreadableSave(reason, kept) {
  const copy = kept
    ? 'A copy of it is kept in this browser, and the example bookshelf is shown instead.'
    : 'A copy of it could not be kept in this browser, so it may be replaced when you change the project. The example bookshelf is shown instead.';
  $('save-state').textContent = 'Saved project could not be opened';
  $('save-state').classList.add('failed');
  $('file-error').textContent = `The project saved in this browser could not be opened. ${reason} ${copy}`;
  $('file-error').hidden = false;
}
window.woodworkingPlanner = { get project() { return project; }, select, framesDrawn: () => view.framesDrawn(), drawn: () => view.drawn() };

if ('serviceWorker' in navigator && isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch((error) => console.warn('Working offline is not available:', error));
}

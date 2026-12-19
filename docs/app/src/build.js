import { approx, dims, len, lenUnit, massText, nailSize, screwSize, unitName } from './format.js';
import { blank, bounds, cutParts, cutSize, pieceVolume } from './model.js';
import { FACES, HINGE_TYPES, cutAllowances, drivenFrom, fixes, hardwareList, movesOn, piecesInTheWay, pinHoleDepth } from './joints.js';
import { preparation } from './prepare.js';

const PLACED_ON = new Set(['shelfPins', 'rests']);
const SKIN_PARTNERS = 2;
const SKIN_RATIO = 2;
const nameOf = (part) => part?.name || 'Unnamed';
const SAME_PLACE_MM = 1;
const SAME_PLACE_SHARE = 0.03;
const SAID_ONCE_FROM = 3;
const SIDES = { x: ['left', 'right'], y: ['lower', 'upper'], z: ['back', 'front'] };
const COUNTED_FROM = { x: 'left', y: 'bottom', z: 'back' };
const DRIVEN_FROM = { '-x': 'the left', '+x': 'the right', '-y': 'below', '+y': 'above', '-z': 'the back', '+z': 'the front' };
const TELLING_AXES = [['x'], ['y'], ['z'], ['y', 'x'], ['z', 'x'], ['y', 'z'], ['y', 'z', 'x']];

function placeWords(parts) {
  const boxes = new Map(parts.map((part) => [part.id, bounds(part)]));
  const middle = (part, axis) => (boxes.get(part.id).min[axis] + boxes.get(part.id).max[axis]) / 2;
  const sorted = Object.fromEntries(Object.keys(SIDES).map((axis) => [axis, parts.map((part) => middle(part, axis)).sort((a, b) => a - b)]));
  const widest = Math.max(...Object.values(sorted).map((middles) => middles.at(-1) - middles[0]));
  return (
    tellingPlaces(parts, middle, sorted, Math.max(SAME_PLACE_MM, widest * SAME_PLACE_SHARE)) ??
    tellingPlaces(parts, middle, sorted, SAME_PLACE_MM) ??
    parts.map((_, index) => ({ full: `${index + 1} of ${parts.length}`, short: `${index + 1} of ${parts.length}`, counted: [] }))
  );
}

function tellingPlaces(parts, middle, sorted, samePlace) {
  const words = {};
  const spread = {};
  for (const axis of Object.keys(SIDES)) {
    const levels = sorted[axis].filter((at, index, all) => index === 0 || at - all[index - 1] > samePlace);
    spread[axis] = Math.round(levels.at(-1) - levels[0]);
    words[axis] = (part) => {
      if (levels.length === 1) return null;
      const level = levels.findLastIndex((at) => at <= middle(part, axis));
      if (levels.length === 2) return { say: SIDES[axis][level] };
      return { say: `${level + 1} of ${levels.length}`, from: COUNTED_FROM[axis] };
    };
  }
  const describe = (axes) =>
    parts.map((part) => {
      const said = axes.map((axis) => words[axis](part)).filter(Boolean);
      const counted = said.filter((word) => word.from).map((word) => word.from);
      const between = counted.length ? ', ' : ' ';
      return { full: said.map((word) => (word.from ? `${word.say} from the ${word.from}` : word.say)).join(between), short: said.map((word) => word.say).join(between), counted };
    });
  const reach = (axes) => axes.reduce((sum, axis) => sum + spread[axis], 0);
  return [...TELLING_AXES]
    .sort((a, b) => a.length - b.length || reach(b) - reach(a))
    .map(describe)
    .find((places) => places.every((place) => place.full) && new Set(places.map((place) => place.full)).size === parts.length);
}

function toldApart(parts) {
  const alike = new Map();
  for (const part of parts) alike.set(nameOf(part), [...(alike.get(nameOf(part)) ?? []), part]);
  const places = new Map();
  for (const group of alike.values()) if (group.length > 1) placeWords(group).forEach((place, index) => places.set(group[index].id, place));
  return parts.map((part) => {
    const sharedName = nameOf(part);
    const place = places.get(part.id);
    return {
      ...part,
      name: place ? `${sharedName} (${place.full})` : sharedName,
      shortName: place ? `${sharedName} (${place.short})` : sharedName,
      counted: place?.counted ?? [],
      sharedName,
      alike: alike.get(sharedName).length,
    };
  });
}

function countedFrom(pieces) {
  const directions = new Map(pieces.filter((piece) => piece.alike > 1).map((piece) => [piece.sharedName, piece.counted.map((side) => `from the ${side}`).join(', then ')]));
  const counted = [...directions].filter(([, said]) => said);
  if (!counted.length) return '';
  if (new Set(directions.values()).size === 1) return `Counted ${counted[0][1]}`;
  return counted.map(([name, said]) => `${name} counted ${said}`).join('; ');
}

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

function lowFirst(byId) {
  return (a, b) => {
    const [one, two] = [bounds(byId.get(a)).min, bounds(byId.get(b)).min];
    return one.y - two.y || one.x - two.x || one.z - two.z;
  };
}

function sizeKey(part, allowances) {
  const size = cutSize(part, allowances.get(part.id));
  return [part.shape, part.species, size.length, size.width, size.thickness, size.diameter, size.dowelDiameter].join('|');
}

function coveredIn(batches, screwed, inTheWay) {
  const at = new Map(batches.flatMap((batch, index) => batch.map((id) => [id, index])));
  return screwed.filter((joint) => inTheWay.get(joint.id).some((id) => at.get(id) <= Math.max(at.get(joint.part), at.get(joint.to))));
}

function clearOrder(ids, joints, byId, allowances, inTheWay) {
  const facts = groupFacts(ids, joints, byId, allowances, inTheWay);
  const orderFrom = (start) => {
    const batches = groupOrder(facts, start);
    return { batches, covered: coveredIn(batches, facts.screwed, inTheWay) };
  };
  const usual = orderFrom(facts.ranked.find((id) => !facts.last.has(id)) ?? facts.ranked[0]);
  let best = usual;
  for (const start of new Set(usual.covered.flatMap((joint) => [joint.part, joint.to]))) {
    if (!best.covered.length) break;
    const one = orderFrom(start);
    if (one.covered.length < best.covered.length) best = one;
  }
  return best.batches;
}

function sidesWithout(left, partners) {
  const sides = new Map();
  for (const first of partners.keys()) {
    if (first === left || sides.has(first)) continue;
    const reached = new Set([first]);
    for (const id of reached) for (const other of partners.get(id).keys()) if (other !== left) reached.add(other);
    for (const id of reached) sides.set(id, first);
  }
  return sides;
}

function groupFacts(ids, joints, byId, allowances, inTheWay) {
  const partners = new Map(ids.map((id) => [id, new Map()]));
  const inside = joints.filter((joint) => partners.has(joint.part) && partners.has(joint.to) && joint.part !== joint.to);
  for (const joint of inside.filter(fixes)) {
    partners.get(joint.part).set(joint.to, joint.kind);
    partners.get(joint.to).set(joint.part, joint.kind);
  }
  const each = (read) => new Map(ids.map((id) => [id, read(id)]));
  const thickness = each((id) => blank(byId.get(id)).thickness);
  const volume = each((id) => pieceVolume(byId.get(id)));
  const structural = each((id) => [...partners.get(id).values()].filter((kind) => !PLACED_ON.has(kind)).length);
  const lastOfAll = (id) => {
    const links = [...partners.get(id)];
    if (links.length && links.every(([, kind]) => PLACED_ON.has(kind))) return true;
    return links.length >= SKIN_PARTNERS && links.every(([other]) => thickness.get(id) * SKIN_RATIO <= thickness.get(other));
  };
  const low = lowFirst(byId);
  const screwed = inside.filter((joint) => inTheWay.has(joint.id));
  const covers = new Map();
  for (const joint of screwed) for (const id of inTheWay.get(joint.id)) if (partners.has(id)) covers.set(id, [...(covers.get(id) ?? []), joint]);
  return {
    partners,
    low,
    screwed,
    covers,
    sides: new Map([...covers.keys()].map((id) => [id, sidesWithout(id, partners)])),
    sizes: each((id) => sizeKey(byId.get(id), allowances)),
    last: new Set(ids.filter(lastOfAll)),
    ranked: [...ids].sort((a, b) => structural.get(b) - structural.get(a) || volume.get(b) - volume.get(a) || low(a, b)),
  };
}

function groupOrder({ partners, low, covers, sides, sizes, last, ranked }, start) {
  const built = new Set();
  const done = new Map(ranked.map((id) => [id, []]));
  const signatures = new Map();
  const build = (id) => {
    built.add(id);
    for (const [other, kind] of partners.get(id)) {
      done.get(other).push(`${kind}:${sizes.get(id)}`);
      signatures.delete(other);
    }
  };
  const signature = (id) => {
    if (!signatures.has(id)) signatures.set(id, `${sizes.get(id)}#${done.get(id).sort().join(',')}`);
    return signatures.get(id);
  };
  const reachable = new Map(
    [...covers].map(([id, joints]) => {
      const side = sides.get(id);
      return [id, joints.filter((joint) => side.get(joint.part) === side.get(start) && side.get(joint.to) === side.get(start))];
    }),
  );
  const closesOff = (id) => (reachable.get(id) ?? []).filter((joint) => !(built.has(joint.part) && built.has(joint.to))).length;
  build(start);
  const batches = [[start]];
  while (built.size < ranked.length) {
    const begun = ranked.filter((id) => !built.has(id) && done.get(id).length > 0);
    const ready = begun.filter((id) => !last.has(id) || done.get(id).length === partners.get(id).size);
    const candidates = (ready.length ? ready : begun).sort((a, b) => done.get(b).length - done.get(a).length);
    const alike = new Map();
    for (const id of candidates) {
      const key = signature(id);
      if (!alike.has(key)) alike.set(key, []);
      alike.get(key).push({ id, closes: closesOff(id) });
    }
    const sets = [...alike.values()];
    const least = Math.min(...sets.flat().map((one) => one.closes));
    const next = sets.find((set) => set.every((one) => one.closes === least)) ?? sets.find((set) => set.some((one) => one.closes === least));
    const batch = next
      .filter((one) => one.closes === least)
      .map((one) => one.id)
      .sort(low);
    batch.forEach(build);
    batches.push(batch);
  }
  return batches;
}

function clearRoots(roots, piecesOf, joints, inTheWay) {
  if (!inTheWay.size) return roots;
  const rootOf = new Map(roots.flatMap((root) => piecesOf(root).map((id) => [id, root])));
  const covers = new Map(roots.map((root) => [root, []]));
  for (const joint of joints) {
    const own = rootOf.get(joint.part);
    if (own === undefined) continue;
    for (const root of new Set(inTheWay.get(joint.id)?.map((id) => rootOf.get(id)))) if (root !== undefined && root !== own) covers.get(root).push(own);
  }
  const left = new Set(roots);
  const order = [];
  while (left.size) {
    const waiting = [...left];
    const closes = waiting.map((root) => covers.get(root).filter((own) => left.has(own)).length);
    const next = waiting[closes.indexOf(Math.min(...closes))];
    left.delete(next);
    order.push(next);
  }
  return order;
}

function structure(project) {
  const parts = cutParts(project.parts);
  const byId = new Map(toldApart(parts).map((part) => [part.id, part]));
  const joints = (project.joints ?? []).filter((joint) => byId.has(joint.part) && byId.has(joint.to));
  const groups = unionFind();
  for (const part of parts) groups.find(part.id);
  for (const joint of joints) if (fixes(joint)) groups.union(joint.part, joint.to);
  const members = new Map();
  for (const part of parts) {
    const group = groups.find(part.id);
    if (!members.has(group)) members.set(group, []);
    members.get(group).push(part.id);
  }
  const hangs = new Map();
  for (const joint of joints) {
    if (!movesOn(joint)) continue;
    const [leaf, frame] = [groups.find(joint.part), groups.find(joint.to)];
    if (leaf === frame || hangs.has(leaf)) continue;
    hangs.set(leaf, frame);
  }
  for (const [leaf] of hangs) {
    const seen = new Set([leaf]);
    for (let up = hangs.get(leaf); up !== undefined; up = hangs.get(up)) {
      if (seen.has(up)) {
        hangs.delete(leaf);
        break;
      }
      seen.add(up);
    }
  }
  return { parts, byId, joints, groups, members, hangs };
}

function stepList(project) {
  const { byId, joints, members, hangs } = structure(project);
  const inTheWay = piecesInTheWay(project);
  const ordering = ordersAroundScrews(project) ? inTheWay : new Map();
  const allowances = cutAllowances(project, { gaps: false });
  const low = lowFirst(byId);
  const firstOf = (group) => [...members.get(group)].sort(low)[0];
  const roots = [...members.keys()]
    .filter((group) => !hangs.has(group))
    .sort((a, b) => members.get(b).length - members.get(a).length || low(firstOf(a), firstOf(b)));
  const children = (frame) =>
    [...hangs]
      .filter(([, up]) => up === frame)
      .map(([leaf]) => leaf)
      .sort((a, b) => low(firstOf(a), firstOf(b)));
  const steps = [];
  const assembly = new Set();
  const placeGroup = (group) => {
    for (const batch of clearOrder(members.get(group), joints, byId, allowances, ordering)) {
      batch.forEach((id) => assembly.add(id));
      steps.push({ adds: batch, shown: [...assembly], bench: null });
    }
  };
  const hangKey = (group) => {
    const ids = members.get(group);
    if (ids.length > 1) return null;
    const kinds = joints
      .filter((joint) => movesOn(joint) && (joint.part === ids[0] || joint.to === ids[0]))
      .map((joint) => joint.kind)
      .sort();
    return `${sizeKey(byId.get(ids[0]), allowances)}#${kinds.join(',')}`;
  };
  const hangAll = (leaves) => {
    if (!leaves.length) return;
    const runs = [];
    for (const leaf of leaves) {
      const key = hangKey(leaf);
      const run = key !== null && runs.find((one) => one.key === key);
      if (run) run.leaves.push(leaf);
      else runs.push({ key, leaves: [leaf] });
    }
    for (const { leaves: together } of runs) {
      for (const leaf of together) {
        const ids = members.get(leaf);
        if (ids.length < 2) continue;
        const bench = [];
        const batches = clearOrder(ids, joints, byId, allowances, ordering);
        const name = nameOf(byId.get(batches[0][0]));
        for (const batch of batches) {
          bench.push(...batch);
          steps.push({ adds: batch, shown: [...bench], bench: name, track: leaf });
        }
      }
      const adds = together.flatMap((leaf) => members.get(leaf));
      adds.forEach((id) => assembly.add(id));
      const fresh = together.filter((leaf) => members.get(leaf).length === 1).flatMap((leaf) => members.get(leaf));
      steps.push({ adds, fresh, shown: [...assembly], bench: null, hang: true });
    }
    hangAll(runs.flatMap((run) => run.leaves).flatMap(children));
  };
  const touched = new Set(joints.flatMap((joint) => [joint.part, joint.to]));
  const loose = (group) => members.get(group).length === 1 && !touched.has(members.get(group)[0]);
  const withHung = (group) => [...members.get(group), ...children(group).flatMap(withHung)];
  for (const root of clearRoots(roots.filter((group) => !loose(group)), withHung, joints, ordering)) {
    placeGroup(root);
    hangAll(children(root));
  }
  const alike = new Map();
  for (const root of roots.filter(loose)) {
    const id = members.get(root)[0];
    const key = sizeKey(byId.get(id), allowances);
    alike.set(key, [...(alike.get(key) ?? []), id]);
  }
  for (const ids of alike.values()) {
    ids.forEach((id) => assembly.add(id));
    steps.push({ adds: ids, shown: [...assembly], bench: null, loose: true });
  }
  const { moved, shifts } = applyMoves(steps, project.buildMoves ?? {});
  const used = new Set();
  for (const step of moved) {
    const present = new Set(step.shown);
    step.joints = joints.filter((joint) => !used.has(joint.id) && present.has(joint.part) && present.has(joint.to));
    step.joints.forEach((joint) => used.add(joint.id));
    step.inTheWay = new Map(step.joints.map((joint) => [joint.id, (inTheWay.get(joint.id) ?? []).filter((id) => present.has(id))]));
    step.driven = new Map(step.joints.map((joint) => [joint.id, drivenFrom(project, joint)]));
  }
  return { steps: moved, byId, shifts };
}

const movedPieces = ({ parts, buildMoves = {} }) => parts.filter(({ id }) => buildMoves[id]);
const ordersAroundScrews = (project) => Boolean(project.aroundScrews) || !movedPieces(project).length;

export function withBuildMoves(project, moves) {
  const { buildMoves, aroundScrews, ...rest } = project;
  if (!Object.keys(moves).length) return rest;
  return { ...rest, buildMoves: moves, ...(ordersAroundScrews(project) && { aroundScrews: true }) };
}

const trackOf = (step) => step.track ?? '';

function applyMoves(steps, moves) {
  const home = new Map();
  steps.forEach((step, index) => (step.fresh ?? step.adds).forEach((id) => home.has(id) || home.set(id, index)));
  const tracks = new Map();
  steps.forEach((step, index) => tracks.set(trackOf(step), [...(tracks.get(trackOf(step)) ?? []), index]));
  const placed = steps.map((step) => ({ ...step, adds: [...step.adds], fresh: step.fresh && [...step.fresh] }));
  const targets = new Map();
  for (const [id, at] of home) {
    const line = tracks.get(trackOf(steps[at]));
    const position = line.indexOf(at);
    const target = Math.max(0, Math.min(line.length - 1, position + (moves[id] ?? 0)));
    targets.set(id, { line, position, target });
    if (target === position) continue;
    const from = placed[at];
    const to = placed[line[target]];
    from.adds = from.adds.filter((one) => one !== id);
    if (from.fresh) from.fresh = from.fresh.filter((one) => one !== id);
    to.adds.push(id);
    if (to.fresh) to.fresh.push(id);
  }
  const shifts = new Map();
  for (const [id, { line, position, target }] of targets) {
    const stops = line.map((_, index) => index).filter((index) => index === position || placed[line[index]].adds.length > 0);
    const before = stops.filter((index) => index < target).at(-1);
    const after = stops.find((index) => index > target);
    shifts.set(id, {
      by: target - position,
      earlierBy: before === undefined ? null : before - position,
      laterBy: after === undefined ? null : after - position,
      earlier: before !== undefined,
      later: after !== undefined,
    });
  }
  const moved = placed.filter((step) => step.adds.length > 0);
  const assembly = [];
  const benches = new Map();
  for (const step of moved) {
    if (step.bench) {
      const bench = [...(benches.get(step.track) ?? []), ...step.adds];
      benches.set(step.track, bench);
      step.shown = bench;
    } else {
      assembly.push(...step.adds.filter((id) => !assembly.includes(id)));
      step.shown = [...assembly];
    }
  }
  return { moved, shifts };
}

const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

function sayPieces(ids, byId) {
  const pieces = ids.map((id) => byId.get(id));
  const said = pieces.map((piece) => {
    const together = pieces.filter((other) => other.sharedName === piece.sharedName).length;
    return together >= SAID_ONCE_FROM && together === piece.alike ? `the ${together} ${piece.sharedName} pieces` : nameOf(piece);
  });
  return { said: listed([...new Set(said)]), many: ids.length > 1 };
}

function drivenText(joint, driven, parts, tos) {
  if (!driven) return '';
  const [through, into] = driven.through === joint.part ? [parts, tos] : [tos, parts];
  if (joint.kind === 'pocketScrews') return `, with the pockets on the ${FACES[driven.face].toLowerCase()} of ${through.many && !into.many ? 'each of them' : through.said}`;
  const way = through.many && !into.many ? `each of them into ${into.said}` : through.said;
  return `, from ${DRIVEN_FROM[driven.face]} through ${way}`;
}

function jointLine(joint, driven, parts, tos) {
  const { said: part, many: manyParts } = parts;
  const { said: to, many: manyTos } = tos;
  const each = manyParts || manyTos ? ' each' : '';
  const verb = (word) => (joint.glued ? `Glue and ${word}` : word[0].toUpperCase() + word.slice(1));
  const screwed = (count, noun, diameter, length) => `${plural(count, noun)} ${screwSize(diameter, length)}${each}`;
  switch (joint.kind) {
    case 'screws':
      return `${verb('screw')} ${part} to ${to} with ${screwed(joint.count, 'screw', joint.diameter, joint.length)}${drivenText(joint, driven, parts, tos)}.`;
    case 'pocketScrews':
      return `${verb('pocket-screw')} ${part} to ${to} with ${screwed(joint.count, 'pocket screw', joint.diameter, joint.length)}${drivenText(joint, driven, parts, tos)}.`;
    case 'nails':
      return `${verb('nail')} ${part} to ${to} with ${plural(joint.count, 'nail')} ${nailSize(joint.diameter, joint.length)}${each}${drivenText(joint, driven, parts, tos)}.`;
    case 'glue':
      return `Glue ${part} to ${to} and clamp until the glue sets.`;
    case 'rests':
      return `Set ${part} on ${to}. ${manyParts ? 'They are' : 'It is'} not fixed.`;
    case 'bracket':
      return `${verb('fix')} ${part} to ${to} with ${plural(joint.count, 'angle bracket')}${each}, ${screwed(joint.screwsEach, 'screw', joint.screwDiameter, joint.screwLength).replace(/ each$/, '')} in each bracket.`;
    case 'mendingPlate':
      return `${verb('join')} ${part} to ${to} with ${plural(joint.count, 'mending plate')}${each}.`;
    case 'cornerPlate':
      return `${verb('join')} ${part} to ${to} with a corner plate${each}.`;
    case 'dado':
      return `${joint.glued ? 'Glue' : 'Fit'} ${part} into the ${lenUnit(joint.depth)} deep dado in ${to}.`;
    case 'tenon':
      return `${joint.glued ? 'Glue' : 'Fit'} the tenon on ${part} into the mortise in ${to}.`;
    case 'dowels':
      return `${joint.glued ? 'Glue' : 'Join'} ${part} to ${to} with ${plural(joint.count, 'dowel')} ${dims([joint.diameter, joint.length], '⌀')} ${unitName()}${each}.`;
    case 'shelfPins': {
      const pins = `${plural(joint.count, 'shelf pin')} ${dims([joint.diameter], '⌀')} ${unitName()}`;
      if (manyParts) return `Push ${pins} into ${to} under each of ${part}, then set them on the pins.`;
      return `Push ${pins} into ${manyTos ? `each of ${to}` : to}, then set ${part} on them.`;
    }
    case 'hinge': {
      const kind = HINGE_TYPES[joint.hingeType].split(' ')[0].toLowerCase();
      return `Hang ${part} on ${to} with ${joint.count === 1 ? `a ${kind} hinge` : plural(joint.count, `${kind} hinge`)}${each}.`;
    }
    case 'runner':
      return `Fit a pair of drawer runners ${lenUnit(joint.length)}, rated ${massText(joint.load)}, and slide ${part} into ${to}.`;
    case 'magnet':
      return `Fit ${joint.count === 1 ? 'a magnetic catch' : plural(joint.count, 'magnetic catch', 'magnetic catches')} to hold ${part} shut against ${to}${each}.`;
    default:
      return `Join ${part} to ${to}.`;
  }
}

const BLANK = { said: '\u0000', many: false };

function inTheWayLine(joint, ids, { said, many }) {
  return ids.length ? [`${said} ${many ? 'are' : 'is'} in the way of these ${joint.kind === 'nails' ? 'nails' : 'screws'}. Fit them before ${said}.`] : [];
}

function mergeLines({ joints, driven, inTheWay }, byId, added) {
  const say = (ids) => sayPieces(ids, byId);
  const rows = joints.map((joint) => ({ joint, parts: [joint.part], tos: [joint.to] }));
  const lineOf = (joint, parts, tos) => jointLine(joint, driven.get(joint.id), parts, tos);
  const merge = (list, side, across) => {
    const kept = new Map();
    for (const row of list) {
      const blanked = side === 'parts' ? lineOf(row.joint, BLANK, say(row.tos)) : lineOf(row.joint, say(row.parts), BLANK);
      const fixedEnd = side === 'parts' ? row.tos : row.parts;
      const key = `${blanked}|${inTheWay.get(row.joint.id).join()}|${fixedEnd.join()}${across(row) ? '' : `|${row[side].join()}`}`;
      const one = kept.get(key);
      if (one) one[side].push(...row[side].filter((id) => !one[side].includes(id)));
      else kept.set(key, { ...row, [side]: [...row[side]] });
    }
    return [...kept.values()];
  };
  const fresh = (ids) => ids.every((id) => added.has(id));
  let merged = merge(rows, 'parts', (row) => fresh(row.parts));
  merged = merge(merged, 'tos', (row) => fresh(row.tos) || row.parts.length === 1);
  return merged.flatMap((row) => {
    const covering = inTheWay.get(row.joint.id);
    return [lineOf(row.joint, say(row.parts), say(row.tos)), ...inTheWayLine(row.joint, covering, say(covering))];
  });
}

function instructions(step, byId) {
  const lines = mergeLines(step, byId, new Set(step.adds));
  if (lines.length) return lines;
  const names = sayPieces(step.adds, byId).said;
  if (step.loose) {
    const they = step.adds.length > 1 ? ['They are', 'they are'] : ['It is', 'it is'];
    return [`Place ${names}. ${they[0]} not joined to anything yet: join ${they[1] === 'it is' ? 'it' : 'them'} to the pieces ${they[1] === 'it is' ? 'it touches' : 'they touch'} in the edit panel, and this step says how.`];
  }
  return [step.bench ? `Take ${names}.` : `Lay ${names} on a flat, clean surface.`];
}

const DRILL = 'Drill/driver';
const SCREWED = ['screws', 'pocketScrews', 'bracket', 'mendingPlate', 'cornerPlate', 'magnet', 'runner', 'hinge'];

function preparingTools(project, joint) {
  const bit = `Drill bit ${dims([joint.diameter], '⌀')} ${unitName()} with a depth stop`;
  if (joint.kind === 'shelfPins') {
    const depth = pinHoleDepth(project, joint);
    return [DRILL, `${bit} at ${approx([depth])}${lenUnit(depth)}`];
  }
  if (joint.kind === 'dowels') return [DRILL, bit, 'Dowel jig'];
  if (joint.kind === 'pocketScrews') return [DRILL, 'Pocket-hole jig'];
  if (joint.kind === 'dado') return ['Router or table saw for the dado'];
  if (joint.kind === 'tenon') return ['Tenon saw', 'Chisel'];
  return [];
}

function fittingTools(joint) {
  const tools = [];
  if (SCREWED.includes(joint.kind)) tools.push(DRILL);
  if (joint.kind === 'screws') tools.push('Countersink bit');
  if (joint.kind === 'nails') tools.push('Hammer');
  if (joint.kind === 'hinge' && joint.hingeType === 'concealed') tools.push('Forstner bit ⌀35 mm');
  if (joint.kind === 'glue' || joint.glued) tools.push('Clamps');
  return tools;
}

function toolsFor(project, joints, prepared) {
  return [...new Set(joints.flatMap((joint) => [...(prepared.has(joint.id) ? [] : preparingTools(project, joint)), ...fittingTools(joint)]))];
}

function preparationStep(project, { entries, intro, tally, pieces, used }) {
  const byId = new Map(project.joints.map((joint) => [joint.id, joint]));
  return {
    prep: { entries, tally },
    adds: [],
    names: [],
    shown: pieces,
    bench: null,
    hang: false,
    joints: [],
    lines: [intro],
    pieces: [],
    countedFrom: '',
    hardware: [],
    tools: [...new Set([...used].flatMap((id) => preparingTools(project, byId.get(id))))],
  };
}

export function buildSteps(project) {
  const { steps, byId, shifts } = stepList(project);
  const allowances = cutAllowances(project);
  const prepared = preparation(project, lowFirst(byId), (ids) => sayPieces(ids, byId));
  const assembly = steps.map((step) => {
    const pieces = (step.fresh ?? step.adds).map((id) => byId.get(id));
    return {
      adds: step.adds,
      names: step.adds.map((id) => nameOf(byId.get(id))),
      shown: step.shown,
      bench: step.bench,
      hang: Boolean(step.hang),
      joints: step.joints.map((joint) => joint.id),
      lines: instructions(step, byId),
      pieces: pieces.map((piece) => ({ id: piece.id, name: piece.name, shortName: piece.shortName, cut: cutSize(piece, allowances.get(piece.id)), move: shifts.get(piece.id) })),
      countedFrom: countedFrom(pieces),
      hardware: hardwareList({ ...project, joints: step.joints }),
      tools: toolsFor(project, step.joints, prepared.joints),
    };
  });
  const first = prepared.entries.length ? [preparationStep(project, prepared)] : [];
  return [...first, ...assembly].map((step, index) => ({ number: index + 1, ...step }));
}

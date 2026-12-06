import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serialize, starterProject } from '../docs/app/src/project.js';
import { fileName, loadPaneHidden, loadSaved, loadUnits, savePaneHidden, saveUnits, startingUnits } from '../docs/app/src/storage.js';

const KEY = 'woodworking-planner:project';
const UNREADABLE_KEY = 'woodworking-planner:unreadable-project';

function fakeStorage(entries = {}) {
  const store = new Map(Object.entries(entries));
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  };
  return store;
}

test('file names drop accents and spell out letters that have no accent to drop', () => {
  assert.equal(fileName({ name: 'Półka' }), 'polka.woodplan.json');
  assert.equal(fileName({ name: 'ŁÓDŹ' }), 'lodz.woodplan.json');
  assert.equal(fileName({ name: 'Bord på føtter' }), 'bord-pa-fotter.woodplan.json');
  assert.equal(fileName({ name: 'Đồ gỗ' }), 'do-go.woodplan.json');
  assert.equal(fileName({ name: 'Großes Regal' }), 'grosses-regal.woodplan.json');
  assert.equal(fileName({ name: 'Café crème' }), 'cafe-creme.woodplan.json');
  assert.equal(fileName({ name: '書棚' }), 'project.woodplan.json');
});

test('a readable save loads, and an empty browser loads nothing', () => {
  fakeStorage({ [KEY]: serialize(starterProject()) });
  const loaded = loadSaved();
  assert.equal(loaded.error, null);
  assert.equal(loaded.project.name, 'Small bookshelf');
  fakeStorage();
  assert.deepEqual(loadSaved(), { project: null, error: null });
});

test('an unreadable save is reported and kept, not dropped', () => {
  const text = '{"format":"woodworking-planner","version":99,"parts":[]}';
  const store = fakeStorage({ [KEY]: text });
  const loaded = loadSaved();
  assert.equal(loaded.project, null);
  assert.match(loaded.error, /newer version/);
  assert.equal(store.get(KEY), text);
  assert.equal(store.get(UNREADABLE_KEY), text);
});

test('an unreadable save says whether its copy was kept', () => {
  const text = '{"format":"woodworking-planner","version":99,"parts":[]}';
  fakeStorage({ [KEY]: text });
  assert.equal(loadSaved().kept, true);
  const store = fakeStorage({ [KEY]: text });
  globalThis.localStorage.setItem = () => {
    throw new Error('full');
  };
  const loaded = loadSaved();
  assert.equal(loaded.kept, false);
  assert.match(loaded.error, /newer version/);
  assert.equal(store.get(KEY), text);
});

test('the unit is remembered per browser and anything else reads as no choice made', () => {
  const store = fakeStorage();
  assert.equal(loadUnits(), null);
  saveUnits('in16');
  assert.equal(store.get('woodworking-planner:units'), 'in16');
  assert.equal(loadUnits(), 'in16');
  fakeStorage({ 'woodworking-planner:units': 'furlongs' });
  assert.equal(loadUnits(), null);
  globalThis.localStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(loadUnits(), null);
  assert.doesNotThrow(() => saveUnits('in32'));
});

test('a browser set to US English or US Spanish starts in inches, any other in millimetres', () => {
  for (const language of ['en-US', 'es-US', 'en-us', 'ES-us', 'en-Latn-US', 'es-US-u-ca-gregory']) assert.equal(startingUnits(language), 'in16', language);
  for (const language of ['en-GB', 'en', 'pl-PL', 'en-CA', 'vi-US', 'zh-Hans-US', 'haw-US', 'es-419', 'es', undefined]) assert.equal(startingUnits(language), 'mm', String(language));
});

test('each hidden pane is remembered per browser on its own, and a pane never hidden reads as shown', () => {
  const store = fakeStorage();
  for (const pane of ['parts', 'edit', 'cut']) assert.equal(loadPaneHidden(pane), false, pane);
  savePaneHidden('cut', true);
  assert.equal(store.get('woodworking-planner:hide-cut'), 'on');
  assert.deepEqual(['parts', 'edit', 'cut'].map(loadPaneHidden), [false, false, true]);
  savePaneHidden('parts', true);
  savePaneHidden('cut', false);
  assert.equal(store.get('woodworking-planner:hide-cut'), 'off');
  assert.deepEqual(['parts', 'edit', 'cut'].map(loadPaneHidden), [true, false, false]);
  fakeStorage({ 'woodworking-planner:hide-edit': 'yes' });
  assert.equal(loadPaneHidden('edit'), false);
  globalThis.localStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(loadPaneHidden('cut'), false);
  assert.doesNotThrow(() => savePaneHidden('cut', true));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {SCALE_KEY, normalizedScale, readScale, applyScale, updateViewport} from '../interface-scale.js';

test('scale has readable defaults and clamps corrupted stored values', () => {
  for (const value of [null, undefined, '', 'no', Infinity]) assert.equal(normalizedScale(value), 100);
  assert.equal(normalizedScale(70), 85);
  assert.equal(normalizedScale(200), 150);
  assert.equal(normalizedScale('125'), 125);
});

test('scale persists independently and restores without altering other preferences', () => {
  const values = new Map([['songs:lyrics-font', 'book']]);
  const storage = {getItem: k => values.get(k), setItem: (k,v) => values.set(k,v)};
  const properties = new Map();
  const root = {style: {setProperty: (k,v) => properties.set(k,v)}, dataset: {}};
  assert.equal(readScale(storage), 100);
  assert.equal(applyScale(root, storage, 125), 125);
  assert.equal(properties.get('--interface-scale'), '1.25');
  assert.equal(root.dataset.interfaceScale, '125');
  assert.equal(readScale(storage), 125);
  assert.equal(values.get(SCALE_KEY), '125');
  assert.equal(values.get('songs:lyrics-font'), 'book');
});

test('blocked storage does not prevent page scale or default rendering', () => {
  const storage = {getItem() {throw Error('blocked');}, setItem() {throw Error('blocked');}};
  const root = {style: {setProperty() {}}, dataset: {}};
  assert.equal(readScale(storage), 100);
  assert.equal(applyScale(root, storage, 150), 150);
  assert.equal(readScale(null), 100);
});

test('zoomed viewport exposes logical bounds and reflows again on rotation',()=>{
  const properties=new Map(),root={style:{setProperty:(k,v)=>properties.set(k,v)},dataset:{interfaceScale:'150'}};
  updateViewport(root,390,844);
  assert.equal(properties.get('--screen-height'),`${844/1.5}px`);
  assert.equal(root.dataset.layout,'compact');assert.equal(root.dataset.narrowViewport,'true');
  updateViewport(root,844,390);
  assert.equal(properties.get('--screen-height'),'260px');assert.equal(root.dataset.shortViewport,'true');assert.equal(root.dataset.narrowViewport,'false');
});

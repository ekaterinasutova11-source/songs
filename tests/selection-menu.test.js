import test from 'node:test';
import assert from 'node:assert/strict';
import {menuPosition} from '../selection-menu.js';

test('selection menu fits at both screen edges and flips below a top selection', () => {
  const screen = {left: 0, top: 0, width: 320, height: 640};
  const size = {width: 264, height: 54};
  assert.deepEqual(menuPosition({left: 0, width: 30, top: 4, bottom: 24}, size, screen), {left: 8, top: 32});
  assert.deepEqual(menuPosition({left: 290, width: 30, top: 600, bottom: 625}, size, screen), {left: 48, top: 538});
});

test('selection menu respects keyboard and panned/zoomed visible viewport', () => {
  const screen = {left: 20, top: 180, width: 360, height: 240};
  const p = menuPosition({left: 350, width: 30, top: 410, bottom: 440}, {width: 264, height: 54}, screen);
  assert.deepEqual(p, {left: 108, top: 348});
});

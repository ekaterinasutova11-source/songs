import test from 'node:test';
import assert from 'node:assert/strict';
import {textPalette,markerPalette,readableInk,contrast} from '../appearance.js';

test('twelve colors per palette form complete rows and remain readable in both themes',()=>{
  assert.equal(textPalette.length,12);assert.equal(markerPalette.length,12);
  const backgrounds=['#fdfafd','#eae1f1','#2e2838','#393044',...markerPalette.map(c=>c.hex)];
  for(const {hex} of [...textPalette,{hex:'#ffffff'},{hex:'#000000'}]) {
    for(const background of backgrounds) {
      assert(contrast(readableInk(hex,background),background)>=4.5,hex+' on '+background);
    }
  }
  assert.equal(readableInk('#123456','#abcdef'),'#123456');
});

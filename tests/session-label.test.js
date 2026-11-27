import test from 'node:test';
import assert from 'node:assert/strict';
import {sessionLabel} from '../session-label.js';
test('session labels describe browser and platform without inventing a device model',()=>{
 assert.equal(sessionLabel({client:'web',user_agent:'Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0'}),'Edge · Windows');
 assert.equal(sessionLabel({client:'web',user_agent:'Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130.0 Safari/537.36'}),'Chrome · Android');
 assert.equal(sessionLabel({client:'native',user_agent:'Dart/3.5 (dart:io)'}),'Сад звука · Android / iOS');
 assert.equal(sessionLabel({client:'web'}),'Браузер');
});

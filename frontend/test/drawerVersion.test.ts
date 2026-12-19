import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawerVersion } from '../src/updateState.ts';

// The drawer's line and the Updates page ask at different times. The line goes by
// whichever knows of the newer version.

const going = (running: string | null, ready: string | null, building: string | null = null) => ({ running, ready, building });

test('nothing is ready, so there is no line', () => {
  assert.equal(drawerVersion(null, going(null, null)), null);
  assert.equal(drawerVersion(null, going('1.3.1', null)), null);
});

test('the line has heard, and the Updates page has not been opened', () => {
  assert.equal(drawerVersion('1.3.2', going(null, null)), '1.3.2');
});

test('the Updates page found it first', () => {
  assert.equal(drawerVersion(null, going('1.3.1', '1.3.2')), '1.3.2');
});

test('the newer of the two, whoever knows it, and 1.10 is newer than 1.9', () => {
  assert.equal(drawerVersion('1.3.2', going('1.3.1', '1.3.3')), '1.3.3');
  assert.equal(drawerVersion('1.3.3', going('1.3.1', '1.3.2')), '1.3.3');
  assert.equal(drawerVersion('1.10.0', going('1.8.0', '1.9.0')), '1.10.0');
});

test('once the house is on it the line goes, though the line itself has not asked again', () => {
  assert.equal(drawerVersion('1.3.2', going('1.3.2', null)), null);
  assert.equal(drawerVersion('1.3.2', going('1.3.3', null)), null);
});

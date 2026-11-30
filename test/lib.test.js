// Unit tests for the pure helpers in lib.js (no ExifTool, jpegtran or photos needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.PHOTO_ROTATE_CONFIG = 'config.example.json';
const { classify, folderDate, csvLine, readCsv, appendCsv } = await import('../lib.js');

const photo = (o, pr, w, h, software = 'Ver.2.2') => ({ orientation: o, panRotation: pr, w, h, software });

test('upright camera original is ok', () => {
  assert.deepEqual(classify(photo(1, 1, 4000, 3000)), { action: 'ok', angle: 0, reason: '' });
});

test('Windows Photo Viewer pattern is fixed automatically, 90 degrees clockwise', () => {
  const k = classify(photo(1, 8, 4000, 3000, 'Microsoft Windows Photo Viewer 6.1'));
  assert.equal(k.action, 'auto');
  assert.equal(k.angle, 90);
});

test('the same tags without Windows Photo Viewer need review', () => {
  assert.equal(classify(photo(1, 8, 4000, 3000)).action, 'review');
});

test('Orientation tag decides the proposed angle', () => {
  assert.deepEqual([3, 6, 8].map(o => classify(photo(o, 1, 4000, 3000)).angle), [180, 90, 270]);
});

test('portrait pixels with a stale Panasonic tag: review, no rotation proposed', () => {
  const k = classify(photo(1, 8, 3000, 4000));
  assert.equal(k.action, 'review');
  assert.equal(k.angle, 0);
});

test('missing tags count as upright', () => {
  assert.equal(classify(photo('', '', 4000, 3000)).action, 'ok');
});

test('folderDate takes the leading ISO date', () => {
  assert.equal(folderDate('2024-07-14 Holiday'), '2024-07-14');
  assert.equal(folderDate('2024-07-14'), '2024-07-14');
  assert.equal(folderDate('Holiday 2024-07-14'), null);
});

test('csvLine quotes separators, quotes and newlines', () => {
  assert.equal(csvLine(['a', 'b;c', 'say "hi"', null, 3]), 'a;"b;c";"say ""hi""";;3\n');
});

test('appendCsv + readCsv round trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gpr-'));
  const file = path.join(dir, 'log.csv');
  try {
    appendCsv(file, ['path', 'note'], ['D:\\Pictures\\a;b.jpg', 'line1\nline2']);
    appendCsv(file, ['path', 'note'], ['c.jpg', '']);
    assert.deepEqual(readCsv(file), [
      { path: 'D:\\Pictures\\a;b.jpg', note: 'line1\nline2' },
      { path: 'c.jpg', note: '' },
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('readCsv of a missing file is empty', () => {
  assert.deepEqual(readCsv(path.join(os.tmpdir(), 'does-not-exist-gpr.csv')), []);
});

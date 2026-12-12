import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createCatalogue } from '../src/catalogue.js';

function freshCatalogue() {
  return createCatalogue(openDatabase(':memory:'));
}

test('lists only ready videos, newest first', () => {
  const catalogue = freshCatalogue();
  catalogue.addVideo({ title: 'Old', status: 'ready', videoFile: 'old.mp4', thumbnailFile: 'old.jpg', createdAt: '2026-01-01T10:00:00Z' });
  catalogue.addVideo({ title: 'Converting', status: 'converting', videoFile: null, thumbnailFile: 'c.jpg', createdAt: '2026-03-01T10:00:00Z' });
  catalogue.addVideo({ title: 'New', status: 'ready', videoFile: 'new.mp4', thumbnailFile: 'new.jpg', createdAt: '2026-02-01T10:00:00Z' });

  assert.deepEqual(catalogue.listReady().map(v => v.title), ['New', 'Old']);
});

test('finds a ready video by id, but not one still converting or missing', () => {
  const catalogue = freshCatalogue();
  const readyId = catalogue.addVideo({ title: 'Ready', description: 'Hello', status: 'ready', videoFile: 'r.mp4', thumbnailFile: 'r.jpg' });
  const busyId = catalogue.addVideo({ title: 'Busy', status: 'converting', thumbnailFile: 'b.jpg' });

  assert.equal(catalogue.findReady(readyId).title, 'Ready');
  assert.equal(catalogue.findReady(readyId).description, 'Hello');
  assert.equal(catalogue.findReady(busyId), null);
  assert.equal(catalogue.findReady(9999), null);
});

test('a video marked ready but without a converted file is not watchable', () => {
  const catalogue = freshCatalogue();
  const id = catalogue.addVideo({ title: 'Broken', status: 'ready', videoFile: null, thumbnailFile: 'x.jpg' });

  assert.deepEqual(catalogue.listReady(), []);
  assert.equal(catalogue.findReady(id), null);
});

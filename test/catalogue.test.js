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

test('a video moves uploaded → converting → ready and becomes watchable', () => {
  const catalogue = freshCatalogue();
  const id = catalogue.addVideo({ title: 'Trip', status: 'uploaded', originalFile: 'trip.mov', thumbnailFile: 't.jpg' });

  catalogue.markConverting(id);
  assert.equal(catalogue.find(id).status, 'converting');
  assert.equal(catalogue.findReady(id), null);

  catalogue.markReady(id, { videoFile: 'trip.mp4', durationSeconds: 61.5 });
  assert.equal(catalogue.findReady(id).videoFile, 'trip.mp4');
  assert.equal(catalogue.findReady(id).durationSeconds, 61.5);
});

test('a failed conversion keeps its error message and is not watchable', () => {
  const catalogue = freshCatalogue();
  const id = catalogue.addVideo({ title: 'Bad', status: 'converting', originalFile: 'bad.mov', thumbnailFile: 'b.jpg' });

  catalogue.markFailed(id, 'Invalid data found when processing input');

  assert.equal(catalogue.find(id).status, 'failed');
  assert.equal(catalogue.find(id).error, 'Invalid data found when processing input');
  assert.deepEqual(catalogue.listReady(), []);
});

test('the admin list shows every video, newest first; unfinished ones can be found for resuming', () => {
  const catalogue = freshCatalogue();
  catalogue.addVideo({ title: 'A', status: 'ready', videoFile: 'a.mp4', thumbnailFile: 'a.jpg', createdAt: '2026-01-01T00:00:00Z' });
  catalogue.addVideo({ title: 'B', status: 'converting', thumbnailFile: 'b.jpg', createdAt: '2026-01-02T00:00:00Z' });
  catalogue.addVideo({ title: 'C', status: 'uploaded', thumbnailFile: 'c.jpg', createdAt: '2026-01-03T00:00:00Z' });
  catalogue.addVideo({ title: 'D', status: 'failed', thumbnailFile: 'd.jpg', createdAt: '2026-01-04T00:00:00Z' });

  assert.deepEqual(catalogue.listAll().map(v => v.title), ['D', 'C', 'B', 'A']);
  assert.deepEqual(catalogue.listUnfinished().map(v => v.title), ['B', 'C']);
});

test('editing changes title, description and language only', () => {
  const catalogue = freshCatalogue();
  const id = catalogue.addVideo({ title: 'Old', description: 'old', status: 'ready', videoFile: 'v.mp4', thumbnailFile: 'v.jpg' });

  catalogue.update(id, { title: 'New', description: 'new text', language: 'ar' });

  const v = catalogue.find(id);
  assert.deepEqual([v.title, v.description, v.language, v.status, v.videoFile], ['New', 'new text', 'ar', 'ready', 'v.mp4']);
});

test('removing a video returns it (so its files can be deleted) and forgets it', () => {
  const catalogue = freshCatalogue();
  const id = catalogue.addVideo({ title: 'Gone', status: 'ready', originalFile: 'g.mov', videoFile: 'g.mp4', thumbnailFile: 'g.jpg' });

  const removed = catalogue.remove(id);

  assert.deepEqual([removed.originalFile, removed.videoFile, removed.thumbnailFile], ['g.mov', 'g.mp4', 'g.jpg']);
  assert.equal(catalogue.find(id), null);
  assert.equal(catalogue.remove(id), null);
});

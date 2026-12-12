import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.js';
import { createCatalogue } from '../src/catalogue.js';
import { createConversionQueue } from '../src/conversion-queue.js';

function setup(convert) {
  const catalogue = createCatalogue(openDatabase(':memory:'));
  const queue = createConversionQueue({ catalogue, convert, log: () => {} });
  return { catalogue, queue };
}

const upload = (catalogue, title) =>
  catalogue.addVideo({ title, status: 'uploaded', originalFile: `${title}.mov`, thumbnailFile: `${title}.jpg` });

test('converts uploads one at a time, in order, and marks them ready', async () => {
  const events = [];
  let running = 0;
  const { catalogue, queue } = setup(async video => {
    running++;
    assert.equal(running, 1, 'never two conversions at once');
    events.push(`start ${video.title} (${catalogue.find(video.id).status})`);
    await new Promise(r => setTimeout(r, 20));
    running--;
    return { videoFile: `${video.title}.mp4`, durationSeconds: 10 };
  });

  const a = upload(catalogue, 'a');
  const b = upload(catalogue, 'b');
  queue.enqueue(a);
  queue.enqueue(b);
  await queue.idle();

  assert.deepEqual(events, ['start a (converting)', 'start b (converting)']);
  assert.equal(catalogue.findReady(a).videoFile, 'a.mp4');
  assert.equal(catalogue.findReady(b).videoFile, 'b.mp4');
});

test('a failed conversion is recorded and the next one still runs', async () => {
  const { catalogue, queue } = setup(async video => {
    if (video.title === 'broken') throw new Error('Invalid data found when processing input');
    return { videoFile: 'ok.mp4', durationSeconds: 5 };
  });

  const broken = upload(catalogue, 'broken');
  const fine = upload(catalogue, 'fine');
  queue.enqueue(broken);
  queue.enqueue(fine);
  await queue.idle();

  assert.equal(catalogue.find(broken).status, 'failed');
  assert.match(catalogue.find(broken).error, /Invalid data/);
  assert.equal(catalogue.find(fine).status, 'ready');
});

test('after a restart, interrupted and waiting uploads are converted again', async () => {
  const converted = [];
  const { catalogue, queue } = setup(async video => {
    converted.push(video.title);
    return { videoFile: `${video.title}.mp4`, durationSeconds: 1 };
  });
  const interrupted = upload(catalogue, 'interrupted');
  catalogue.markConverting(interrupted);
  upload(catalogue, 'waiting');
  catalogue.addVideo({ title: 'done', status: 'ready', videoFile: 'done.mp4', thumbnailFile: 'd.jpg' });

  queue.resumeUnfinished();
  await queue.idle();

  assert.deepEqual(converted, ['interrupted', 'waiting']);
});

test('a video deleted while waiting is skipped', async () => {
  const converted = [];
  const { catalogue, queue } = setup(async video => { converted.push(video.title); return { videoFile: 'x.mp4' }; });
  const id = upload(catalogue, 'deleted');
  catalogue.remove(id);

  queue.enqueue(id);
  await queue.idle();

  assert.deepEqual(converted, []);
});

test('a database error during one job does not stop the queue', async () => {
  const { catalogue, queue } = setup(async () => ({ videoFile: 'x.mp4' }));
  const a = upload(catalogue, 'a');
  const b = upload(catalogue, 'b');
  const realMark = catalogue.markConverting;
  catalogue.markConverting = id => { if (id === a) throw new Error('database is locked'); realMark(id); };

  queue.enqueue(a);
  queue.enqueue(b);
  await queue.idle();

  assert.equal(catalogue.find(b).status, 'ready');
});

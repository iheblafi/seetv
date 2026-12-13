import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { createFfmpegConverter } from '../src/ffmpeg-converter.js';

const { ffmpegDir } = loadConfig();
const bin = name => (ffmpegDir ? join(ffmpegDir, name) : name);
const dataDir = mkdtempSync(join(tmpdir(), 'seetv-ffmpeg-'));
const originalsDir = join(dataDir, 'originals');
const videosDir = join(dataDir, 'videos-720p');
mkdirSync(originalsDir);
mkdirSync(videosDir);
after(() => rmSync(dataDir, { recursive: true, force: true }));

const convert = createFfmpegConverter({ ffmpegDir, originalsDir, videosDir });

test('converts a 1080p original into a 720p H.264/AAC MP4 and reports its length', async () => {
  execFileSync(bin('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25:duration=2',
    '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', join(originalsDir, 'clip.mov')]);

  const result = await convert({ id: 7, originalFile: 'clip.mov' });

  assert.match(result.videoFile, /^7-[0-9a-f]{8}\.mp4$/);
  assert.ok(Math.abs(result.durationSeconds - 2) < 0.2, `duration ${result.durationSeconds}`);
  const streams = JSON.parse(execFileSync(bin('ffprobe'), ['-v', 'error', '-show_entries', 'stream=codec_name,height', '-of', 'json', join(videosDir, result.videoFile)])).streams;
  assert.deepEqual(streams.map(s => s.codec_name).sort(), ['aac', 'h264']);
  assert.equal(streams.find(s => s.codec_name === 'h264').height, 720);
});

test('a file that is not a video fails with ffmpeg\'s reason and leaves no output behind', async () => {
  writeFileSync(join(originalsDir, 'notes.mov'), 'this is not a video');

  await assert.rejects(convert({ id: 8, originalFile: 'notes.mov' }), /Invalid data|moov atom|could not find/i);
  assert.deepEqual(readdirSync(videosDir).filter(f => f.startsWith('8-')), []);
});

test('reports progress while converting, rising to the end', async () => {
  execFileSync(bin('ffmpeg'), ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=4',
    '-c:v', 'libx264', '-preset', 'ultrafast', join(originalsDir, 'progress.mov')]);
  const seen = [];

  await convert({ id: 9, originalFile: 'progress.mov' }, fraction => seen.push(fraction));

  assert.ok(seen.length >= 1, 'at least one progress report');
  assert.deepEqual([...seen].sort((a, b) => a - b), seen, 'never goes backwards');
  assert.ok(seen.every(f => f >= 0 && f <= 1));
  assert.ok(seen.at(-1) > 0.9, `ends near 100%, got ${seen.at(-1)}`);
});

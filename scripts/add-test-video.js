// Phase 1 only: proves playback before uploads exist (phase 2 adds real conversion of originals).
// Makes a 60-second 720p test video with ffmpeg and adds it to the catalogue as ready.
// Usage: npm run add-test-video
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db.js';
import { createCatalogue, VideoStatus } from '../src/catalogue.js';

const config = loadConfig();
const ffmpegBinary = name => (config.ffmpegDir ? join(config.ffmpegDir, name) : name);
const stamp = Date.now();
const videoFile = `test-${stamp}.mp4`;
const thumbnailFile = `test-${stamp}.jpg`;
const videoPath = join(config.videosDir, videoFile);
const thumbPath = join(config.thumbnailsDir, thumbnailFile);
mkdirSync(config.videosDir, { recursive: true });
mkdirSync(config.thumbnailsDir, { recursive: true });

console.log('Encoding test video (720p H.264 + AAC)...');
execFileSync(ffmpegBinary('ffmpeg'), [
  '-hide_banner', '-loglevel', 'error', '-y',
  '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=60',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=60',
  '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '128k',
  '-movflags', '+faststart',
  videoPath,
], { stdio: 'inherit' });

execFileSync(ffmpegBinary('ffmpeg'), [
  '-hide_banner', '-loglevel', 'error', '-y', '-ss', '5', '-i', videoPath,
  '-frames:v', '1', '-vf', 'scale=640:-2', thumbPath,
], { stdio: 'inherit' });

const duration = Number(execFileSync(ffmpegBinary('ffprobe'), [
  '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', videoPath,
]).toString().trim());

const catalogue = createCatalogue(openDatabase(config.databaseFile));
const id = catalogue.addVideo({
  title: 'Test pattern',
  description: 'A 60-second test video to check that playback and seeking work.',
  status: VideoStatus.ready,
  videoFile,
  thumbnailFile,
  durationSeconds: duration,
});
console.log(`Added video ${id} (${duration.toFixed(1)} s): http://127.0.0.1:${config.publicPort}/watch/${id}`);

import { spawn } from 'node:child_process';
import { rename, rm } from 'node:fs/promises';
import { availableParallelism, setPriority, constants } from 'node:os';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';

/**
 * Makes the convert(video) function used by the conversion queue: turns an
 * original into one 720p H.264/AAC MP4 (never upscaled), at low CPU priority.
 */
export function createFfmpegConverter({ ffmpegDir, originalsDir, videosDir }) {
  const bin = name => (ffmpegDir ? join(ffmpegDir, name) : name);

  return async function convert(video) {
    const input = join(originalsDir, video.originalFile);
    // A fresh name per conversion: ids can be reused after a delete, and the name is part of the media URL.
    const videoFile = `${video.id}-${randomBytes(4).toString('hex')}.mp4`;
    const output = join(videosDir, videoFile);
    const partial = output + '.part';
    let durationSeconds;
    try {
      await run(bin('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
        '-i', input,
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', "scale=-2:'min(720,ih)'",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '2500k', '-bufsize', '5000k', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
        '-movflags', '+faststart',
        '-threads', String(Math.max(1, availableParallelism() - 1)),
        '-f', 'mp4', partial,
      ]);
      durationSeconds = Number(await run(bin('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', partial]));
      await rename(partial, output);
    } catch (err) {
      await rm(partial, { force: true });
      throw err;
    }
    return { videoFile, durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null };
  };
}

/** Runs a program at low priority; resolves its stdout, rejects with the last lines of stderr. */
function run(program, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true });
    try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `${program} exited with code ${code}`));
    });
  });
}

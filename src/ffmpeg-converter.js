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

  return async function convert(video, onProgress = () => {}) {
    const input = join(originalsDir, video.originalFile);
    // A fresh name per conversion: ids can be reused after a delete, and the name is part of the media URL.
    const videoFile = `${video.id}-${randomBytes(4).toString('hex')}.mp4`;
    const output = join(videosDir, videoFile);
    const partial = output + '.part';
    let durationSeconds;
    try {
      // Length of the original, so ffmpeg's position can be turned into a percentage.
      const inputSeconds = Number(await run(bin('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', input]).catch(() => NaN));
      let reported = 0;
      const onLine = line => {
        const match = /^out_time_us=(\d+)/.exec(line);
        if (!match || !(inputSeconds > 0)) return;
        const fraction = Math.min(1, Number(match[1]) / 1e6 / inputSeconds);
        if (fraction > reported) { reported = fraction; onProgress(fraction); }
      };
      await run(bin('ffmpeg'), [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-progress', 'pipe:1', '-nostats',
        '-i', input,
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', "scale=-2:'min(720,ih)'",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-maxrate', '2500k', '-bufsize', '5000k', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
        '-movflags', '+faststart',
        '-threads', String(Math.max(1, availableParallelism() - 1)),
        '-f', 'mp4', partial,
      ], onLine);
      if (reported < 1) onProgress(1);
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
function run(program, args, onStdoutLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { windowsHide: true });
    try { setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* best effort */ }
    let stdout = '';
    let stderr = '';
    let pending = '';
    child.stdout.on('data', d => {
      if (!onStdoutLine) { stdout += d; return; }
      pending += d;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop();
      lines.forEach(onStdoutLine);
    });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(stderr.trim().split(/\r?\n/).slice(-3).join(' ') || `${program} exited with code ${code}`));
    });
  });
}

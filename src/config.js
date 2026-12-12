import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');

/** Reads settings from the repo's .env (if present) and the environment. */
export function loadConfig() {
  const envFile = join(repoRoot, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const dataDir = process.env.DATA_DIR || 'C:\\seetv-data';
  return {
    publicPort: port('PUBLIC_PORT', 3000),
    dataDir,
    databaseFile: join(dataDir, 'seetv.db'),
    originalsDir: join(dataDir, 'originals'),
    ...mediaDirs(dataDir),
    staticDir: join(repoRoot, 'public'),
    ffmpegDir: process.env.FFMPEG_DIR || '',
  };
}

/** Where converted videos and thumbnails live inside the data folder. */
export function mediaDirs(dataDir) {
  return { videosDir: join(dataDir, 'videos-720p'), thumbnailsDir: join(dataDir, 'thumbnails') };
}

function port(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} must be a port number between 1 and 65535, got "${raw}"`);
  }
  return value;
}

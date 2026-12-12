import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS categories (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS videos (
  id               INTEGER PRIMARY KEY,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  language         TEXT NOT NULL DEFAULT 'en',
  category_id      INTEGER REFERENCES categories(id),
  status           TEXT NOT NULL CHECK (status IN ('uploaded', 'converting', 'ready', 'failed')),
  original_file    TEXT,
  video_file       TEXT,
  thumbnail_file   TEXT,
  duration_seconds REAL,
  error            TEXT,
  created_at       TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS views (
  id        INTEGER PRIMARY KEY,
  video_id  INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  viewed_at TEXT NOT NULL
);
`;

/** Opens (or creates) the see.tv database and makes sure the tables exist. */
export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Adds columns introduced after a database was first created. */
function migrate(db) {
  const columns = db.prepare('PRAGMA table_info(videos)').all().map(c => c.name);
  if (!columns.includes('error')) db.exec('ALTER TABLE videos ADD COLUMN error TEXT;');
}

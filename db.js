/**
 * Общая база для двух процессов: server.js (переписка) и media.js (фотографии).
 * Здесь же схема и мягкие миграции — чтобы оба сервиса видели одинаковые таблицы.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(ROOT, 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const DB_FILE = path.join(DATA_DIR, 'volna.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash       TEXT NOT NULL,
  salt            TEXT NOT NULL,
  hue             INTEGER NOT NULL,
  avatar_media_id TEXT,
  created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body         TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL DEFAULT 'text',
  media_id     TEXT,
  created_at   INTEGER NOT NULL,
  read_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, recipient_id, id);
CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages(recipient_id, read_at);
CREATE TABLE IF NOT EXISTS media (
  id         TEXT PRIMARY KEY,
  owner_id   INTEGER NOT NULL,
  mime       TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  width      INTEGER,
  height     INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  title           TEXT NOT NULL,
  hue             INTEGER NOT NULL,
  owner_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  avatar_media_id TEXT,
  created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id  INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE IF NOT EXISTS group_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL DEFAULT '',
  kind       TEXT NOT NULL DEFAULT 'text',
  media_id   TEXT,
  sticker_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_group_messages ON group_messages(group_id, id);
CREATE TABLE IF NOT EXISTS group_reads (
  group_id INTEGER NOT NULL,
  user_id  INTEGER NOT NULL,
  up_to    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, user_id)
);
CREATE TABLE IF NOT EXISTS nicknames (
  owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  nickname   TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, peer_id)
);
`;

/** Добавляет колонку, если её ещё нет (для баз, созданных до обновления). */
function addColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  console.log(`  миграция: ${table}.${column}`);
}

export function openDb() {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  addColumn(db, 'users', 'avatar_media_id', 'TEXT');
  addColumn(db, 'users', 'display_name', 'TEXT');
  addColumn(db, 'media', 'name', 'TEXT');
  addColumn(db, 'messages', 'kind', "TEXT NOT NULL DEFAULT 'text'");
  addColumn(db, 'messages', 'media_id', 'TEXT');
  addColumn(db, 'messages', 'sticker_id', 'TEXT');
  addColumn(db, 'messages', 'edited_at', 'INTEGER');
  // таблицы групп могли появиться в более ранней версии без этих колонок
  addColumn(db, 'group_messages', 'kind', "TEXT NOT NULL DEFAULT 'text'");
  addColumn(db, 'group_messages', 'media_id', 'TEXT');
  addColumn(db, 'group_messages', 'sticker_id', 'TEXT');
  addColumn(db, 'group_messages', 'edited_at', 'INTEGER');
  return db;
}

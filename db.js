/**
 * Общая база для двух процессов: server.js (переписка) и media.js (фотографии).
 * Здесь же схема и мягкие миграции — чтобы оба сервиса видели одинаковые таблицы.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(ROOT, 'data');
export const MEDIA_DIR = path.join(DATA_DIR, 'media');
export const DB_FILE = path.join(DATA_DIR, 'volna.db');
export const KEY_FILE = path.join(DATA_DIR, 'secret.key');

/* ───────────── шифрование данных на диске (AES-256-GCM) ───────────── */

let cachedKey = null;

/** Ключ шифрования: 32 байта в data/secret.key. Создаётся при первом запуске. */
export function secretKey() {
  if (cachedKey) return cachedKey;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let raw = null;
  try {
    raw = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  } catch {
    /* ключа ещё нет — создадим */
  }
  if (!raw || raw.length !== 32) {
    raw = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, raw.toString('base64') + '\n', { mode: 0o600 });
    console.log('  создан ключ шифрования data/secret.key — сохрани его, без него данные не прочитать');
  }
  cachedKey = raw;
  return raw;
}

const MAGIC = Buffer.from([0x56, 0x31]); // «V1»

/** Шифрует содержимое файла. Результат: V1 | iv | tag | ciphertext. */
export function encryptBuffer(buf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

export function isEncryptedBuffer(buf) {
  return buf.length > MAGIC.length + 28 && buf[0] === 0x56 && buf[1] === 0x31;
}

/** Расшифровывает файл; старые незашифрованные файлы возвращает как есть. */
export function decryptBuffer(buf) {
  if (!isEncryptedBuffer(buf)) return buf;
  const iv = buf.subarray(2, 14);
  const tag = buf.subarray(14, 30);
  const data = buf.subarray(30);
  const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}

/** Текст сообщения: шифруем в строку с префиксом v1:. */
export function encryptText(text) {
  if (!text) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return 'v1:' + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function isEncryptedText(value) {
  return typeof value === 'string' && value.startsWith('v1:');
}

/** Расшифровывает текст; строки без префикса (старые записи) возвращает как есть. */
export function decryptText(value) {
  if (!isEncryptedText(value)) return value;
  try {
    const raw = Buffer.from(value.slice(3), 'base64');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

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


/** Однократно шифрует уже существующие сообщения (старые записи лежат открытым текстом). */
export function encryptExistingMessages(db) {
  let done = 0;
  for (const table of ['messages', 'group_messages']) {
    const rows = db.prepare(`SELECT id, body FROM ${table} WHERE body != ''`).all();
    const update = db.prepare(`UPDATE ${table} SET body = ? WHERE id = ?`);
    for (const row of rows) {
      if (isEncryptedText(row.body)) continue; // уже зашифровано
      const plain = row.body;
      update.run(encryptText(plain), row.id);
      done += 1;
    }
  }
  if (done) console.log(`  зашифровано сообщений: ${done}`);
  return done;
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
  addColumn(db, 'media', 'hash', 'TEXT');
  addColumn(db, 'media', 'expired', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_media_hash ON media(hash)');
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

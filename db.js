const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'tracker.db');
const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('owner', 'editor')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    drive_url TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    amount REAL DEFAULT NULL,
    verdict TEXT NOT NULL DEFAULT 'pending',
    version INTEGER NOT NULL DEFAULT 1,
    editor_id INTEGER NOT NULL,
    is_reviewed INTEGER NOT NULL DEFAULT 0,
    reviewed_at TEXT DEFAULT NULL,
    is_paid INTEGER NOT NULL DEFAULT 0,
    paid_at TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (editor_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id INTEGER NOT NULL,
    recipient_id INTEGER NOT NULL,
    video_id INTEGER DEFAULT NULL,
    body TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE SET NULL
  );
`);

// Safe migration if messages table existed without video_id
const msgCols = db.prepare('PRAGMA table_info(messages)').all();
if (!msgCols.some((c) => c.name === 'video_id')) {
  db.exec('ALTER TABLE messages ADD COLUMN video_id INTEGER DEFAULT NULL REFERENCES videos(id) ON DELETE SET NULL;');
}

const vidCols = db.prepare('PRAGMA table_info(videos)').all();
if (!vidCols.some((c) => c.name === 'verdict')) {
  db.exec("ALTER TABLE videos ADD COLUMN verdict TEXT NOT NULL DEFAULT 'pending';");
}
if (!vidCols.some((c) => c.name === 'version')) {
  db.exec('ALTER TABLE videos ADD COLUMN version INTEGER NOT NULL DEFAULT 1;');
}

module.exports = db;

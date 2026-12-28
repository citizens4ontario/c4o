CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    phone_number TEXT,
    admin_at TEXT,                -- admin once this is set and in the past
    access_code TEXT,             -- HMAC of the emailed code, never the code itself
    access_code_expires_at TEXT,  -- code expiry, or lockout end after 3 bad attempts
    access_code_attempts INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    deleted_at TEXT
);

-- Keeps updated_at honest for app writes and manual `wrangler d1 execute` edits alike.
CREATE TRIGGER users_updated_at AFTER UPDATE ON users
WHEN NEW.updated_at = OLD.updated_at
BEGIN
    UPDATE users SET updated_at = datetime('now') WHERE id = NEW.id;
END;

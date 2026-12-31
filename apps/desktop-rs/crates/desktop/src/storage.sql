CREATE TABLE workspace_layout(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    body BLOB NOT NULL
);
CREATE TABLE local_pages(
    id TEXT PRIMARY KEY,
    body BLOB NOT NULL
);
CREATE TABLE local_history(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL,
    body BLOB NOT NULL,
    saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX local_history_page ON local_history(id,seq DESC);
CREATE TRIGGER trim_history AFTER INSERT ON local_history
BEGIN
    DELETE FROM local_history WHERE id=NEW.id AND seq <= (
        SELECT seq FROM local_history WHERE id=NEW.id ORDER BY seq DESC LIMIT 1 OFFSET 50
    );
END;
PRAGMA user_version=2;

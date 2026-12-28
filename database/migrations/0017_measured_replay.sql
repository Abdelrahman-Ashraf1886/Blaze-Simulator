CREATE TABLE aircraft_configurations (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  identity_id TEXT NOT NULL CHECK (length(identity_id) = 64 AND identity_id NOT GLOB '*[^a-f0-9]*'),
  canonical_json TEXT NOT NULL CHECK (json_valid(canonical_json)),
  name TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_only INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1)),
  PRIMARY KEY (project_id, identity_id)
);

CREATE TRIGGER aircraft_configurations_no_update BEFORE UPDATE ON aircraft_configurations
BEGIN
  SELECT RAISE(ABORT, 'Aircraft configurations are immutable');
END;

CREATE TRIGGER aircraft_configurations_no_replace BEFORE INSERT ON aircraft_configurations
WHEN EXISTS (SELECT 1 FROM aircraft_configurations WHERE project_id = NEW.project_id AND identity_id = NEW.identity_id)
BEGIN
  SELECT RAISE(ABORT, 'Aircraft configurations are immutable');
END;

CREATE TRIGGER aircraft_configurations_no_delete BEFORE DELETE ON aircraft_configurations
WHEN EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'Aircraft configurations are immutable');
END;

CREATE TABLE measured_logs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  identity_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^a-f0-9]*'),
  bytes INTEGER NOT NULL CHECK (bytes > 0 AND bytes <= 52428800),
  clock_offset_s REAL NOT NULL CHECK (abs(clock_offset_s) <= 1.7976931348623157e308),
  options_json TEXT NOT NULL CHECK (json_valid(options_json)),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json)),
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id, identity_id) REFERENCES aircraft_configurations(project_id, identity_id) ON DELETE CASCADE
);

CREATE INDEX measured_logs_digest ON measured_logs(sha256);
CREATE INDEX measured_logs_configuration ON measured_logs(project_id, identity_id);

CREATE TRIGGER measured_logs_no_replace BEFORE INSERT ON measured_logs
WHEN EXISTS (SELECT 1 FROM measured_logs WHERE id = NEW.id)
BEGIN
  SELECT RAISE(ABORT, 'Measured logs cannot be replaced');
END;

CREATE TRIGGER measured_logs_only_offset BEFORE UPDATE ON measured_logs
WHEN OLD.id IS NOT NEW.id OR OLD.project_id IS NOT NEW.project_id OR OLD.identity_id IS NOT NEW.identity_id
  OR OLD.filename IS NOT NEW.filename OR OLD.sha256 IS NOT NEW.sha256 OR OLD.bytes IS NOT NEW.bytes
  OR OLD.options_json IS NOT NEW.options_json OR OLD.summary_json IS NOT NEW.summary_json OR OLD.created_at IS NOT NEW.created_at
  OR EXISTS (SELECT 1 FROM aircraft_configurations WHERE project_id = OLD.project_id AND identity_id = OLD.identity_id AND read_only)
BEGIN
  SELECT RAISE(ABORT, 'Only the clock offset of a writable measured log can change');
END;

CREATE TRIGGER measured_logs_snapshot_no_delete BEFORE DELETE ON measured_logs
WHEN EXISTS (SELECT 1 FROM aircraft_configurations WHERE project_id = OLD.project_id AND identity_id = OLD.identity_id AND read_only)
  AND EXISTS (SELECT 1 FROM projects WHERE id = OLD.project_id)
BEGIN
  SELECT RAISE(ABORT, 'Snapshot logs are read-only');
END;

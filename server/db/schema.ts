import type { DatabaseSync } from 'node:sqlite';

/**
 * Ordered, append-only list of migrations. Never edit a shipped migration — add a new one.
 * Note: there is intentionally NO money/amount column anywhere in this schema.
 */
const MIGRATIONS: string[] = [
  /* 001 — core schema */ `
  CREATE TABLE sites (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE departments (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    username TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('leader','supervisor','executor','approver','admin')),
    title TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    is_demo INTEGER NOT NULL DEFAULT 1,
    scope_sites TEXT NOT NULL DEFAULT '["*"]',
    scope_departments TEXT NOT NULL DEFAULT '["*"]',
    scope_record_types TEXT NOT NULL DEFAULT '["*"]',
    last_login TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE transactions (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('incoming','outgoing','internal','task','meeting','decision')),
    site_id TEXT NOT NULL REFERENCES sites(id),
    department_id INTEGER REFERENCES departments(id),
    related_party TEXT,
    received_date TEXT NOT NULL,
    due_date TEXT,
    priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','urgent')),
    owner_id INTEGER REFERENCES users(id),
    next_party TEXT NOT NULL DEFAULT 'first_party' CHECK (next_party IN ('first_party','second_party','other')),
    next_party_name TEXT,
    next_step TEXT,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','under_review','assigned','awaiting_reply','completed')),
    notes TEXT,
    closed_date TEXT,
    outcome TEXT,
    meeting_id INTEGER REFERENCES transactions(id),
    deliverable_id INTEGER,
    observation_id INTEGER,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX ix_tx_site ON transactions(site_id);
  CREATE INDEX ix_tx_owner ON transactions(owner_id);
  CREATE INDEX ix_tx_status ON transactions(status);

  CREATE TABLE meeting_decisions (
    id INTEGER PRIMARY KEY,
    meeting_id INTEGER NOT NULL REFERENCES transactions(id),
    text TEXT NOT NULL,
    task_id INTEGER REFERENCES transactions(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE deliverables (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    periodicity TEXT NOT NULL DEFAULT 'once',
    clause_ref TEXT,
    submitter_name TEXT,
    reviewer_id INTEGER REFERENCES users(id),
    approver_id INTEGER REFERENCES users(id),
    approval_due TEXT,
    schedule_source TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','received','under_review','returned','awaiting_approval','approved')),
    current_version INTEGER NOT NULL DEFAULT 0,
    received_date TEXT,
    review_date TEXT,
    approved_date TEXT,
    approved_by INTEGER REFERENCES users(id),
    approval_decision TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE deliverable_sites (
    deliverable_id INTEGER NOT NULL REFERENCES deliverables(id),
    site_id TEXT NOT NULL REFERENCES sites(id),
    PRIMARY KEY (deliverable_id, site_id)
  );

  CREATE TABLE deliverable_versions (
    id INTEGER PRIMARY KEY,
    deliverable_id INTEGER NOT NULL REFERENCES deliverables(id),
    version INTEGER NOT NULL,
    received_date TEXT NOT NULL,
    received_by INTEGER REFERENCES users(id),
    review_transaction_id INTEGER REFERENCES transactions(id),
    review_outcome TEXT CHECK (review_outcome IN ('returned','accepted')),
    review_notes TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    second_party_reply TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (deliverable_id, version)
  );

  CREATE TABLE positions (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('manager','engineer','specialist','technician','other')),
    site_id TEXT REFERENCES sites(id),
    required_count INTEGER NOT NULL DEFAULT 1,
    count_confirmed INTEGER NOT NULL DEFAULT 0,
    is_key INTEGER NOT NULL DEFAULT 0,
    is_loaded INTEGER NOT NULL DEFAULT 0,
    shift_note TEXT
  );

  CREATE TABLE employees (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    position_id INTEGER NOT NULL REFERENCES positions(id),
    site_id TEXT REFERENCES sites(id),
    employer TEXT NOT NULL DEFAULT 'second_party' CHECK (employer IN ('second_party','subcontractor')),
    approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('approved','pending','rejected')),
    approval_date TEXT,
    replaces_employee_id INTEGER REFERENCES employees(id),
    active INTEGER NOT NULL DEFAULT 1,
    removal_requested_date TEXT,
    private_docs_note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE vacancies (
    id INTEGER PRIMARY KEY,
    position_id INTEGER NOT NULL REFERENCES positions(id),
    site_id TEXT REFERENCES sites(id),
    since_date TEXT NOT NULL,
    filled_date TEXT,
    substitute_employee_id INTEGER REFERENCES employees(id),
    note TEXT
  );

  CREATE TABLE import_batches (
    id INTEGER PRIMARY KEY,
    filename TEXT NOT NULL,
    imported_by INTEGER NOT NULL REFERENCES users(id),
    imported_at TEXT NOT NULL,
    row_count INTEGER NOT NULL,
    skipped_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE attendance (
    id INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present','absent','late','early_leave')),
    check_in TEXT,
    check_out TEXT,
    source TEXT NOT NULL CHECK (source IN ('import','manual')),
    entered_by INTEGER NOT NULL REFERENCES users(id),
    import_batch_id INTEGER REFERENCES import_batches(id),
    review_status TEXT CHECK (review_status IN ('pending','justified','unjustified')),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (employee_id, date)
  );
  CREATE INDEX ix_att_date ON attendance(date);

  CREATE TABLE justifications (
    id INTEGER PRIMARY KEY,
    employee_id INTEGER NOT NULL REFERENCES employees(id),
    type TEXT NOT NULL CHECK (type IN ('leave','assignment','excuse')),
    from_date TEXT NOT NULL,
    to_date TEXT NOT NULL,
    description TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    reviewer_id INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE observations (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    site_id TEXT NOT NULL REFERENCES sites(id),
    location_detail TEXT,
    department_id INTEGER REFERENCES departments(id),
    severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
    description TEXT NOT NULL,
    responsible_party TEXT NOT NULL,
    follow_up_user_id INTEGER REFERENCES users(id),
    due_date TEXT,
    next_step TEXT,
    corrective_action TEXT,
    second_party_reply TEXT,
    verification_result TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned','replied','awaiting_verification','closed','reopened')),
    closed_date TEXT,
    reopen_count INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_date TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE facts (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    clause TEXT NOT NULL,
    description TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'observed' CHECK (status IN ('observed','under_assessment','presented','archived')),
    repetition_note TEXT,
    reviewer_id INTEGER REFERENCES users(id),
    decision_note TEXT,
    decided_by INTEGER REFERENCES users(id),
    decided_at TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE fact_sites (
    fact_id INTEGER NOT NULL REFERENCES facts(id),
    site_id TEXT NOT NULL REFERENCES sites(id),
    PRIMARY KEY (fact_id, site_id)
  );

  CREATE TABLE fact_evidence (
    id INTEGER PRIMARY KEY,
    fact_id INTEGER NOT NULL REFERENCES facts(id),
    record_type TEXT NOT NULL,
    record_id INTEGER NOT NULL,
    note TEXT
  );

  CREATE TABLE comments (
    id INTEGER PRIMARY KEY,
    record_type TEXT NOT NULL,
    record_id INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'note',
    body TEXT NOT NULL,
    author_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX ix_comments_rec ON comments(record_type, record_id);

  CREATE TABLE attachments (
    id INTEGER PRIMARY KEY,
    record_type TEXT NOT NULL,
    record_id INTEGER NOT NULL,
    stage TEXT,
    filename TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    uploaded_by INTEGER NOT NULL REFERENCES users(id),
    uploaded_at TEXT NOT NULL
  );
  CREATE INDEX ix_att_rec ON attachments(record_type, record_id);

  CREATE TABLE alert_reads (
    user_id INTEGER NOT NULL REFERENCES users(id),
    alert_key TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, alert_key)
  );

  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    user_id INTEGER,
    user_name TEXT,
    role TEXT,
    record_type TEXT NOT NULL,
    record_id INTEGER,
    record_ref TEXT,
    action TEXT NOT NULL,
    before_json TEXT,
    after_json TEXT,
    sites_json TEXT NOT NULL DEFAULT '[]',
    source TEXT
  );
  CREATE INDEX ix_audit_rec ON audit_log(record_type, record_id);

  -- The audit log is append-only: reject any UPDATE or DELETE at the database level.
  CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
  CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
  BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
  `,

  /* 002 — Telegram channel (additive: runs on existing databases without a reseed) */ `
  ALTER TABLE audit_log ADD COLUMN channel TEXT NOT NULL DEFAULT 'web';

  CREATE TABLE telegram_links (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    chat_id TEXT NOT NULL UNIQUE,
    tg_username TEXT,
    tg_first_name TEXT,
    linked_at TEXT NOT NULL
  );

  CREATE TABLE telegram_link_codes (
    code TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX ix_tg_codes_user ON telegram_link_codes(user_id);

  CREATE TABLE telegram_prefs (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    notify_assign INTEGER NOT NULL DEFAULT 1,
    notify_digest INTEGER NOT NULL DEFAULT 1,
    notify_reviews INTEGER NOT NULL DEFAULT 1,
    notify_replies INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE telegram_sessions (
    chat_id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    flow TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    expires_at TEXT NOT NULL
  );

  CREATE TABLE telegram_outbox (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL,
    record_type TEXT,
    record_id INTEGER,
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL,
    sent_at TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at TEXT
  );
  CREATE INDEX ix_tg_outbox_pending ON telegram_outbox(sent_at, next_attempt_at);

  CREATE TABLE telegram_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,

  /* 003 — server-side sessions + national identity mapping (security review C1/H1) */ `
  -- Only a SHA-256 of the session token is stored; the token itself lives in the browser cookie.
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    method TEXT NOT NULL CHECK (method IN ('demo','nafath')),
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_reason TEXT,
    ip TEXT,
    user_agent TEXT
  );
  CREATE INDEX ix_sessions_user ON sessions(user_id);

  -- The national ID is never stored: only a keyed hash (for lookup) and the last 4 digits (for display).
  ALTER TABLE users ADD COLUMN national_id_hash TEXT;
  ALTER TABLE users ADD COLUMN national_id_last4 TEXT;
  CREATE UNIQUE INDEX ux_users_national_id ON users(national_id_hash) WHERE national_id_hash IS NOT NULL;
  `,
  /* 004 — protection of stored files (security review H4, M2) */ `
  -- encrypted: 1 = AES-256-GCM on disk. scan_status: clean | skipped (no scanner, demo only).
  ALTER TABLE attachments ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE attachments ADD COLUMN scan_status TEXT;
  `,
  /* 005 — tamper-evident audit log (security review M5) */ `
  -- hash = HMAC-SHA256(key, prev_hash + row content). Rows written before this migration stay unchained.
  ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
  ALTER TABLE audit_log ADD COLUMN hash TEXT;
  `,
  /* 006 — invitation accounts: password + authenticator app (interim sign-in until Nafath) */ `
  -- sessions.method gains 'password'. SQLite cannot change a CHECK in place: rebuild the table.
  CREATE TABLE sessions_new (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    method TEXT NOT NULL CHECK (method IN ('demo','nafath','password')),
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    revoked_reason TEXT,
    ip TEXT,
    user_agent TEXT
  );
  INSERT INTO sessions_new SELECT id, user_id, method, created_at, last_seen_at, expires_at, revoked_at, revoked_reason, ip, user_agent FROM sessions;
  DROP TABLE sessions;
  ALTER TABLE sessions_new RENAME TO sessions;
  CREATE INDEX ix_sessions_user ON sessions(user_id);

  -- One credential per user: scrypt password hash + encrypted TOTP secret. Never the password itself.
  CREATE TABLE credentials (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    password_hash TEXT NOT NULL,
    totp_secret TEXT NOT NULL,
    totp_last_step INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- One-time invitations issued by the platform administrator. Only a SHA-256 of the token is stored.
  CREATE TABLE invites (
    id INTEGER PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    revoked_at TEXT,
    pending_totp TEXT
  );
  CREATE INDEX ix_invites_user ON invites(user_id);
  `,
  /* 007 — organisational units (phase 1 of the department-wide platform) */ `
  -- The organisation chart: general administration → offices / administrations → sections.
  -- A record belongs to exactly one unit; a user's unit scope covers each listed unit and everything under it.
  CREATE TABLE org_units (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER REFERENCES org_units(id),
    code TEXT UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('general','office','administration','section')),
    site_id TEXT REFERENCES sites(id),
    sort INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX ix_units_parent ON org_units(parent_id);
  INSERT INTO org_units (id, parent_id, code, name, kind, sort) VALUES (1, NULL, 'root', 'الإدارة العامة للتشغيل والصيانة', 'general', 0);

  ALTER TABLE users ADD COLUMN org_unit_id INTEGER REFERENCES org_units(id);
  ALTER TABLE users ADD COLUMN scope_units TEXT NOT NULL DEFAULT '["*"]';

  -- Existing records belong to the root until an administrator moves them.
  ALTER TABLE transactions ADD COLUMN org_unit_id INTEGER NOT NULL DEFAULT 1 REFERENCES org_units(id);
  ALTER TABLE deliverables ADD COLUMN org_unit_id INTEGER NOT NULL DEFAULT 1 REFERENCES org_units(id);
  ALTER TABLE observations ADD COLUMN org_unit_id INTEGER NOT NULL DEFAULT 1 REFERENCES org_units(id);
  ALTER TABLE facts ADD COLUMN org_unit_id INTEGER NOT NULL DEFAULT 1 REFERENCES org_units(id);
  ALTER TABLE positions ADD COLUMN org_unit_id INTEGER NOT NULL DEFAULT 1 REFERENCES org_units(id);
  CREATE INDEX ix_tx_unit ON transactions(org_unit_id);
  CREATE INDEX ix_dl_unit ON deliverables(org_unit_id);
  CREATE INDEX ix_ob_unit ON observations(org_unit_id);
  CREATE INDEX ix_fact_unit ON facts(org_unit_id);
  CREATE INDEX ix_pos_unit ON positions(org_unit_id);
  `,
];

export function migrate(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as { v: number | null } | undefined;
  const current = row?.v ?? 0;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]!);
      db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(i + 1);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

export const SCHEMA_VERSION = MIGRATIONS.length;

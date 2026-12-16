-- AAI for CRM server schema. Safe to run repeatedly (npm run migrate).

CREATE TABLE IF NOT EXISTS rooftops (
  id          serial PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id                    serial PRIMARY KEY,
  email                 text NOT NULL UNIQUE,          -- stored lowercase
  name                  text NOT NULL DEFAULT '',
  password_hash         text NOT NULL,
  role                  text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  rooftop_id            integer REFERENCES rooftops(id),  -- deprecated: see user_rooftops
  model                 text,                          -- NULL = server default model
  active                boolean NOT NULL DEFAULT true,
  must_change_password  boolean NOT NULL DEFAULT true,
  failed_logins         integer NOT NULL DEFAULT 0,
  locked_until          timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_active_at        timestamptz
);

CREATE TABLE IF NOT EXISTS sessions (
  id            serial PRIMARY KEY,
  user_id       integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,                  -- sha256 of the bearer token; the token itself is never stored
  client        text NOT NULL CHECK (client IN ('extension', 'web')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

-- One row per generation request. Rooftop attribution is in usage_event_rooftops (below);
-- rooftop_id here is only set on requests made before v3.1.
CREATE TABLE IF NOT EXISTS usage_events (
  id             bigserial PRIMARY KEY,
  user_id        integer REFERENCES users(id) ON DELETE SET NULL,
  rooftop_id     integer REFERENCES rooftops(id) ON DELETE SET NULL,
  mode           text NOT NULL,                        -- 'enhance' | 'response' | 'translate' (English preview) | 'features' (HomeNet)
  model          text NOT NULL,
  input_tokens   integer NOT NULL DEFAULT 0,
  output_tokens  integer NOT NULL DEFAULT 0,
  cost_usd       numeric(12, 6) NOT NULL DEFAULT 0,    -- estimate from list prices
  status         text NOT NULL DEFAULT 'ok',           -- 'ok' | 'error' | 'cancelled'
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_events_created_idx ON usage_events (created_at);
CREATE INDEX IF NOT EXISTS usage_events_user_idx ON usage_events (user_id, created_at);
CREATE INDEX IF NOT EXISTS usage_events_rooftop_idx ON usage_events (rooftop_id, created_at);

-- System prompts, edited on the admin page
CREATE TABLE IF NOT EXISTS prompts (
  mode        text PRIMARY KEY CHECK (mode IN ('enhance', 'response')),
  content     text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  integer REFERENCES users(id) ON DELETE SET NULL
);

-- Rooftop assignments (v3.1: a user can belong to several rooftops).
-- users.rooftop_id is the old single-rooftop column; it is copied here once and then cleared.
CREATE TABLE IF NOT EXISTS user_rooftops (
  user_id     integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rooftop_id  integer NOT NULL REFERENCES rooftops(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, rooftop_id)
);
CREATE INDEX IF NOT EXISTS user_rooftops_rooftop_idx ON user_rooftops (rooftop_id);

INSERT INTO user_rooftops (user_id, rooftop_id)
  SELECT id, rooftop_id FROM users WHERE rooftop_id IS NOT NULL
  ON CONFLICT DO NOTHING;
UPDATE users SET rooftop_id = NULL WHERE rooftop_id IS NOT NULL;

-- Which rooftops each request counts toward. A request from a user with N active rooftops
-- gets N rows with share 1/N, so rooftop totals add up to the overall total.
-- usage_events.rooftop_id is the old single-rooftop column, kept for history and copied here once.
CREATE TABLE IF NOT EXISTS usage_event_rooftops (
  event_id    bigint NOT NULL REFERENCES usage_events(id) ON DELETE CASCADE,
  rooftop_id  integer NOT NULL REFERENCES rooftops(id) ON DELETE CASCADE,
  share       numeric(9, 8) NOT NULL CHECK (share > 0 AND share <= 1),
  PRIMARY KEY (event_id, rooftop_id)
);
CREATE INDEX IF NOT EXISTS usage_event_rooftops_rooftop_idx ON usage_event_rooftops (rooftop_id);

INSERT INTO usage_event_rooftops (event_id, rooftop_id, share)
  SELECT id, rooftop_id, 1 FROM usage_events WHERE rooftop_id IS NOT NULL
  ON CONFLICT DO NOTHING;

-- The dealership name exactly as VinSolutions shows it in its header (e.g. "Ancira-Winton Chevrolet").
-- The extension reads that header to preselect the store for users at several rooftops.
ALTER TABLE rooftops ADD COLUMN IF NOT EXISTS crm_name text;

-- Request timings in milliseconds, from the server receiving the request:
-- setup (sign-in check, prompt), first_token (first text from the AI), total (AI finished).
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS setup_ms integer;
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS first_token_ms integer;
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS total_ms integer;

-- Developers (admins with this flag) see the Feedback tab
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_developer boolean NOT NULL DEFAULT false;

-- Feedback sent from the extension's Enhance/Reply window
CREATE TABLE IF NOT EXISTS feedback (
  id                 bigserial PRIMARY KEY,
  user_id            integer REFERENCES users(id) ON DELETE SET NULL,
  rooftop_name       text,                 -- store(s) the sender was working for, as names at the time
  mode               text,                 -- 'enhance' | 'response'
  model              text,
  extension_version  text,
  message            text NOT NULL,        -- the user's note
  original_text      text,                 -- the selected text as sent to the AI (PII already redacted), if included
  ai_text            text,                 -- the AI's suggestion shown at the time, if included
  status             text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'resolved')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  resolved_at        timestamptz,
  resolved_by        integer REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS feedback_status_idx ON feedback (status, created_at DESC);

-- Store details the AI uses for the sender's dealership (instead of a hand-kept list in the prompts)
ALTER TABLE rooftops ADD COLUMN IF NOT EXISTS full_name text;
ALTER TABLE rooftops ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE rooftops ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE rooftops ADD COLUMN IF NOT EXISTS hours text;

-- Every saved version of each prompt, for history and one-click restore
CREATE TABLE IF NOT EXISTS prompt_versions (
  id          bigserial PRIMARY KEY,
  mode        text NOT NULL CHECK (mode IN ('enhance', 'response')),
  content     text NOT NULL,
  note        text,                                   -- e.g. "Restored from Nov 6, 2026 10:05"
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  integer REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS prompt_versions_mode_idx ON prompt_versions (mode, created_at DESC);

-- Seed history with the current prompts the first time this runs
INSERT INTO prompt_versions (mode, content, note, created_at, created_by)
  SELECT p.mode, p.content, 'Version in use when history started', p.updated_at, p.updated_by
  FROM prompts p
  WHERE NOT EXISTS (SELECT 1 FROM prompt_versions v WHERE v.mode = p.mode);

-- Which result a request produced (sent to the extension) and which button asked for it
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS request_id uuid;
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS variant text;   -- 'initial', 'Shorter', 'Mix it up', 'Store change'...
ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS context_messages smallint;   -- texts from the conversation sent as context (NULL before 3.4.0)
CREATE UNIQUE INDEX IF NOT EXISTS usage_events_request_idx ON usage_events (request_id);

-- What happened to each result, reported by the extension. Kept apart from usage_events so it can
-- arrive before the usage row is written.
CREATE TABLE IF NOT EXISTS result_outcomes (
  request_id  uuid PRIMARY KEY,
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  outcome     text CHECK (outcome IN ('used', 'discarded')),   -- Copy & Close, or closed without using
  edited      boolean,                                         -- changed in the box before Copy & Close
  rating      smallint CHECK (rating IN (-1, 1)),              -- thumbs down / up (NULL = none)
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Ancira Auth (auth.ancira.app) sign-in. hub_id links a user to their Ancira account; sessions record when
-- Ancira Auth last confirmed the person's access. Unused until SSO_HUB_URL and SSO_APP_KEY are set.
ALTER TABLE users ADD COLUMN IF NOT EXISTS hub_id uuid UNIQUE;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS hub_checked_at timestamptz;

-- HomeNet IOL vehicle features (3.8.0): a third prompt, the feature list in priority order.
-- Dropped and re-added so this stays safe to re-run.
ALTER TABLE prompts DROP CONSTRAINT IF EXISTS prompts_mode_check;
ALTER TABLE prompts ADD CONSTRAINT prompts_mode_check CHECK (mode IN ('enhance', 'response', 'features'));
ALTER TABLE prompt_versions DROP CONSTRAINT IF EXISTS prompt_versions_mode_check;
ALTER TABLE prompt_versions ADD CONSTRAINT prompt_versions_mode_check CHECK (mode IN ('enhance', 'response', 'features'));

-- Remembered vehicle-feature answers (3.8.2), so the same year/make/model/trim isn't sent to the AI twice.
-- key is a hash of the Edmunds URL, the trim and the features prompt (see app/api/features/route.js).
-- Rows are kept until purged by hand: DELETE FROM feature_cache (everything), or WHERE created_at < ... (old ones).
CREATE TABLE IF NOT EXISTS feature_cache (
  key          text PRIMARY KEY,
  edmunds_url  text NOT NULL,
  result       jsonb NOT NULL,                        -- { trim, trimSource, features, note }
  hits         integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);

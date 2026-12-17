CREATE TABLE IF NOT EXISTS projects (
    id text PRIMARY KEY,
    name varchar(120) NOT NULL,
    cover text NOT NULL DEFAULT '',
    updated bigint NOT NULL,
    rev bigint NOT NULL DEFAULT 1 CHECK (rev > 0)
);
CREATE INDEX IF NOT EXISTS project_time ON projects (updated DESC, id);

CREATE TABLE IF NOT EXISTS versions (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id text NOT NULL UNIQUE,
    prompt text NOT NULL,
    reply text NOT NULL,
    spec jsonb NOT NULL CHECK (jsonb_typeof(spec) = 'object'),
    restored boolean NOT NULL,
    created bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS version_project ON versions (project_id, seq);
ALTER TABLE versions ADD COLUMN IF NOT EXISTS activity jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(activity) = 'array');

CREATE TABLE IF NOT EXISTS preview_data (
    project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    rev bigint NOT NULL DEFAULT 0 CHECK (rev >= 0)
);

CREATE TABLE IF NOT EXISTS settings (
    name text PRIMARY KEY,
    setting_value text NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_jobs (
    id text PRIMARY KEY,
    project_id text NOT NULL,
    draft boolean NOT NULL,
    base_rev integer NOT NULL,
    prompt text NOT NULL,
    status text NOT NULL CHECK (status IN ('queued', 'running', 'cancelling', 'succeeded', 'failed', 'cancelled')),
    started bigint NOT NULL,
    revision bigint NOT NULL DEFAULT 1,
    activity jsonb NOT NULL DEFAULT '[]'::jsonb,
    message text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_job_running_project ON agent_jobs (project_id)
    WHERE status IN ('queued', 'running', 'cancelling');
CREATE INDEX IF NOT EXISTS agent_job_project_time ON agent_jobs (project_id, started DESC, id DESC);
ALTER TABLE agent_jobs ADD COLUMN IF NOT EXISTS conversation boolean NOT NULL DEFAULT false;
ALTER TABLE agent_jobs ADD COLUMN IF NOT EXISTS reply text NOT NULL DEFAULT '';

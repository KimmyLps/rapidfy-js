-- Who did what. Nothing changes an entry, and it stays when its owner is gone.
CREATE TABLE audit_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_type text NOT NULL, -- Whose log it is in.
    owner_id text NOT NULL,
    actor_type text NOT NULL CHECK (actor_type IN ('user', 'api_key', 'system')),
    actor_id uuid,
    actor_name text, -- As it was then.
    action text NOT NULL, -- Such as 'api_key.created'.
    target_id text,
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_of_owner ON audit_log (owner_type, owner_id, created_at DESC);

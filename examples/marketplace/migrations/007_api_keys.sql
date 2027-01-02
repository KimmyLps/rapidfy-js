-- Keys for other systems that call the API.
CREATE TABLE api_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_type text NOT NULL, -- Such as 'user', 'organization' or 'app'. See src/owner.js.
    owner_id text NOT NULL,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL, -- The key goes on working without this person.
    name text NOT NULL,
    key_hash text NOT NULL UNIQUE, -- The key itself is only in its owner's hands.
    start text NOT NULL, -- Its first characters, to recognize it in the list.
    scopes text[] NOT NULL,
    expires_at timestamptz,
    replaced_at timestamptz, -- When a new key took its place. This one works until expires_at.
    last_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX api_keys_of_owner ON api_keys (owner_type, owner_id, created_at DESC);

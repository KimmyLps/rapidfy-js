-- The second step of a login. A row without enabled_at waits for its first code, and changes nothing yet.
CREATE TABLE two_factor (
    user_id uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    encrypted_key text NOT NULL, -- With TWO_FACTOR_SECRET, so a copy of this table creates no codes.
    last_step integer NOT NULL DEFAULT 0, -- Of the code that was used last. Codes up to it do not work any more.
    enabled_at timestamptz
);

-- For a lost phone. A code is deleted when it is used.
CREATE TABLE recovery_codes (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    PRIMARY KEY (user_id, code_hash)
);

ALTER TABLE users ADD COLUMN email_verified_at timestamptz;

-- The links in emails. Only a hash is stored, so a copy of this table opens nothing.
CREATE TABLE email_tokens (
    token_hash text PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    purpose text NOT NULL,
    expires_at timestamptz NOT NULL
);

CREATE INDEX email_tokens_of_user ON email_tokens (user_id);
CREATE INDEX email_tokens_by_expiry ON email_tokens (expires_at);

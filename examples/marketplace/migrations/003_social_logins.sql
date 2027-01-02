-- Accounts that began with Google or GitHub have no password until they choose one.
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- The id at the provider never changes, unlike the email, which is only here to show it.
CREATE TABLE social_logins (
    provider text NOT NULL,
    provider_id text NOT NULL,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email text,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, provider_id),
    UNIQUE (user_id, provider)
);

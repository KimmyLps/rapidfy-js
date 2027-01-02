-- What people have uploaded. The content is in the bucket or folder of src/storage.js, under storage_key.
CREATE TABLE files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_type text NOT NULL, -- Such as 'user', 'organization' or 'app'. See src/owner.js.
    owner_id text NOT NULL,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL, -- Who has uploaded it, unless it was a key.
    name text NOT NULL,
    type text NOT NULL, -- As the sender has said.
    size integer NOT NULL,
    storage_key text NOT NULL UNIQUE,
    is_public boolean NOT NULL DEFAULT false, -- Whether everyone can open it, such as a logo.
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_of_owner ON files (owner_type, owner_id, created_at DESC);

-- The content of files whose row is gone, for whatever reason, such as a deleted account. A job removes it from the storage.
CREATE TABLE files_to_remove (storage_key text PRIMARY KEY);

CREATE FUNCTION remove_content() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO files_to_remove (storage_key) VALUES (OLD.storage_key) ON CONFLICT DO NOTHING;
    RETURN OLD;
END $$;
CREATE TRIGGER remove_content AFTER DELETE ON files FOR EACH ROW EXECUTE FUNCTION remove_content();

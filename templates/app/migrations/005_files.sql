-- What people have uploaded. The content is in the bucket or folder of src/storage.js, under storage_key.
CREATE TABLE files (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name text NOT NULL,
    type text NOT NULL, -- As the sender has said.
    size integer NOT NULL,
    storage_key text NOT NULL UNIQUE,
    is_public boolean NOT NULL DEFAULT false, -- Whether everyone can open it, such as the picture of a product.
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_of_user ON files (user_id, created_at DESC);

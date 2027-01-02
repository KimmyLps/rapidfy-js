-- The example notes of a new project are not needed here.
DROP TABLE notes;

-- Every organization is a shop. This is what a shop has more than an organization, with the same id.
CREATE TABLE shops (
    id uuid PRIMARY KEY REFERENCES organizations (id) ON DELETE CASCADE,
    description text NOT NULL DEFAULT '',
    is_open boolean NOT NULL DEFAULT false, -- The team decides this.
    suspended_at timestamptz, -- And those who run the marketplace decide this.
    suspended_reason text
);
CREATE FUNCTION create_shop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO shops (id) VALUES (NEW.id);
    RETURN NEW;
END $$;
CREATE TRIGGER create_shop AFTER INSERT ON organizations FOR EACH ROW EXECUTE FUNCTION create_shop();

-- The shops that visitors see and can buy from. Every query for visitors uses it, so the rule is only here.
CREATE VIEW open_shops AS
    SELECT shops.id, organizations.name, shops.description, organizations.created_at
    FROM shops JOIN organizations ON organizations.id = shops.id
    WHERE is_open AND suspended_at IS NULL AND deleted_at IS NULL;

CREATE TABLE products (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shop_id uuid NOT NULL REFERENCES shops (id) ON DELETE CASCADE,
    created_by uuid REFERENCES users (id) ON DELETE SET NULL, -- Only to know. Everybody in the shop can change it.
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    price integer NOT NULL CHECK (price BETWEEN 1 AND 100000000), -- In satang, so 1 baht is 100.
    stock integer NOT NULL DEFAULT 0 CHECK (stock >= 0), -- Without what is in orders, paid or not.
    is_listed boolean NOT NULL DEFAULT true,
    image_key text, -- Of the picture in src/storage.js.
    image_type text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX products_of_shop ON products (shop_id, created_at DESC);
CREATE INDEX products_listed ON products (created_at DESC) WHERE is_listed;

-- A picture that was replaced, or whose product is gone, leaves the storage with the next run of the job for files.
CREATE FUNCTION remove_image() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO files_to_remove (storage_key) VALUES (OLD.image_key) ON CONFLICT DO NOTHING;
    RETURN NULL;
END $$;
CREATE TRIGGER image_replaced AFTER UPDATE OF image_key ON products FOR EACH ROW
    WHEN (OLD.image_key IS NOT NULL AND OLD.image_key IS DISTINCT FROM NEW.image_key) EXECUTE FUNCTION remove_image();
CREATE TRIGGER image_deleted AFTER DELETE ON products FOR EACH ROW
    WHEN (OLD.image_key IS NOT NULL) EXECUTE FUNCTION remove_image();

CREATE TABLE cart_items (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    product_id uuid NOT NULL REFERENCES products (id) ON DELETE CASCADE,
    quantity integer NOT NULL CHECK (quantity > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, product_id)
);
CREATE INDEX cart_items_of_product ON cart_items (product_id);

-- One checkout is one payment. It has one order for each shop in the cart.
-- Orders and payments stay when an account, a shop or a product is deleted, so they keep names and prices as they were.
CREATE TABLE payments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    buyer_id uuid REFERENCES users (id) ON DELETE SET NULL,
    amount integer NOT NULL CHECK (amount > 0), -- In satang.
    currency text NOT NULL DEFAULT 'THB',
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
    charge_id text UNIQUE, -- At the payment service.
    pay_url text,
    expires_at timestamptz NOT NULL, -- Until then, the products are kept for the buyer.
    paid_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payments_pending ON payments (created_at) WHERE status = 'pending';

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    number bigint GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE, -- For people.
    payment_id uuid NOT NULL REFERENCES payments (id),
    buyer_id uuid REFERENCES users (id) ON DELETE SET NULL,
    shop_id uuid REFERENCES shops (id) ON DELETE SET NULL,
    shop_name text NOT NULL,
    total integer NOT NULL CHECK (total > 0),
    status text NOT NULL DEFAULT 'awaiting_payment' CHECK (status IN ('awaiting_payment', 'paid', 'shipped', 'completed', 'cancelled')),
    recipient text NOT NULL,
    phone text NOT NULL,
    address text NOT NULL,
    tracking_number text,
    cancelled_by text CHECK (cancelled_by IN ('buyer', 'shop', 'marketplace', 'time')),
    cancel_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX orders_of_payment ON orders (payment_id);
CREATE INDEX orders_of_buyer ON orders (buyer_id, created_at DESC);
CREATE INDEX orders_of_shop ON orders (shop_id, created_at DESC);

CREATE TABLE order_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
    product_id uuid REFERENCES products (id) ON DELETE SET NULL,
    name text NOT NULL,
    price integer NOT NULL,
    quantity integer NOT NULL CHECK (quantity > 0)
);
CREATE INDEX order_items_of_order ON order_items (order_id);
CREATE INDEX order_items_of_product ON order_items (product_id);

-- Money that has to go back. The row is written together with the reason for it, and a job tells the payment service.
CREATE TABLE refunds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), -- The payment service gets it too, so it refunds once.
    payment_id uuid NOT NULL REFERENCES payments (id),
    order_id uuid UNIQUE REFERENCES orders (id), -- Or none, if the money came after the whole payment was cancelled.
    amount integer NOT NULL CHECK (amount > 0),
    done_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX refunds_of_late_payments ON refunds (payment_id) WHERE order_id IS NULL;
CREATE INDEX refunds_open ON refunds (created_at) WHERE done_at IS NULL;

-- Payment services send a webhook again if they are not sure that it arrived.
CREATE TABLE received_webhooks (id text PRIMARY KEY, received_at timestamptz NOT NULL DEFAULT now());

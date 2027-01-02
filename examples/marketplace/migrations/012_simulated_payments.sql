-- What the simulated payment service knows. The marketplace itself never reads these tables.
CREATE TABLE simulated_charges (
    id text PRIMARY KEY,
    reference text NOT NULL UNIQUE,
    amount integer NOT NULL,
    currency text NOT NULL,
    description text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
    return_url text NOT NULL,
    webhook_url text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE simulated_refunds (
    id text PRIMARY KEY, -- From the sender, so that the same refund is made once.
    charge_id text NOT NULL REFERENCES simulated_charges (id),
    amount integer NOT NULL CHECK (amount > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Addresses of other systems that want to know when something happens.
CREATE TABLE webhooks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    url text NOT NULL,
    events text[] NOT NULL,
    secret_version integer NOT NULL DEFAULT 1, -- The secret comes from this number, the id and WEBHOOK_SECRET.
    disabled_at timestamptz, -- By its owner, or because nothing has arrived for days.
    last_success_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhooks_of_user ON webhooks (user_id, created_at DESC);

-- What was sent, or has to be. It is here and not only in the jobs, so that nothing gets lost when a server stops.
CREATE TABLE webhook_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), -- The receiver gets it too, and notices a repetition.
    webhook_id uuid NOT NULL REFERENCES webhooks (id) ON DELETE CASCADE,
    type text NOT NULL,
    body text NOT NULL, -- Every attempt sends the same.
    status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'delivered', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz DEFAULT now(),
    answer_status integer,
    error text,
    delivered_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at) WHERE status = 'waiting';
CREATE INDEX webhook_deliveries_of_webhook ON webhook_deliveries (webhook_id, created_at DESC);
CREATE INDEX webhook_deliveries_by_age ON webhook_deliveries (created_at);

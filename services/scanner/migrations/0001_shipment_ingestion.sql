-- Phase 3B.1: Authoritative shipment event ingestion schema and transactional outbox.
-- All statements are idempotent so re-execution against an existing database is safe.

CREATE TABLE IF NOT EXISTS shipments (
    id UUID PRIMARY KEY,
    tracking_id TEXT NOT NULL UNIQUE,
    origin_facility TEXT NOT NULL,
    destination_facility TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT shipments_tracking_id_nonempty CHECK (btrim(tracking_id) <> ''),
    CONSTRAINT shipments_origin_nonempty CHECK (btrim(origin_facility) <> ''),
    CONSTRAINT shipments_destination_nonempty CHECK (btrim(destination_facility) <> ''),
    CONSTRAINT shipments_idempotency_key_nonempty CHECK (btrim(idempotency_key) <> ''),
    CONSTRAINT shipments_request_hash_nonempty CHECK (btrim(request_hash) <> ''),
    CONSTRAINT shipments_schema_version_positive CHECK (schema_version >= 1),
    CONSTRAINT shipments_metadata_is_object CHECK (jsonb_typeof(metadata) = 'object')
);

CREATE TABLE IF NOT EXISTS shipment_events (
    id UUID PRIMARY KEY,
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE RESTRICT,
    sequence BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    facility_id TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL,
    correlation_id UUID NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    schema_version INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT shipment_events_shipment_sequence_uq UNIQUE (shipment_id, sequence),
    CONSTRAINT shipment_events_shipment_idempotency_uq UNIQUE (shipment_id, idempotency_key),
    CONSTRAINT shipment_events_sequence_positive CHECK (sequence >= 1),
    CONSTRAINT shipment_events_type_valid CHECK (
        event_type IN (
            'SHIPMENT_CREATED',
            'PICKED_UP',
            'ARRIVED_AT_FACILITY',
            'DEPARTED_FACILITY',
            'IN_TRANSIT',
            'OUT_FOR_DELIVERY',
            'DELIVERED',
            'DELIVERY_EXCEPTION'
        )
    ),
    CONSTRAINT shipment_events_facility_nonempty CHECK (btrim(facility_id) <> ''),
    CONSTRAINT shipment_events_idempotency_nonempty CHECK (btrim(idempotency_key) <> ''),
    CONSTRAINT shipment_events_request_hash_nonempty CHECK (btrim(request_hash) <> ''),
    CONSTRAINT shipment_events_schema_version_positive CHECK (schema_version >= 1)
);

CREATE INDEX IF NOT EXISTS idx_shipment_events_shipment_seq
    ON shipment_events (shipment_id, sequence);
CREATE INDEX IF NOT EXISTS idx_shipment_events_correlation_id
    ON shipment_events (correlation_id);
CREATE INDEX IF NOT EXISTS idx_shipment_events_occurred_at
    ON shipment_events (occurred_at);

CREATE TABLE IF NOT EXISTS shipment_outbox (
    id UUID PRIMARY KEY,
    event_id UUID NOT NULL UNIQUE REFERENCES shipment_events(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'PENDING',
    created_at TIMESTAMPTZ NOT NULL,
    published_at TIMESTAMPTZ NULL,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT NULL,
    CONSTRAINT shipment_outbox_status_valid CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED')),
    CONSTRAINT shipment_outbox_attempts_nonnegative CHECK (attempt_count >= 0),
    CONSTRAINT shipment_outbox_published_consistency CHECK (
        (status = 'PUBLISHED' AND published_at IS NOT NULL)
        OR (status <> 'PUBLISHED' AND published_at IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_shipment_outbox_pending
    ON shipment_outbox (created_at, id)
    WHERE status = 'PENDING';

-- Defense in depth: shipment_events is strictly append-only even for privileged roles.
CREATE OR REPLACE FUNCTION prevent_shipment_event_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'shipment_events is append-only; % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shipment_events_append_only ON shipment_events;
CREATE TRIGGER trg_shipment_events_append_only
    BEFORE UPDATE OR DELETE ON shipment_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_shipment_event_mutation();

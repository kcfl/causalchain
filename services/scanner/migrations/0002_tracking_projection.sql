-- Phase 3B.2: Asynchronous tracking projection tables and outbox claim metadata.
-- Preserves 0001_shipment_ingestion.sql checksum and existing data.
-- All statements are idempotent for safe re-execution.

ALTER TABLE shipment_outbox
    ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS claimed_by TEXT NULL,
    ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS stream_message_id TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_shipment_outbox_claimable
    ON shipment_outbox (created_at, id)
    WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_shipment_outbox_published_reconcile
    ON shipment_outbox (published_at, id)
    WHERE status = 'PUBLISHED';

-- Latest contiguous projected state per shipment.
-- Never updated ahead of a missing sequence number.
CREATE TABLE IF NOT EXISTS tracking_projections (
    shipment_id UUID PRIMARY KEY REFERENCES shipments(id) ON DELETE RESTRICT,
    tracking_id TEXT NOT NULL UNIQUE,
    origin_facility TEXT NOT NULL,
    destination_facility TEXT NOT NULL,
    current_status TEXT NOT NULL,
    current_facility TEXT NOT NULL,
    last_sequence BIGINT NOT NULL,
    last_event_at TIMESTAMPTZ NOT NULL,
    last_ingested_at TIMESTAMPTZ NOT NULL,
    last_projected_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT tracking_projections_sequence_positive CHECK (last_sequence >= 1),
    CONSTRAINT tracking_projections_tracking_id_nonempty CHECK (btrim(tracking_id) <> ''),
    CONSTRAINT tracking_projections_origin_nonempty CHECK (btrim(origin_facility) <> ''),
    CONSTRAINT tracking_projections_destination_nonempty CHECK (btrim(destination_facility) <> ''),
    CONSTRAINT tracking_projections_facility_nonempty CHECK (btrim(current_facility) <> ''),
    CONSTRAINT tracking_projections_status_valid CHECK (
        current_status IN (
            'SHIPMENT_CREATED',
            'PICKED_UP',
            'ARRIVED_AT_FACILITY',
            'DEPARTED_FACILITY',
            'IN_TRANSIT',
            'OUT_FOR_DELIVERY',
            'DELIVERED',
            'DELIVERY_EXCEPTION'
        )
    )
);

-- Strictly append-only projected event history (contiguous prefix 1..last_sequence).
CREATE TABLE IF NOT EXISTS tracking_events (
    event_id UUID PRIMARY KEY REFERENCES shipment_events(id) ON DELETE RESTRICT,
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE RESTRICT,
    sequence BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    facility_id TEXT NOT NULL,
    correlation_id UUID NOT NULL,
    schema_version INTEGER NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL,
    projected_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT tracking_events_shipment_sequence_uq UNIQUE (shipment_id, sequence),
    CONSTRAINT tracking_events_sequence_positive CHECK (sequence >= 1),
    CONSTRAINT tracking_events_schema_version_positive CHECK (schema_version >= 1),
    CONSTRAINT tracking_events_facility_nonempty CHECK (btrim(facility_id) <> ''),
    CONSTRAINT tracking_events_type_valid CHECK (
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
    )
);

CREATE INDEX IF NOT EXISTS idx_tracking_events_shipment_seq
    ON tracking_events (shipment_id, sequence);

-- Defense in depth: projected event history is append-only.
CREATE OR REPLACE FUNCTION prevent_tracking_event_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'tracking_events is append-only; % is not permitted', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_tracking_events_append_only ON tracking_events;
CREATE TRIGGER trg_tracking_events_append_only
    BEFORE UPDATE OR DELETE ON tracking_events
    FOR EACH ROW
    EXECUTE FUNCTION prevent_tracking_event_mutation();

-- Durable buffer for out-of-order events waiting for missing earlier sequence numbers.
CREATE TABLE IF NOT EXISTS tracking_pending_events (
    event_id UUID PRIMARY KEY REFERENCES shipment_events(id) ON DELETE RESTRICT,
    shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE RESTRICT,
    tracking_id TEXT NOT NULL,
    sequence BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    facility_id TEXT NOT NULL,
    correlation_id UUID NOT NULL,
    schema_version INTEGER NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    ingested_at TIMESTAMPTZ NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT tracking_pending_events_shipment_sequence_uq UNIQUE (shipment_id, sequence),
    CONSTRAINT tracking_pending_events_sequence_positive CHECK (sequence >= 1),
    CONSTRAINT tracking_pending_events_schema_version_positive CHECK (schema_version >= 1),
    CONSTRAINT tracking_pending_events_tracking_id_nonempty CHECK (btrim(tracking_id) <> ''),
    CONSTRAINT tracking_pending_events_facility_nonempty CHECK (btrim(facility_id) <> ''),
    CONSTRAINT tracking_pending_events_type_valid CHECK (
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
    )
);

CREATE INDEX IF NOT EXISTS idx_tracking_pending_events_shipment_seq
    ON tracking_pending_events (shipment_id, sequence);

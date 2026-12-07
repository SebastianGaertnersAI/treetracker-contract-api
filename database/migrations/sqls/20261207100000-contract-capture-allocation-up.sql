-- Owning service: contracts. No public trees/entity fields or earnings writes.
-- Existing competing signed contracts must be reconciled explicitly before apply.
CREATE UNIQUE INDEX contract_one_signed_project_grower
 ON contracts.contract(project_id,grower_account_id)
 WHERE listed AND status='signed' AND project_id IS NOT NULL AND grower_account_id IS NOT NULL;

CREATE TABLE contracts.contract_capture (
 capture_id uuid PRIMARY KEY,
 contract_id uuid NOT NULL REFERENCES contracts.contract(id),
 session_id uuid NOT NULL,
 project_id uuid NOT NULL,
 grower_account_id uuid NOT NULL,
 organization_id uuid NOT NULL,
 captured_at timestamptz NOT NULL,
 verification_id uuid NOT NULL,
 verified_by uuid NOT NULL,
 verified_at timestamptz NOT NULL,
 allocated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 source text NOT NULL DEFAULT 'approved-capture-reconciler',
 reason text NOT NULL DEFAULT 'Approved capture collected after signing in the same grower/project/organization',
 capture_payment_snapshot numeric,
 currency_snapshot text
);
CREATE INDEX contract_capture_contract ON contracts.contract_capture(contract_id,captured_at,capture_id);
CREATE INDEX contract_capture_session ON contracts.contract_capture(session_id);

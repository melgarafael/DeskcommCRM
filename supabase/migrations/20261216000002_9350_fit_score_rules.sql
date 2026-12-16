BEGIN;

CREATE TABLE IF NOT EXISTS fit_score_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  field text NOT NULL,
  operator text NOT NULL CHECK (operator IN ('equals', 'contains', 'gt', 'lt', 'in')),
  value text NOT NULL,
  points int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE fit_score_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "fit_score_rules_org_isolation" ON fit_score_rules
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

CREATE INDEX idx_fit_score_rules_org ON fit_score_rules(organization_id) WHERE is_active = true;

COMMENT ON TABLE fit_score_rules IS 'Regras de Fit Score para priorizacao de leads (SE-006)';

COMMIT;

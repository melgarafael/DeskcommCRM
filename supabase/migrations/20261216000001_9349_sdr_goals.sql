BEGIN;

CREATE TABLE IF NOT EXISTS sdr_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  month date NOT NULL,
  opportunity_goal int NOT NULL DEFAULT 25,
  conversion_rate_goal decimal(5,2) NOT NULL DEFAULT 7.5,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id, user_id, month)
);

ALTER TABLE sdr_goals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "sdr_goals_org_isolation" ON sdr_goals
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

COMMENT ON TABLE sdr_goals IS 'Metas mensais de SDR para dashboard de prospeccao (SE-005)';

COMMIT;

BEGIN;

CREATE TABLE IF NOT EXISTS deal_scores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  score int NOT NULL DEFAULT 0 CHECK (score >= 0 AND score <= 100),
  factors jsonb NOT NULL DEFAULT '{}',
  calculated_at timestamptz NOT NULL DEFAULT now(),
  model_version text NOT NULL DEFAULT 'v1',
  UNIQUE (organization_id, lead_id)
);

ALTER TABLE deal_scores ENABLE ROW LEVEL SECURITY;
CREATE POLICY "deal_scores_org" ON deal_scores
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);
CREATE INDEX idx_deal_scores_lead ON deal_scores (lead_id);
CREATE INDEX idx_deal_scores_score ON deal_scores (organization_id, score DESC);

COMMIT;

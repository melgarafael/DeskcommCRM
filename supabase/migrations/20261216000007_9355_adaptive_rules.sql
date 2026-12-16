BEGIN;

CREATE TABLE IF NOT EXISTS adaptive_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cadence_id uuid REFERENCES cadences(id) ON DELETE CASCADE,
  trigger_event text NOT NULL CHECK (trigger_event IN ('email_opened', 'email_not_opened', 'whatsapp_replied', 'whatsapp_not_replied', 'call_no_answer', 'call_connected')),
  action text NOT NULL CHECK (action IN ('shorten_interval', 'switch_channel', 'skip_step', 'add_step', 'pause')),
  action_params jsonb NOT NULL DEFAULT '{}',
  priority int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE adaptive_rules ENABLE ROW LEVEL SECURITY;
CREATE POLICY "adaptive_rules_org" ON adaptive_rules
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

CREATE INDEX idx_adaptive_rules_org_event ON adaptive_rules(organization_id, trigger_event) WHERE is_active = true;

COMMENT ON TABLE adaptive_rules IS 'Regras de automacao adaptativa por engajamento (SE-012.5)';

COMMIT;

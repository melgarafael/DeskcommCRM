BEGIN;

CREATE TABLE IF NOT EXISTS voice_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  contact_id uuid,
  enrollment_id uuid,
  activity_id uuid,
  provider text NOT NULL DEFAULT 'browser' CHECK (provider IN ('twilio', 'telnyx', 'browser')),
  phone_from text NOT NULL,
  phone_to text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'ringing', 'in_progress', 'completed', 'failed', 'no_answer', 'busy')),
  duration_seconds int,
  recording_url text,
  transcript text,
  summary text,
  cost_cents int,
  bina_smart boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

ALTER TABLE voice_calls ENABLE ROW LEVEL SECURITY;

CREATE POLICY "voice_calls_org_isolation" ON voice_calls
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

CREATE INDEX idx_voice_calls_org ON voice_calls (organization_id);
CREATE INDEX idx_voice_calls_lead ON voice_calls (lead_id);
CREATE INDEX idx_voice_calls_status ON voice_calls (organization_id, status);

COMMIT;

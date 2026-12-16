-- SE-011: Voice AI Agents
-- Tabelas para scripts de cold calling e registro de ligacoes com IA

-- Scripts de qualificacao para agentes de voz
CREATE TABLE IF NOT EXISTS voice_agent_scripts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  methodology text NOT NULL CHECK (methodology IN ('bant','spin','custom')),
  opening text NOT NULL DEFAULT '',
  questions jsonb NOT NULL DEFAULT '[]',
  objection_handlers jsonb NOT NULL DEFAULT '[]',
  closing_qualified text NOT NULL DEFAULT '',
  closing_not_qualified text NOT NULL DEFAULT '',
  voice_id text,
  language text NOT NULL DEFAULT 'pt-BR',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_voice_agent_scripts_org
  ON voice_agent_scripts(organization_id);

ALTER TABLE voice_agent_scripts ENABLE ROW LEVEL SECURITY;

CREATE POLICY voice_agent_scripts_org_isolation ON voice_agent_scripts
  USING (organization_id = current_setting('app.current_organization_id')::uuid);

-- Registro de ligacoes feitas por agentes de voz
CREATE TABLE IF NOT EXISTS voice_agent_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  contact_id uuid,
  enrollment_id uuid,
  provider text NOT NULL CHECK (provider IN ('retell','elevenlabs','livekit','manual')),
  agent_id text,
  script_id uuid REFERENCES voice_agent_scripts(id) ON DELETE SET NULL,
  phone_from text NOT NULL,
  phone_to text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','ringing','in_progress','completed','failed','no_answer','voicemail')),
  duration_seconds integer,
  qualification text CHECK (qualification IN ('qualified','not_qualified','maybe','no_contact','error')),
  transcript text,
  summary text,
  meeting_scheduled boolean NOT NULL DEFAULT false,
  meeting_at timestamptz,
  recording_url text,
  cost_cents integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_voice_agent_calls_org_status
  ON voice_agent_calls(organization_id, status);
CREATE INDEX IF NOT EXISTS idx_voice_agent_calls_lead
  ON voice_agent_calls(lead_id);

ALTER TABLE voice_agent_calls ENABLE ROW LEVEL SECURITY;

CREATE POLICY voice_agent_calls_org_isolation ON voice_agent_calls
  USING (organization_id = current_setting('app.current_organization_id')::uuid);

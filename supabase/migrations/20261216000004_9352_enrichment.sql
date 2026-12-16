-- SE-010: Enrichment Waterfall
-- Tabelas para providers de enriquecimento e logs de execucao

-- Providers de enriquecimento configurados por organizacao
CREATE TABLE IF NOT EXISTS enrichment_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('econodata','apollo','hunter','lusha','snov','custom')),
  api_key_encrypted text,
  priority integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_enrichment_providers_org
  ON enrichment_providers(organization_id);

ALTER TABLE enrichment_providers ENABLE ROW LEVEL SECURITY;

CREATE POLICY enrichment_providers_org_isolation ON enrichment_providers
  USING (organization_id = current_setting('app.current_organization_id')::uuid);

-- Logs de enriquecimento
CREATE TABLE IF NOT EXISTS enrichment_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid,
  contact_id uuid,
  provider text NOT NULL,
  request_at timestamptz NOT NULL DEFAULT now(),
  response_status text NOT NULL CHECK (response_status IN ('success','error','timeout','no_data')),
  fields_enriched text[] NOT NULL DEFAULT '{}',
  credits_used integer NOT NULL DEFAULT 0,
  raw_response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_enrichment_logs_org
  ON enrichment_logs(organization_id);
CREATE INDEX IF NOT EXISTS idx_enrichment_logs_lead
  ON enrichment_logs(lead_id);

ALTER TABLE enrichment_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY enrichment_logs_org_isolation ON enrichment_logs
  USING (organization_id = current_setting('app.current_organization_id')::uuid);

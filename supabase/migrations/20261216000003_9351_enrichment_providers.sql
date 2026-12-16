BEGIN;

CREATE TABLE IF NOT EXISTS enrichment_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('econodata', 'apollo', 'hunter', 'lusha', 'snov', 'custom')),
  api_key_encrypted text,
  priority int NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  config jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(organization_id, provider)
);

CREATE TABLE IF NOT EXISTS enrichment_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL,
  contact_id uuid,
  provider text NOT NULL,
  request_at timestamptz NOT NULL DEFAULT now(),
  response_status text NOT NULL CHECK (response_status IN ('success', 'not_found', 'error', 'rate_limited')),
  fields_enriched text[] NOT NULL DEFAULT '{}',
  credits_used int NOT NULL DEFAULT 0,
  raw_response jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE enrichment_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrichment_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "enrichment_providers_org" ON enrichment_providers
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);
CREATE POLICY "enrichment_logs_org" ON enrichment_logs
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

CREATE INDEX idx_enrichment_logs_lead ON enrichment_logs(lead_id);
CREATE INDEX idx_enrichment_providers_org ON enrichment_providers(organization_id) WHERE is_active = true;

COMMENT ON TABLE enrichment_providers IS 'Provedores de enriquecimento de leads com chaves API (SE-010)';
COMMENT ON TABLE enrichment_logs IS 'Log de tentativas de enriquecimento por lead (SE-010)';

COMMIT;

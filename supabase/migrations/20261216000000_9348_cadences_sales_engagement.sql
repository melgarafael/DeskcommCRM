-- Migration 9348: Sales Engagement - Cadences, Templates, Enrollments, Activities
-- Specs: SE-001 (Cadencias), SE-002 (Templates), SE-008 (Auto email/WhatsApp)
--
-- Tabelas novas:
--   activity_templates    - modelos de atividade (email, ligacao, whatsapp, social)
--   cadences              - definicao de cadencias de prospeccao
--   cadence_steps         - passos dentro de cada cadencia
--   cadence_enrollments   - leads inscritos numa cadencia
--   cadence_activities    - atividades geradas para cada lead inscrito

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1. activity_templates
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE activity_templates (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid      NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name          text        NOT NULL,
  activity_type text        NOT NULL
    CHECK (activity_type IN (
      'email', 'phone_call', 'whatsapp',
      'linkedin_connection', 'linkedin_message',
      'instagram', 'social_point', 'research'
    )),
  category      text,
  subject       text,
  body          text        NOT NULL DEFAULT '',
  instructions  text,
  is_default    boolean     NOT NULL DEFAULT false,
  created_by    uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_activity_templates_org
  ON activity_templates (organization_id);
CREATE INDEX idx_activity_templates_org_type
  ON activity_templates (organization_id, activity_type);

ALTER TABLE activity_templates ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_templates_org_isolation
  ON activity_templates
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

-- ═══════════════════════════════════════════════════════════════════════════
-- 2. cadences
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE cadences (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name            text        NOT NULL,
  type            text        NOT NULL DEFAULT 'outbound'
    CHECK (type IN ('inbound', 'outbound')),
  priority        text        NOT NULL DEFAULT 'media'
    CHECK (priority IN ('alta', 'media', 'baixa')),
  status          text        NOT NULL DEFAULT 'ativa'
    CHECK (status IN ('ativa', 'pausada', 'arquivada')),
  is_automatic    boolean     NOT NULL DEFAULT false,
  description     text,
  created_by      uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_cadences_org ON cadences (organization_id);
CREATE INDEX idx_cadences_org_status ON cadences (organization_id, status);

ALTER TABLE cadences ENABLE ROW LEVEL SECURITY;

CREATE POLICY cadences_org_isolation
  ON cadences
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

-- ═══════════════════════════════════════════════════════════════════════════
-- 3. cadence_steps
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE cadence_steps (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cadence_id    uuid        NOT NULL REFERENCES cadences(id) ON DELETE CASCADE,
  day_number    int         NOT NULL CHECK (day_number >= 1),
  step_order    int         NOT NULL DEFAULT 1 CHECK (step_order >= 1),
  activity_type text        NOT NULL
    CHECK (activity_type IN (
      'email', 'phone_call', 'whatsapp',
      'linkedin_connection', 'linkedin_message',
      'instagram', 'social_point', 'research'
    )),
  template_id   uuid        REFERENCES activity_templates(id) ON DELETE SET NULL,
  is_automatic  boolean     NOT NULL DEFAULT false,
  send_at_time  time,
  delay_minutes int         NOT NULL DEFAULT 0 CHECK (delay_minutes >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cadence_id, day_number, step_order)
);

CREATE INDEX idx_cadence_steps_cadence ON cadence_steps (cadence_id);

ALTER TABLE cadence_steps ENABLE ROW LEVEL SECURITY;

CREATE POLICY cadence_steps_org_isolation
  ON cadence_steps
  USING (
    EXISTS (
      SELECT 1 FROM cadences c
      WHERE c.id = cadence_steps.cadence_id
        AND c.organization_id = current_setting('app.current_organization_id', true)::uuid
    )
  );

-- ═══════════════════════════════════════════════════════════════════════════
-- 4. cadence_enrollments
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE cadence_enrollments (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cadence_id      uuid        NOT NULL REFERENCES cadences(id) ON DELETE CASCADE,
  lead_id         uuid        NOT NULL,
  contact_id      uuid,
  enrolled_by     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  enrolled_at     timestamptz NOT NULL DEFAULT now(),
  status          text        NOT NULL DEFAULT 'waiting_start'
    CHECK (status IN (
      'waiting_start', 'in_progress', 'finished',
      'won', 'lost', 'paused'
    )),
  current_step_id uuid        REFERENCES cadence_steps(id) ON DELETE SET NULL,
  next_activity_at timestamptz,
  finished_at     timestamptz,
  loss_reason     text,
  completed_steps int         NOT NULL DEFAULT 0,
  total_steps     int         NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Um lead so pode estar em UMA cadencia ativa por vez (status nao-terminal).
-- Leads finalizados (finished/won/lost) podem ter historico em varias cadencias.
CREATE UNIQUE INDEX idx_cadence_enrollments_active_lead
  ON cadence_enrollments (organization_id, lead_id)
  WHERE status IN ('waiting_start', 'in_progress', 'paused');

CREATE INDEX idx_cadence_enrollments_org ON cadence_enrollments (organization_id);
CREATE INDEX idx_cadence_enrollments_cadence ON cadence_enrollments (cadence_id);
CREATE INDEX idx_cadence_enrollments_lead ON cadence_enrollments (lead_id);
CREATE INDEX idx_cadence_enrollments_status ON cadence_enrollments (organization_id, status);

ALTER TABLE cadence_enrollments ENABLE ROW LEVEL SECURITY;

CREATE POLICY cadence_enrollments_org_isolation
  ON cadence_enrollments
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

-- ═══════════════════════════════════════════════════════════════════════════
-- 5. cadence_activities
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE cadence_activities (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id   uuid        NOT NULL REFERENCES cadence_enrollments(id) ON DELETE CASCADE,
  step_id         uuid        NOT NULL REFERENCES cadence_steps(id) ON DELETE CASCADE,
  lead_id         uuid        NOT NULL,
  contact_id      uuid,
  organization_id uuid        NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  assigned_to     uuid        REFERENCES auth.users(id) ON DELETE SET NULL,
  status          text        NOT NULL DEFAULT 'pending'
    CHECK (status IN (
      'pending', 'done', 'skipped', 'overdue',
      'failed', 'sending'
    )),
  is_automatic    boolean     NOT NULL DEFAULT false,
  scheduled_for   timestamptz NOT NULL,
  executed_at     timestamptz,
  failed_at       timestamptz,
  failure_reason  text,
  retry_count     int         NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  result          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Worker de auto-dispatch: busca atividades pendentes automaticas prontas para envio
CREATE INDEX idx_cadence_activities_auto_pending
  ON cadence_activities (organization_id, scheduled_for)
  WHERE is_automatic = true AND status = 'pending';

-- Tela de execucao diaria do SDR: atividades manuais pendentes por usuario
CREATE INDEX idx_cadence_activities_sdr_daily
  ON cadence_activities (organization_id, assigned_to, scheduled_for)
  WHERE status = 'pending' AND is_automatic = false;

CREATE INDEX idx_cadence_activities_enrollment ON cadence_activities (enrollment_id);
CREATE INDEX idx_cadence_activities_lead ON cadence_activities (lead_id);
CREATE INDEX idx_cadence_activities_org_status ON cadence_activities (organization_id, status);

ALTER TABLE cadence_activities ENABLE ROW LEVEL SECURITY;

CREATE POLICY cadence_activities_org_isolation
  ON cadence_activities
  USING (organization_id = current_setting('app.current_organization_id', true)::uuid);

-- ═══════════════════════════════════════════════════════════════════════════
-- 6. Funcao auxiliar: calcula datas das atividades ao enrollar lead
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION generate_cadence_activities(
  p_enrollment_id uuid,
  p_organization_id uuid,
  p_lead_id uuid,
  p_contact_id uuid,
  p_cadence_id uuid,
  p_assigned_to uuid,
  p_start_date timestamptz DEFAULT now()
) RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_step RECORD;
  v_count int := 0;
  v_scheduled timestamptz;
BEGIN
  FOR v_step IN
    SELECT id, day_number, step_order, activity_type, is_automatic, send_at_time, delay_minutes
    FROM cadence_steps
    WHERE cadence_id = p_cadence_id
    ORDER BY day_number, step_order
  LOOP
    -- Calcula data: start_date + (day_number - 1) dias + delay_minutes
    v_scheduled := p_start_date
      + ((v_step.day_number - 1) || ' days')::interval
      + (v_step.delay_minutes || ' minutes')::interval;

    -- Se tem horario especifico, ajusta a hora mantendo a data
    IF v_step.send_at_time IS NOT NULL THEN
      v_scheduled := date_trunc('day', v_scheduled) + v_step.send_at_time;
    END IF;

    INSERT INTO cadence_activities (
      enrollment_id, step_id, lead_id, contact_id,
      organization_id, assigned_to, status, is_automatic,
      scheduled_for
    ) VALUES (
      p_enrollment_id, v_step.id, p_lead_id, p_contact_id,
      p_organization_id, p_assigned_to, 'pending', v_step.is_automatic,
      v_scheduled
    );

    v_count := v_count + 1;
  END LOOP;

  -- Atualiza total_steps no enrollment
  UPDATE cadence_enrollments
  SET total_steps = v_count,
      status = CASE WHEN v_count > 0 THEN 'in_progress' ELSE 'finished' END,
      next_activity_at = (
        SELECT MIN(scheduled_for)
        FROM cadence_activities
        WHERE enrollment_id = p_enrollment_id AND status = 'pending'
      ),
      current_step_id = (
        SELECT step_id
        FROM cadence_activities
        WHERE enrollment_id = p_enrollment_id AND status = 'pending'
        ORDER BY scheduled_for, created_at
        LIMIT 1
      ),
      updated_at = now()
  WHERE id = p_enrollment_id;

  RETURN v_count;
END;
$$;

COMMIT;

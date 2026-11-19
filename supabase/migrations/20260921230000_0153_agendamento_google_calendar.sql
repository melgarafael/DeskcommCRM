-- 0153: Agendamento (Google Calendar) — tabela appointments + provider google_calendar em tenant_integrations
--
-- Modelo: 1 calendário Google por organização (mesma UNIQUE(organization_id, provider)
-- de tenant_integrations já usada por nuvemshop/vtex/shopify), replicado localmente na
-- tabela appointments. Agendamentos podem ser criados pelo agente de IA via WhatsApp
-- (MCP, service-role) ou manualmente por humano na CRM (REST, sessão do usuário).

-- 1) tenant_integrations: habilita provider "google_calendar" -----------------------

ALTER TABLE "public"."tenant_integrations"
  DROP CONSTRAINT IF EXISTS "tenant_integrations_provider_check";

ALTER TABLE "public"."tenant_integrations"
  ADD CONSTRAINT "tenant_integrations_provider_check"
  CHECK (("provider" = ANY (ARRAY['nuvemshop'::"text", 'vtex'::"text", 'shopify'::"text", 'google_calendar'::"text"])));

-- google_calendar não usa webhook HMAC (sync é por polling periódico — evento
-- google_calendar_watch fica para uma fase futura); demais providers continuam
-- exigindo o segredo.
ALTER TABLE "public"."tenant_integrations"
  ALTER COLUMN "webhook_secret_encrypted" DROP NOT NULL;

-- 2) appointments ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "public"."appointments" (
    "id" uuid DEFAULT "gen_random_uuid"() NOT NULL,
    "organization_id" uuid NOT NULL,
    "contact_id" uuid,
    "lead_id" uuid,
    "conversation_id" uuid,
    "title" text NOT NULL,
    "description" text,
    "status" text DEFAULT 'scheduled'::text NOT NULL,
    "starts_at" timestamp with time zone NOT NULL,
    "ends_at" timestamp with time zone NOT NULL,
    "timezone" text DEFAULT 'America/Sao_Paulo'::text NOT NULL,
    "location" text,
    "attendee_name" text,
    "attendee_phone" text,
    "created_by_user_id" uuid,
    "created_via" text DEFAULT 'manual'::text NOT NULL,
    "external_provider" text DEFAULT 'google_calendar'::text NOT NULL,
    "external_event_id" text,
    "external_calendar_id" text,
    "external_sync_status" text DEFAULT 'pending'::text NOT NULL,
    "external_sync_error" text,
    "external_updated_at" timestamp with time zone,
    "cancelled_at" timestamp with time zone,
    "cancelled_reason" text,
    "custom_fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "appointments_status_check" CHECK (("status" = ANY (ARRAY['scheduled'::text, 'confirmed'::text, 'cancelled'::text, 'completed'::text, 'no_show'::text]))),
    CONSTRAINT "appointments_created_via_check" CHECK (("created_via" = ANY (ARRAY['manual'::text, 'whatsapp_agent'::text]))),
    CONSTRAINT "appointments_external_provider_check" CHECK (("external_provider" = ANY (ARRAY['google_calendar'::text, 'manual'::text]))),
    CONSTRAINT "appointments_external_sync_status_check" CHECK (("external_sync_status" = ANY (ARRAY['pending'::text, 'synced'::text, 'error'::text, 'not_applicable'::text]))),
    CONSTRAINT "appointments_time_check" CHECK (("ends_at" > "starts_at"))
);

ALTER TABLE "public"."appointments" OWNER TO "postgres";

ALTER TABLE ONLY "public"."appointments"
    ADD CONSTRAINT "appointments_pkey" PRIMARY KEY ("id");

ALTER TABLE ONLY "public"."appointments"
    ADD CONSTRAINT "appointments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;

ALTER TABLE ONLY "public"."appointments"
    ADD CONSTRAINT "appointments_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."appointments"
    ADD CONSTRAINT "appointments_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "public"."crm_leads"("id") ON DELETE SET NULL;

ALTER TABLE ONLY "public"."appointments"
    ADD CONSTRAINT "appointments_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE SET NULL;

CREATE UNIQUE INDEX "appointments_org_external_event_idx" ON "public"."appointments" USING "btree" ("organization_id", "external_event_id") WHERE ("external_event_id" IS NOT NULL);

CREATE INDEX "appointments_org_starts_idx" ON "public"."appointments" USING "btree" ("organization_id", "starts_at");

CREATE INDEX "appointments_contact_idx" ON "public"."appointments" USING "btree" ("contact_id") WHERE ("contact_id" IS NOT NULL);

CREATE INDEX "appointments_lead_idx" ON "public"."appointments" USING "btree" ("lead_id") WHERE ("lead_id" IS NOT NULL);

CREATE INDEX "appointments_org_status_idx" ON "public"."appointments" USING "btree" ("organization_id", "status");

CREATE INDEX "appointments_sync_pending_idx" ON "public"."appointments" USING "btree" ("organization_id") WHERE ("external_sync_status" = 'pending'::text);

CREATE OR REPLACE TRIGGER "trg_appointments_updated_at" BEFORE UPDATE ON "public"."appointments" FOR EACH ROW EXECUTE FUNCTION "public"."fn_set_updated_at"();

ALTER TABLE "public"."appointments" ENABLE ROW LEVEL SECURITY;

-- Leitura: qualquer membro da org (viewer+) ou platform admin — mesmo padrão de "orders".
CREATE POLICY "appointments_tenant_select" ON "public"."appointments" FOR SELECT USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));

-- Escrita: qualquer membro da org (a rota REST exige role >= agent via requireRole;
-- o tool MCP roda com service-role e filtra organization_id manualmente) ou platform admin.
CREATE POLICY "appointments_tenant_write" ON "public"."appointments" USING ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"())) WITH CHECK ((("organization_id" IN ( SELECT "public"."fn_user_org_ids"() AS "fn_user_org_ids")) OR "public"."fn_is_platform_admin"()));

GRANT ALL ON TABLE "public"."appointments" TO "anon";
GRANT ALL ON TABLE "public"."appointments" TO "authenticated";
GRANT ALL ON TABLE "public"."appointments" TO "service_role";

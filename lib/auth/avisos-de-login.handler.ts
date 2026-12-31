import { audit } from "@/lib/audit";
import { criarPacingDoCanal } from "@/lib/agent-engine/pacing/ledger-supabase";
import { env } from "@/lib/env";
import { createSupabaseAvisoDb } from "@/lib/escalacao/aviso-ao-suporte";
import { criarTransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte.handler";
import type { EventHandler, HandlerResult } from "@/lib/event-log/dispatcher";
import { origemDoDreno } from "@/lib/event-log/origem-do-dreno";
import { avisoDeLoginNoWhatsAppLigado } from "@/lib/schemas/settings";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  EVENTO_LOGIN_TRANCADO,
  EVENTO_PICO_DE_FALHAS,
  avisarContaTrancadaNaCentral,
  avisarDonoDaContaTrancada,
  avisarPicoNaCentral,
  contaSegueTrancada,
  lerPessoa,
  nomeNoAviso,
} from "./avisos-de-login";
import { aplicaAvisoDeLogin } from "./avisos-de-login-no-whatsapp";

const EVENTOS = [EVENTO_LOGIN_TRANCADO, EVENTO_PICO_DE_FALHAS];

export const avisosDeLoginHandler: EventHandler = {
  key: "auth-avisos-de-login.v1",
  naOrgParada: "roda",
  events: EVENTOS,
  async handle(row): Promise<HandlerResult> {
    const feito = (detail: string): HandlerResult => ({ consumer_key: this.key, status: "ok", detail });
    const admin = createAdminClient();
    if (row.event_type === EVENTO_PICO_DE_FALHAS) {
      return feito(`avisos=${await avisarPicoNaCentral(admin, row)}`);
    }
    const pessoa = row.entity_id ? await lerPessoa(admin, row.entity_id) : null;
    if (!pessoa || !(await contaSegueTrancada(admin, pessoa.email))) {
      return { consumer_key: this.key, status: "skipped", detail: "conta_ja_destrancada" };
    }
    const avisos = await avisarContaTrancadaNaCentral(admin, row, pessoa);
    const email = await avisarDonoDaContaTrancada(admin, pessoa, row.organization_id);
    if (email !== "ja_avisado") {
      void audit({
        action: "auth.aviso_de_conta_trancada",
        organizationId: row.organization_id,
        resourceType: "user",
        resourceId: pessoa.id,
        bypassedRls: true,
        metadata: { email },
      });
    }
    return feito(`avisos=${avisos} email=${email}`);
  },
};

export const avisosDeLoginNoWhatsAppHandler: EventHandler = {
  key: "auth-avisos-de-login-no-whatsapp.v1",
  naOrgParada: "pula",
  events: EVENTOS,
  async handle(row): Promise<HandlerResult> {
    const admin = createAdminClient();
    const doCaso = createSupabaseAvisoDb(admin);
    const desfecho = await aplicaAvisoDeLogin(
      {
        db: {
          async preferencia(orgId) {
            const { data } = await admin.from("organizations").select("settings").eq("id", orgId).maybeSingle();
            return avisoDeLoginNoWhatsAppLigado((data as { settings?: unknown } | null)?.settings);
          },
          async nomeDaPessoaTrancada(userId, idioma) {
            const pessoa = await lerPessoa(admin, userId);
            if (!pessoa || !(await contaSegueTrancada(admin, pessoa.email))) return null;
            return nomeNoAviso(pessoa, idioma);
          },
          carregaConfig: (orgId) => doCaso.carregaConfig(orgId),
          carregaCanal: (orgId, canalId) => doCaso.carregaCanal(orgId, canalId),
          destinoEhDaPropriaOrganizacao: (orgId, telefone) => doCaso.destinoEhDaPropriaOrganizacao(orgId, telefone),
          registraJidDoAviso: (orgId, jid) => doCaso.registraJidDoAviso(orgId, jid),
          marcaDaOrganizacao: (orgId) => doCaso.marcaDaOrganizacao(orgId),
        },
        transporte: await criarTransporteDoAviso(admin),
        pacing: await criarPacingDoCanal(admin),
        clock: () => new Date(),
        urlPublica: env.NEXT_PUBLIC_APP_URL,
        origemDoDreno,
        audita: (entrada) => {
          void audit({
            action: entrada.action,
            organizationId: entrada.organizationId,
            resourceType: "event",
            resourceId: row.id,
            bypassedRls: true,
            metadata: entrada.metadata,
          });
        },
      },
      row,
    );
    return {
      consumer_key: this.key,
      status: desfecho.status,
      ...(desfecho.retry_at ? { retry_at: desfecho.retry_at } : {}),
      detail: desfecho.detail,
    };
  },
};

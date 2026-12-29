/**
 * OS CONSUMIDORES dos eventos de pagamento.
 *
 * `pagamento.sinal`: o aviso chegou e a leitura não coube na requisição. Rajada
 * vira uma releitura (30 s), e um sinal forjado por um membro via `emit_event`
 * custa uma leitura: ele não leva valor nem situação.
 *
 * `pagamento.pago|a_conferir|cancelado`: aviso na Central. Relê a linha: o evento
 * é pista. Rodam com a empresa parada porque o dinheiro do cliente dela entrou do
 * mesmo jeito, e nada aqui sai para fora.
 */
import { randomUUID } from "node:crypto";

import type { EventHandler, EventRow, HandlerResult } from "@/lib/event-log/dispatcher";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { createAdminClient } from "@/lib/supabase/admin";

import { avisoDoEvento } from "./aviso-a-equipe";
import { avisarSobreCobranca } from "./avisos";
import { lerCobranca } from "./cobranca";
import { CARENCIA_PARA_ADOTAR_MS, resolverCriando } from "./cobrar";
import { conferirCobranca, contaDaCobranca } from "./conferir";
import { EVENTOS_QUE_AVISAM, avisaAEquipe } from "./efeitos";

const SINAL = "pagamentos.sinal";
const AVISA = "pagamentos.avisa-equipe";
export const JANELA_DO_COALESCER_MS = 30_000;

const idDaCobranca = (row: EventRow): string | null => {
  const id = (row.payload as Record<string, unknown> | null)?.recebimento_id;
  return typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
};

async function sinal(row: EventRow): Promise<HandlerResult> {
  const fim = (status: HandlerResult["status"], detail: string): HandlerResult => ({ consumer_key: SINAL, status, detail });
  const depois = (ms: number, detail: string): HandlerResult => ({ consumer_key: SINAL, status: "retry", retry_at: new Date(ms).toISOString(), detail });
  const id = idDaCobranca(row);
  const admin = createAdminClient();
  const c = id && (await lerCobranca(admin, row.organization_id, id));
  if (!c) return fim("skipped", "cobranca_inexistente");
  if (!(await moduloLigado(admin, "link_de_pagamento", row.organization_id))) return fim("skipped", "modulo_desligado");
  const criadaEm = Date.parse(c.created_at);
  if (c.status === "criando" && Date.now() - criadaEm < CARENCIA_PARA_ADOTAR_MS) return depois(criadaEm + CARENCIA_PARA_ADOTAR_MS, "ainda_criando");
  const lidaEm = c.conferida_em === null ? null : Date.parse(c.conferida_em);
  if (lidaEm !== null && Date.now() - lidaEm < JANELA_DO_COALESCER_MS) return depois(lidaEm + JANELA_DO_COALESCER_MS, "coalescer");
  const aberta = await contaDaCobranca(admin, c);
  if (!aberta) return fim("skipped", "conta_nao_abre");
  if (c.status === "criando") return fim("ok", (await resolverCriando(admin, c, aberta, randomUUID())) ? "adotada" : "segue_criando");
  const r = await conferirCobranca(admin, c, aberta, randomUUID());
  if (r.ok) return fim("ok", r.mudou ? r.cobranca.status : "sem_mudanca");
  // Chave recusada não se cura repetindo: é da prontidão da conta.
  return fim(r.transitorio ? "error" : "skipped", "leitura_falhou");
}

async function avisa(row: EventRow): Promise<HandlerResult> {
  const id = idDaCobranca(row);
  const admin = createAdminClient();
  const c = id && (await lerCobranca(admin, row.organization_id, id));
  if (!c) return { consumer_key: AVISA, status: "skipped", detail: "cobranca_inexistente" };
  if (!avisaAEquipe(row.event_type) || row.payload.pela_equipe === true) return { consumer_key: AVISA, status: "skipped", detail: "a_equipe_ja_sabe" };
  await avisarSobreCobranca(admin, c.organization_id, c.id, avisoDoEvento(row.event_type, c));
  return { consumer_key: AVISA, status: "ok" };
}

export const pagamentoSinalHandler: EventHandler = { key: SINAL, naOrgParada: "roda", events: ["pagamento.sinal"], handle: sinal };
export const pagamentoAvisaEquipeHandler: EventHandler = { key: AVISA, naOrgParada: "roda", events: [...EVENTOS_QUE_AVISAM], handle: avisa };

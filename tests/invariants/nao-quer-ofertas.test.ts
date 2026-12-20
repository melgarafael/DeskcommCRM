import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";

import { recusaRegistrada } from "@/lib/lgpd/recusa-registrada";
import { consentComSemInteresse } from "@/lib/lgpd/sem-interesse";
import {
  aplicarSaidaDeMarketing,
  provaDeMarketingRespondido,
  textoDaConfirmacaoDeOfertas,
  type BancoDaSaidaDeMarketing,
  type CategoriaDoFluxo,
  type InscricaoVivaDaSaida,
} from "@/lib/opt-out/saida-de-marketing";
import { STATUS_QUE_A_RECUSA_ALCANCA } from "@/lib/followup/encerrar-pela-recusa";

import { GOV_ORG, GOV_SESSION, seedGov } from "./gov-helpers";

/**
 * #6433 (fatia 1) — «não quer ofertas» contra o banco REAL.
 *
 * A decisão e as escritas de produção (`aplicarSaidaDeMarketing`) rodam aqui
 * sobre Postgres de verdade, com um adaptador `pg` que faz as MESMAS queries
 * que o adaptador Supabase faz em produção. O que se mede:
 *
 *   * SAIR/PARAR isolado respondido a uma mensagem PROVADA de Marketing (fluxo
 *     sem marcação = Marketing, o padrão seguro) grava a RECUSA DE MARKETING em
 *     `contacts.consent.marketing` (a mesma do «sem interesse», origem
 *     `conversa_de_marketing`), NÃO grava `is_blocked`, encerra o fluxo de
 *     Marketing e o sem marcação, MANTÉM o fluxo de Serviço ativo, e devolve a
 *     confirmação;
 *   * sem a prova (conversa comum, sem a inscrição na última mensagem
 *     outbound; ou conversa de prospecção), a palavra isolada mantém o
 *     bloqueio total de hoje;
 *   * o pedido explícito «não me mande mais nada» mantém o bloqueio total de
 *     hoje (`is_blocked`), sem confirmação de «ofertas»;
 *   * a palavra isolada respondida a uma mensagem de Serviço também mantém o
 *     bloqueio total;
 *   * a confirmação tem português e espanhol.
 */

const container = process.env.TEST_DB_CONTAINER;
if (!container) {
  throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
}

const PORT = Number(process.env.TEST_DB_PORT ?? 54329);
const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${PORT}/postgres`,
  max: 4,
});

beforeAll(() => {
  seedGov();
});

afterAll(async () => {
  await pool.end();
});

const GRAFO_MINIMO = JSON.stringify({
  nodes: [
    { id: "t1", type: "trigger", label: "i", position: { x: 0, y: 0 }, config: {} },
    { id: "e1", type: "end", label: "f", position: { x: 0, y: 0 }, config: { outcome: "converted" } },
  ],
  edges: [{ id: "a", source: "t1", target: "e1", priority: 0, condition: { type: "always" } }],
});

async function semearFluxo(
  nome: string,
  categoria?: CategoriaDoFluxo,
): Promise<{ pointerId: string; versionId: string }> {
  const { rows: v } = await pool.query<{ id: string }>(
    `insert into followup_flow_versions (organization_id, graph) values ($1, $2) returning id`,
    [GOV_ORG, GRAFO_MINIMO],
  );
  const versionId = v[0]!.id;
  const { rows: p } = categoria
    ? await pool.query<{ id: string }>(
        `insert into followup_flow_pointers (organization_id, name, status, active_version_id, categoria)
         values ($1, $2, 'active', $3, $4) returning id`,
        [GOV_ORG, `${nome} ${randomUUID()}`, versionId, categoria],
      )
    : await pool.query<{ id: string }>(
        `insert into followup_flow_pointers (organization_id, name, status, active_version_id)
         values ($1, $2, 'active', $3) returning id`,
        [GOV_ORG, `${nome} ${randomUUID()}`, versionId],
      );
  return { pointerId: p[0]!.id, versionId };
}

async function semearContato(organizacao: string): Promise<{ contactId: string; conversationId: string }> {
  const contactId = randomUUID();
  const conversationId = randomUUID();
  await pool.query(
    `insert into contacts (id, organization_id, display_name) values ($1, $2, 'Contato #6433')`,
    [contactId, organizacao],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, status)
     values ($1, $2, $3, $4, 'open')`,
    [conversationId, organizacao, contactId, GOV_SESSION],
  );
  return { contactId, conversationId };
}

async function inscrever(
  organizationId: string,
  contato: string,
  fluxo: { pointerId: string; versionId: string },
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into followup_enrollments
       (organization_id, pointer_id, version_id, contact_id, current_node_id, status, next_eval_at)
     values ($1, $2, $3, $4, 't1', 'active', now() + interval '1 hour')
     returning id`,
    [organizationId, fluxo.pointerId, fluxo.versionId, contato],
  );
  return rows[0]!.id;
}

/** A última mensagem OUTBOUND da conversa leva o id da inscrição no metadata, como o worker grava. */
async function marcarMensagemRespondida(
  organizationId: string,
  contato: string,
  conversa: string,
  enrollmentId: string,
): Promise<void> {
  await pool.query(
    `insert into messages
       (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, sent_at, metadata)
     values ($1, $2, $3, $4, $5, 'text', 'outbound', 'sent', 'ai', 'Mensagem do fluxo', clock_timestamp(), $6::jsonb)`,
    [randomUUID(), organizationId, conversa, GOV_SESSION, contato, JSON.stringify({ followup_enrollment_id: enrollmentId })],
  );
}

/** Marca a conversa como de prospecção (`conversations.metadata.prospecting_campaign_id`). */
async function marcarConversaDeProspeccao(conversationId: string, campanhaId: string): Promise<void> {
  await pool.query(
    `update conversations
        set metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{prospecting_campaign_id}', to_jsonb($2::text))
      where organization_id = $1 and id = $3`,
    [GOV_ORG, campanhaId, conversationId],
  );
}

/** Adaptador `pg` com as MESMAS queries do adaptador Supabase de produção. */
function bancoDaSaidaDoPg(): BancoDaSaidaDeMarketing {
  return {
    async lerContato(organizationId, contactId) {
      const { rows } = await pool.query<{
        is_blocked: boolean;
        consent: unknown;
        is_personal: boolean | null;
      }>(
        `select is_blocked, consent, is_personal
           from contacts where organization_id = $1 and id = $2`,
        [organizationId, contactId],
      );
      const linha = rows[0];
      if (!linha) return null;
      return {
        is_blocked: linha.is_blocked === true,
        consent: linha.consent,
        is_personal: linha.is_personal === true,
      };
    },

    async categoriaDaConversaRespondida(organizationId, conversationId) {
      if (!conversationId) return null;
      const { rows } = await pool.query<{
        conversa_metadata: unknown;
        mensagem_metadata: { followup_enrollment_id?: unknown } | null;
        categoria_inscricao: string | null;
      }>(
        `select
           (select metadata from conversations
             where organization_id = $1 and id = $2) as conversa_metadata,
           (select metadata from messages
             where organization_id = $1 and conversation_id = $2 and direction = 'outbound'
             order by created_at desc limit 1) as mensagem_metadata,
           (select p.categoria
              from messages m
              join followup_enrollments e
                on e.organization_id = m.organization_id
               and e.id::text = m.metadata->>'followup_enrollment_id'
              join followup_flow_pointers p
                on p.organization_id = e.organization_id
               and p.id = e.pointer_id
             where m.organization_id = $1
               and m.conversation_id = $2
               and m.direction = 'outbound'
               and m.metadata ? 'followup_enrollment_id'
             order by m.created_at desc
             limit 1) as categoria_inscricao`,
        [organizationId, conversationId],
      );
      const linha = rows[0];
      if (!linha) return null;
      return provaDeMarketingRespondido({
        metadataDaConversa: linha.conversa_metadata,
        enrollmentIdDaMensagem: linha.mensagem_metadata?.followup_enrollment_id,
        categoriaDoFluxoDaInscricao: linha.categoria_inscricao,
      });
    },

    async registrarRecusaDeMarketing(organizationId, contactId) {
      const { rows } = await pool.query<{ consent: unknown }>(
        `select consent from contacts where organization_id = $1 and id = $2`,
        [organizationId, contactId],
      );
      // A recusa é a mesma que `registrarSemInteresse` grava (função pura
      // `consentComSemInteresse`); o adaptador de produção chama o escritor.
      const novo = consentComSemInteresse(rows[0]?.consent, {
        agora: new Date().toISOString(),
        origem: "conversa_de_marketing",
      });
      if (!novo) return true; // recusa de marketing já registrada por outra origem
      const r = await pool.query(
        `update contacts set consent = $3::jsonb
          where organization_id = $1 and id = $2`,
        [organizationId, contactId, JSON.stringify(novo)],
      );
      return (r.rowCount ?? 0) > 0;
    },

    async bloquearTotal(organizationId, contactId, agora) {
      const r = await pool.query(
        `update contacts set is_blocked = true, blocked_reason = 'stop_keyword', blocked_at = $3
          where organization_id = $1 and id = $2`,
        [organizationId, contactId, agora],
      );
      return (r.rowCount ?? 0) > 0;
    },

    async listarInscricoesVivas(organizationId, contactId) {
      const { rows } = await pool.query<InscricaoVivaDaSaida>(
        `select id, status, current_node_id, pointer_id
           from followup_enrollments
          where organization_id = $1 and contact_id = $2
            and status = any($3::text[])`,
        [organizationId, contactId, [...STATUS_QUE_A_RECUSA_ALCANCA]],
      );
      return rows;
    },

    async categoriaDoFluxo(organizationId, pointerId) {
      const { rows } = await pool.query<{ categoria: string }>(
        `select categoria from followup_flow_pointers where organization_id = $1 and id = $2`,
        [organizationId, pointerId],
      );
      return rows[0]?.categoria === "servico" ? "servico" : "marketing";
    },

    async encerrarInscricao(organizationId, enrollmentId, _statusAnterior, _nodeId, agora) {
      const r = await pool.query(
        `update followup_enrollments
            set status = 'cancelled',
                outcome = 'opted_out',
                cancel_reason = 'nao_quer_ofertas',
                next_eval_at = null,
                claimed_until = null,
                completed_at = $3,
                updated_at = $3
          where organization_id = $1 and id = $2
            and status = any($4::text[])`,
        [organizationId, enrollmentId, agora, [...STATUS_QUE_A_RECUSA_ALCANCA]],
      );
      return (r.rowCount ?? 0) > 0;
    },

    async registrarEventoDaInscricao(organizationId, enrollmentId, nodeId) {
      await pool.query(
        `insert into followup_enrollment_events
           (organization_id, enrollment_id, node_id, event_type, payload, idempotency_key)
         values ($1, $2, $3, 'cancelled_sem_interesse', '{"reason":"nao_quer_ofertas"}'::jsonb, $4)
         on conflict do nothing`,
        [organizationId, enrollmentId, nodeId, `nao-quer-ofertas:${enrollmentId}`],
      );
    },
  };
}

async function estadoDoContato(contactId: string): Promise<{
  is_blocked: boolean;
  consent: unknown;
}> {
  const { rows } = await pool.query<{ is_blocked: boolean; consent: unknown }>(
    `select is_blocked, consent from contacts where organization_id = $1 and id = $2`,
    [GOV_ORG, contactId],
  );
  return rows[0]!;
}

function recusaDeMarketing(consent: unknown): Record<string, unknown> | undefined {
  return (consent as { marketing?: Record<string, unknown> } | null)?.marketing;
}

async function statusDaInscricao(enrollmentId: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status from followup_enrollments where organization_id = $1 and id = $2`,
    [GOV_ORG, enrollmentId],
  );
  return rows[0]!.status;
}

describe("#6433 — «não quer ofertas» no banco real", () => {
  it("SAIR isolado numa mensagem de Marketing: grava a recusa em consent.marketing, encerra o fluxo sem marcação e confirma; Serviço continua elegível", async () => {
    const { contactId, conversationId } = await semearContato(GOV_ORG);
    // Fluxo SEM MARCAÇÃO: o padrão seguro é Marketing (#6433).
    const semMarcacao = await semearFluxo("Fluxo sem marcação");
    const servico = await semearFluxo("Fluxo Serviço", "servico");
    const inscricao = await inscrever(GOV_ORG, contactId, semMarcacao);
    await marcarMensagemRespondida(GOV_ORG, contactId, conversationId, inscricao);

    const r = await aplicarSaidaDeMarketing(bancoDaSaidaDoPg(), {
      organizationId: GOV_ORG,
      contactId,
      conversationId,
      texto: "SAIR",
    });

    expect(r.acao).toBe("nao_quer_ofertas");
    expect(r.encerradas).toBe(1);
    expect(r.confirmacao).toContain("ofertas");
    expect(r.confirmacao).toBe(textoDaConfirmacaoDeOfertas("pt-BR"));
    expect(textoDaConfirmacaoDeOfertas("es")).toContain("ofertas");
    expect(textoDaConfirmacaoDeOfertas("es")).not.toBe(r.confirmacao);

    const estado = await estadoDoContato(contactId);
    expect(estado.is_blocked).toBe(false);
    expect(recusaRegistrada(estado.consent, "marketing")).toBe(true);
    expect(recusaDeMarketing(estado.consent)).toMatchObject({
      granted: false,
      motivo: "sem_interesse",
      origem: "conversa_de_marketing",
    });

    expect(await statusDaInscricao(inscricao)).toBe("cancelled");

    // O fluxo de SERVIÇO continua recebendo: o contato não está bloqueado e a
    // inscrição de Serviço entra e fica ativa depois da saída de Marketing.
    const inscricaoDeServico = await inscrever(GOV_ORG, contactId, servico);
    expect(await statusDaInscricao(inscricaoDeServico)).toBe("active");

    const { rows: eventos } = await pool.query<{ enrollment_id: string; payload: { reason?: string } }>(
      `select enrollment_id, payload from followup_enrollment_events
        where organization_id = $1 and enrollment_id = any($2::uuid[])
        order by enrollment_id`,
      [GOV_ORG, [inscricao]],
    );
    expect(eventos).toHaveLength(1);
    expect(eventos[0]?.payload.reason).toBe("nao_quer_ofertas");
  });

  it("palavra isolada SEM prova (conversa comum, sem a mensagem do fluxo): bloqueia tudo", async () => {
    const { contactId, conversationId } = await semearContato(GOV_ORG);
    // Existe uma inscrição viva de Marketing, mas a mensagem respondida NÃO é
    // a do fluxo (a conversa nem tem outbound): falta a prova.
    const marketing = await semearFluxo("Fluxo Marketing sem prova");
    await inscrever(GOV_ORG, contactId, marketing);

    const r = await aplicarSaidaDeMarketing(bancoDaSaidaDoPg(), {
      organizationId: GOV_ORG,
      contactId,
      conversationId,
      texto: "PARAR",
    });

    expect(r.acao).toBe("bloqueio_total");
    expect(r.confirmacao).toBeNull();
    const estado = await estadoDoContato(contactId);
    expect(estado.is_blocked).toBe(true);
    expect(recusaRegistrada(estado.consent, "marketing")).toBe(false);
  });

  it("palavra isolada em conversa de PROSPECÇÃO: bloqueia tudo, mesmo com inscrição de fluxo marketing", async () => {
    const { contactId, conversationId } = await semearContato(GOV_ORG);
    const marketing = await semearFluxo("Fluxo Marketing na prospecção");
    const inscricao = await inscrever(GOV_ORG, contactId, marketing);
    await marcarMensagemRespondida(GOV_ORG, contactId, conversationId, inscricao);
    await marcarConversaDeProspeccao(conversationId, "campanha-1");

    const r = await aplicarSaidaDeMarketing(bancoDaSaidaDoPg(), {
      organizationId: GOV_ORG,
      contactId,
      conversationId,
      texto: "SAIR",
    });

    expect(r.acao).toBe("bloqueio_total");
    expect(r.confirmacao).toBeNull();
    const estado = await estadoDoContato(contactId);
    expect(estado.is_blocked).toBe(true);
    expect(recusaRegistrada(estado.consent, "marketing")).toBe(false);
  });

  it("pedido explícito «não me mande mais nada» mantém o bloqueio total de hoje", async () => {
    const { contactId, conversationId } = await semearContato(GOV_ORG);
    const marketing = await semearFluxo("Fluxo Marketing bloqueio");
    const inscricao = await inscrever(GOV_ORG, contactId, marketing);
    await marcarMensagemRespondida(GOV_ORG, contactId, conversationId, inscricao);

    const r = await aplicarSaidaDeMarketing(bancoDaSaidaDoPg(), {
      organizationId: GOV_ORG,
      contactId,
      conversationId,
      texto: "não me mande mais nada",
    });

    expect(r.acao).toBe("bloqueio_total");
    expect(r.confirmacao).toBeNull();
    const estado = await estadoDoContato(contactId);
    expect(estado.is_blocked).toBe(true);
    expect(recusaRegistrada(estado.consent, "marketing")).toBe(false);
  });

  it("palavra isolada respondida a uma mensagem de Serviço mantém o bloqueio total", async () => {
    const { contactId, conversationId } = await semearContato(GOV_ORG);
    const servico = await semearFluxo("Fluxo Serviço bloqueio", "servico");
    const inscricao = await inscrever(GOV_ORG, contactId, servico);
    await marcarMensagemRespondida(GOV_ORG, contactId, conversationId, inscricao);

    const r = await aplicarSaidaDeMarketing(bancoDaSaidaDoPg(), {
      organizationId: GOV_ORG,
      contactId,
      conversationId,
      texto: "PARAR",
    });

    expect(r.acao).toBe("bloqueio_total");
    expect(r.confirmacao).toBeNull();
    const estado = await estadoDoContato(contactId);
    expect(estado.is_blocked).toBe(true);
    expect(recusaRegistrada(estado.consent, "marketing")).toBe(false);
  });
});

/**
 * A DEVOLUÇÃO AO AGENTE RECUSA A CONVERSA SEM MENSAGEM DIRETA (#5756).
 *
 * O comentário público do YouTube vira conversa na Inbox, mas a IA não tem por
 * onde responder ali: o turno gastaria o modelo e o envio seria recusado no
 * adapter (`recusaDeFormatoDaRede`), deixando uma mensagem falhada. Toda
 * devolução passa por `devolverAtendimentoAoAgente` — botão do cabeçalho, ação
 * em lote (`reactivate-bot`), fechar com "devolver ao automático", cron de
 * prazo, ferramenta MCP —, e é nela que a recusa mora: antes de qualquer
 * escrita, sem soltar o silêncio, sem marca de retomada e sem
 * `ai.handoff_resolved` (o sinal que enfileira o turno de retomada).
 *
 * O controle (conversa de WhatsApp no mesmo estado → devolvida) existe para que
 * uma devolução que recusasse SEMPRE não deixasse este arquivo verde.
 *
 * Comando:
 *     pnpm test:db tests/invariants/devolucao-recusa-comentario-do-youtube.test.ts
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";

vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));

import { devolverAtendimentoAoAgente } from "@/lib/escalacao/retomada";
import type { Actor } from "@/lib/api/handlers/types";

const id = (n: number) => `57730002-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const ATENDENTE = id(2);
const S_YOUTUBE = id(3);
const S_WHATSAPP = id(4);
const C_YOUTUBE = id(5);
const C_WHATSAPP = id(6);
const CONV_YOUTUBE = id(7);
const CONV_WHATSAPP = id(8);

const PESSOA: Actor = { type: "user", id: ATENDENTE, role: "manager" };

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

function devolver(conversationId: string) {
  return devolverAtendimentoAoAgente(
    { supabase: pgComoSupabase(pool), organizationId: ORG, actor: PESSOA, requestId: "req-5773" },
    { conversationId, limparClassificacaoDaIa: true },
  );
}

async function estado(conversationId: string) {
  const { rows } = await pool.query<{ silenciada: boolean; retomada_em: string | null; sinais: string }>(
    `select coalesce(conv.bot_silenced_until = 'infinity', false) as silenciada,
            conv.metadata -> 'ia_retomada' ->> 'em' as retomada_em,
            (select count(*) from public.event_log e
              where e.organization_id = conv.organization_id
                and e.event_type = 'ai.handoff_resolved' and e.entity_id = conv.id)::text as sinais
       from public.conversations conv where conv.organization_id = $1 and conv.id = $2`,
    [ORG, conversationId],
  );
  return rows[0]!;
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, 'devolucao-youtube', 'YouTube', 'YouTube') on conflict do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, provider, zernio_account_id, webhook_secret_encrypted, metadata)
       values ($1, $2, 'zernio_social', 'zac-youtube-5773', '\\x00'::bytea,
               '{"social_platform":"youtube","canal_de_comentarios":true}')
       on conflict do nothing`,
    [S_YOUTUBE, ORG],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
       values ($1, $2, 'devolucao-youtube-controle', '\\x00'::bytea) on conflict do nothing`,
    [S_WHATSAPP, ORG],
  );
  await pool.query(
    `insert into public.contacts (id, organization_id, name, social_identity)
       values ($1, $2, 'Autora do comentário', 'youtube:UCconta:UCautora') on conflict do nothing`,
    [C_YOUTUBE, ORG],
  );
  await pool.query(
    `insert into public.contacts (id, organization_id, name, phone_number)
       values ($1, $2, 'Cliente do WhatsApp', '+5511999995773') on conflict do nothing`,
    [C_WHATSAPP, ORG],
  );
  // As duas conversas no MESMO estado — caladas sem prazo, sem dono — e só a
  // origem muda. É o estado em que a ingestão do comentário deixa a conversa.
  await pool.query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel, bot_silenced_until, metadata)
       values ($1, $2, $3, $4, 'open', 'youtube', 'infinity', '{"origem_da_conversa":"comentario_do_youtube"}'),
              ($5, $2, $6, $7, 'open', 'whatsapp', 'infinity', '{}')
       on conflict do nothing`,
    [CONV_YOUTUBE, ORG, C_YOUTUBE, S_YOUTUBE, CONV_WHATSAPP, C_WHATSAPP, S_WHATSAPP],
  );
});

describe("a devolução ao agente recusa a conversa sem mensagem direta", () => {
  it("comentário do YouTube: recusa explícita, a IA segue calada e nenhum turno é pedido", async () => {
    const antes = await estado(CONV_YOUTUBE);
    expect(antes).toEqual({ silenciada: true, retomada_em: null, sinais: "0" });

    const res = await devolver(CONV_YOUTUBE);

    expect(res).toEqual({ ok: false, erro: "conversa_sem_mensagem_direta" });
    expect(await estado(CONV_YOUTUBE)).toEqual(antes);
  });

  it("controle — WhatsApp no mesmo estado: é devolvido, o silêncio sai e o sinal de retomada nasce", async () => {
    const res = await devolver(CONV_WHATSAPP);

    expect(res).toMatchObject({ ok: true });
    const depois = await estado(CONV_WHATSAPP);
    expect(depois.silenciada).toBe(false);
    expect(depois.retomada_em).not.toBeNull();
    expect(depois.sinais).toBe("1");
  });
});

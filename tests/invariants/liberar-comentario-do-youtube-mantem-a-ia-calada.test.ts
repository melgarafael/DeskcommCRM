/**
 * "LIBERAR" UM COMENTÁRIO DO YOUTUBE NÃO RELIGA A IA — NEM PARA QUEM SÓ VÊ AS
 * PRÓPRIAS CONVERSAS (#5756).
 *
 * `fn_conversation_assign` (o "Liberar") limpa `bot_silenced_until` na própria
 * RPC quando a conversa nunca foi escalada. Num comentário público do YouTube a
 * IA não tem por onde responder, e desde a migration 9770 quem mantém o silêncio
 * é o gatilho `trg_silencio_da_conversa_sem_mensagem_direta`, na mesma escrita.
 * O defeito que este arquivo nasceu para matar: a rota recolocava o silêncio com
 * o client do REQUEST e, com `visibility_mode = 'own'`, a conversa liberada
 * deixa de ser visível para o agente que a liberou, a RLS recusava o patch, e a
 * rota devolvia 500 com a liberação já gravada e a IA religada — falha aberta.
 * A rota não recoloca mais nada; o caso fica como prova de ponta a ponta.
 *
 * Por que é prova de BANCO: a premissa é RLS real. O client do request aqui é
 * um pool conectado como `authenticated`, com o JWT do agente; o admin é o pool
 * do `postgres`. O "Liberar" roda pela rota de produção.
 *
 * Comando:
 *     pnpm test:db tests/invariants/liberar-comentario-do-youtube-mantem-a-ia-calada.test.ts
 */
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";
import { GOV_AGENT_A, GOV_ORG, GOV_SESSION, seedGov, sql } from "./gov-helpers";

const estado = vi.hoisted(() => ({ sessao: null as unknown, admin: null as unknown }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: async () => null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => estado.sessao }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => estado.admin }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: async () => ({
    ok: true,
    user: { id: "cccccccc-1111-4000-8000-000000000002", idioma: "pt-BR" },
    org: { orgId: "cccccccc-0000-4000-8000-000000000001", role: "agent" },
  }),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/inbox/atividade-de-comando", () => ({ registrarTrocaDeComando: vi.fn().mockResolvedValue(undefined) }));

import { POST } from "@/app/api/v1/conversations/[id]/release/route";

const S_YOUTUBE = "57730003-0000-4000-8000-000000000001";
const C_YOUTUBE = "57730003-0000-4000-8000-000000000002";
const C_WHATSAPP = "57730003-0000-4000-8000-000000000003";
const CONV_YOUTUBE = "57730003-0000-4000-8000-000000000004";
const CONV_WHATSAPP = "57730003-0000-4000-8000-000000000005";

const porta = process.env.TEST_DB_PORT ?? "54329";
const admin = new pg.Pool({ connectionString: `postgresql://postgres:postgres@127.0.0.1:${porta}/postgres`, max: 3 });
// O client do REQUEST: papel `authenticated` com o JWT do agente, RLS valendo.
const claims = JSON.stringify({ sub: GOV_AGENT_A, role: "authenticated", aal: "aal1" });
const doAgente = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${porta}/postgres`,
  max: 2,
  options: `-c role=authenticated -c request.jwt.claims=${claims}`,
});
afterAll(async () => {
  await admin.end();
  await doAgente.end();
});

/** O client do request: `fn_conversation_assign` devolve SETOF, como o PostgREST entrega. */
function clientDoAgente() {
  const base = pgComoSupabase(doAgente);
  return {
    ...base,
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome !== "fn_conversation_assign") return base.rpc(nome as never, args as never);
      try {
        const r = await doAgente.query(
          `select * from public.fn_conversation_assign(p_organization_id => $1, p_conversation_id => $2,
             p_to_user_id => $3, p_reason => $4, p_expected_assignee => $5, p_enforce_expected => $6)`,
          [args.p_organization_id, args.p_conversation_id, args.p_to_user_id, args.p_reason, args.p_expected_assignee, args.p_enforce_expected],
        );
        return { data: r.rows, error: null };
      } catch (e) {
        return { data: null, error: { message: (e as Error).message } };
      }
    },
  };
}

async function liberar(conversa: string) {
  const res = await POST(new NextRequest(`http://localhost/api/v1/conversations/${conversa}/release`, { method: "POST" }), {
    params: Promise.resolve({ id: conversa }),
  });
  const linha = (
    await admin.query<{ calada: boolean; limpa: boolean; dono: string | null }>(
      `select coalesce(bot_silenced_until = 'infinity', false) as calada, bot_silenced_until is null as limpa, assigned_to_user_id as dono
         from public.conversations where organization_id = $1 and id = $2`,
      [GOV_ORG, conversa],
    )
  ).rows[0]!;
  return { status: res.status, ...linha };
}

async function oAgenteVe(conversa: string): Promise<boolean> {
  const r = await doAgente.query("select 1 from public.conversations where id = $1", [conversa]);
  return r.rowCount === 1;
}

beforeAll(() => {
  seedGov();
  sql(`
    update public.organizations
       set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{visibility_mode}', '"own"')
     where id = '${GOV_ORG}';
    insert into public.channel_sessions (id, organization_id, provider, zernio_account_id, webhook_secret_encrypted, metadata)
      values ('${S_YOUTUBE}', '${GOV_ORG}', 'zernio_social', 'zac-liberar-5773', '\\x00'::bytea,
              '{"social_platform":"youtube","canal_de_comentarios":true}') on conflict do nothing;
    insert into public.contacts (id, organization_id, name, social_identity)
      values ('${C_YOUTUBE}', '${GOV_ORG}', 'Autora do comentário', 'youtube:UCliberar:UCautora') on conflict do nothing;
    insert into public.contacts (id, organization_id, name, phone_number)
      values ('${C_WHATSAPP}', '${GOV_ORG}', 'Cliente do WhatsApp', '+5511999985773') on conflict do nothing;
    -- As duas do agente A, caladas sem prazo, nunca escaladas: só a origem muda.
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel,
                                      assigned_to_user_id, assignee_kind, assigned_at, bot_silenced_until, metadata)
      values ('${CONV_YOUTUBE}', '${GOV_ORG}', '${C_YOUTUBE}', '${S_YOUTUBE}', 'claimed', 'youtube',
              '${GOV_AGENT_A}', 'user', now(), 'infinity', '{"origem_da_conversa":"comentario_do_youtube"}'),
             ('${CONV_WHATSAPP}', '${GOV_ORG}', '${C_WHATSAPP}', '${GOV_SESSION}', 'claimed', 'whatsapp',
              '${GOV_AGENT_A}', 'user', now(), 'infinity', '{}')
      on conflict do nothing;
  `);
  const estadoDoTeste = estado as { sessao: unknown; admin: unknown };
  estadoDoTeste.sessao = clientDoAgente();
  estadoDoTeste.admin = pgComoSupabase(admin);
});

describe("Liberar um comentário do YouTube com visibility_mode = 'own'", () => {
  it("o agente libera, a conversa some da vista dele e a IA segue calada — sem 500", async () => {
    expect(await oAgenteVe(CONV_YOUTUBE)).toBe(true);

    const r = await liberar(CONV_YOUTUBE);

    // A premissa do defeito: depois de liberar, a RLS já não deixa o agente ver a linha.
    expect(await oAgenteVe(CONV_YOUTUBE)).toBe(false);
    expect(r).toEqual({ status: 200, calada: true, limpa: false, dono: null });
  });

  it("controle — WhatsApp no mesmo estado: liberar limpa o silêncio (a IA volta)", async () => {
    const r = await liberar(CONV_WHATSAPP);
    expect(r).toEqual({ status: 200, calada: false, limpa: true, dono: null });
  });
});

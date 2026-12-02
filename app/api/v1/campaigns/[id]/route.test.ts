// @vitest-environment node
/**
 * GET /api/v1/campaigns/:id — o detalhe da campanha de e-mail (#5451).
 *
 * O que este teste trava:
 *
 *   1. **O ASSUNTO chega na tela.** A tela de detalhe já renderizava
 *      `email_subject` quando `message_mode = "email"` (app/app/campaigns/[id]),
 *      e o tipo `CampanhaDetalhada` já o declarava. O campo se perdia no único
 *      elo do meio: `COLUNAS` do `select`. Sem a coluna, o PostgREST nem devolve
 *      a chave, e a tela mostra o corpo sem o assunto — sem erro nenhum.
 *   2. **Nada é inventado.** Campanha de WhatsApp devolve `email_subject: null`
 *      (a coluna existe na tabela para os dois modos), e as demais colunas de
 *      e-mail que a tela lê continuam na lista.
 *   3. **O escopo da organização continua no `select`** — o assunto não pode
 *      custar a tranca de tenant.
 *
 * O client PostgREST é o real; só o transporte é esta bancada, que devolve
 * APENAS as colunas pedidas no `select` — é isso que faz o teste reprovar de
 * verdade quando `email_subject` sai de `COLUNAS`, como o PostgREST reprovaria.
 */
import { createClient as criarSupabase } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
}));

vi.mock("@/lib/api/auth-dual", () => ({
  resolveAuthDual: deps.auth,
  tetoDeEscritaDoToken: vi.fn(async () => null),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: deps.admin }));

import { GET } from "./route";

const ORG = "22222222-2222-4222-8222-222222222222";
const CAMPANHA = "33333333-3333-4333-8333-333333333333";
const OUTRA_ORG = "44444444-4444-4444-8444-444444444444";

/** A linha inteira da tabela; a bancada entrega só o que o `select` pedir. */
function linha(extra: Record<string, unknown> = {}) {
  return {
    id: CAMPANHA,
    organization_id: ORG,
    name: "Novidades de outubro",
    description: null,
    status: "draft",
    channel_session_id: null,
    message_body: "Olá! Passando para contar as novidades.",
    email_subject: "Novidades de outubro",
    base_legal: "consent",
    lia_ref: null,
    audience_filter: {},
    audience_version: 1,
    content_version: 1,
    snapshot_total: 0,
    snapshot_eligible: 0,
    snapshot_excluded: 0,
    scheduled_at: null,
    prepared_at: null,
    started_at: null,
    paused_at: null,
    completed_at: null,
    cancelled_at: null,
    failure_code: null,
    failure_detail: null,
    intervalo_segundos: null,
    janela_inicio_hora: null,
    janela_fim_hora: null,
    teto_diario: null,
    teto_horario: null,
    pipeline_id: null,
    stage_id: null,
    agent_id: null,
    created_at: "2026-11-30T12:00:00.000Z",
    created_by: null,
    message_mode: "email",
    provider_template_name: null,
    provider_template_language: null,
    provider_template_variables: {},
    velocidade: "gradual",
    provider_broadcast_id: null,
    split_messages: false,
    ...extra,
  };
}

/** Bancada: aplica os filtros `eq.` e projeta as colunas do `select`. */
function bancada(linhas: Array<Record<string, unknown>>) {
  const consultas: URL[] = [];
  const transporte: typeof fetch = async (input) => {
    const url = new URL(String(input));
    consultas.push(url);
    const tabela = url.pathname.split("/").at(-1);
    // O pool de números extras não é o alvo: devolve vazio.
    let dados = tabela === "campaigns" ? [...linhas] : [];
    for (const [coluna, filtro] of url.searchParams) {
      if (filtro.startsWith("eq.")) dados = dados.filter((l) => l[coluna] === filtro.slice(3));
    }
    const colunas = String(url.searchParams.get("select") ?? "id")
      .split(",")
      .map((c) => c.trim());
    return Response.json(dados.map((l) => Object.fromEntries(colunas.map((c) => [c, l[c]]))));
  };
  const client = criarSupabase("http://postgrest.invalid", "chave-sintetica", {
    global: { fetch: transporte },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  deps.auth.mockResolvedValue({
    ok: true,
    supabase: client,
    organizationId: ORG,
    idioma: "pt-BR",
    actor: { type: "user", id: "11111111-1111-4111-8111-111111111111" },
  });
  deps.admin.mockReturnValue(client);
  return { consultas };
}

async function chamar(id = CAMPANHA) {
  return GET(new NextRequest(`http://localhost/api/v1/campaigns/${id}`), {
    params: Promise.resolve({ id }),
  });
}

describe("detalhe da campanha: o assunto do e-mail", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("devolve email_subject da campanha de e-mail, e o select o pede", async () => {
    const { consultas } = bancada([linha()]);
    const res = await chamar();
    expect(res.status).toBe(200);
    const dados = (await res.json()).data as Record<string, unknown>;
    expect(dados.email_subject).toBe("Novidades de outubro");
    expect(dados.message_mode).toBe("email");
    // A mesma prova por baixo: sem a coluna no `select`, o PostgREST devolve a
    // chave indefinida — e a tela fica sem o assunto, que é o defeito do #5451.
    const consulta = consultas.find((u) => u.pathname.endsWith("/campaigns"))!;
    const colunas = String(consulta.searchParams.get("select"))
      .split(",")
      .map((c) => c.trim());
    expect(colunas).toContain("email_subject");
  });

  it("mantém as outras colunas de e-mail que a tela lê", async () => {
    bancada([linha()]);
    const dados = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    expect(dados).toMatchObject({
      provider_template_name: null,
      provider_template_language: null,
      provider_template_variables: {},
      message_body: "Olá! Passando para contar as novidades.",
    });
  });

  it("campanha de WhatsApp devolve assunto nulo, sem inventar texto", async () => {
    bancada([linha({ email_subject: null, message_mode: "text", message_body: "Oi {{nome}}" })]);
    const dados = ((await (await chamar()).json()) as { data: Record<string, unknown> }).data;
    expect(dados).toHaveProperty("email_subject", null);
  });

  it("continua escopado na organização e devolve 404 fora dela", async () => {
    const { consultas } = bancada([linha({ organization_id: OUTRA_ORG })]);
    const res = await chamar();
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "campanha_nao_encontrada",
    );
    const consulta = consultas.find((u) => u.pathname.endsWith("/campaigns"))!;
    expect(consulta.pathname).toContain("/campaigns");
    expect(consulta.searchParams.get("organization_id")).toBe(`eq.${ORG}`);
    expect(consulta.searchParams.get("id")).toBe(`eq.${CAMPANHA}`);
  });
});

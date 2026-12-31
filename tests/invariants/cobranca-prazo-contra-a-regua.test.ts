import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { NextRequest } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { aplicarRegua } from "@/lib/cobranca/sincronizar";
import { POST as darPrazo } from "@/app/api/v1/admin/tenants/[id]/assinatura/prazo/route";
import { POST as registrarPagamento } from "@/app/api/v1/admin/tenants/[id]/assinatura/pagamento/route";
import { DELETE as tornarIsenta } from "@/app/api/v1/admin/tenants/[id]/assinatura/route";
import { routingPgSupabase } from "../support/routing-pg-supabase";

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/instalacao/modulos", () => ({ moduloLigado: vi.fn(async () => true) }));
vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdminEscrita: vi.fn(async () => ({ user: { id: ADMIN } })),
  falhaDaEscritaDePlatformAdmin: vi.fn(),
}));

/**
 * AS ROTAS DO DONO QUE REATIVAM CONTRA A RÉGUA QUE JÁ DECIDIU (spec da
 * cobrança §7g, D-6): "Dar prazo", "Tornar isenta" e o pagamento manual.
 *
 * A rota do prazo promete: depois do 200, a régua não suspende antes de
 * `prazo_extra_ate`, e a empresa suspensa por cobrança volta na hora. A régua
 * (`aplicarRegua`) decide sobre uma leitura e age depois, então há duas janelas:
 *   1. a régua leu a linha SEM prazo e decidiu suspender; o prazo é gravado e a
 *      rota não reativa (a empresa ainda não estava suspensa); a função SQL
 *      suspende em seguida;
 *   2. a rota leu a empresa ATIVA; a régua suspende; a rota grava o prazo e
 *      "reativa" pela leitura velha, que diz que não há o que reativar.
 * Nos dois casos as rodadas seguintes não reativam: suspensa em atraso só
 * recebe lembrete. A janela 2 vale para as três rotas, que leem a empresa
 * antes de escrever e reativam por `reativarSeSuspensaPorCobranca`. Na isenta
 * a empresa fica suspensa sem linha (a régua não tem mais o que decidir); no
 * pagamento, até a próxima rodada da régua. A janela 1 da isenta e do
 * pagamento já era fechada pela função SQL (sem linha / estado `ativa`).
 * Código real (régua, rota, funções SQL) contra Postgres
 * real; a intercalação é forçada segurando uma consulta no `pool.query`.
 */

const ORG = "c0b0a9a0-0000-4000-8000-000000000001";
const CONTROLE = "c0b0a9a0-0000-4000-8000-000000000002";
const ADMIN = "c0b0a9a0-0000-4000-8000-000000000101";
const PLANO = "c0b0a9a0-0000-4000-8000-000000000901";
const DIA = 86_400_000;

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 6,
});
const q = (text: string, args: unknown[] = []) => pool.query(text, args);
const deps = { tolerancia: async () => 5, enviarAviso: vi.fn(async () => undefined) };

/** Um pool que segura a primeira consulta que casar com `casa` até `soltar()`. */
function poolComPortao(casa: (sql: string) => boolean) {
  let chegou!: () => void;
  let soltar!: () => void;
  const chegada = new Promise<void>((r) => (chegou = r));
  const portao = new Promise<void>((r) => (soltar = r));
  let usado = false;
  const proxy = new Proxy(pool, {
    get(alvo, prop, recv) {
      if (prop !== "query") return Reflect.get(alvo, prop, recv);
      return async (text: string, values?: unknown[]) => {
        if (!usado && casa(text)) {
          usado = true;
          chegou();
          await portao;
        }
        return alvo.query(text, values);
      };
    },
  });
  return { pool: proxy as Pool, chegada, soltar: () => soltar() };
}

const situacao = async (org: string) =>
  (await q("select status || '/' || coalesce(suspended_kind, '-') s from organizations where id = $1", [org])).rows[0].s as string;

const rota = (org: string, sufixo: string, metodo: string, corpo?: unknown) =>
  new NextRequest(`http://localhost/api/v1/admin/tenants/${org}/assinatura${sufixo}`, {
    method: metodo,
    ...(corpo === undefined ? {} : { body: JSON.stringify(corpo), headers: { "content-type": "application/json" } }),
  });
const params = (org: string) => ({ params: Promise.resolve({ id: org }) });
const ontem = () => new Date(Date.now() - DIA).toISOString().slice(0, 10);

function pedidoDePrazo(org: string) {
  const ate = new Date(Date.now() + 10 * DIA).toISOString();
  return darPrazo(
    new NextRequest(`http://localhost/api/v1/admin/tenants/${org}/assinatura/prazo`, {
      method: "POST",
      body: JSON.stringify({ ate }),
      headers: { "content-type": "application/json" },
    }),
    { params: Promise.resolve({ id: org }) },
  );
}

beforeAll(async () => {
  await q("insert into auth.users (id, email) values ($1, 'admin-prazo@invariant.test') on conflict do nothing", [ADMIN]);
  for (const [org, slug] of [[ORG, "cob-prazo-regua"], [CONTROLE, "cob-prazo-controle"]])
    await q("insert into organizations (id, slug, legal_name, display_name) values ($1, $2, $3, $4) on conflict (id) do nothing", [org, slug, slug, slug]);
  await q(
    `insert into cobranca_planos (id, nome, preco_cents, intervalo, trial_dias) values ($1, 'Prazo', 4990, 'mes', 14)
       on conflict (id) do nothing`,
    [PLANO],
  );
});
afterAll(() => pool.end());

beforeEach(async () => {
  vi.mocked(createAdminClient).mockReturnValue(routingPgSupabase(pool).client as never);
  for (const org of [ORG, CONTROLE]) {
    await q(
      `update organizations set status = 'active', suspended_kind = null, suspended_at = null, suspended_reason = null, suspended_by = null
        where id = $1`,
      [org],
    );
    // Em atraso há 30 dias, aviso final dado há 3 dias, sem provedor e sem prazo:
    // a régua decide suspender (o controle prova).
    await q(
      `insert into cobranca_assinaturas (organization_id, plano_id) values ($1, $2) on conflict (organization_id) do nothing;`,
      [org, PLANO],
    );
    await q(
      `update cobranca_assinaturas
          set estado = 'em_atraso', provedor = null, vencida_desde = now() - interval '30 days',
              periodo_pago_desde = now() - interval '60 days', pagamento_inicial_pendente = false,
              ultimo_aviso = 'suspende_em_breve', ultimo_aviso_em = now() - interval '3 days', prazo_extra_ate = null
        where organization_id = $1`,
      [org],
    );
  }
});

describe("dar prazo contra a régua que já decidiu", () => {
  it("controle: sem prazo, a régua suspende a empresa por cobrança", async () => {
    expect(await aplicarRegua(routingPgSupabase(pool).client, CONTROLE, deps)).toBe("suspender");
    expect(await situacao(CONTROLE)).toBe("suspended/cobranca");
  });

  it("⭐ janela 1: a régua leu antes do prazo e suspende depois do 200", async () => {
    const g = poolComPortao((s) => s.includes("fn_cobranca_suspender_se_devendo"));
    const regua = aplicarRegua(routingPgSupabase(g.pool).client, ORG, deps);
    await g.chegada; // a régua decidiu suspender sobre a linha sem prazo

    const resposta = await pedidoDePrazo(ORG);
    expect(resposta.status).toBe(200);

    g.soltar();
    await regua;
    expect(await situacao(ORG)).toBe("active/-");

    // e a rodada seguinte, já vendo o prazo, deixa a empresa operando
    await aplicarRegua(routingPgSupabase(pool).client, ORG, deps);
    expect(await situacao(ORG)).toBe("active/-");
  });

  it("⭐ janela 2: a rota leu a empresa ativa, a régua suspende antes do prazo gravado", async () => {
    const g = poolComPortao((s) => s.includes('update "cobranca_assinaturas"') && s.includes("prazo_extra_ate"));
    vi.mocked(createAdminClient).mockReturnValue(routingPgSupabase(g.pool).client as never);
    const pedido = pedidoDePrazo(ORG);
    await g.chegada; // a rota já leu a empresa, ativa

    expect(await aplicarRegua(routingPgSupabase(pool).client, ORG, deps)).toBe("suspender");
    expect(await situacao(ORG)).toBe("suspended/cobranca"); // controle dentro do caso

    g.soltar();
    const resposta = await pedido;
    expect(resposta.status).toBe(200);
    expect(await situacao(ORG)).toBe("active/-");

    await aplicarRegua(routingPgSupabase(pool).client, ORG, deps);
    expect(await situacao(ORG)).toBe("active/-");
  });
  // A janela 2 com as outras duas rotas que reativam pela mesma função.
  it.each([
    ["tornar isenta", 'delete from "cobranca_assinaturas"', () => tornarIsenta(rota(ORG, "", "DELETE"), params(ORG))],
    [
      "pagamento manual",
      "pagamento_manual_em",
      () => registrarPagamento(rota(ORG, "/pagamento", "POST", { valor_cents: 4990, pago_em: ontem() }), params(ORG)),
    ],
  ] as const)("⭐ janela 2 em %s: a régua suspende entre a leitura da empresa e a escrita", async (_nome, marca, chamar) => {
    const g = poolComPortao((s) => s.includes("cobranca_assinaturas") && s.includes(marca));
    vi.mocked(createAdminClient).mockReturnValue(routingPgSupabase(g.pool).client as never);
    const pedido = chamar();
    await g.chegada;

    expect(await aplicarRegua(routingPgSupabase(pool).client, ORG, deps)).toBe("suspender");
    expect(await situacao(ORG)).toBe("suspended/cobranca");

    g.soltar();
    const resposta = await pedido;
    expect(resposta.status).toBe(200);
    expect(await situacao(ORG)).toBe("active/-");
  });
});

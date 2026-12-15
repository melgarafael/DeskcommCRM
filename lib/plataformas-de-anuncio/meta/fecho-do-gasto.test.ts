/**
 * O fecho do gasto (gap G6) — o que a varredura decide com cada resposta.
 *
 * A plataforma e o banco são dublês: o que se mede aqui é a DECISÃO —
 *   1. sem conexão e sem cifra, a falha é nomeada, sem tocar a plataforma;
 *   2. sem `default_account_id` a varredura recusa ANTES de ler: inventar
 *      a "primeira conta" grava o dia na conta errada e o dia perdido não
 *      volta;
 *   3. as linhas gravam pelo upsert idempotente na tripla
 *      `(organization_id, account_id, campaign_id, dia)`;
 *   4. dia sem nenhuma linha não é falha — a resposta diz `ok` com
 *      `gravadas: 0` e o cron decide se audita;
 *   5. a moeda do gasto é a da CONTA: o upsert carrega o `currency` que a
 *      plataforma usou, não o da organização.
 */
import { describe, expect, it, vi } from "vitest";

import { bancoFalso, type BancoFalso } from "@/tests/helpers/banco-falso-da-cobranca";

const h = vi.hoisted(() => ({
  credencial: vi.fn(),
  listarContas: vi.fn(),
  lerInsights: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock("../credenciais-de-leitura", () => ({
  lerCredencialDeLeitura: h.credencial,
}));
vi.mock("./insights", () => ({
  listarContas: h.listarContas,
  lerInsights: h.lerInsights,
}));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

import { diaFechado, fecharGastoDaOrganizacao, organizacoesComLeituraDaMeta } from "./fecho-do-gasto";

const ORG = "11111111-1111-4111-8111-111111111111";
const CONTA = "act_42";

function bancoFalsoE(responder: Parameters<typeof bancoFalso>[0]) {
  const banco = bancoFalso(responder);
  return { banco, cliente: banco.cliente as never };
}

function credencialOk() {
  h.credencial.mockResolvedValue({ ok: true, credencial: { accessToken: "t", contaPadrao: CONTA } });
}

function insightsOk(linhas: unknown[]) {
  h.listarContas.mockResolvedValue({
    ok: true,
    dados: [{ id: CONTA, nome: "Conta", moeda: "BRL", status: 1 }],
  });
  h.lerInsights.mockResolvedValue({ ok: true, dados: linhas });
}

function upserts(banco: BancoFalso): unknown[] {
  const chamada = banco.cadeias.find((c) => c.tabela === "meta_campaign_metrics");
  return (chamada?.passos.find((p) => p.metodo === "upsert")?.args ?? []) as unknown[];
}

describe("fecharGastoDaOrganizacao", () => {
  it("sem conexão: falha nomeada, sem tocar a plataforma", async () => {
    const { cliente } = bancoFalsoE(() => ({}));
    h.credencial.mockResolvedValue({ ok: false, motivo: "sem_conexao" });
    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado).toMatchObject({ ok: false, gravadas: 0, motivo: "sem_conexao" });
    expect(h.listarContas).not.toHaveBeenCalled();
  });

  it("chave mestra ausente: `cifra_indisponivel`, sem tocar a plataforma", async () => {
    const { cliente } = bancoFalsoE(() => ({}));
    h.credencial.mockResolvedValue({ ok: false, motivo: "cifra_indisponivel" });
    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado.motivo).toBe("cifra_indisponivel");
    expect(h.listarContas).not.toHaveBeenCalled();
  });

  it("conta padrão ausente recusa ANTES da leitura — inventar a primeira conta é o defeito", async () => {
    const { cliente } = bancoFalsoE(() => ({}));
    h.credencial.mockResolvedValue({ ok: true, credencial: { accessToken: "t", contaPadrao: null } });
    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado).toMatchObject({ ok: false, gravadas: 0, motivo: "sem_conta_padrao" });
    expect(h.lerInsights).not.toHaveBeenCalled();
  });

  it("gravou a linha: upsert idempotente, moeda da CONTA, ausência não vira zero", async () => {
    const { banco, cliente } = bancoFalsoE(() => ({ data: null }));
    credencialOk();
    insightsOk([
      {
        campaign_id: "cmp-1",
        campaign_name: "A",
        spend: "37.50",
        impressions: "1200",
        results: [{ indicator: "actions:lead", values: [{ value: "5" }] }],
        // `cost_per_result` AUSENTE de propósito: a ausência deve chegar
        // `null` no banco — 0 afirmaria medição de custo que não houve.
      },
    ]);

    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado).toMatchObject({ ok: true, gravadas: 1, contaId: CONTA, moeda: "BRL" });

    // A linha que subiu: moeda da CONTA (BRL, não a da organização),
    // centavos arredondados, e o filtro que o upsert usa é a tripla
    // idempotente (o índice único da 9719).
    const [payloadCrua, onConflict] = upserts(banco);
    // O onConflict é a chave do índice único da 9719 — reabrir o dia
    // atualiza, não duplica.
    expect(onConflict).toEqual({
      onConflict: "organization_id,account_id,campaign_id,dia",
    });
    const payload = payloadCrua as Record<string, unknown>[];
    expect(payload).toHaveLength(1);
    expect(payload[0]).toMatchObject({
      organization_id: ORG,
      account_id: CONTA,
      campaign_id: "cmp-1",
      campaign_name: "A",
      dia: "2026-12-01",
      spend_cents: 3750,
      currency: "BRL",
      impressions: 1200,
      results: 5,
      metrica_indicador: "actions:lead",
    });
    expect(payload[0].cost_per_result_cents ?? null).toBeNull();
  });

  it("dia sem veiculação: `ok` com `gravadas: 0` e sem escrita nenhuma", async () => {
    const { banco, cliente } = bancoFalsoE(() => ({ data: null }));
    credencialOk();
    insightsOk([]);
    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado).toMatchObject({ ok: true, gravadas: 0 });
    expect(upserts(banco)).toHaveLength(0);
  });

  it("falha de leitura nomeada: a conta e a moeda saem com o motivo", async () => {
    const { cliente } = bancoFalsoE(() => ({ data: null }));
    credencialOk();
    h.listarContas.mockResolvedValue({
      ok: true,
      dados: [{ id: CONTA, nome: "Conta", moeda: "BRL", status: 1 }],
    });
    h.lerInsights.mockResolvedValue({
      ok: false,
      falha: "limite_de_chamadas",
      detalhe: "613",
    });
    const resultado = await fecharGastoDaOrganizacao(cliente, ORG, "2026-12-01");
    expect(resultado).toMatchObject({
      ok: false,
      gravadas: 0,
      motivo: "limite_de_chamadas",
      detalhe: "613",
      moeda: "BRL",
    });
  });
});

describe("organizaçõesComLeituraDaMeta", () => {
  it("devolve o id de cada organização conectada, filtrado por plataforma", async () => {
    const { banco, cliente } = bancoFalsoE((cadeia) =>
      cadeia.tabela === "ad_insights_connections"
        ? {
            data: [
              { organization_id: ORG },
              { organization_id: "22222222-2222-4222-8222-222222222222" },
            ],
          }
        : {},
    );
    const ids = await organizacoesComLeituraDaMeta(cliente);
    expect(ids).toEqual([ORG, "22222222-2222-4222-8222-222222222222"]);
    const filtro = banco.cadeias
      .find((c) => c.tabela === "ad_insights_connections")
      ?.passos.find((p) => p.metodo === "eq");
    expect(filtro?.args).toEqual(["platform", "meta_ads"]);
  });

  it("falha de banco devolve vazio — a varredura segue, não derruba", async () => {
    const { cliente } = bancoFalsoE((cadeia) =>
      cadeia.tabela === "ad_insights_connections"
        ? { data: null, error: { message: "banco fora" } }
        : {},
    );
    expect(await organizacoesComLeituraDaMeta(cliente)).toEqual([]);
  });
});

describe("diaFechado — o relógio não inventa data", () => {
  it("devolve ONTEM em UTC, no formato da coluna `dia`", () => {
    // A referência é 2026-12-15 em UTC → o dia fechado é 2026-12-14.
    expect(diaFechado(new Date("2026-12-15T04:50:00Z"))).toBe("2026-12-14");
    expect(diaFechado(new Date("2026-12-15T00:00:00Z"))).toBe("2026-12-14");
  });
});

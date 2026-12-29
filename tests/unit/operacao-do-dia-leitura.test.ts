/** A leitura da Operação do dia, sobre um banco em memória que aplica os filtros. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { AVISOS_POR_JANELA } from "@/lib/ai/avisos-em-janelas";
import { MOTIVO_DA_TRANSFERENCIA } from "@/lib/leads/motivo-da-perda";
import { AVISOS_DE_FALHA, montarOperacaoDoDia, TETO_POR_SECAO } from "@/lib/operacao/operacao-do-dia";
import { lerConfiguracao } from "@/lib/operacao/regras";
import { criarClienteAdminFalso } from "@/tests/unit/helpers/cliente-admin-falso";

const ORG = "00000000-0000-4000-8000-00000000000a";
const AGORA = new Date("2026-12-10T15:00:00.000Z");

function banco(linhas: Record<string, Record<string, unknown>[]>) {
  return criarClienteAdminFalso({ orgDona: ORG, linhas, rpc: { fn_operacao_conversas_com_entrada: [] } });
}

const montar = (db: ReturnType<typeof banco>, admin = db, userId: string | null = "ana") =>
  montarOperacaoDoDia({
    db: db.cliente as SupabaseClient,
    admin: admin.cliente as SupabaseClient,
    orgId: ORG,
    userId,
    dia: "2026-12-10",
    fuso: "America/Sao_Paulo",
    config: lerConfiguracao(null),
    agora: AGORA,
  });

describe("execuções da IA com erro", () => {
  it("o motivo sai com a redação do motor, e o que não foi registrado continua nulo", async () => {
    const execucao = {
      organization_id: ORG,
      is_dry_run: false,
      status: "failed",
      conversation_id: null,
      contact_id: null,
      error_code: null,
      started_at: "2026-12-10T12:00:00.000Z",
    };
    const db = banco({
      ai_agent_runs: [
        { ...execucao, id: "r1", error_message: `Incorrect API key provided: sk-${"a1".repeat(12)}` },
        { ...execucao, id: "r2", error_message: null },
      ],
    });

    const { falhas } = await montar(db);

    expect(falhas.execucoes_da_ia.map((f) => f.erro)).toEqual(["Incorrect API key provided: [CHAVE]", null]);
  });
});

describe("avisos de falha abertos", () => {
  /** `n` avisos, do mais novo (0) para o mais velho. */
  const avisos = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `a${i}`,
      organization_id: ORG,
      status: "open",
      kind: "job_dead",
      title: "Parou",
      severity: "warn",
      created_at: new Date(AGORA.getTime() - (i + 1) * 1000).toISOString(),
    }));
  const daCentral = (db: ReturnType<typeof banco>) => db.cadeias.filter((c) => c.tabela === "agent_inbox_items");

  it("a sessão lê uma janela, e a lista diz que há mais", async () => {
    const todos = avisos(AVISOS_POR_JANELA * 3);
    // Quem lê alcança três avisos: dois na janela, um depois dela.
    const sessao = banco({ agent_inbox_items: [todos[0]!, todos[AVISOS_POR_JANELA - 1]!, todos[AVISOS_POR_JANELA]!] });
    const servidor = banco({ agent_inbox_items: todos });

    const r = await montar(sessao, servidor);

    expect(r.falhas.avisos.map((a) => a.id)).toEqual(["a0", `a${AVISOS_POR_JANELA - 1}`]);
    expect(r.truncado).toContain("avisos");
    expect(daCentral(sessao)).toHaveLength(1);
    expect(daCentral(sessao)[0]!.filtros).toEqual(
      expect.arrayContaining([
        ["organization_id", ORG],
        ["kind", [...AVISOS_DE_FALHA]],
        ["or", "para_user_id.is.null,para_user_id.eq.ana"],
        ["created_at", todos[AVISOS_POR_JANELA - 1]!.created_at],
      ]),
    );
  });

  it("fila que cabe na janela vem inteira; no teto da seção, a lista diz que há mais", async () => {
    const curta = await montar(banco({ agent_inbox_items: avisos(5) }));
    expect(curta.falhas.avisos).toHaveLength(5);
    expect(curta.truncado).not.toContain("avisos");

    const cheia = await montar(banco({ agent_inbox_items: avisos(TETO_POR_SECAO + 1) }));
    expect(cheia.falhas.avisos).toHaveLength(TETO_POR_SECAO);
    expect(cheia.truncado).toContain("avisos");
  });

  it("o relatório da organização fica com os avisos sem destinatário", async () => {
    const db = banco({ agent_inbox_items: avisos(1) });
    await montar(db, db, null);
    for (const c of daCentral(db)) expect(c.filtros).toContainEqual(["or", "para_user_id.is.null"]);
  });
});

describe("negócios fechados no dia", () => {
  const negocio = (id: string, status: "won" | "lost", lost_reason: string | null) => ({
    id,
    organization_id: ORG,
    title: `Negócio ${id}`,
    contact_id: null,
    stage_id: "etapa",
    status,
    value_cents: 1000,
    currency: "BRL",
    lost_reason,
    owner_user_id: null,
    closed_at: "2026-12-10T12:00:00.000Z",
    stage_changed_at: "2026-12-10T12:00:00.000Z",
  });

  it("a troca de funil não aparece como perda; a perda de verdade, sim", async () => {
    const { funil } = await montar(
      banco({ crm_leads: [negocio("troca", "lost", MOTIVO_DA_TRANSFERENCIA), negocio("perda", "lost", "price")] }),
    );
    expect(funil.perdidos.map((n) => n.lead_id)).toEqual(["perda"]);
  });

  it("trocas que encheriam o teto não escondem a perda nem acusam lista cortada", async () => {
    const trocas = Array.from({ length: TETO_POR_SECAO }, (_, i) =>
      negocio(`troca-${i}`, "lost", MOTIVO_DA_TRANSFERENCIA),
    );
    const { funil, truncado } = await montar(banco({ crm_leads: [...trocas, negocio("perda", "lost", "price")] }));
    expect(funil.perdidos.map((n) => n.lead_id)).toEqual(["perda"]);
    expect(truncado).not.toContain("perdidos");
  });

  it("o ganho, que não tem motivo de perda, continua na lista", async () => {
    const { funil } = await montar(banco({ crm_leads: [negocio("ganho", "won", null)] }));
    expect(funil.ganhos.map((n) => n.lead_id)).toEqual(["ganho"]);
  });
});

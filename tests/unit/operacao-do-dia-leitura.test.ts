/** A leitura da Operação do dia, sobre um banco em memória que aplica os filtros. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { montarOperacaoDoDia } from "@/lib/operacao/operacao-do-dia";
import { lerConfiguracao } from "@/lib/operacao/regras";
import { criarClienteAdminFalso } from "@/tests/unit/helpers/cliente-admin-falso";

const ORG = "00000000-0000-4000-8000-00000000000a";
const AGORA = new Date("2026-12-10T15:00:00.000Z");

function banco(linhas: Record<string, Record<string, unknown>[]>) {
  return criarClienteAdminFalso({ orgDona: ORG, linhas, rpc: { fn_operacao_conversas_com_entrada: [] } });
}

const montar = (db: ReturnType<typeof banco>) =>
  montarOperacaoDoDia({
    db: db.cliente as SupabaseClient,
    orgId: ORG,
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

/**
 * A poda dos tokens temporários do agente (#7415): sai o vencido que ninguém cita;
 * fica o válido, o de pessoa e o que algum registro aponta.
 */
import { describe, expect, it, vi } from "vitest";

import {
  QUEM_APONTA_PARA_O_TOKEN,
  TEMPO_DA_PODA_MS,
  TOKENS_POR_DELETE,
  podarTokensTemporarios,
} from "@/app/api/v1/cron/data-retention/tokens-temporarios";
import { houveEfeito, type ResultadoDaRetencao } from "@/app/api/v1/cron/data-retention/route";
import { buildEphemeralPrefix } from "@/lib/ai/runtime/mcp_token";
import type { createAdminClient } from "@/lib/supabase/admin";

import { bancoFalso, type Linha } from "../helpers/postgrest-de-tokens";

vi.mock("@/lib/env", () => ({ env: {} }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const AGORA = Date.parse("2026-12-30T12:00:00Z");
const HORA = 3_600_000;
const id = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
const MEIO = "80000000-0000-4000-8000-000000000000";

const temporario = (n: number, venceuHaHoras = 48, campos: Linha = {}): Linha => ({
  id: id(n),
  name: `agent-run:${n}`,
  prefix: buildEphemeralPrefix(id(n)),
  expires_at: new Date(AGORA - venceuHaHoras * HORA).toISOString(),
  ...campos,
});

function podar(
  tabelas: Record<string, Linha[]>,
  opcoes: { agora?: () => number; inicio?: string; erros?: Parameters<typeof bancoFalso>[1] } = {},
) {
  const banco = bancoFalso(tabelas, opcoes.erros);
  const rodada = podarTokensTemporarios(
    banco.cliente as unknown as ReturnType<typeof createAdminClient>,
    { agora: opcoes.agora ?? (() => AGORA), inicio: opcoes.inicio ?? MEIO },
  );
  return { banco, rodada, sobraram: () => banco.tabelas.api_tokens!.map((t) => t.id) };
}

describe("poda dos tokens temporários do agente", () => {
  it("apaga os vencidos, em lotes, dos dois lados do ponto de partida", async () => {
    const tokens = Array.from({ length: 250 }, (_, i) => temporario(i * 0x1000000 + 1));
    const { banco, rodada, sobraram } = podar({ api_tokens: tokens });
    expect(await rodada).toEqual({ apagados: 250, mantidos: 0, temResto: false, erro: null });
    expect(sobraram()).toEqual([]);
    expect(Math.max(...banco.deletes.map((d) => d.length))).toBe(TOKENS_POR_DELETE);
  });

  it("não apaga o ainda válido nem o que venceu há menos de um dia", async () => {
    const { rodada, sobraram } = podar({ api_tokens: [temporario(1, -1), temporario(2, 1), temporario(3, 25)] });
    expect((await rodada).apagados).toBe(1);
    expect(sobraram()).toEqual([id(1), id(2)]);
  });

  it("não apaga token de pessoa vencido, mesmo chamado agent-run:x", async () => {
    const { rodada, sobraram } = podar({ api_tokens: [temporario(1, 999, { name: "agent-run:x", prefix: "dsk_4f8a21c7" })] });
    expect((await rodada).apagados).toBe(0);
    expect(sobraram()).toEqual([id(1)]);
  });

  it.each(QUEM_APONTA_PARA_O_TOKEN)("mantém o que $tabela cita", async ({ tabela, coluna }) => {
    const { rodada, sobraram } = podar({
      api_tokens: [temporario(1), temporario(2)],
      [tabela]: [{ [coluna]: id(1) }],
    });
    expect(await rodada).toMatchObject({ apagados: 1, mantidos: 1 });
    expect(sobraram()).toEqual([id(1)]);
  });

  it("vê o citado mesmo quando outro token sozinho enche a resposta de 1.000 linhas", async () => {
    const { rodada, sobraram } = podar({
      api_tokens: [temporario(1), temporario(2), temporario(3)],
      api_audit_log: [
        ...Array.from({ length: 1500 }, () => ({ actor_api_token_id: id(1) })),
        { actor_api_token_id: id(2) },
      ],
    });
    expect(await rodada).toMatchObject({ apagados: 1, mantidos: 2 });
    expect(sobraram()).toEqual([id(1), id(2)]);
  });

  it("sem conseguir ler quem cita, não apaga nada e diz o motivo", async () => {
    const { banco, rodada } = podar({ api_tokens: [temporario(1)] }, { erros: { api_audit_log: { message: "timeout" } } });
    expect(await rodada).toMatchObject({ apagados: 0, erro: "api_audit_log: timeout" });
    expect(banco.deletes).toEqual([]);
  });

  it.each(["PGRST205", "42P01"])("sem o módulo Trabalhadores (%s), apaga os livres e mantém os citados", async (code) => {
    const { rodada, sobraram } = podar(
      { api_tokens: [temporario(1), temporario(2)], api_audit_log: [{ actor_api_token_id: id(1) }] },
      { erros: { trabalhadores_execucoes: { message: "tabela ausente", code } } },
    );
    expect(await rodada).toEqual({ apagados: 1, mantidos: 1, temResto: false, erro: null });
    expect(sobraram()).toEqual([id(1)]);
  });

  it("outro erro em trabalhadores_execucoes para a poda", async () => {
    const { banco, rodada } = podar(
      { api_tokens: [temporario(1)] },
      { erros: { trabalhadores_execucoes: { message: "timeout", code: "57014" } } },
    );
    expect(await rodada).toMatchObject({ apagados: 0, erro: "trabalhadores_execucoes: timeout" });
    expect(banco.deletes).toEqual([]);
  });

  it.each(QUEM_APONTA_PARA_O_TOKEN.filter((q) => !q.opcional))("$tabela ausente para a poda", async ({ tabela }) => {
    const { banco, rodada } = podar(
      { api_tokens: [temporario(1)] },
      { erros: { [tabela]: { message: "tabela ausente", code: "PGRST205" } } },
    );
    expect(await rodada).toMatchObject({ apagados: 0, erro: `${tabela}: tabela ausente` });
    expect(banco.deletes).toEqual([]);
  });

  it("para quando o tempo acaba e avisa que sobrou", async () => {
    let chamadas = 0;
    const agora = () => AGORA + (chamadas++ < 4 ? 0 : TEMPO_DA_PODA_MS);
    const { rodada, sobraram } = podar({ api_tokens: Array.from({ length: 50 }, (_, i) => temporario(i)) }, { agora, inicio: id(99) });
    const poda = await rodada;
    expect(poda.temResto).toBe(true);
    expect(poda.apagados).toBeGreaterThan(0);
    expect(sobraram()).toHaveLength(50 - poda.apagados);
  });

  it("rodada que só apagou tokens deixa registro na auditoria", () => {
    const so = (n: number) => houveEfeito({ tokens_temporarios_apagados: n } as ResultadoDaRetencao);
    expect(so(1)).toBe(true);
    expect(so(0)).toBe(false);
  });
});

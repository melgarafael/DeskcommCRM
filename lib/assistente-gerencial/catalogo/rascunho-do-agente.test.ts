// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { testarVersaoDoAgente } from "@/lib/ai/agents/teste-da-versao";
import { salvarInstrucaoRevisada } from "@/lib/ai/agents/edicao";
import type { ContextoPlano } from "./preparar-plano";
import { conferirAgente, executarAgente, proporAgente } from "./rascunho-do-agente";
import type { PassoDoAgente } from "./plano";
vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 2).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/agent-engine/db/request-pool", () => ({ getRequestPool: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/ai/agents/teste-da-versao", () => ({ testarVersaoDoAgente: vi.fn() }));
vi.mock("@/lib/ai/agents/edicao", () => ({ salvarInstrucaoRevisada: vi.fn() }));
const org = randomUUID(),
  usuario = randomUUID(),
  id = randomUUID(),
  vid = randomUUID(),
  data = new Date();
function tabela(dados: unknown) {
  const f = () => vi.fn().mockReturnThis();
  return {
    select: f(),
    eq: f(),
    is: f(),
    maybeSingle: f(),
    limit: f(),
    throwOnError: vi.fn().mockResolvedValue({ data: dados }),
  };
}
function preparar() {
  const agente = tabela([{ id, name: "Recepção", published_version_id: null }]);
  const versao = tabela([{ id: vid, status: "draft", version_number: 2 }]);
  const run = tabela({
    status: "completed",
    input_text: "Bom dia!",
    output_text: "Em que posso ajudar?",
    completed_at: data.toISOString(),
    error_code: null,
  });
  const tabelas = { ai_agents: agente, ai_agent_versions: versao, ai_agent_runs: run };
  const c = {
    org,
    usuario,
    requestId: randomUUID(),
    db: { from: (nome: keyof typeof tabelas) => tabelas[nome] },
  } as unknown as ContextoPlano;
  const linha = { revisao: "123", texto: "Diga bom dia e pergunte o horário.", criado: data };
  const query = vi.fn().mockResolvedValue({ rows: [linha] });
  vi.mocked(getRequestPool).mockReturnValue({ query } as never);
  return { c, linha, query, agente, versao, run };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "false");
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org },
    user: { id: usuario },
  } as never);
});
afterEach(() => vi.unstubAllEnvs());
const teste = { nome: "Recepção", operacao: { tipo: "teste", fala: "Bom dia!" } } as const;
it("um teste confirmado usa a fala original, a mesma versão e um único ID de execução", async () => {
  const { c, run } = preparar();
  const p = (await proporAgente(c, "", teste)).dados.passos[0] as PassoDoAgente;
  expect(testarVersaoDoAgente).not.toHaveBeenCalled();
  vi.mocked(testarVersaoDoAgente).mockResolvedValue({ ok: true, data: {} });
  await executarAgente(c, p, async () => {});
  expect(testarVersaoDoAgente).toHaveBeenCalledWith(
    {},
    expect.objectContaining({
      orgId: org,
      agentId: id,
      versionId: vid,
      idDaPreviaRevisada: p.resultado,
      pedido: { sample_message: "Bom dia!" },
    }),
  );
  expect(await conferirAgente(c, p)).toMatchObject({
    id: p.resultado,
    previa: { texto: "Em que posso ajudar?", bloqueada: false },
  });
  expect(run.eq).toHaveBeenCalledWith("organization_id", org);
  expect(run.eq).toHaveBeenCalledWith("is_dry_run", true);
  expect(testarVersaoDoAgente).toHaveBeenCalledTimes(1);
  run.throwOnError.mockResolvedValue({
    data: { status: "completed", input_text: "Outra fala", completed_at: data.toISOString() },
  });
  await expect(conferirAgente(c, p)).rejects.toThrow("Confira");
});
it("preserva o texto ao redor do trecho e recusa uma revisão alterada na leitura ou na escrita", async () => {
  const { c, query, linha } = preparar();
  const p = (
    await proporAgente(c, "", {
      nome: "Recepção",
      operacao: { tipo: "instrucao", trecho: "bom dia", texto: "boa tarde" },
    })
  ).dados.passos[0] as PassoDoAgente;
  expect(salvarInstrucaoRevisada).not.toHaveBeenCalled();
  query.mockResolvedValueOnce({ rows: [{ ...linha, revisao: "124" }] });
  await expect(executarAgente(c, p, async () => {})).rejects.toThrow("mudaram");
  expect(salvarInstrucaoRevisada).not.toHaveBeenCalled();
  vi.mocked(salvarInstrucaoRevisada).mockResolvedValue(false);
  await expect(executarAgente(c, p, async () => {})).rejects.toThrow("mudaram");
  expect(salvarInstrucaoRevisada).toHaveBeenCalledWith(
    expect.objectContaining({
      org,
      agente: id,
      versao: vid,
      revisao: "123",
      texto: "Diga boa tarde e pergunte o horário.",
    }),
  );
  await expect(conferirAgente(c, p)).rejects.toThrow("mudaram");
});
it("impede acesso de outra sessão e recusa rascunhos superados ou agente ambíguo", async () => {
  const { c, agente, versao, query } = preparar();
  vi.mocked(requireRole).mockResolvedValueOnce({
    ok: true,
    org: { orgId: randomUUID() },
    user: { id: usuario },
  } as never);
  await expect(proporAgente(c, "", teste)).rejects.toThrow("permissão");
  expect(agente.select).not.toHaveBeenCalled();
  const pub = randomUUID();
  agente.throwOnError.mockResolvedValueOnce({
    data: [{ id, name: "Recepção", published_version_id: pub }],
  });
  versao.throwOnError.mockResolvedValueOnce({
    data: [
      { id: vid, version_number: 1, status: "draft" },
      { id: pub, version_number: 2, status: "published" },
    ],
  });
  await expect(proporAgente(c, "", teste)).rejects.toThrow("rascunho");
  agente.throwOnError.mockResolvedValueOnce({ data: [{}, {}] });
  await expect(proporAgente(c, "", teste)).rejects.toThrow("nome exato");
  expect(query).not.toHaveBeenCalled();
});
it("recusa stub, fala sem recibo e um plano revogado antes de consumir modelo", async () => {
  const { c, run } = preparar();
  const p = (await proporAgente(c, "", teste)).dados.passos[0] as PassoDoAgente;
  await expect(
    executarAgente(c, p, async () => {
      throw Error("módulo desligado");
    }),
  ).rejects.toThrow("desligado");
  vi.stubEnv("INTERNAL_AGENT_RUN_STUB", "true");
  await expect(executarAgente(c, p, async () => {})).rejects.toThrow("desativado");
  run.throwOnError.mockResolvedValue({ data: null });
  await expect(conferirAgente(c, p)).rejects.toThrow("Confira");
  expect(testarVersaoDoAgente).not.toHaveBeenCalled();
});

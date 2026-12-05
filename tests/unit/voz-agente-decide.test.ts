import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #4228 — UMA VOZ POR AGENTE E O MODO "O AGENTE DECIDE QUANDO FALAR".
 *
 * A primeira metade da issue (voz própria por agente) já está na `main` desde
 * o #4247: `ai_agents.config.voz_voice_id` vence a voz da organização. Esta
 * fatia entrega a segunda metade, `voz_quando = 'agente_decide'`:
 *
 *   1. no modo novo a voz é resolvida no turno MESMO quando o cliente só
 *      escreveu — sem isso o modelo não teria como escolher falar;
 *   2. cada envio decide: o modelo pede `falar: true` no `send_message`, e só
 *      então a nota de voz sai; sem o campo, a mensagem segue em texto;
 *   3. quem mandou ÁUDIO continua recebendo áudio, como no `espelhar` — o
 *      `agente_decide` só ACRESCENTA os casos escolhidos pelo modelo;
 *   4. o bloco do sistema no modo novo ensina a escolha; o bloco de "esta
 *      resposta vai sair como nota de voz" continua exclusivo dos modos em que
 *      a fala já está decidida.
 */

const { resolveOrgLlmConfigMock, aplicarOrcamentoMock, chaveDaTelaMock } = vi.hoisted(() => ({
  resolveOrgLlmConfigMock: vi.fn(),
  aplicarOrcamentoMock: vi.fn(),
  chaveDaTelaMock: vi.fn(),
}));

vi.mock("@/lib/instalacao/comportamento", () => ({ chaveDeOrcamentoDaInstalacao: chaveDaTelaMock }));
vi.mock("@/lib/agent-engine/edge/llm/credentials", () => ({
  resolveOrgLlmConfig: resolveOrgLlmConfigMock,
}));
vi.mock("@/lib/agent-engine/edge/llm/run-model-call", () => ({
  aplicarOrcamento: aplicarOrcamentoMock,
  LlmBudgetExceededError: class LlmBudgetExceededError extends Error {
    constructor() {
      super("llm_budget_exceeded");
      this.name = "LlmBudgetExceededError";
    }
  },
}));

import * as vozDoTurno from "@/lib/agent-engine/agent/voz-do-turno";
import { versionCreateSchema } from "@/lib/ai/agents/validation";

const VOZ = { apiKey: "k", voiceId: "v1", formato: "mp3" as const };

function poolPorOrg(settingsPorOrg: Record<string, Record<string, unknown> | null>) {
  const query = vi.fn(async (_sql: string, params: unknown[]) => ({
    rows: [{ settings: settingsPorOrg[String(params[0])] ?? null }],
  }));
  return { query } as never;
}

function base(tenantId: string, vozVoiceId: string | null) {
  return {
    pool: poolPorOrg({ [tenantId]: { voz: { voice_id: "voz-da-org", model_id: "eleven_turbo_v2" } } }),
    tenantId,
    cfg: {},
    voiceNote: "server-convert" as const,
    vozEnabled: true,
    vozQuando: "agente_decide" as const,
    vozVoiceId,
    inboundType: "chat",
  };
}

beforeEach(() => {
  resolveOrgLlmConfigMock.mockReset();
  resolveOrgLlmConfigMock.mockResolvedValue({ apiKey: "k" });
  aplicarOrcamentoMock.mockReset();
  aplicarOrcamentoMock.mockResolvedValue(undefined);
  chaveDaTelaMock.mockReset();
  chaveDaTelaMock.mockImplementation((piso: string) => piso);
});

describe("voz por agente no modo 'agente_decide'", () => {
  it("resolve a voz de CADA agente mesmo com o cliente escrevendo (sem áudio)", async () => {
    const leo = await vozDoTurno.resolverVozDoTurno(base("org-a", "voz-do-leo"));
    const helena = await vozDoTurno.resolverVozDoTurno(base("org-a", "voz-da-helena"));

    expect(
      leo?.voiceId,
      "o modo 'agente_decide' precisa resolver a voz do agente mesmo em turno de texto: sem isso ele não pode escolher falar",
    ).toBe("voz-do-leo");
    expect(
      helena?.voiceId,
      "cada agente no mesmo número precisa falar com a PRÓPRIA voz — a voz de um não pode tocar pelo outro",
    ).toBe("voz-da-helena");
    expect(leo?.voiceId).not.toBe(helena?.voiceId);
  });

  it("agente sem voz própria herda a da organização, como nos outros modos", async () => {
    const r = await vozDoTurno.resolverVozDoTurno(base("org-a", null));
    expect(r?.voiceId).toBe("voz-da-org");
  });

  it("canal que não entrega nota de voz continua em texto, sem resolver voz", async () => {
    const r = await vozDoTurno.resolverVozDoTurno({
      ...base("org-a", "voz-do-leo"),
      voiceNote: "none",
    });
    expect(r).toBeNull();
  });
});

describe("deveFalarNesteEnvio — a escolha é do agente, por envio", () => {
  it("existe: o modo novo precisa de uma decisão no envio, não só no turno", () => {
    expect(
      typeof (vozDoTurno as unknown as Record<string, unknown>).deveFalarNesteEnvio,
      "falta `deveFalarNesteEnvio` em voz-do-turno.ts: sem ela o `falar: true` do modelo não chega à síntese",
    ).toBe("function");
  });

  it("fala quando o modelo manda `falar: true`", () => {
    expect(
      vozDoTurno.deveFalarNesteEnvio(VOZ, "agente_decide", "chat", true),
      "no modo 'agente_decide', `falar: true` no send_message tem de produzir nota de voz",
    ).toBe(true);
  });

  it("fica em texto quando o modelo não pede para falar", () => {
    expect(vozDoTurno.deveFalarNesteEnvio(VOZ, "agente_decide", "chat", undefined)).toBe(false);
    expect(vozDoTurno.deveFalarNesteEnvio(VOZ, "agente_decide", "chat", false)).toBe(false);
  });

  it("quem mandou áudio continua recebendo áudio, mesmo sem `falar: true`", () => {
    expect(
      vozDoTurno.deveFalarNesteEnvio(VOZ, "agente_decide", "audio", undefined),
      "o 'agente_decide' só ACRESCENTA casos: o espelho do áudio do cliente não pode ser perdido",
    ).toBe(true);
  });

  it("nos outros modos o envio segue a decisão já tomada no turno", () => {
    expect(vozDoTurno.deveFalarNesteEnvio(VOZ, "sempre", "chat", undefined)).toBe(true);
    expect(vozDoTurno.deveFalarNesteEnvio(VOZ, "espelhar", "chat", false)).toBe(true);
    expect(vozDoTurno.deveFalarNesteEnvio(null, "agente_decide", "chat", true)).toBe(false);
  });
});

describe("o bloco do sistema no modo 'agente_decide'", () => {
  it("explica a escolha e o campo `falar`", () => {
    const bloco = (vozDoTurno as unknown as Record<string, unknown>).BLOCO_DO_AGENTE_DECIDE;
    expect(
      typeof bloco,
      "falta `BLOCO_DO_AGENTE_DECIDE`: sem ele o modelo não sabe que PODE falar nem como pedir",
    ).toBe("string");
    const texto = String(bloco);
    expect(texto).toContain("falar: true");
    expect(texto).toContain("explicação do produto");
    expect(texto).toContain("saudação");
  });

  it("só o modo novo recebe o bloco de escolha; o modo decidido mantém o bloco de nota garantida", () => {
    expect(vozDoTurno.blocoDaRespostaFalada({ ...VOZ, agenteDecide: true })).toBe(
      vozDoTurno.BLOCO_DO_AGENTE_DECIDE,
    );
    expect(vozDoTurno.blocoDaRespostaFalada(VOZ)).toBe(vozDoTurno.BLOCO_DA_RESPOSTA_FALADA);
    expect(vozDoTurno.blocoDaRespostaFalada(null)).toBeNull();
  });
});

describe("a superfície do modo novo", () => {
  it("a validação da versão aceita 'agente_decide'", () => {
    expect(
      versionCreateSchema.shape.voz_quando.safeParse("agente_decide").success,
      "versionCreateSchema precisa aceitar voz_quando='agente_decide', senão a tela salva e a API recusa",
    ).toBe(true);
  });

  it("o `falar` vai ao modelo só no `agente_decide`: fora do schema base, composto com a parada", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    const inicio = fonte.indexOf("send_message: {");
    const fim = fonte.indexOf("update_lead_state: {", inicio);
    expect(inicio).toBeGreaterThan(-1);
    expect(
      fonte.slice(inicio, fim),
      "o `falar` no schema base do `send_message` vai no prompt de TODO turno de todo agente, inclusive de voz desligada",
    ).not.toMatch(/\bfalar\s*:/);

    expect(vozDoTurno.CAMPO_FALAR.falar.safeParse(true).success).toBe(true);
    expect(vozDoTurno.CAMPO_FALAR.falar.safeParse(undefined).success).toBe(true);

    // Os dois campos opcionais saem do MESMO extend: partir do base para a parada
    // apagaria o `falar` nos turnos de inbound com a parada ligada.
    const composicao = fonte.indexOf("...(vozParaEsteTurno?.agenteDecide === true ? CAMPO_FALAR : {}),");
    expect(composicao, "o `falar` precisa entrar no schema do envio só quando `agenteDecide`").toBeGreaterThan(-1);
    expect(fonte.slice(composicao - 120, composicao)).toContain(
      "AGENT_TOOL_DEFS.send_message.inputSchema.extend({",
    );
    expect(
      fonte.slice(composicao, composicao + 200),
      "o `encerra_turno` da parada precisa se compor com o `falar`, no mesmo extend",
    ).toContain("CAMPO_ENCERRA_TURNO");
    expect(fonte).not.toContain("AGENT_TOOL_DEFS.send_message.inputSchema.extend(CAMPO_ENCERRA_TURNO)");
  });

  it("o turno consulta a decisão por envio e entrega o `falar` do modelo", () => {
    const fonte = readFileSync(join(process.cwd(), "lib/agent-engine/agent/inbound-turn.ts"), "utf8");
    expect(
      fonte,
      "o turno precisa chamar `deveFalarNesteEnvio` no caminho da voz — uma função sem chamador não muda comportamento",
    ).toContain("deveFalarNesteEnvio(");
    expect(fonte, "o execute do send_message precisa ler `falar` dos argumentos").toMatch(/\bfalar\b/);
  });

  it("o loader do agente publicado não rebaixa 'agente_decide' para 'espelhar'", () => {
    const fonte = readFileSync(
      join(process.cwd(), "lib/agent-engine/agent/agent-config.ts"),
      "utf8",
    );
    expect(
      fonte,
      "sem 'agente_decide' na lista de `vozQuando` do agent-config, a versão salva volta a 'espelhar' em silêncio",
    ).toContain("r.voz_quando === 'agente_decide'");
  });

  it("a migration e o bloco único do baseline aceitam o valor novo", () => {
    const caminho = join(
      process.cwd(),
      "supabase/migrations/20261205160001_9657_voz_agente_decide.sql",
    );
    expect(
      existsSync(caminho),
      "falta a migration 9657: o CHECK fechado de voz_quando recusaria 'agente_decide' no banco",
    ).toBe(true);
    expect(readFileSync(caminho, "utf8")).toContain("'agente_decide'");

    const baseline = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
    // A ÚLTIMA, não a primeira (CLAUDE.md, item 10): o bloco é `drop constraint if
    // exists` seguido de `add constraint` no MESMO `do`, então o primeiro casamento
    // é o drop — o nome da definição morta que o arquivo derruba antes de instalar a
    // nova. O `add` (o que o banco fica tendo) é o último.
    const bloco = baseline.lastIndexOf("ai_agent_versions_voz_quando_check");
    expect(bloco).toBeGreaterThan(-1);
    expect(
      baseline.slice(bloco, bloco + 600),
      "a definição viva da constraint no baseline (o `add`, o último casamento) precisa do valor novo — um segundo bloco `add` quebraria o update.sh",
    ).toContain("'agente_decide'");
  });
});

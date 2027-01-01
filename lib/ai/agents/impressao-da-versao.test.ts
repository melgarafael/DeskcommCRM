/**
 * A IMPRESSÃO DO CONTEÚDO DE UMA VERSÃO — o que entra, o que fica de fora.
 *
 * A caixa de publicar mostra um rascunho; o servidor só publica se a linha de
 * agora der a MESMA impressão. Então:
 *   - o mesmo conteúdo dá a mesma impressão (senão toda publicação seria recusada);
 *   - QUALQUER campo que vai ao ar mudando muda a impressão (senão publica-se o
 *     que ninguém viu);
 *   - o que não vai ao ar (identidade, estado, datas) não muda nada (senão a
 *     releitura da mesma linha já recusaria).
 *
 * E a decisão é de TODA coluna da tabela, medida no `baseline.sql`: coluna nova
 * sem decisão reprova aqui, em vez de ficar fora da impressão em silêncio.
 *
 *     pnpm vitest run lib/ai/agents/impressao-da-versao.test.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { impressaoDaVersao } from "./impressao-da-versao";
import { linhaDoRascunhoClonado, type LinhaDaVersao } from "./linha-da-versao";

const LINHA: LinhaDaVersao = {
  system_prompt: "Atenda com calma.\nNunca prometa prazo.",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  credential_id: "cred-1",
  tool_ids: ["crm_buscar_contato"],
  trigger_config: { events: ["message.inbound"] },
  channel_session_id: "canal-1",
  max_steps: 10,
  token_budget: 50000,
  cost_budget_cents: 50,
  history_message_window: 20,
  history_token_window: 8000,
  handoff_keywords: ["atendente"],
  handoff_tool_enabled: true,
  handoff_legal_enabled: false,
  image_vision_enabled: true,
  proposal_ai_draft_enabled: false,
  cases_enabled: false,
  operator_enabled: false,
  operator_model: null,
  operator_tool_ids: [],
  pipeline_ids: ["funil-1"],
  knowledge_source_ids: ["material-1"],
  skill_names: null,
  split_messages: false,
  split_max_chars: 600,
  inbound_debounce_ms: 4000,
  reply_min_interval_ms: 1500,
  followup: { enabled: false, flow_pointer_ids: [] },
  voz_enabled: false,
  voz_quando: "espelhar",
  voz_max_por_conversa: null,
};

/** Um valor diferente do de `LINHA`, por campo. `Record` cheio: campo novo sem troca não compila. */
const OUTRO_VALOR: { [C in keyof LinhaDaVersao]: LinhaDaVersao[C] } = {
  system_prompt: "Atenda com calma.\nNunca prometa preço.",
  provider: "openai",
  model: "gpt-5-mini",
  credential_id: "cred-2",
  tool_ids: ["crm_buscar_contato", "crm_criar_tarefa"],
  trigger_config: { events: ["message.inbound"], horario: "comercial" },
  channel_session_id: "canal-2",
  max_steps: 11,
  token_budget: 60000,
  cost_budget_cents: 80,
  history_message_window: 30,
  history_token_window: 9000,
  handoff_keywords: ["atendente", "humano"],
  handoff_tool_enabled: false,
  handoff_legal_enabled: true,
  image_vision_enabled: false,
  proposal_ai_draft_enabled: true,
  cases_enabled: true,
  operator_enabled: true,
  operator_model: "claude-haiku-4-5",
  operator_tool_ids: ["crm_mover_negocio"],
  pipeline_ids: ["funil-1", "funil-2"],
  knowledge_source_ids: ["material-1", "material-2"],
  skill_names: [],
  split_messages: true,
  split_max_chars: 800,
  inbound_debounce_ms: 9000,
  reply_min_interval_ms: 3000,
  followup: { enabled: true, flow_pointer_ids: [] },
  voz_enabled: true,
  voz_quando: "sempre",
  voz_max_por_conversa: 3,
};

/** O que não vai ao ar: a identidade da linha e o ciclo de vida dela. */
const FORA_DA_IMPRESSAO = [
  "id",
  "organization_id",
  "agent_id",
  "version_number",
  "status",
  "published_at",
  "superseded_at",
  "created_at",
  "created_by",
  "provisioning_origin",
];

/**
 * Colunas que o motor lê e que NENHUM caminho de salvar rascunho grava (nem a
 * tela, nem a API, nem o MCP): não estão em `VERSION_COLUMNS`, a caixa não as
 * mostra e um rascunho não tem como mudá-las. Ficam fora da impressão enquanto
 * for assim — a coluna que ganhar escritor sai daqui e entra em `LinhaDaVersao`.
 */
const SEM_ESCRITOR_NO_RASCUNHO = ["reserve_provider", "reserve_model", "multimodal_input", "video_frames_enabled"];

/** Toda coluna de `ai_agent_versions`: o CREATE TABLE e os `add column` do apêndice. */
function colunasNoBaseline(): string[] {
  const sql = readFileSync(join(process.cwd(), "supabase/baseline.sql"), "utf8");
  const criacao = /CREATE TABLE IF NOT EXISTS "public"\."ai_agent_versions" \(([\s\S]*?)\n\);/.exec(sql);
  if (!criacao) throw new Error("CREATE TABLE de ai_agent_versions não encontrado no baseline");
  const doCorpo = [...(criacao[1] ?? "").matchAll(/^\s+"([a-z_0-9]+)" /gm)].map((m) => m[1] ?? "");
  const doApendice = [
    ...sql.matchAll(/alter table (?:only )?(?:"?public"?\.)?"?ai_agent_versions"?\s[^;]*;/gi),
  ].flatMap((alter) =>
    [...alter[0].matchAll(/add column (?:if not exists )?"?([a-z_0-9]+)"?/gi)].map((m) => m[1] ?? ""),
  );
  return [...new Set([...doCorpo, ...doApendice])];
}

describe("impressaoDaVersao", () => {
  it("o mesmo conteúdo dá a mesma impressão — inclusive lido de novo, em outra ordem de chaves", () => {
    const relida = Object.fromEntries(Object.entries(LINHA).reverse()) as unknown as LinhaDaVersao;
    const comJsonEmOutraOrdem = { ...LINHA, followup: { flow_pointer_ids: [], enabled: false } };

    expect(impressaoDaVersao(LINHA)).toMatch(/^[0-9a-f]{64}$/);
    expect(impressaoDaVersao(relida)).toBe(impressaoDaVersao(LINHA));
    expect(impressaoDaVersao(comJsonEmOutraOrdem)).toBe(impressaoDaVersao(LINHA));
  });

  it.each(Object.keys(OUTRO_VALOR) as Array<keyof LinhaDaVersao>)(
    "mudar %s muda a impressão",
    (campo) => {
      const mudada = { ...LINHA, [campo]: OUTRO_VALOR[campo] };

      expect(impressaoDaVersao(mudada)).not.toBe(impressaoDaVersao(LINHA));
    },
  );

  it("o que não vai ao ar não muda a impressão: identidade, estado e datas da linha", () => {
    const publicada = {
      ...LINHA,
      id: "outra-linha",
      organization_id: "org",
      agent_id: "agente",
      version_number: 9,
      status: "published",
      published_at: "2026-12-23T12:00:00.000Z",
      superseded_at: null,
      created_at: "2026-12-01T12:00:00.000Z",
      created_by: "alguem",
      provisioning_origin: "onboarding",
    };

    expect(Object.keys(publicada).filter((c) => !(c in LINHA)).sort()).toEqual([...FORA_DA_IMPRESSAO].sort());
    expect(impressaoDaVersao(publicada)).toBe(impressaoDaVersao(LINHA));
  });

  it("toda coluna da tabela tem decisão: entra na impressão ou está numa lista de fora, com motivo", () => {
    const naImpressao = Object.keys(linhaDoRascunhoClonado(LINHA));
    const decididas = [...naImpressao, ...FORA_DA_IMPRESSAO, ...SEM_ESCRITOR_NO_RASCUNHO];
    const colunas = colunasNoBaseline();

    // Controle do leitor: se ele não achar a tabela inteira, o resto não mede nada.
    expect(colunas).toEqual(expect.arrayContaining(["system_prompt", "knowledge_source_ids", "voz_quando"]));
    expect(colunas.length).toBeGreaterThanOrEqual(45);

    expect(
      colunas.filter((c) => !decididas.includes(c)),
      "coluna nova em ai_agent_versions: ou entra em LinhaDaVersao (e na impressão), ou numa das listas de fora deste teste",
    ).toEqual([]);
    expect(decididas.filter((c) => !colunas.includes(c)), "decisão sobre coluna que não existe mais").toEqual([]);
    expect(new Set(decididas).size, "a mesma coluna está em duas listas").toBe(decididas.length);
  });
});

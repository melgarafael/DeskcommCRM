/**
 * NO GATILHO, LISTA VAZIA E CHAVE AUSENTE DÃO NO MESMO — na caixa de publicar e no
 * Histórico.
 *
 * Medido pela tela no #6968: a versão salva pela tela grava
 * `trigger_config.filters` com as seis listas do público vazias (o schema as
 * completa com `.default([])`); a criada pela API grava sem elas. Para o motor
 * (`lerPublicoDoGatilho`) as duas são "sem filtro", mas a caixa acusava "Quando
 * ele entra em ação: alterado" justamente quando um rascunho salvo por
 * aplicativo era comparado com uma versão salva pela tela.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { PublishConfirmDialog } from "@/app/app/ai/agents/[id]/_components/PublishConfirmDialog";
import { VersionDiff } from "@/app/app/ai/agents/[id]/_components/VersionDiff";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import { gatilhoComparavel, textoEstavel } from "@/lib/ai/agents/mesmo-rascunho";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

/** O gatilho como a API de versões grava (resposta real da bancada do #6968). */
const GATILHO_DA_API = {
  events: ["message"],
  filters: { ignore_self: true, ignore_groups: true, keyword_regex: null, business_hours: null },
  concurrency: "one_per_conversation",
};

/** O mesmo gatilho como a tela grava: as seis listas do público, vazias. */
const GATILHO_DA_TELA = {
  ...GATILHO_DA_API,
  filters: {
    ...GATILHO_DA_API.filters,
    include_tags: [],
    exclude_tags: [],
    include_sources: [],
    exclude_sources: [],
    include_pipeline_ids: [],
    exclude_pipeline_ids: [],
  },
};

const PUBLICADA_PELA_TELA: AgentVersionRow = {
  id: "v6",
  organization_id: "org",
  agent_id: "agente",
  version_number: 6,
  system_prompt: "Você é a recepção de uma clínica.",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  credential_id: null as unknown as string,
  tool_ids: [],
  trigger_config: GATILHO_DA_TELA,
  channel_session_id: null as unknown as string,
  max_steps: 10,
  token_budget: 50000,
  cost_budget_cents: 50,
  history_message_window: 20,
  history_token_window: 8000,
  handoff_keywords: [],
  handoff_tool_enabled: true,
  handoff_legal_enabled: false,
  image_vision_enabled: true,
  proposal_ai_draft_enabled: false,
  cases_enabled: false,
  operator_enabled: false,
  operator_model: null,
  operator_tool_ids: [],
  pipeline_ids: [],
  knowledge_source_ids: [],
  skill_names: null,
  split_messages: false,
  split_max_chars: 600,
  inbound_debounce_ms: 4000,
  reply_min_interval_ms: 1000,
  followup: { enabled: false, flow_pointer_ids: [] },
  voz_enabled: false,
  voz_quando: "espelhar",
  voz_max_por_conversa: null,
  status: "published",
  published_at: "2026-12-23T12:00:00.000Z",
  superseded_at: null,
  created_at: "2026-12-23T11:00:00.000Z",
  created_by: null,
};

function rascunhoDoAplicativo(trigger_config: Record<string, unknown>): AgentVersionRow {
  return { ...PUBLICADA_PELA_TELA, id: "v7", version_number: 7, status: "draft", published_at: null, trigger_config };
}

const PUBLICADA_PELA_API: AgentVersionRow = { ...PUBLICADA_PELA_TELA, trigger_config: GATILHO_DA_API };

function caixa(draft: AgentVersionRow, published: AgentVersionRow = PUBLICADA_PELA_TELA): string {
  render(
    <PublishConfirmDialog
      open
      onOpenChange={() => {}}
      draft={draft}
      published={published}
      onConfirm={() => {}}
      isPending={false}
    />,
  );
  return screen.getByTestId("o-que-muda").textContent ?? "";
}

function historico(versaoB: AgentVersionRow, versaoA: AgentVersionRow = PUBLICADA_PELA_TELA): string {
  const { container } = render(<VersionDiff versionA={versaoA} versionB={versaoB} />);
  return container.textContent ?? "";
}

const COM_UM_PUBLICO = { ...GATILHO_DA_API, filters: { ...GATILHO_DA_API.filters, include_tags: ["cliente"] } };

describe("gatilho: lista do público vazia × chave ausente", () => {
  it("a régua iguala as seis listas vazias à ausência delas", () => {
    expect(textoEstavel(gatilhoComparavel(GATILHO_DA_TELA))).toBe(textoEstavel(gatilhoComparavel(GATILHO_DA_API)));
  });

  it("e não iguala lista vazia fora do público: `events: []` não é o padrão", () => {
    expect(textoEstavel(gatilhoComparavel({ events: [] }))).not.toBe(textoEstavel(gatilhoComparavel({})));
  });

  it("caixa: rascunho do aplicativo contra versão da tela, nada mudou", () => {
    const texto = caixa(rascunhoDoAplicativo(GATILHO_DA_API));

    expect(texto).toBe("Este rascunho é igual à versão publicada: publicar não muda o atendimento.");
  });

  it("caixa: uma lista do público com item contra a chave ausente é mudança", () => {
    const texto = caixa(rascunhoDoAplicativo(COM_UM_PUBLICO), PUBLICADA_PELA_API);

    expect(texto).toContain("Quando ele entra em ação: alterado");
  });

  it("Histórico: as mesmas versões, sem linha do gatilho", () => {
    const texto = historico(rascunhoDoAplicativo(GATILHO_DA_API));

    expect(texto).not.toContain("Quando ele entra em ação");
    expect(screen.queryByTestId("diff-gatilho")).toBeNull();
  });

  it("Histórico: gatilho que mudou de verdade aparece, como na caixa", () => {
    historico(rascunhoDoAplicativo(COM_UM_PUBLICO), PUBLICADA_PELA_API);

    expect(screen.getByTestId("diff-gatilho")).toHaveTextContent("Quando ele entra em ação: alterado");
  });
});

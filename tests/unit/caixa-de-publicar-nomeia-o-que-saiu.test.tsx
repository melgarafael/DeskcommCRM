/**
 * A CAIXA DE PUBLICAR NOMEIA O QUE SAIU — arquivado inclusive.
 *
 * Medido pela tela no #6968: com um funil e um material ARQUIVADOS que estavam na
 * versão publicada, desmarcá-los no rascunho (o editor pede isso para voltar a
 * salvar) fazia a caixa mostrar `Funis: − <uuid>`. A página só buscava o nome do
 * arquivado que estava marcado na versão vigente; desmarcado, ele saía do mapa.
 *
 * O caminho inteiro, sem banco: a busca da página (`itensCitadosForaDaListaViva`,
 * sobre um banco falso que só filtra o que a consulta pede) → o mapa de nomes
 * (`nomesParaACaixaDePublicar`) → a caixa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import {
  nomesParaACaixaDePublicar,
  PublishConfirmDialog,
} from "@/app/app/ai/agents/[id]/_components/PublishConfirmDialog";
import { itensCitadosForaDaListaViva } from "@/app/app/ai/agents/[id]/_itens-citados";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const EMPRESA = "0b0b6968-0000-4000-8000-0000000000a0";
const OUTRA_EMPRESA = "0b0b6968-0000-4000-8000-0000000000b0";

const FUNIL_VIVO = { id: "funil-vivo", name: "Consultas" };
const FUNIL_ARQUIVADO = "0b0b6968-0000-4000-8000-0000000000a2";
const FUNIL_DA_OUTRA_EMPRESA = "0b0b6968-0000-4000-8000-0000000000b2";
const FUNIL_APAGADO = "0b0b6968-0000-4000-8000-0000000000a9";
const MATERIAL_ARQUIVADO = "0b0b6968-0000-4000-8000-0000000000c3";
const FLUXO = "0b0b6968-0000-4000-8000-0000000000f1";

type Linha = Record<string, unknown> & { id: string; organization_id: string };

/** Um banco que devolve só o que a consulta filtrou: quem esquece um filtro recebe a mais. */
function bancoFalso(tabelaQueFalha?: string) {
  const tabelas: Record<string, Linha[]> = {
    crm_pipelines: [
      { id: FUNIL_ARQUIVADO, organization_id: EMPRESA, name: "Retorno", is_archived: true },
      { id: FUNIL_DA_OUTRA_EMPRESA, organization_id: OUTRA_EMPRESA, name: "Funil secreto da outra empresa" },
    ],
    ai_knowledge_sources: [
      { id: MATERIAL_ARQUIVADO, organization_id: EMPRESA, name: "Política antiga", is_active: false },
    ],
    followup_flow_pointers: [{ id: FLUXO, organization_id: EMPRESA, name: "Boas-vindas" }],
  };
  const consultas: string[] = [];
  const cliente = {
    from(tabela: string) {
      consultas.push(tabela);
      let linhas = tabelas[tabela] ?? [];
      const consulta = {
        select: () => consulta,
        eq: (coluna: string, valor: unknown) => {
          linhas = linhas.filter((l) => l[coluna] === valor);
          return consulta;
        },
        in: (coluna: string, valores: unknown[]) => {
          linhas = linhas.filter((l) => valores.includes(l[coluna]));
          return consulta;
        },
        then: (
          ok: (r: { data: Linha[] | null; error: { message: string } | null }) => unknown,
          falha?: (e: unknown) => unknown,
        ) =>
          Promise.resolve(
            tabela === tabelaQueFalha
              ? { data: null, error: { message: "canceling statement due to statement timeout" } }
              : { data: linhas, error: null },
          ).then(ok, falha),
      };
      return consulta;
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, consultas };
}

const PUBLICADA: AgentVersionRow = {
  id: "v3",
  organization_id: EMPRESA,
  agent_id: "agente",
  version_number: 3,
  system_prompt: "Você é a recepção de uma clínica.",
  provider: "anthropic",
  model: "claude-sonnet-4-6",
  credential_id: null as unknown as string,
  tool_ids: [],
  trigger_config: { events: ["message"] },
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
  pipeline_ids: [FUNIL_VIVO.id, FUNIL_ARQUIVADO],
  knowledge_source_ids: [MATERIAL_ARQUIVADO],
  skill_names: null,
  split_messages: false,
  split_max_chars: 600,
  inbound_debounce_ms: 4000,
  reply_min_interval_ms: 1000,
  followup: { enabled: false, flow_pointer_ids: [FLUXO] },
  voz_enabled: false,
  voz_quando: "espelhar",
  voz_max_por_conversa: null,
  status: "published",
  published_at: "2026-12-23T12:00:00.000Z",
  superseded_at: null,
  created_at: "2026-12-23T11:00:00.000Z",
  created_by: null,
};

/** O rascunho que o editor deixa salvar: os arquivados desmarcados. */
const RASCUNHO: AgentVersionRow = {
  ...PUBLICADA,
  id: "v4",
  version_number: 4,
  status: "draft",
  published_at: null,
  pipeline_ids: [FUNIL_VIVO.id],
  knowledge_source_ids: [],
  followup: { enabled: false, flow_pointer_ids: [] },
};

/** O que a página faz: a busca dos citados, o mapa de nomes, a caixa. */
async function abrirACaixa(
  publicada: AgentVersionRow,
  rascunho: AgentVersionRow = RASCUNHO,
  tabelaQueFalha?: string,
) {
  const banco = bancoFalso(tabelaQueFalha);
  const citados = await itensCitadosForaDaListaViva(
    banco.cliente,
    EMPRESA,
    { vigente: rascunho, rascunho, publicada },
    { funis: [FUNIL_VIVO], materiais: [] },
  );
  const nomes = nomesParaACaixaDePublicar(
    {
      materiais: citados.materiais,
      funis: [FUNIL_VIVO],
      funisArquivados: citados.funis,
      fluxos: citados.fluxos,
      canais: [],
      credenciais: [],
      capacidades: [],
    },
    (texto) => texto,
  );
  render(
    <PublishConfirmDialog
      open
      onOpenChange={() => {}}
      draft={rascunho}
      published={publicada}
      onConfirm={() => {}}
      isPending={false}
      nomes={nomes}
      nomesIncompletos={citados.leituraFalhou}
    />,
  );
  return { citados, nomes, consultas: banco.consultas, texto: screen.getByTestId("o-que-muda").textContent ?? "" };
}

describe("a caixa de publicar nomeia o que saiu da versão publicada", () => {
  it("funil e material arquivados, desmarcados no rascunho, aparecem pelo nome e com a marca do editor", async () => {
    const { texto } = await abrirACaixa(PUBLICADA);

    expect(texto).toContain("Funis:− Retorno (arquivado em Funis)");
    expect(texto).toContain("Materiais que ele consulta:− Política antiga (arquivado no acervo)");
    expect(texto, "o identificador apareceu no lugar do nome").not.toMatch(/0b0b6968-/);
  });

  it("fluxo de follow-up que saiu aparece pelo nome", async () => {
    const { texto } = await abrirACaixa(PUBLICADA);

    expect(texto).toContain("Fluxos removidos:− Boas-vindas");
  });

  it("item apagado aparece como 'item que não existe mais', nunca pelo id", async () => {
    const { texto } = await abrirACaixa({ ...PUBLICADA, pipeline_ids: [FUNIL_VIVO.id, FUNIL_APAGADO] });

    expect(texto).toContain("Funis:− item que não existe mais");
    expect(texto).not.toContain(FUNIL_APAGADO);
  });

  it("item de outra empresa nunca entra no mapa de nomes, nem citado por uma versão", async () => {
    const { citados, nomes, texto } = await abrirACaixa({
      ...PUBLICADA,
      pipeline_ids: [FUNIL_VIVO.id, FUNIL_DA_OUTRA_EMPRESA],
    });

    expect(citados.funis.map((f) => f.id)).not.toContain(FUNIL_DA_OUTRA_EMPRESA);
    expect(nomes[FUNIL_DA_OUTRA_EMPRESA]).toBeUndefined();
    expect(texto).not.toContain("Funil secreto da outra empresa");
    expect(texto).toContain("Funis:− item que não existe mais");
  });

  it("leitura que falha mostra o id: nunca afirma que um item que só não foi lido não existe mais", async () => {
    const { citados, texto } = await abrirACaixa(PUBLICADA, RASCUNHO, "crm_pipelines");

    expect(citados.leituraFalhou).toBe(true);
    expect(texto).toContain(`Funis:− ${FUNIL_ARQUIVADO}`);
    expect(texto).not.toContain("item que não existe mais");
    // As outras leituras seguem valendo.
    expect(texto).toContain("Materiais que ele consulta:− Política antiga (arquivado no acervo)");
  });

  it("sem nada fora da lista viva, a página não vai ao banco", async () => {
    const semArquivado = {
      ...PUBLICADA,
      pipeline_ids: [FUNIL_VIVO.id],
      knowledge_source_ids: [],
      followup: { enabled: false, flow_pointer_ids: [] },
    };
    const { consultas } = await abrirACaixa(semArquivado, { ...RASCUNHO, version_number: 4 });

    expect(consultas).toEqual([]);
  });
});

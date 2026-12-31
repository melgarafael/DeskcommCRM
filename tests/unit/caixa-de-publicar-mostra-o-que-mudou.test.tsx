/**
 * A CAIXA DE PUBLICAR MOSTRA O QUE MUDA ENTRE A VERSÃO PUBLICADA E O RASCUNHO.
 *
 * Ela mostrava só a diferença de TAMANHO do texto ("65 caracteres a mais"): uma
 * troca de mesmo tamanho aparecia como "sem alteração", e materiais, funis e o
 * resto da versão nem apareciam. Quem confirmava não tinha como saber o que
 * estava pondo no ar.
 *
 * O que este arquivo cobra:
 *   - só o texto mudou → a comparação linha a linha aparece, e nada mais;
 *   - só materiais ou funis mudaram → aparecem pelo NOME, e o texto é dado como igual;
 *   - nada mudou → a caixa diz isso;
 *   - CADA campo que a versão carrega, mudando, aparece com um rótulo de quem
 *     opera — nunca com o nome da coluna;
 *   - o rascunho que mudou com a caixa aberta é dito na própria caixa.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

import { PublishConfirmDialog } from "@/app/app/ai/agents/[id]/_components/PublishConfirmDialog";
import type { AgentVersionRow } from "@/hooks/ai/useAgentVersions";
import { linhaDoRascunhoClonado } from "@/lib/ai/agents/linha-da-versao";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));

const PUBLICADA: AgentVersionRow = {
  id: "v7",
  organization_id: "org",
  agent_id: "agente",
  version_number: 7,
  system_prompt: "Atenda com calma.\nNunca prometa prazo.\nDespeça-se pelo nome.",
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
  reply_min_interval_ms: 1000,
  followup: { enabled: false, flow_pointer_ids: [] },
  voz_enabled: false,
  voz_quando: "espelhar",
  voz_max_por_conversa: null,
  status: "published",
  published_at: "2026-12-01T12:00:00.000Z",
  superseded_at: null,
  created_at: "2026-12-01T11:00:00.000Z",
  created_by: null,
};

const NOMES = {
  "material-1": "Tabela de preços",
  "material-2": "Política de trocas",
  "funil-1": "Vendas",
  "funil-2": "Pós-venda",
  "fluxo-1": "Boas-vindas",
  "canal-2": "WhatsApp da loja",
  "cred-2": "Chave da matriz",
  crm_criar_tarefa: "Criar tarefa",
  crm_mover_negocio: "Mover negócio",
};

function rascunho(mudancas: Partial<AgentVersionRow>): AgentVersionRow {
  return { ...PUBLICADA, id: "v8", version_number: 8, status: "draft", published_at: null, ...mudancas };
}

function abrir(
  draft: AgentVersionRow,
  published: AgentVersionRow | null = PUBLICADA,
  extra: {
    rascunhoMudou?: boolean;
    rascunhoChegando?: boolean;
    onConfirm?: () => void;
    onOpenChange?: (aberta: boolean) => void;
  } = {},
) {
  render(
    <PublishConfirmDialog
      open
      onOpenChange={extra.onOpenChange ?? (() => {})}
      draft={draft}
      published={published}
      onConfirm={extra.onConfirm ?? (() => {})}
      isPending={false}
      nomes={NOMES}
      rascunhoMudou={extra.rascunhoMudou}
      rascunhoChegando={extra.rascunhoChegando}
    />,
  );
  const caixa = screen.getByTestId("o-que-muda");
  /** Os campos que a caixa mostra como alterados (o texto sempre tem a sua linha). */
  const campos = [...caixa.querySelectorAll("[data-campo]")].map((el) => el.getAttribute("data-campo"));
  return { caixa, campos, texto: caixa.textContent ?? "" };
}

describe("a caixa de publicar — o que muda entre a publicada e o rascunho", () => {
  it("só o texto mudou: a comparação é linha a linha, e nenhum outro campo aparece", () => {
    const { caixa, campos, texto } = abrir(
      rascunho({ system_prompt: "Atenda com calma.\nNunca prometa preço.\nDespeça-se pelo nome." }),
    );

    expect(campos).toEqual(["system_prompt"]);
    const linhas = [...caixa.querySelectorAll("pre > span")].map((el) => el.textContent);
    expect(linhas).toEqual([
      "  Atenda com calma.",
      "- Nunca prometa prazo.",
      "+ Nunca prometa preço.",
      "  Despeça-se pelo nome.",
    ]);
    // A troca tem o MESMO tamanho: a contagem de caracteres diria "sem alteração".
    expect(texto).not.toMatch(/caracteres/);
    expect(texto).not.toContain("sem alteração");
  });

  it("só os materiais mudaram: aparecem pelo nome, e o texto é dado como igual", () => {
    const { campos, texto } = abrir(rascunho({ knowledge_source_ids: ["material-2"] }));

    expect(campos).toEqual(["knowledge_source_ids", "system_prompt"]);
    expect(texto).toContain("Materiais que ele consulta:");
    expect(texto).toContain("+ Política de trocas");
    expect(texto).toContain("− Tabela de preços");
    expect(texto).toContain("As instruções não mudaram.");
    expect(texto, "o identificador apareceu no lugar do nome").not.toMatch(/material-\d/);
  });

  it("só os funis mudaram: o funil que entrou aparece pelo nome", () => {
    const { campos, texto } = abrir(rascunho({ pipeline_ids: ["funil-1", "funil-2"] }));

    expect(campos).toEqual(["pipeline_ids", "system_prompt"]);
    expect(texto).toContain("Funis:");
    expect(texto).toContain("+ Pós-venda");
    expect(texto, "o funil que continua não é mudança").not.toContain("Vendas");
    expect(texto).toContain("As instruções não mudaram.");
  });

  it("nada mudou: a caixa diz que publicar não muda o atendimento", () => {
    const { campos, texto } = abrir(rascunho({}));

    expect(campos).toEqual([]);
    expect(texto).toBe("Este rascunho é igual à versão publicada: publicar não muda o atendimento.");
  });

  it("primeira publicação: o texto inteiro entra, e o que vai ao ar pela primeira vez aparece", () => {
    const { caixa, texto } = abrir(rascunho({ version_number: 1 }), null);

    const linhas = [...caixa.querySelectorAll("pre > span")].map((el) => el.textContent);
    expect(linhas).toEqual(["+ Atenda com calma.", "+ Nunca prometa prazo.", "+ Despeça-se pelo nome."]);
    expect(texto).toContain("+ Tabela de preços");
    expect(texto).toContain("+ Vendas");
  });
});

/**
 * Um valor diferente para CADA campo que a versão carrega, e um trecho que tem
 * de aparecer na caixa. `Record` cheio de propósito: campo novo na versão sem
 * linha aqui reprova no caso "todo campo" abaixo.
 */
const CADA_CAMPO: Record<string, { muda: Partial<AgentVersionRow>; aparece: string }> = {
  system_prompt: { muda: { system_prompt: "Outro texto de instruções." }, aparece: "+ Outro texto de instruções." },
  provider: { muda: { provider: "openai" }, aparece: "Empresa: Anthropic (Claude) → OpenAI (GPT)" },
  model: { muda: { model: "claude-opus-4-8" }, aparece: "Modelo: claude-sonnet-4-6 → claude-opus-4-8" },
  credential_id: { muda: { credential_id: "cred-2" }, aparece: "Chave de acesso: cred-1 → Chave da matriz" },
  tool_ids: {
    muda: { tool_ids: ["crm_buscar_contato", "crm_criar_tarefa"] },
    aparece: "Capacidades:+ Criar tarefa",
  },
  trigger_config: {
    muda: { trigger_config: { events: ["message.inbound"], so_fora_do_horario: true } },
    aparece: "Quando ele entra em ação: alterado",
  },
  channel_session_id: {
    muda: { channel_session_id: "canal-2" },
    aparece: "Número conectado: canal-1 → WhatsApp da loja",
  },
  max_steps: { muda: { max_steps: 12 }, aparece: "Ações por atendimento (1 a 25): 10 → 12" },
  token_budget: { muda: { token_budget: 60000 }, aparece: "Volume de texto por atendimento: 50000 → 60000" },
  cost_budget_cents: {
    muda: { cost_budget_cents: 80 },
    aparece: "Custo máximo por atendimento (centavos): 50 → 80",
  },
  history_message_window: {
    muda: { history_message_window: 30 },
    aparece: "Mensagens anteriores que ele lê: 20 → 30",
  },
  history_token_window: {
    muda: { history_token_window: 9000 },
    aparece: "Tamanho máximo desse histórico: 8000 → 9000",
  },
  handoff_keywords: {
    muda: { handoff_keywords: ["humano"] },
    aparece: "Palavras que chamam uma pessoa na hora:+ humano− atendente",
  },
  handoff_tool_enabled: {
    muda: { handoff_tool_enabled: false },
    aparece: "quando perceber que não é caso dele: Ligado → Desligado",
  },
  handoff_legal_enabled: {
    muda: { handoff_legal_enabled: true },
    aparece: "assunto jurídico (Procon, advogado, processo): Desligado → Ligado",
  },
  image_vision_enabled: {
    muda: { image_vision_enabled: false },
    aparece: "Ver as fotos que o cliente envia: Ligado → Desligado",
  },
  proposal_ai_draft_enabled: {
    muda: { proposal_ai_draft_enabled: true },
    aparece: "quando o cliente pedir orçamento: Desligado → Ligado",
  },
  cases_enabled: { muda: { cases_enabled: true }, aparece: "e seguir conversando: Desligado → Ligado" },
  operator_enabled: {
    muda: { operator_enabled: true },
    aparece: "organizar o sistema depois de cada conversa: Desligado → Ligado",
  },
  operator_model: {
    muda: { operator_model: "claude-haiku-4-5" },
    aparece: "A inteligência que ele usa para organizar: — → claude-haiku-4-5",
  },
  operator_tool_ids: {
    muda: { operator_tool_ids: ["crm_mover_negocio"] },
    aparece: "O que ele pode mexer no sistema:+ Mover negócio",
  },
  pipeline_ids: { muda: { pipeline_ids: [] }, aparece: "Funis:− Vendas" },
  knowledge_source_ids: {
    muda: { knowledge_source_ids: [] },
    aparece: "Materiais que ele consulta:− Tabela de preços",
  },
  skill_names: { muda: { skill_names: ["agendar"] }, aparece: "Skills:todas → lista própria+ agendar" },
  split_messages: {
    muda: { split_messages: true },
    aparece: "(como uma pessoa digita): Desligado → Ligado",
  },
  split_max_chars: { muda: { split_max_chars: 800 }, aparece: "Tamanho máximo por bolha (80–4000): 600 → 800" },
  inbound_debounce_ms: {
    muda: { inbound_debounce_ms: 9000 },
    aparece: "Esperar antes de responder (segundos): 4 → 9",
  },
  reply_min_interval_ms: {
    muda: { reply_min_interval_ms: null },
    aparece: "Pausa entre uma resposta e a próxima (segundos): 1 → —",
  },
  followup: {
    muda: { followup: { enabled: true, flow_pointer_ids: ["fluxo-1"], callback_enabled: false } },
    aparece: "Habilitar gatilhos automáticos de follow-up: Desligado → Ligado",
  },
  voz_enabled: { muda: { voz_enabled: true }, aparece: "Enviar nota de voz, não só texto: Desligado → Ligado" },
  voz_quando: {
    muda: { voz_quando: "sempre" },
    aparece: "Quando falar: Só quando o cliente mandar áudio → Sempre",
  },
  voz_max_por_conversa: {
    muda: { voz_max_por_conversa: 3 },
    aparece: "Máximo de notas de voz por conversa em 24 horas: — → 3",
  },
};

describe("a caixa de publicar — todo campo que a versão carrega", () => {
  it("a lista de campos deste teste é a da versão, sem sobra nem falta", () => {
    expect(Object.keys(CADA_CAMPO).sort()).toEqual(Object.keys(linhaDoRascunhoClonado(PUBLICADA)).sort());
  });

  it.each(Object.entries(CADA_CAMPO))("%s mudou: aparece, com rótulo de quem opera", (campo, caso) => {
    const { campos, texto } = abrir(rascunho(caso.muda));

    expect(campos).toContain(campo);
    expect(texto).toContain(caso.aparece);
    // Nome de coluna não é rótulo: nada de `snake_case` na frente de quem opera.
    for (const coluna of Object.keys(CADA_CAMPO)) {
      expect(texto, `o nome da coluna ${coluna} apareceu na caixa`).not.toContain(coluna);
    }
  });

  it("follow-up: cada ajuste que mudou tem a sua linha — gatilhos, retornos e fluxos", () => {
    const { texto } = abrir(
      rascunho({ followup: { enabled: true, flow_pointer_ids: ["fluxo-1"], callback_enabled: false } }),
    );

    expect(texto).toContain("Habilitar gatilhos automáticos de follow-up: Desligado → Ligado");
    expect(texto).toContain("Permitir que o agente marque novos retornos por conta própria: Ligado → Desligado");
    expect(texto).toContain("Fluxos adicionados:+ Boas-vindas");
  });

  it("follow-up: mudança que não tem linha própria (o horário de envio) ainda aparece como alterada", () => {
    const { campos, texto } = abrir(
      rascunho({
        followup: { enabled: false, flow_pointer_ids: [], send_window: { start: "09:00", end: "18:00", weekdays: [1] } },
      }),
    );

    expect(campos).toContain("followup");
    expect(texto).toContain("Follow-up: alterado");
  });

  it("follow-up: sem a chave de retornos e com ela ligada dão no mesmo — não é mudança", () => {
    // A versão criada antes de a chave existir não a tem; o formulário a grava ligada.
    const { campos, texto } = abrir(
      rascunho({ followup: { enabled: false, flow_pointer_ids: [], callback_enabled: true, send_window: null } }),
    );

    expect(campos).toEqual([]);
    expect(texto).not.toContain("Follow-up");
  });

  it("sem chave escolhida não é vazio: é a chave da instalação", () => {
    const { texto } = abrir(rascunho({ credential_id: null as unknown as string }));

    expect(texto).toContain("Chave de acesso: cred-1 → Chave da instalação");
  });
});

describe("a caixa de publicar — o rascunho mudou com ela aberta", () => {
  it("sem recusa, não há alerta", () => {
    abrir(rascunho({ model: "claude-opus-4-8" }));

    expect(screen.queryByTestId("rascunho-mudou")).toBeNull();
  });

  it("recusada a publicação, a caixa diz que o rascunho mudou e que nada foi publicado", () => {
    abrir(rascunho({ model: "claude-opus-4-8" }), PUBLICADA, { rascunhoMudou: true });

    const alerta = screen.getByRole("alert");
    expect(alerta).toHaveAttribute("data-testid", "rascunho-mudou");
    expect(alerta.textContent).toContain("O rascunho mudou depois que você abriu esta caixa, e nada foi publicado.");
  });

  it("enquanto o rascunho novo está chegando, confirmar espera: o que a caixa mostra pode ser o de antes", () => {
    const onConfirm = vi.fn();
    abrir(rascunho({ model: "claude-opus-4-8" }), PUBLICADA, { rascunhoChegando: true, onConfirm });

    const confirmar = within(screen.getByRole("alertdialog")).getByRole("button", { name: "Publicar v8" });
    expect(confirmar).toBeDisabled();
    fireEvent.click(confirmar);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("confirmar NÃO fecha a caixa: quem a fecha é a publicação que deu certo", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    abrir(rascunho({ model: "claude-opus-4-8" }), PUBLICADA, { onConfirm, onOpenChange });

    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Publicar v8" }));

    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onOpenChange, "a caixa fechou no clique, antes de o servidor responder").not.toHaveBeenCalled();
  });
});

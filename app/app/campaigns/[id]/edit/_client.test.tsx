// app/app/campaigns/[id]/edit/_client.test.tsx
/**
 * A edição segue o canal da campanha (#5575): e-mail mostra assunto/corpo e
 * salva sem número; WhatsApp continua com os dois ramos de conteúdo. A prévia
 * não perde o aviso de teto (#2402, #2404).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditarCampanha } from "./_client";

const NUMERO = "55555555-5555-4555-8555-555555555555";
const OUTRO_NUMERO = "66666666-6666-4666-8666-666666666666";
const FUNIL = "77777777-7777-4777-8777-777777777777";
const FUNIL_NOVO = "99999999-9999-4999-8999-999999999999";
const CONTATO = "88888888-8888-4888-8888-888888888888";

const estado = vi.hoisted(() => ({
  campanha: {} as Record<string, unknown>,
  canais: [] as Array<{ id: string; display_name?: string | null; provider?: string | null }>,
  modelos: { modo: "text" as "text" | "template" | null, modelos: [] as Record<string, unknown>[] },
  salvar: vi.fn(async (corpo: Record<string, unknown>) => corpo),
  previa: {
    isPending: false,
    mutate: vi.fn((_corpo: Record<string, unknown>) => undefined),
    data: {
      total: 20_001,
      elegiveis: 500,
      excluidos: 0,
      motivos: {} as Record<string, number>,
      truncado: false,
      amostra: [] as Array<{ nome: string | null; motivo: string | null }>,
      legenda: {} as Record<string, string>,
    },
  },
}));

const CAMPANHA_WHATSAPP = {
  id: "c1",
  name: "Reativação de clientes parados",
  status: "draft",
  channel_session_id: "",
  message_mode: "text",
  base_legal: "consent",
  lia_ref: null,
  audience_filter: { com_alguma_tag: ["vip"], limite: 100 },
  message_body: "Oi {{nome}}",
  email_subject: null,
  pipeline_id: null,
  stage_id: null,
  agent_id: null,
};

const CAMPANHA_EMAIL = {
  ...CAMPANHA_WHATSAPP,
  name: "Novidades do mês",
  channel_session_id: null,
  message_mode: "email",
  email_subject: "Assunto antigo",
  message_body: "Corpo antigo",
};

const MODELO = {
  name: "modelo",
  language: "pt_BR",
  status: "APPROVED",
  category: "MARKETING",
  aprovado: true,
  parameter_format: null,
  components: [{ type: "BODY", text: "Olá" }],
  saved_values: {},
  variaveis: [
    { chave: "1", rotulo: "Nome", tipo: "texto", origens: ["fixed"], contexto_antes: "", contexto_depois: "" },
  ],
};

const navegacao = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: navegacao.push, replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({
    data: estado.campanha,
    isLoading: false,
    refetch: async () => ({ data: estado.campanha }),
  }),
  useEditarCampanha: () => ({ mutateAsync: estado.salvar, isPending: false }),
  usePreviaDaAudiencia: () => estado.previa,
  useModelosDaCampanha: () => ({ data: estado.modelos, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: estado.canais, isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({
    data: [
      { id: FUNIL, name: "Funil A" },
      { id: FUNIL_NOVO, name: "Funil B" },
    ],
    isLoading: false,
  }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

const vocabulario = vi.hoisted(() => ({
  data: ["vip", "cliente ouro", "são paulo"] as string[],
  // Só a busca completa (`?busca=`) enxerga esta: a leitura sem busca corta em 200.
  completa: ["antiga"] as string[],
  isError: false,
}));

vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: (_orgId: string | null, busca = "") => {
    const procurada = busca.trim().toLowerCase();
    if (procurada === "") return { data: vocabulario.data, isError: false };
    return {
      data: [...vocabulario.data, ...vocabulario.completa].filter((tag) =>
        tag.toLowerCase().includes(procurada),
      ),
      isError: false,
    };
  },
}));

function informarEtiqueta(rotulo: string, valor: string) {
  const campo = screen.getByLabelText(rotulo);
  fireEvent.change(campo, { target: { value: valor } });
  fireEvent.keyDown(campo, { key: "Enter" });
}

const AVISO = /bateu o teto de 20\.000 negócios desta prévia/;

async function abrir() {
  render(<EditarCampanha id="c1" />);
  await screen.findByDisplayValue(estado.campanha.name as string);
}

function corpoSalvo(): Record<string, unknown> {
  expect(estado.salvar).toHaveBeenCalledTimes(1);
  return estado.salvar.mock.calls[0]![0];
}

async function salvar() {
  fireEvent.click(screen.getByRole("button", { name: "Salvar alterações" }));
  await waitFor(() => expect(estado.salvar).toHaveBeenCalled());
}

beforeEach(() => {
  estado.campanha = { ...CAMPANHA_WHATSAPP };
  estado.canais = [];
  estado.modelos = { modo: "text", modelos: [] };
  estado.salvar.mockClear();
  estado.previa.mutate.mockClear();
  estado.previa.data.truncado = false;
  estado.previa.isPending = false;
});

describe("prévia da edição de campanha: o aviso do teto de 20.000", () => {
  it("recorte truncado: a edição mostra o aviso", async () => {
    estado.previa.data.truncado = true;
    render(<EditarCampanha id="c1" />);
    expect(await screen.findByText(AVISO)).toBeInTheDocument();
  });

  it("recorte inteiro: nenhum aviso", async () => {
    await abrir();
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument();
  });
});

describe("edição de campanha de e-mail: o formulário segue o canal (#5575)", () => {
  it("mostra assunto e corpo, esconde o número e permite salvar sem channel_session_id", async () => {
    estado.campanha = { ...CAMPANHA_EMAIL };
    await abrir();

    expect(screen.getByLabelText("Assunto do e-mail")).toHaveValue("Assunto antigo");
    expect(screen.getByDisplayValue("Corpo antigo")).toBeInTheDocument();
    expect(screen.queryByLabelText("Enviar pelo número")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeEnabled();

    fireEvent.change(screen.getByLabelText("Assunto do e-mail"), {
      target: { value: "Assunto novo" },
    });
    fireEvent.change(screen.getByLabelText("Corpo do e-mail (texto puro)"), {
      target: { value: "Corpo novo" },
    });
    await salvar();
    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({ email_subject: "Assunto novo", message_body: "Corpo novo" });
    expect(corpo).not.toHaveProperty("channel_session_id");
    expect(corpo).not.toHaveProperty("audience_filter");
  });

  it("só o assunto: não manda LIA/base legal que a pessoa não mudou", async () => {
    estado.campanha = { ...CAMPANHA_EMAIL, base_legal: "consent", lia_ref: null };
    await abrir();

    fireEvent.change(screen.getByLabelText("Assunto do e-mail"), {
      target: { value: "Assunto novo" },
    });
    await salvar();

    expect(corpoSalvo()).toMatchObject({ email_subject: "Assunto novo" });
    expect(corpoSalvo()).not.toHaveProperty("lia_ref");
    expect(corpoSalvo()).not.toHaveProperty("base_legal");
  });

  it("só o limite: preserva a exclusão que outra pessoa salvou com a página aberta", async () => {
    estado.campanha = {
      ...CAMPANHA_EMAIL,
      audience_filter: { com_alguma_tag: ["vip"], limite: 100 },
    };
    await abrir();
    estado.campanha = {
      ...estado.campanha,
      audience_filter: { com_alguma_tag: ["vip"], sem_tags: ["nao-convidar"], limite: 100 },
    };

    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      audience_filter: { com_alguma_tag: ["vip"], sem_tags: ["nao-convidar"], limite: 100 },
    });

    fireEvent.change(screen.getByLabelText("Máximo de contatos nesta campanha"), {
      target: { value: "200" },
    });
    await salvar();
    expect(corpoSalvo().audience_filter).toMatchObject({
      com_alguma_tag: ["vip"],
      sem_tags: ["nao-convidar"],
      limite: 200,
    });
  });

  it("e-mail com número residual não usa o modo template do número na prévia", async () => {
    estado.campanha = {
      ...CAMPANHA_EMAIL,
      channel_session_id: NUMERO,
      message_body: "Olá {{primeiro_nome}}",
    };
    estado.modelos = { modo: "template", modelos: [MODELO] };
    await abrir();

    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      canal: "email",
      message_body: "Olá {{primeiro_nome}}",
    });
    expect(estado.previa.mutate.mock.calls[0]![0]).not.toHaveProperty("modelo");
  });

  it("funil, tag com vírgula e exclusão: a prévia lê o array salvo e o save não o perde", async () => {
    estado.campanha = {
      ...CAMPANHA_EMAIL,
      audience_filter: {
        sem_tags: ["alumni, inativos"],
        funis: [FUNIL],
        excluir_contatos: [CONTATO],
        limite: 250,
      },
    };
    await abrir();

    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      canal: "email",
      campaign_id: "c1",
      audience_filter: {
        sem_tags: ["alumni, inativos"],
        funis: [FUNIL],
        excluir_contatos: [CONTATO],
        limite: 250,
      },
    });

    fireEvent.change(screen.getByLabelText("Máximo de contatos nesta campanha"), {
      target: { value: "300" },
    });
    fireEvent.change(screen.getByLabelText("Assunto do e-mail"), {
      target: { value: "Assunto novo" },
    });
    await salvar();
    expect(corpoSalvo()).toMatchObject({
      email_subject: "Assunto novo",
      audience_filter: {
        sem_tags: ["alumni, inativos"],
        funis: [FUNIL],
        excluir_contatos: [CONTATO],
        limite: 300,
      },
    });
  });
});

describe("recusa do salvar (#5624)", () => {
  it("o PATCH recusado não vaza como promessa rejeitada", async () => {
    const vazou = vi.fn();
    process.on("unhandledRejection", vazou);
    try {
      estado.campanha = { ...CAMPANHA_EMAIL };
      navegacao.push.mockClear();
      estado.salvar.mockRejectedValueOnce(Object.assign(new Error("recusado"), { status: 422 }));
      await abrir();
      fireEvent.change(screen.getByLabelText("Assunto do e-mail"), {
        target: { value: "Assunto novo" },
      });
      await salvar();
      await new Promise((r) => setTimeout(r, 20));
      expect(vazou).not.toHaveBeenCalled();
      // Continua na tela para a pessoa corrigir: nada de navegar.
      expect(navegacao.push).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeInTheDocument();
    } finally {
      process.off("unhandledRejection", vazou);
    }
  });
});

describe("edição de campanha de WhatsApp: os dois ramos continuam salvando", () => {
  it("texto livre: manda o número e o texto novo, sem assunto de e-mail", async () => {
    estado.campanha = {
      ...CAMPANHA_WHATSAPP,
      channel_session_id: NUMERO,
      message_body: "Oi",
    };
    estado.canais = [
      { id: NUMERO, display_name: "Número principal" },
      { id: OUTRO_NUMERO, display_name: "Número alternativo" },
    ];
    await abrir();

    fireEvent.change(screen.getByLabelText("Enviar pelo número"), {
      target: { value: OUTRO_NUMERO },
    });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), {
      target: { value: "Oi novo" },
    });
    await salvar();

    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({ channel_session_id: OUTRO_NUMERO, message_body: "Oi novo" });
    expect(corpo).not.toHaveProperty("email_subject");
  });

  it("trocar o funil manda a etapa vazia, sem deixar a etapa do funil antigo", async () => {
    estado.campanha = {
      ...CAMPANHA_WHATSAPP,
      channel_session_id: NUMERO,
      pipeline_id: FUNIL,
      stage_id: "etapa-antiga",
    };
    estado.canais = [{ id: NUMERO, display_name: "Número principal" }];
    await abrir();

    fireEvent.change(screen.getByLabelText("Vira card no funil"), {
      target: { value: FUNIL_NOVO },
    });
    await salvar();

    expect(corpoSalvo()).toMatchObject({ pipeline_id: FUNIL_NOVO, stage_id: null });
  });

  it("modelo aprovado: manda o número, o modelo, o idioma e as variáveis", async () => {
    estado.campanha = {
      ...CAMPANHA_WHATSAPP,
      channel_session_id: OUTRO_NUMERO,
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
      message_body: null,
    };
    estado.canais = [{ id: OUTRO_NUMERO, display_name: "Número oficial" }];
    estado.modelos = { modo: "template", modelos: [MODELO] };
    await abrir();

    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Origem: Nome"), { target: { value: "fixed" } });
    fireEvent.change(screen.getByLabelText("Texto fixo: Nome"), {
      target: { value: "Ana" },
    });
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeEnabled();
    await salvar();

    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: { 1: { kind: "fixed", value: "Ana" } },
    });
    expect(corpo).not.toHaveProperty("channel_session_id");
    expect(corpo).not.toHaveProperty("message_body");
    expect(corpo).not.toHaveProperty("email_subject");
  });
});

/**
 * #6404 — também na edição os dois campos de público são seletor de chips com
 * busca do vocabulário da organização; o valor salvo continua a lista de nomes
 * (mesmo formato de antes), e o texto livre desconhecido segue aceito.
 */
describe("edição do público por etiquetas: seletor de chips (#6404)", () => {
  it("os dois campos são seletor com chips e busca, não input livre", async () => {
    await abrir();
    expect(screen.queryByPlaceholderText("separe por vírgula")).not.toBeInTheDocument();
    for (const id of ["e-com-tags", "e-sem-tags"]) {
      const campo = screen.getByTestId(`campo-${id}`);
      expect(within(campo).getByPlaceholderText("Digite para buscar etiquetas…")).toBeInTheDocument();
      expect(within(campo).getByTestId("sugestao-sao paulo")).toBeInTheDocument();
    }
  });

  it("chips carregados, remoção, sugestão e etiqueta nova salvam a lista de sempre", async () => {
    estado.campanha = {
      ...CAMPANHA_EMAIL,
      audience_filter: {
        com_alguma_tag: ["vip"],
        sem_tags: ["nao-convidar"],
        limite: 100,
      },
    };
    await abrir();

    const com = screen.getByTestId("campo-e-com-tags");
    const sem = screen.getByTestId("campo-e-sem-tags");
    expect(within(com).getByText("vip")).toBeInTheDocument();
    expect(within(sem).getByText("nao-convidar")).toBeInTheDocument();

    fireEvent.click(within(com).getByTestId("sugestao-cliente ouro"));
    fireEvent.click(within(sem).getByRole("button", { name: "Remover etiqueta nao-convidar" }));
    informarEtiqueta("Sem nenhuma destas etiquetas", "Etiqueta Nova");

    await salvar();
    expect(corpoSalvo().audience_filter).toMatchObject({
      com_alguma_tag: ["vip", "cliente ouro"],
      sem_tags: ["etiqueta nova"],
      limite: 100,
    });
  });

  it("texto digitado sem Enter entra na prévia e no filtro salvo", async () => {
    estado.campanha = { ...CAMPANHA_EMAIL, audience_filter: { limite: 100 } };
    await abrir();

    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), {
      target: { value: "VIP" },
    });
    fireEvent.change(screen.getByLabelText("Sem nenhuma destas etiquetas"), {
      target: { value: "Cliente Novo" },
    });
    // Sem Enter ainda é rascunho: não virou chip.
    expect(screen.queryByRole("button", { name: "Remover etiqueta vip" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      audience_filter: { com_alguma_tag: ["vip"], sem_tags: ["cliente novo"] },
    });

    await salvar();
    expect(corpoSalvo().audience_filter).toMatchObject({
      com_alguma_tag: ["vip"],
      sem_tags: ["cliente novo"],
    });
  });

  it("exibe a mídia salva na edição, envia midia: null ao remover e exige texto se ficar sem mídia (#6888)", async () => {
    estado.campanha = {
      ...CAMPANHA_WHATSAPP,
      channel_session_id: NUMERO,
      message_body: "Boas festas!",
      midia_storage_path: "org/campaigns/22222222-2222-4222-8222-222222222222.png",
      midia_media_mime: "image/png",
      midia_media_size_bytes: 2_153_190,
      midia_url: "https://storage.local/signed/natal.png",
    };
    await abrir();

    const img = screen.getByRole("img", { name: "Mídia anexada" });
    expect(img).toHaveAttribute("src", "https://storage.local/signed/natal.png");

    fireEvent.click(screen.getByRole("button", { name: "Remover a mídia" }));
    expect(screen.getByRole("button", { name: "Escolher arquivo" })).toBeTruthy();

    // Com texto vazio e sem mídia, não pode salvar.
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeDisabled();

    // Voltando o texto, envia midia: null no PATCH.
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Boas festas!" } });
    await salvar();
    expect(corpoSalvo()).toMatchObject({ midia: null });
  });

  it("nome que não existe aparece no aviso e etiqueta fora das 200 não", async () => {
    estado.campanha = { ...CAMPANHA_EMAIL, audience_filter: { limite: 100 } };
    await abrir();

    // "antiga" só a busca completa (`?busca=`) devolve; a lista sem busca não a tem.
    informarEtiqueta("Com alguma destas etiquetas", "antiga");
    expect(screen.getByRole("button", { name: "Remover etiqueta antiga" })).toBeInTheDocument();
    expect(screen.queryByTestId("aviso-etiquetas-desconhecidas")).toBeNull();

    informarEtiqueta("Com alguma destas etiquetas", "fantasma");
    const aviso = await screen.findByTestId("aviso-etiquetas-desconhecidas");
    expect(aviso).toHaveTextContent("Estas etiquetas não existem na organização:");
    expect(aviso).toHaveTextContent("fantasma");
  });
});

// app/app/campaigns/[id]/edit/_client.test.tsx
/**
 * A EDIÇÃO DA CAMPANHA SEGUE O CANAL DELA (#5575), e a prévia não perde o
 * recibo do teto (#2402, #2404).
 *
 * O caso que este arquivo trava: campanha de e-mail não tem número, tem assunto
 * e corpo. A tela de edição nasceu só para WhatsApp e, numa campanha de e-mail,
 * mostrava o seletor de número, não mostrava o assunto e deixava «Salvar
 * alterações» desligado. O formulário de WhatsApp continua coberto: os dois
 * ramos de conteúdo (texto livre e modelo aprovado) são salvos de verdade aqui.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditarCampanha } from "./_client";

const NUMERO = "55555555-5555-4555-8555-555555555555";
const OUTRO_NUMERO = "66666666-6666-4666-8666-666666666666";
const FUNIL = "77777777-7777-4777-8777-777777777777";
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
  variaveis: [],
};

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCampanha: () => ({ data: estado.campanha, isLoading: false }),
  useEditarCampanha: () => ({ mutateAsync: estado.salvar, isPending: false }),
  usePreviaDaAudiencia: () => estado.previa,
  useModelosDaCampanha: () => ({ data: estado.modelos, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: estado.canais, isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));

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

    await salvar();
    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({
      message_mode: "email",
      email_subject: "Assunto antigo",
      message_body: "Corpo antigo",
    });
    expect(corpo).not.toHaveProperty("channel_session_id");
  });

  it("só o funil e a lista de exclusão: pode salvar, a prévia conta por e-mail, e nada se perde", async () => {
    estado.campanha = {
      ...CAMPANHA_EMAIL,
      audience_filter: { funis: [FUNIL], excluir_contatos: [CONTATO], limite: 250 },
    };
    await abrir();

    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Ver quantas pessoas" }));
    await waitFor(() => expect(estado.previa.mutate).toHaveBeenCalled());
    expect(estado.previa.mutate.mock.calls[0]![0]).toMatchObject({
      canal: "email",
      campaign_id: "c1",
      audience_filter: {
        funis: [FUNIL],
        excluir_contatos: [CONTATO],
        limite: 250,
      },
    });

    fireEvent.change(screen.getByLabelText("Assunto do e-mail"), {
      target: { value: "Assunto novo" },
    });
    await salvar();
    expect(corpoSalvo().audience_filter).toMatchObject({
      funis: [FUNIL],
      excluir_contatos: [CONTATO],
      limite: 250,
    });
  });
});

describe("edição de campanha de WhatsApp: os dois ramos continuam salvando", () => {
  it("texto livre: manda o número e o texto novo, sem assunto de e-mail", async () => {
    estado.campanha = {
      ...CAMPANHA_WHATSAPP,
      channel_session_id: NUMERO,
      message_body: "Oi",
    };
    estado.canais = [{ id: NUMERO, display_name: "Número principal", provider: "waha" }];
    await abrir();

    fireEvent.change(screen.getByLabelText("Texto da mensagem"), {
      target: { value: "Oi novo" },
    });
    await salvar();

    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({ channel_session_id: NUMERO, message_body: "Oi novo" });
    expect(corpo).not.toHaveProperty("email_subject");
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
    estado.canais = [{ id: OUTRO_NUMERO, display_name: "Número oficial", provider: "meta" }];
    estado.modelos = { modo: "template", modelos: [MODELO] };
    await abrir();

    expect(screen.getByRole("button", { name: "Salvar alterações" })).toBeEnabled();
    await salvar();

    const corpo = corpoSalvo();
    expect(corpo).toMatchObject({
      channel_session_id: OUTRO_NUMERO,
      message_mode: "template",
      provider_template_name: "modelo",
      provider_template_language: "pt_BR",
      provider_template_variables: {},
    });
    expect(corpo).not.toHaveProperty("message_body");
    expect(corpo).not.toHaveProperty("email_subject");
  });
});
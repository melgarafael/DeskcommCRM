// app/app/campaigns/new/_client.test.tsx
/**
 * O AVISO DO TETO NA PRÉVIA (#2402, #2404).
 *
 * `buscarCandidatos` devolve `truncado` quando o recorte bate o teto de 20.000
 * linhas de negócio; a tela é o ÚNICO lugar onde esse recibo vira informação
 * para o operador. Sem este teste o campo viaja do banco até aqui sem ninguém
 * conferir a última ponta — e a prévia volta a cortar calada.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NovaCampanha } from "./_client";

const router = vi.hoisted(() => ({ push: vi.fn() }));
const criarCampanha = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
const canais = vi.hoisted(() => ({ data: [] as Array<{ id: string; display_name?: string | null }> }));

const previa = vi.hoisted(() => ({
  isPending: false,
  mutate: vi.fn(),
  data: {
    total: 20_001,
    elegiveis: 500,
    excluidos: 0,
    motivos: {} as Record<string, number>,
    truncado: false,
    amostra: [] as Array<{ nome: string | null; motivo: string | null }>,
    legenda: {} as Record<string, string>,
  },
}));
const vocabulario = vi.hoisted(() => ({ data: ["vip", "cliente ouro"] as string[] }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: router.push, replace: vi.fn() }) }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useOrgIdDaOrgAtiva: () => "org-1" }));
vi.mock("@/hooks/contacts/useContactTagVocabulary", () => ({
  useContactTagVocabulary: () => ({ data: vocabulario.data, isError: false }),
}));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (chave: string) => chave }));
vi.mock("@/hooks/campanhas/useCampanhas", () => ({
  useCriarCampanha: () => ({ mutateAsync: criarCampanha.mutateAsync, isPending: false }),
  usePreviaDaAudiencia: () => previa,
  // Número por QR: o formulário mostra o campo de texto, que é o caso deste teste.
  useModelosDaCampanha: () => ({ data: { modo: "text", modelos: [] }, isLoading: false }),
}));
vi.mock("@/hooks/channels/useChannelSessions", () => ({
  useChannelSessions: () => ({ data: canais.data, isLoading: false }),
  channelLabel: (c: { display_name?: string | null }) => c.display_name ?? "Número sem nome",
}));
vi.mock("@/hooks/campanhas/useDestinoDaCampanha", () => ({
  useFunis: () => ({ data: [], isLoading: false }),
  useEtapas: () => ({ data: [], isLoading: false }),
  useAgentesPublicados: () => ({ data: [], isLoading: false }),
}));
// #5649: a tela monta o diálogo de importação de planilha, que fala com o
// React Query. Aqui ele é fronteira, como os outros filhos da tela — o que esta
// suíte mede é a prévia e o canal, não a importação (tem suíte própria).
vi.mock("@/components/contacts/ImportContactsDialog", () => ({
  ImportContactsDialog: () => null,
}));

const AVISO = /bateu o teto de 20\.000 negócios desta prévia/;

describe("prévia da nova campanha: o aviso do teto de 20.000", () => {
  beforeEach(() => {
    previa.data.truncado = false;
    previa.isPending = false;
  });

  it("recorte truncado: o operador VÊ o aviso na prévia", () => {
    previa.data.truncado = true;
    render(<NovaCampanha />);
    expect(screen.getByText(AVISO)).toBeInTheDocument();
  });

  it("recorte inteiro: nenhum aviso — o campo não vira ruído", () => {
    render(<NovaCampanha />);
    expect(screen.queryByText(AVISO)).not.toBeInTheDocument();
  });
});

/**
 * Doc 305 (A): a opção "E-mail" segue o módulo `campanha_por_email`, desligado
 * de fábrica. A página lê a chave e a entrega em `emailLigado`; sem ela a tela
 * é a de antes, só WhatsApp. A recusa do servidor é medida em
 * `lib/campanhas/conteudo-do-canal.test.ts`.
 */
describe("nova campanha: a opção E-mail segue o módulo campanha_por_email", () => {
  it("desligado (o padrão): não há escolha de canal nem campo de assunto", () => {
    render(<NovaCampanha />);
    expect(screen.queryByRole("radio", { name: "E-mail" })).not.toBeInTheDocument();
    expect(screen.queryByText("Por onde a campanha fala")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Assunto do e-mail")).not.toBeInTheDocument();
    // O número continua onde sempre esteve.
    expect(screen.getByLabelText("Enviar pelo número")).toBeInTheDocument();
  });

  it("ligado: a opção aparece, e escolhê-la troca o número pelo assunto", () => {
    render(<NovaCampanha emailLigado />);
    const radio = screen.getByRole("radio", { name: "E-mail" });
    expect(radio).not.toBeChecked();
    expect(screen.queryByLabelText("Assunto do e-mail")).not.toBeInTheDocument();

    fireEvent.click(radio);
    expect(screen.getByLabelText("Assunto do e-mail")).toBeInTheDocument();
    expect(screen.queryByLabelText("Enviar pelo número")).not.toBeInTheDocument();
  });
});

/**
 * #6378: quando a rota recusa a criação (ex.: 409 "Este canal não envia
 * campanhas."), a recusa JÁ aparece na tela pelo onError do hook — o que não
 * pode acontecer é a promessa rejeitada escapar do `void salvar()` como
 * rejeição não tratada (o navegador registra um `pageerror`).
 */
describe("a recusa da rota ao salvar não escapa como rejeição não tratada", () => {
  beforeEach(() => {
    router.push.mockClear();
    criarCampanha.mutateAsync.mockReset();
  });

  it("salvar com a rota recusando: não navega e o console fica limpo", async () => {
    canais.data = [{ id: "num-1", display_name: "Número 1" }];
    criarCampanha.mutateAsync.mockRejectedValue(new Error("Este canal não envia campanhas."));
    render(<NovaCampanha />);

    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Campanha recusada" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: "num-1" } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Olá!" } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "etiqueta" } });

    // Com o defeito, o flush da cadeia de promessas aqui solta a rejeição não
    // tratada e derruba esta suíte.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    });

    expect(criarCampanha.mutateAsync).toHaveBeenCalledOnce();
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe("daily sending hours", () => {
  beforeEach(() => {
    canais.data = [{ id: "num-1", display_name: "Sales" }];
    criarCampanha.mutateAsync.mockReset().mockResolvedValue({ id: "draft" });
    render(<NovaCampanha emailLigado />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Demo" } });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), { target: { value: "num-1" } });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), { target: { value: "Hello" } });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), { target: { value: "demo" } });
  });

  it("requires both hours or neither and preserves midnight", async () => {
    const save = screen.getByRole("button", { name: "Salvar rascunho" });
    const start = screen.getByLabelText("Enviar só a partir das (hora)");
    expect(save).toBeEnabled();
    fireEvent.change(start, { target: { value: "0" } });
    expect(save).toBeDisabled();
    expect(start).toHaveAccessibleDescription(/não agenda o início da campanha/);
    fireEvent.change(screen.getByLabelText("Parar de enviar às (hora)"), { target: { value: "24" } });
    await act(async () => { fireEvent.click(save); });
    expect(criarCampanha.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ janela_inicio_hora: 0, janela_fim_hora: 24 }),
    );
  });

  it("does not submit hidden hours when switching to email", async () => {
    fireEvent.change(screen.getByLabelText("Parar de enviar às (hora)"), { target: { value: "18" } });
    fireEvent.click(screen.getByRole("radio", { name: "E-mail" }));
    fireEvent.change(screen.getByLabelText("Assunto do e-mail"), { target: { value: "Demo" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" })); });
    expect(criarCampanha.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ janela_inicio_hora: null, janela_fim_hora: null }),
    );
  });
});

describe("#6404 — sugestões das etiquetas da organização no público", () => {
  beforeEach(() => {
    vocabulario.data = ["vip", "cliente ouro"];
    canais.data = [{ id: "num-1", display_name: "Número 1" }];
    criarCampanha.mutateAsync.mockReset().mockResolvedValue({ id: "draft" });
    router.push.mockClear();
  });

  it("os dois campos oferecem as etiquetas da organização por datalist", () => {
    render(<NovaCampanha />);
    for (const rotulo of ["Com alguma destas etiquetas", "Sem nenhuma destas etiquetas"]) {
      const campo = screen.getByLabelText(rotulo);
      const listaId = campo.getAttribute("list");
      expect(listaId).toBeTruthy();
      const opcoes = Array.from(
        document.getElementById(listaId!)?.querySelectorAll("option") ?? [],
      ).map((opcao) => opcao.getAttribute("value"));
      expect(opcoes).toEqual(["vip", "cliente ouro"]);
    }
  });

  it("nome digitado que não existe como etiqueta gera aviso na prévia", () => {
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), {
      target: { value: "vip, cliente ouro" },
    });
    expect(screen.queryByTestId("aviso-etiquetas-desconhecidas")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Sem nenhuma destas etiquetas"), {
      target: { value: "cliente prata" },
    });
    const aviso = screen.getByTestId("aviso-etiquetas-desconhecidas");
    expect(aviso).toHaveTextContent("Estas etiquetas não existem na organização:");
    expect(aviso).toHaveTextContent("cliente prata");
    expect(aviso).not.toHaveTextContent("cliente ouro");
  });

  it("o valor salvo continua a lista separada por vírgula, igual a hoje", async () => {
    render(<NovaCampanha />);
    fireEvent.change(screen.getByLabelText("Nome da campanha"), {
      target: { value: "Campanha com etiquetas" },
    });
    fireEvent.change(screen.getByLabelText("Enviar pelo número"), {
      target: { value: "num-1" },
    });
    fireEvent.change(screen.getByLabelText("Texto da mensagem"), {
      target: { value: "Olá!" },
    });
    fireEvent.change(screen.getByLabelText("Com alguma destas etiquetas"), {
      target: { value: "vip, cliente ouro" },
    });
    fireEvent.change(screen.getByLabelText("Sem nenhuma destas etiquetas"), {
      target: { value: "alumni, inativos" },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Salvar rascunho" }));
    });

    expect(criarCampanha.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        audience_filter: expect.objectContaining({
          com_alguma_tag: ["vip", "cliente ouro"],
          sem_tags: ["alumni", "inativos"],
        }),
      }),
    );
  });
});

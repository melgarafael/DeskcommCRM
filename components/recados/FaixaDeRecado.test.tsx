// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FaixasDeCima } from "@/components/shell/FaixasDeCima";
import { ApiError } from "@/lib/api/types";
import type { Faixa } from "@/lib/recados/faixa";
import type { PainelDosRecados } from "@/lib/recados/painel";
import {
  aviso,
  comChavesAplicadas,
  oportunidade,
  painelDeTeste,
  renderComConsultas,
  situacaoDeTeste,
} from "@/tests/helpers/recados";

import type * as Dados from "./dados";
import { abrirRecados } from "./dados";
import { FaixaDeRecado } from "./FaixaDeRecado";
import type * as Regras from "./regras";

const api = vi.hoisted(() => ({
  painel: null as unknown,
  video: "",
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  refresh: vi.fn(),
  desafio: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: api.refresh }) }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: api.desafio }));
vi.mock("./regras", async (original) => ({
  ...(await original<typeof Regras>()),
  get URL_DO_VIDEO_DA_APRESENTACAO() {
    return api.video;
  },
}));
vi.mock("./dados", async (original) => {
  const real = await original<typeof Dados>();
  return { ...real, abrirRecados: vi.fn(real.abrirRecados) };
});

const faixa = (tipo: Faixa["tipo"], ids: string[], avisos = 0, oportunidades = 0): Faixa => ({
  tipo,
  ids,
  avisos,
  oportunidades,
  desde: null,
});
const ESTREIA = painelDeTeste({
  faixa: faixa("estreia", []),
  estreia: { apresentacao_vista: false, busca_liberada: false, ja_buscou: false },
  estado: situacaoDeTeste("nunca_buscou"),
});
/** O que nenhuma tela de instalação com marca própria pode dizer. */
const FALA_DE_OPORTUNIDADE = /oportunidade|parceir|comercia/i;

/** A faixa de recado dentro da pilha de verdade, com ou sem outra faixa do produto acima. */
function montar(painel: PainelDosRecados, comOutraFaixa = false) {
  api.painel = painel;
  const pilha = (outra: boolean) => (
    <FaixasDeCima>
      {outra && <div data-testid="outra-faixa">conexão caída</div>}
      <FaixaDeRecado />
    </FaixasDeCima>
  );
  const tela = renderComConsultas(pilha(comOutraFaixa));
  return { ...tela, trocarOutraFaixa: (outra: boolean) => tela.rerender(pilha(outra)) };
}

const pedidosEm = (mock: typeof api.post, rota: string) =>
  mock.mock.calls.filter(([caminho]) => String(caminho).endsWith(rota)).map(([, corpo]) => corpo);

beforeEach(() => {
  api.video = "";
  api.get.mockImplementation(async () => ({ data: api.painel }));
  api.post.mockResolvedValue({ data: {} });
  api.patch.mockImplementation(async (caminho: string, corpo: unknown) => {
    if (caminho.endsWith("/preferencias")) api.painel = comChavesAplicadas(api.painel as PainelDosRecados, corpo);
    return { data: {} };
  });
});

/** Uma leitura nova do painel, como a que o foco na janela ou outra escrita provocam. */
async function relerOPainel(cliente: ReturnType<typeof renderComConsultas>["cliente"]) {
  // A hora da leitura é o que a faixa observa: a nova não pode cair no mesmo milissegundo.
  await act(async () => {
    await new Promise((resolver) => setTimeout(resolver, 5));
    await cliente.invalidateQueries({ queryKey: ["recados"] });
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("os cinco conteúdos da faixa, escolhidos pelo servidor", () => {
  it("segurança: é o único `alert`, com o título do recado e \"Ver o aviso\"", async () => {
    montar(
      painelDeTeste({
        faixa: faixa("seguranca", ["c1"], 1),
        recados: [aviso("c1", { gravidade: "critico", titulo: "Atualize hoje" })],
      }),
    );
    const alerta = await screen.findByRole("alert");
    expect(alerta).toHaveTextContent("Aviso de segurança. Atualize hoje");
    fireEvent.click(screen.getByRole("button", { name: "Ver o aviso" }));
    expect(abrirRecados).toHaveBeenCalledWith({ tipo: "recado", id: "c1" });
    // A de segurança não encerra: sai de vez quando o aviso é aberto.
    expect(pedidosEm(api.post, "/faixa")).toEqual([{ evento: "exibida", ids: ["c1"] }]);
  });

  it("estreia: diz o que é, com os dois botões de mesmo peso, e avisa `aviso_exibido`", async () => {
    montar(ESTREIA);
    const estreia = await screen.findByRole("status");
    expect(estreia).toHaveTextContent("Novo nesta versão: recados.");
    expect(estreia).toHaveTextContent("Nada é buscado até amanhã. Você escolhe o que recebe.");
    expect(screen.getByRole("button", { name: "Ver como funciona" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Desligar" })).toBeInTheDocument();
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "aviso_exibido" }]));
  });

  it("aviso: \"Aviso sobre o sistema.\" + título", async () => {
    montar(painelDeTeste({ faixa: faixa("aviso", ["a1"], 1), recados: [aviso("a1", { titulo: "Versão 2 saiu" })] }));
    const comum = await screen.findByRole("status", { name: "Recado novo" });
    expect(comum).toHaveTextContent("Aviso sobre o sistema. Versão 2 saiu");
  });

  it("oportunidade: selo e \"Conteúdo comercial de parceiro.\" antes do título", async () => {
    montar(
      painelDeTeste({ faixa: faixa("oportunidade", ["o1"], 0, 1), recados: [oportunidade("o1", { titulo: "Programa" })] }),
    );
    const comum = await screen.findByRole("status", { name: "Recado novo" });
    expect(comum).toHaveTextContent("OportunidadeConteúdo comercial de parceiro. Programa");
  });

  it.each([
    [2, 0, "2 avisos novos sobre o sistema."],
    [0, 3, "3 oportunidades novas. Conteúdo comercial de parceiros."],
    [1, 1, "2 recados novos: 1 sobre o sistema e 1 oportunidade comercial."],
    [2, 3, "5 recados novos: 2 sobre o sistema e 3 oportunidades comerciais."],
  ])("contagem com %i aviso(s) e %i oportunidade(s)", async (avisos, oportunidades, texto) => {
    montar(painelDeTeste({ faixa: faixa("contagem", ["x", "y"], avisos, oportunidades) }));
    const comum = await screen.findByRole("status", { name: "Recado novo" });
    expect(comum).toHaveTextContent(texto);
    fireEvent.click(screen.getByRole("button", { name: "Ver" }));
    expect(abrirRecados).toHaveBeenCalledWith({ tipo: "lista" });
  });
});

describe("o convívio com as outras faixas do topo", () => {
  it("a faixa comum espera o topo livre e NÃO avisa `exibida` enquanto espera", async () => {
    const tela = montar(painelDeTeste({ faixa: faixa("aviso", ["a1"], 1), recados: [aviso("a1")] }), true);
    await waitFor(() => expect(api.get).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("status", { name: "Recado novo" })).toBeNull();
    expect(pedidosEm(api.post, "/faixa")).toEqual([]);

    tela.trocarOutraFaixa(false);
    expect(await screen.findByRole("status", { name: "Recado novo" })).toBeInTheDocument();
    await waitFor(() => expect(pedidosEm(api.post, "/faixa")).toEqual([{ evento: "exibida", ids: ["a1"] }]));

    // Outra faixa chega depois: a de recado some (e volta com o topo livre), sem avisar de novo.
    tela.trocarOutraFaixa(true);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Recado novo" })).toBeNull());
    expect(pedidosEm(api.post, "/faixa")).toHaveLength(1);
  });

  it("a de estreia empilha: é desenhada com outra faixa no topo, e o relógio começa", async () => {
    montar(ESTREIA, true);
    expect(await screen.findByText("Novo nesta versão: recados.")).toBeInTheDocument();
    expect(screen.getByTestId("outra-faixa")).toBeInTheDocument();
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "aviso_exibido" }]));
  });

  it("a de segurança empilha", async () => {
    montar(
      painelDeTeste({ faixa: faixa("seguranca", ["c1"], 1), recados: [aviso("c1", { gravidade: "critico" })] }),
      true,
    );
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("o X da faixa comum encerra no servidor e some sem esperar a releitura", async () => {
    montar(painelDeTeste({ faixa: faixa("aviso", ["a1"], 1), recados: [aviso("a1")] }));
    await screen.findByRole("status", { name: "Recado novo" });
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(screen.queryByRole("status", { name: "Recado novo" })).toBeNull();
    expect(pedidosEm(api.post, "/faixa")).toContainEqual({ evento: "encerrada", ids: ["a1"] });
    expect(screen.getByText("Fechado. O recado continua em Recados, no cabeçalho.")).toBeInTheDocument();
  });
});

describe("o registro do que a tela mostrou não se perde calado", () => {
  it("`aviso_exibido` que não chegou é tentado de novo a cada leitura do painel, até chegar", async () => {
    api.post.mockRejectedValueOnce(new ApiError(503, "internal_error", undefined, "req-1"));
    const { cliente } = montar(ESTREIA);
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "aviso_exibido" }]));
    // Ninguém clicou: a falha não vira aviso nem desafio de código.
    expect(api.desafio).not.toHaveBeenCalled();

    await relerOPainel(cliente);
    await waitFor(() =>
      expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "aviso_exibido" }, { evento: "aviso_exibido" }]),
    );
    // Chegou: as leituras seguintes não repetem.
    await relerOPainel(cliente);
    expect(pedidosEm(api.post, "/estreia")).toHaveLength(2);
  });

  it("`exibida` que não chegou é tentada de novo a cada leitura do painel, até chegar", async () => {
    api.post.mockRejectedValueOnce(new ApiError(503, "internal_error", undefined, "req-1"));
    const { cliente } = montar(painelDeTeste({ faixa: faixa("aviso", ["a1"], 1), recados: [aviso("a1")] }));
    const exibida = { evento: "exibida", ids: ["a1"] };
    await waitFor(() => expect(pedidosEm(api.post, "/faixa")).toEqual([exibida]));

    await relerOPainel(cliente);
    await waitFor(() => expect(pedidosEm(api.post, "/faixa")).toEqual([exibida, exibida]));
    await relerOPainel(cliente);
    expect(pedidosEm(api.post, "/faixa")).toHaveLength(2);
  });
});

describe("a estreia não libera a busca por acidente", () => {
  it("\"Ver como funciona\" abre a apresentação e NÃO chama `pediu_para_ver`", async () => {
    montar(ESTREIA);
    fireEvent.click(await screen.findByRole("button", { name: "Ver como funciona" }));
    expect(abrirRecados).toHaveBeenCalledWith({ tipo: "apresentacao" });
    expect(pedidosEm(api.post, "/estreia")).not.toContainEqual({ evento: "pediu_para_ver" });
  });

  it("o X fecha a estreia e NÃO chama `pediu_para_ver`", async () => {
    montar(ESTREIA);
    fireEvent.click(await screen.findByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toContainEqual({ evento: "estreia_fechada" }));
    expect(pedidosEm(api.post, "/estreia")).not.toContainEqual({ evento: "pediu_para_ver" });
    expect(screen.queryByText("Novo nesta versão: recados.")).toBeNull();
    expect(screen.getByText("Fechado. Os recados continuam no cabeçalho.")).toBeInTheDocument();
    // Nada mudou nas chaves: o cabeçalho não precisa ser recalculado.
    expect(api.refresh).not.toHaveBeenCalled();
  });

  it.each([
    [false, "Seu sistema não chegou a buscar nada."],
    [true, "Seu sistema não busca mais nada."],
  ])("\"Desligar\" grava as três chaves desligadas (já buscou: %s)", async (jaBuscou, frase) => {
    montar({ ...ESTREIA, estreia: { ...ESTREIA.estreia, ja_buscou: jaBuscou } });
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));

    const confirmacao = await screen.findByText("Recados desligados.");
    expect(pedidosEm(api.patch, "/preferencias")).toEqual([
      { geral: false, avisos: false, oportunidades: false, origem: "estreia" },
    ]);
    expect(confirmacao.closest("[role=status]")).toHaveTextContent(
      `Recados desligados. ${frase} Isso inclui os avisos de falha de segurança.`,
    );
    expect(screen.getByRole("button", { name: "Desfazer" })).toBeInTheDocument();
  });

  it("\"Manter só os avisos sobre o sistema\" nunca liga oportunidades", async () => {
    montar(ESTREIA);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Manter só os avisos sobre o sistema" }));

    expect(await screen.findByText("Avisos sobre o sistema ligados.")).toBeInTheDocument();
    expect(pedidosEm(api.patch, "/preferencias").at(-1)).toEqual({
      geral: true,
      avisos: true,
      oportunidades: false,
      origem: "estreia",
    });
    expect(pedidosEm(api.post, "/estreia")).not.toContainEqual({ evento: "pediu_para_ver" });
    // Só resta o X; ao fechar, o cabeçalho acompanha as chaves novas.
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(api.refresh).toHaveBeenCalled());
  });

  it("\"Desfazer\" religa as duas chaves e volta ao texto da estreia", async () => {
    montar(ESTREIA);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    expect(await screen.findByText("Novo nesta versão: recados.")).toBeInTheDocument();
    expect(pedidosEm(api.patch, "/preferencias").at(-1)).toEqual({
      geral: true,
      avisos: true,
      oportunidades: true,
      origem: "estreia",
    });
    expect(screen.getByText("Desfeito. Os recados continuam ligados.")).toBeInTheDocument();
  });

  it("\"Desfazer\" com tudo já desligado antes não anuncia \"continuam ligados\", nem grava nada", async () => {
    // A faixa chegou a ser desenhada, e as chaves foram desligadas em outra aba.
    montar({
      ...ESTREIA,
      preferencias: { ...ESTREIA.preferencias, geral: false, avisos: false, oportunidades: false },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    expect(await screen.findByText("Desfeito. Os recados continuam desligados.")).toBeInTheDocument();
    expect(screen.queryByText("Desfeito. Os recados continuam ligados.")).toBeNull();
    expect(pedidosEm(api.patch, "/preferencias")).toEqual([]);
  });

  it("\"Desligar\" recusado com `mfa_required` leva ao desafio do código, e a faixa não finge que desligou", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(403, "mfa_required", undefined, "req-1"));
    montar(ESTREIA);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    await waitFor(() => expect(api.desafio).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Recados desligados.")).toBeNull();
    expect(screen.getByText("Novo nesta versão: recados.")).toBeInTheDocument();
  });

  it("\"Desfazer\" devolve o que valia antes — não liga a chave que já estava desligada", async () => {
    montar({
      ...ESTREIA,
      preferencias: { ...ESTREIA.preferencias, oportunidades: false },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    await screen.findByText("Novo nesta versão: recados.");
    expect(pedidosEm(api.patch, "/preferencias").at(-1)).toEqual({
      geral: true,
      avisos: true,
      oportunidades: false,
      origem: "estreia",
    });
  });
});

describe("marca própria: a estreia só fala de avisos sobre o sistema", () => {
  const ESTREIA_COM_MARCA = { ...ESTREIA, marca_propria: true };

  it("o texto não cita oportunidade nem parceiro", async () => {
    montar(ESTREIA_COM_MARCA);
    const estreia = await screen.findByRole("status");
    expect(estreia).toHaveTextContent(
      "Novo nesta versão: recados. Quem mantém este sistema agora pode deixar avisos sobre ele. Nada é buscado até amanhã. Você escolhe se recebe.",
    );
    expect(document.body.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);
    // Controle: com a marca do produto a mesma faixa cita — a régua enxerga.
    cleanup();
    montar(ESTREIA);
    expect((await screen.findByRole("status")).textContent).toMatch(FALA_DE_OPORTUNIDADE);
  });

  it("depois de \"Desligar\" só resta \"Desfazer\": nenhum controle sobre oportunidade", async () => {
    montar(ESTREIA_COM_MARCA);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar" }));
    await screen.findByText("Recados desligados.");
    expect(screen.queryByRole("button", { name: "Manter só os avisos sobre o sistema" })).toBeNull();
    expect(document.body.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);

    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    await screen.findByText("Novo nesta versão: recados.");
    // A chave escondida volta a ser o que era; a tela não decide por ela.
    expect(pedidosEm(api.patch, "/preferencias").at(-1)).toEqual({
      geral: true,
      avisos: true,
      oportunidades: true,
      origem: "estreia",
    });
    expect(document.body.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);
  });
});

describe("o vídeo da apresentação na faixa de estreia", () => {
  it("sem endereço, a entrada do vídeo não é desenhada", async () => {
    montar(ESTREIA);
    await screen.findByText("Novo nesta versão: recados.");
    expect(screen.queryByText("Vídeo de 1 min")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("com endereço, abre em outra aba, sem embutir nada", async () => {
    api.video = "https://www.youtube.com/watch?v=exemplo";
    montar(ESTREIA);
    const video = await screen.findByRole("link", { name: "Vídeo de 1 min" });
    expect(video).toHaveAttribute("target", "_blank");
    expect(video).toHaveAttribute("rel", "noopener noreferrer");
    expect(document.querySelector("iframe")).toBeNull();
  });
});

it("sem faixa escolhida, o invólucro fica vazio na pilha", async () => {
  montar(painelDeTeste());
  await waitFor(() => expect(api.get).toHaveBeenCalled());
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.querySelector("[data-faixa-de-recado]")).not.toBeNull();
});

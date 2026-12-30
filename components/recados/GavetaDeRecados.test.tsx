// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { PainelDosRecados, SituacaoDosRecados } from "@/lib/recados/painel";
import {
  aviso,
  comChavesAplicadas,
  oportunidade,
  painelDeTeste,
  renderComConsultas,
  situacaoDeTeste,
} from "@/tests/helpers/recados";

import { abrirRecados, type VistaDosRecados } from "./dados";
import { GavetaDeRecados } from "./GavetaDeRecados";
import { RecadosNoCabecalho } from "./RecadosNoCabecalho";
import type * as Regras from "./regras";

const api = vi.hoisted(() => ({
  painel: null as unknown,
  video: "",
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  desafio: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR", useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...resto }: { href: string; children: ReactNode }) => (
    <a href={href} {...resto}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: api.desafio }));
vi.mock("./regras", async (original) => ({
  ...(await original<typeof Regras>()),
  get URL_DO_VIDEO_DA_APRESENTACAO() {
    return api.video;
  },
}));

const pedidosEm = (mock: typeof api.post, rota: string) =>
  mock.mock.calls.filter(([caminho]) => String(caminho).endsWith(rota)).map(([, corpo]) => corpo);

let consultas: ReturnType<typeof renderComConsultas>["cliente"];

/** O ícone montado, com o painel já carregado; `vista` abre a gaveta direto numa vista. */
async function montar(painel: PainelDosRecados, vista?: VistaDosRecados) {
  api.painel = painel;
  const { cliente } = renderComConsultas(<RecadosNoCabecalho />);
  consultas = cliente;
  // O painel chegou ao cache; o react-query avisa quem observa num `setTimeout(0)`
  // agendado ANTES do nosso, então depois deste `act` o ícone já está com o dado.
  await waitFor(() => expect(cliente.getQueryData(["recados"])).toBeDefined());
  await act(async () => {
    await new Promise((resolver) => setTimeout(resolver, 0));
  });
  // Antes de abrir: com a gaveta aberta o resto da tela sai da árvore de acessibilidade.
  const icone = screen.getByRole("button", { name: /[Rr]ecados/ });
  if (vista) act(() => abrirRecados(vista));
  return icone;
}

const comSituacao = (situacao: SituacaoDosRecados, mudancas: Partial<PainelDosRecados> = {}) =>
  painelDeTeste({ estado: situacaoDeTeste(situacao), ...mudancas });

beforeEach(() => {
  api.video = "";
  api.get.mockImplementation(async () => ({ data: api.painel }));
  api.post.mockResolvedValue({ data: {} });
  api.patch.mockImplementation(async (caminho: string, corpo: unknown) => {
    if (caminho.endsWith("/preferencias")) api.painel = comChavesAplicadas(api.painel as PainelDosRecados, corpo);
    return { data: {} };
  });
});

afterEach(() => {
  act(() => abrirRecados(null));
  cleanup();
  vi.clearAllMocks();
  window.sessionStorage.clear();
});

describe("o ícone de recados", () => {
  it("sem novidade: só o nome, sem ponto", async () => {
    const icone = await montar(painelDeTeste({ recados: [aviso("a1", { visto: true })] }));
    expect(icone).toHaveAccessibleName("Recados da equipe que mantém este sistema");
    expect(icone.querySelector("[data-ponto]")).toBeNull();
  });

  it("aviso não lido: ponto cheio", async () => {
    const icone = await montar(painelDeTeste({ recados: [aviso("a1"), oportunidade("o1")] }));
    expect(icone.querySelector("[data-ponto]")).toHaveAttribute("data-ponto", "cheio");
    expect(icone).toHaveAccessibleName("2 recados novos. Abrir recados.");
  });

  it("só oportunidade não lida: ponto vazado", async () => {
    const icone = await montar(painelDeTeste({ recados: [oportunidade("o1"), aviso("a1", { visto: true })] }));
    expect(icone.querySelector("[data-ponto]")).toHaveAttribute("data-ponto", "vazado");
    expect(icone).toHaveAccessibleName("1 recado novo. Abrir recados.");
  });

  it("aviso crítico não aberto: ponto de erro", async () => {
    const icone = await montar(painelDeTeste({ recados: [aviso("c1", { gravidade: "critico" })] }));
    expect(icone.querySelector("[data-ponto]")).toHaveAttribute("data-ponto", "erro");
    expect(icone).toHaveAccessibleName("Aviso de segurança. Abrir recados.");
  });

  it("arquivo recusado: ponto de erro, que apaga depois de a gaveta ser aberta", async () => {
    const icone = await montar(comSituacao("recusado"));
    expect(icone.querySelector("[data-ponto]")).toHaveAttribute("data-ponto", "erro");
    expect(icone).toHaveAccessibleName("Um arquivo de recados foi recusado. Abrir recados.");

    fireEvent.click(icone);
    expect(
      await screen.findByText("Um arquivo de recados foi recusado porque não pôde ser confirmado."),
    ).toBeInTheDocument();
    await waitFor(() => expect(icone.querySelector("[data-ponto]")).toBeNull());
  });

  it("tudo desligado: o ícone sai na hora, sem esperar o servidor refazer o cabeçalho", async () => {
    api.painel = painelDeTeste({
      preferencias: {
        geral: false,
        avisos: true,
        oportunidades: true,
        travadas: { geral: false, avisos: false, oportunidades: false },
      },
    });
    renderComConsultas(<RecadosNoCabecalho />);
    await waitFor(() => expect(document.getElementById("icone-de-recados")).toBeNull());
  });

  it("ao fechar a gaveta, o foco volta ao ícone que a abriu", async () => {
    const icone = await montar(painelDeTeste());
    icone.focus();
    fireEvent.click(icone);
    await screen.findByText("Nenhum recado por enquanto.");
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(icone).toHaveFocus());
  });

  it("antes de a apresentação ser vista, o clique abre a apresentação — e não libera a busca", async () => {
    const icone = await montar(
      comSituacao("nunca_buscou", { estreia: { apresentacao_vista: false, busca_liberada: false, ja_buscou: false } }),
    );
    fireEvent.click(icone);
    expect(await screen.findByRole("heading", { name: "O que são os recados" })).toBeInTheDocument();
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "apresentacao_aberta" }]));
  });
});

describe("a lista, em cada situação", () => {
  const ANTES_DE_PEDIR = comSituacao("nunca_buscou", {
    estreia: { apresentacao_vista: true, busca_liberada: false, ja_buscou: false },
  });

  it("estreia antes de \"Ver os recados\": nada foi buscado, e o botão é quem pede", async () => {
    await montar(ANTES_DE_PEDIR, { tipo: "lista" });
    expect(await screen.findByText("Nada foi buscado ainda.")).toBeInTheDocument();
    expect(pedidosEm(api.post, "/estreia")).toEqual([]);

    // O servidor busca na releitura que vem depois do pedido.
    api.post.mockImplementationOnce(async () => {
      api.painel = comSituacao("ok");
      return { data: {} };
    });
    fireEvent.click(screen.getByRole("button", { name: "Ver os recados" }));
    await waitFor(() => expect(pedidosEm(api.post, "/estreia")).toEqual([{ evento: "pediu_para_ver" }]));
    expect(await screen.findByText("Recados buscados.")).toBeInTheDocument();
  });

  it.each([
    ["indisponivel", "A busca falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema."],
    ["recusado", "Um arquivo de recados foi recusado porque não pôde ser confirmado."],
    ["atualize", "Atualize o sistema para voltar a receber recados."],
    // A releitura não buscou (ou nem chegou): o pedido ficou, a busca não.
    ["nunca_buscou", "Pedido registrado. A busca ainda não aconteceu."],
  ] as const)("\"Ver os recados\" anuncia o que a busca deu: `%s` não vira \"Recados buscados.\"", async (situacao, anuncio) => {
    await montar(ANTES_DE_PEDIR, { tipo: "lista" });
    api.post.mockImplementationOnce(async () => {
      api.painel = comSituacao(situacao, { estreia: { apresentacao_vista: true, busca_liberada: true, ja_buscou: true } });
      return { data: {} };
    });
    fireEvent.click(await screen.findByRole("button", { name: "Ver os recados" }));
    await waitFor(() => expect(document.querySelector("[aria-live=polite]")).toHaveTextContent(anuncio));
    expect(screen.queryByText("Recados buscados.")).toBeNull();
  });

  it("\"Ver os recados\" recusado com `mfa_required` leva ao desafio do código e não anuncia busca", async () => {
    await montar(ANTES_DE_PEDIR, { tipo: "lista" });
    api.post.mockRejectedValueOnce(new ApiError(403, "mfa_required", undefined, "req-1"));
    fireEvent.click(await screen.findByRole("button", { name: "Ver os recados" }));
    await waitFor(() => expect(api.desafio).toHaveBeenCalledTimes(1));
    expect(document.querySelector("[aria-live=polite]")).toBeEmptyDOMElement();
  });

  it("vazio", async () => {
    await montar(painelDeTeste(), { tipo: "lista" });
    expect(await screen.findByText("Nenhum recado por enquanto.")).toBeInTheDocument();
    expect(
      screen.getByText("Quando a equipe que mantém este sistema publicar um, ele aparece aqui."),
    ).toBeInTheDocument();
    expect(screen.getByText("Você recebe: avisos sobre o sistema e oportunidades.")).toBeInTheDocument();
  });

  it("religou e ainda não buscou", async () => {
    await montar(comSituacao("ainda_nao_buscou_desde_que_religou"), { tipo: "lista" });
    expect(await screen.findByText("Seu sistema ainda não buscou desde que você religou.")).toBeInTheDocument();
  });

  it.each(["indisponivel", "ilegivel", "replay", "erro_interno"] as const)(
    "falha na busca (%s): aviso neutro, e a lista da última busca boa continua",
    async (situacao) => {
      await montar(comSituacao(situacao, { recados: [aviso("a1", { visto: true })] }), { tipo: "lista" });
      expect(await screen.findByText(/^A última busca falhou\./)).toBeInTheDocument();
      expect(screen.getByText("Título de a1")).toBeInTheDocument();
      expect(screen.queryByText(/foi recusado/)).toBeNull();
    },
  );

  it("falha sem nenhuma busca confirmada: não fala de uma busca que deu certo", async () => {
    await montar(comSituacao("indisponivel"), { tipo: "lista" });
    expect(await screen.findByText(/^A última busca falhou\./)).toBeInTheDocument();
    expect(screen.queryByText(/veio da última busca que deu certo/)).toBeNull();
  });

  it("falha depois de uma busca confirmada: diz de onde vem o que está abaixo", async () => {
    const estado = { ...situacaoDeTeste("indisponivel", "2026-12-21T14:32:00.000Z"), ultima_confirmacao: "2026-12-21T08:00:00.000Z" };
    await montar(painelDeTeste({ estado, recados: [aviso("a1", { visto: true })] }), { tipo: "lista" });
    expect(await screen.findByText(/veio da última busca que deu certo\.$/)).toBeInTheDocument();
  });

  it("atualize para receber: leva à tela de atualização deste sistema", async () => {
    await montar(comSituacao("atualize"), { tipo: "lista" });
    expect(await screen.findByText("Atualize o sistema para voltar a receber recados.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir a atualização" })).toHaveAttribute(
      "href",
      "/app/settings/atualizacao",
    );
  });

  it("sem confirmação há 3 dias: diz por quê, e não afirma que não há recados", async () => {
    await montar(comSituacao("sem_confirmacao"), { tipo: "lista" });
    expect(
      await screen.findByText("Não foi possível confirmar os recados nos últimos 3 dias."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nenhum recado por enquanto.")).toBeNull();
  });

  it("tudo desligado (a gaveta de Configurações, sem o ícone): não busca mais", async () => {
    api.painel = painelDeTeste({
      preferencias: {
        geral: false,
        avisos: false,
        oportunidades: false,
        travadas: { geral: false, avisos: false, oportunidades: false },
      },
    });
    renderComConsultas(<GavetaDeRecados />);
    act(() => abrirRecados({ tipo: "lista" }));
    expect(await screen.findByText("Este sistema não busca mais o arquivo de recados.")).toBeInTheDocument();
    expect(screen.getByText("Você não recebe recados.")).toBeInTheDocument();
  });

  it("abrir a lista marca os comuns como vistos numa chamada só — o crítico, só ao ser aberto", async () => {
    await montar(
      painelDeTeste({ recados: [aviso("a1"), oportunidade("o1"), aviso("c1", { gravidade: "critico" })] }),
      { tipo: "lista" },
    );
    await waitFor(() => expect(pedidosEm(api.patch, "/marcas")).toEqual([{ marcas: { a1: "visto", o1: "visto" } }]));
    // O crítico vem primeiro, e todos os que eram novos ao abrir levam o selo.
    const itens = screen.getAllByRole("listitem");
    expect(itens[0]).toHaveTextContent("Segurança");
    expect(within(itens[1]!).getByText("Novo")).toBeInTheDocument();

    fireEvent.click(within(itens[0]!).getByRole("button"));
    await waitFor(() => expect(pedidosEm(api.patch, "/marcas")).toContainEqual({ marcas: { c1: "visto" } }));
  });

  it("a marca de visto que não chegou não some calada: o ponto segue aceso, e ela é tentada de novo a cada leitura do painel", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(503, "internal_error", undefined, "req-1"));
    const icone = await montar(painelDeTeste({ recados: [aviso("a1")] }), { tipo: "lista" });
    const visto = { marcas: { a1: "visto" } };
    await waitFor(() => expect(pedidosEm(api.patch, "/marcas")).toEqual([visto]));
    // Ninguém clicou: sem aviso, sem desafio. E a tela não finge: o ponto de não lido continua.
    expect(api.desafio).not.toHaveBeenCalled();
    expect(icone.querySelector("[data-ponto]")).toHaveAttribute("data-ponto", "cheio");

    // A hora da leitura é o que a gaveta observa: a nova não pode cair no mesmo milissegundo.
    await act(async () => {
      await new Promise((resolver) => setTimeout(resolver, 5));
      await consultas.invalidateQueries({ queryKey: ["recados"] });
    });
    await waitFor(() => expect(pedidosEm(api.patch, "/marcas")).toEqual([visto, visto]));
  });
});

describe("o recado aberto", () => {
  it("o conteúdo é texto puro: marcação vira texto, e endereço não vira link", async () => {
    const maldoso = '<script>window.invadido = true</script><a href="https://mal.exemplo">clique</a> https://mal.exemplo';
    await montar(painelDeTeste({ recados: [aviso("a1", { titulo: maldoso, resumo: maldoso, corpo: maldoso })] }), {
      tipo: "recado",
      id: "a1",
    });
    const gaveta = await screen.findByRole("dialog");
    expect(within(gaveta).getAllByText(maldoso).length).toBeGreaterThan(0);
    expect(gaveta.querySelector("script")).toBeNull();
    expect(gaveta.querySelector('a[href*="mal.exemplo"]')).toBeNull();
    expect((window as unknown as { invadido?: boolean }).invadido).toBeUndefined();
  });

  it("ação externa: outra aba, `noopener noreferrer`, e o destino escrito ao lado", async () => {
    await montar(
      painelDeTeste({
        recados: [
          oportunidade("o1", {
            visto: true,
            acao: { rotulo: "Abrir o formulário", url: "https://parceiro.exemplo/cadastro", destino: "parceiro.exemplo" },
          }),
        ],
      }),
      { tipo: "recado", id: "o1" },
    );
    const acao = await screen.findByRole("link", { name: "Abrir o formulário" });
    expect(acao).toHaveAttribute("href", "https://parceiro.exemplo/cadastro");
    expect(acao).toHaveAttribute("target", "_blank");
    expect(acao).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Abre parceiro.exemplo em outra aba.")).toBeInTheDocument();
  });

  it("ação interna (o crítico): fica nesta aba, e diz para onde leva", async () => {
    await montar(
      painelDeTeste({
        recados: [
          aviso("c1", {
            gravidade: "critico",
            visto: true,
            acao: { rotulo: "Atualizar agora", url: "/app/settings/atualizacao", destino: "/app/settings/atualizacao" },
          }),
        ],
      }),
      { tipo: "recado", id: "c1" },
    );
    const acao = await screen.findByRole("link", { name: "Atualizar agora" });
    expect(acao).toHaveAttribute("href", "/app/settings/atualizacao");
    expect(acao).not.toHaveAttribute("target");
    expect(screen.getByText("Abre Configurações › Atualização do sistema, aqui mesmo.")).toBeInTheDocument();
    expect(screen.getByText(/Desconfie de qualquer recado que peça senha/)).toBeInTheDocument();
  });

  it("\"Não receber mais oportunidades\" desliga no lugar, sem mexer nos avisos, e oferece \"Desfazer\"", async () => {
    await montar(painelDeTeste({ recados: [oportunidade("o1", { visto: true })] }), { tipo: "recado", id: "o1" });
    fireEvent.click(await screen.findByRole("button", { name: "Não receber mais oportunidades" }));

    expect(await screen.findByText("Os avisos sobre o sistema continuam ligados.", { exact: false })).toBeInTheDocument();
    // Só a chave do gesto vai no pedido: a geral e os avisos podem ter mudado em outra aba.
    expect(pedidosEm(api.patch, "/preferencias")).toEqual([{ oportunidades: false, origem: "recado" }]);

    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    await waitFor(() =>
      expect(pedidosEm(api.patch, "/preferencias").at(-1)).toEqual({ oportunidades: true, origem: "recado" }),
    );
    expect(await screen.findByRole("button", { name: "Não receber mais oportunidades" })).toBeInTheDocument();
  });

  it("\"Dispensar\" e \"Desfazer\" pelas marcas", async () => {
    await montar(painelDeTeste({ recados: [aviso("a1", { visto: true })] }), { tipo: "recado", id: "a1" });
    fireEvent.click(await screen.findByRole("button", { name: "Dispensar" }));
    expect(await screen.findByRole("button", { name: "Desfazer" })).toBeInTheDocument();
    expect(pedidosEm(api.patch, "/marcas")).toEqual([{ marcas: { a1: "dispensado" } }]);

    fireEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    await waitFor(() => expect(pedidosEm(api.patch, "/marcas").at(-1)).toEqual({ marcas: { a1: "visto" } }));
  });
});

describe("a apresentação", () => {
  it("sem endereço do vídeo: só o texto, nenhum link para fora e nada embutido", async () => {
    await montar(painelDeTeste(), { tipo: "apresentacao" });
    const gaveta = await screen.findByRole("dialog");
    // O ritmo da busca vai com as exceções: 1 h depois de falha, reinício e religar.
    expect(within(gaveta).getByText("Seu sistema busca. Ninguém envia.").closest("li")).toHaveTextContent(
      "Seu sistema busca. Ninguém envia. Só quando você abre o sistema, ele baixa um arquivo de recados, igual para todo mundo. O normal é no máximo uma busca a cada 6 horas. Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando você desliga e religa os recados. Nada entra no seu servidor por iniciativa de outra pessoa.",
    );
    expect(gaveta.textContent).not.toMatch(/No máximo a cada 6 horas/);
    expect(within(gaveta).queryByText("Prefere ler? É isto que o vídeo diz:")).toBeNull();
    expect(gaveta.querySelector('a[target="_blank"]')).toBeNull();
    expect(gaveta.querySelector("iframe")).toBeNull();
  });

  it("com endereço: a capa abre o YouTube em outra aba, sem embutir", async () => {
    api.video = "https://www.youtube.com/watch?v=exemplo";
    await montar(painelDeTeste(), { tipo: "apresentacao" });
    const capa = await screen.findByRole("link", { name: "Assistir no YouTube, em outra aba. Cerca de 1 minuto." });
    expect(capa).toHaveAttribute("target", "_blank");
    expect(capa).toHaveAttribute("rel", "noopener noreferrer");
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("marca própria: a gaveta só fala de avisos sobre o sistema", () => {
  /** O que nenhuma tela de instalação com marca própria pode dizer. */
  const FALA_DE_OPORTUNIDADE = /oportunidade|parceir|comercia|dois tipos|duas chaves/i;
  // As chaves gravadas seguem as duas ligadas (é o padrão): quem esconde é a marca.
  const COM_MARCA = painelDeTeste({ marca_propria: true, recados: [aviso("a1")] });

  it("a lista: o rodapé diz só avisos, mesmo com a chave de oportunidades ligada", async () => {
    await montar(COM_MARCA, { tipo: "lista" });
    const gaveta = await screen.findByRole("dialog");
    expect(within(gaveta).getByText("Você recebe: só avisos sobre o sistema.")).toBeInTheDocument();
    expect(gaveta.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);
  });

  it("a apresentação: um tipo só, uma chave só, nenhum parceiro", async () => {
    await montar(COM_MARCA, { tipo: "apresentacao" });
    const gaveta = await screen.findByRole("dialog");
    expect(within(gaveta).getByText("São avisos sobre o sistema.")).toBeInTheDocument();
    expect(
      within(gaveta).getByText(
        "Só quem administra este sistema vê os recados. A chave fica em Configurações › Recados.",
      ),
    ).toBeInTheDocument();
    expect(gaveta.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);
  });

  it("controle: com a marca do produto a apresentação fala dos dois tipos — a régua enxerga", async () => {
    await montar(painelDeTeste(), { tipo: "apresentacao" });
    expect((await screen.findByRole("dialog")).textContent).toMatch(FALA_DE_OPORTUNIDADE);
  });

  it("o recado aberto (um aviso) não oferece nada sobre oportunidade", async () => {
    await montar(COM_MARCA, { tipo: "recado", id: "a1" });
    const gaveta = await screen.findByRole("dialog");
    expect(within(gaveta).getByText("Este recado é sobre o sistema.")).toBeInTheDocument();
    expect(gaveta.textContent).not.toMatch(FALA_DE_OPORTUNIDADE);
  });

  it("avisos desligados: é tudo desligado, ainda que a chave de oportunidades siga ligada", async () => {
    api.painel = painelDeTeste({
      marca_propria: true,
      preferencias: {
        geral: true,
        avisos: false,
        oportunidades: true,
        travadas: { geral: false, avisos: false, oportunidades: false },
      },
    });
    renderComConsultas(<GavetaDeRecados />);
    act(() => abrirRecados({ tipo: "lista" }));
    expect(await screen.findByText("Este sistema não busca mais o arquivo de recados.")).toBeInTheDocument();
    expect(screen.getByText("Você não recebe recados.")).toBeInTheDocument();
  });
});

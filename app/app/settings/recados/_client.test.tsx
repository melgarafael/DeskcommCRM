// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { PainelDosRecados } from "@/lib/recados/painel";
import { comChavesAplicadas, painelDeTeste, renderComConsultas, situacaoDeTeste } from "@/tests/helpers/recados";

import { BotaoAbrirRecados, RecadosClient } from "./_client";

const api = vi.hoisted(() => ({
  painel: null as unknown,
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  refresh: vi.fn(),
  aviso: vi.fn(),
  desafio: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ apiClient: api }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (texto: string) => texto }));
vi.mock("@/lib/i18n/IdiomaProvider", () => ({ useIdioma: () => "pt-BR", useT: () => (texto: string) => texto }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: api.refresh }) }));
vi.mock("sonner", () => ({ toast: { warning: api.aviso, error: vi.fn() } }));
vi.mock("@/lib/auth/ir-ao-desafio-de-mfa", () => ({ irAoDesafioDeMfa: api.desafio }));
vi.mock("@/components/feedback/ApiErrorToast", () => ({ showApiError: vi.fn() }));

const ORIGEM = "https://arquivos.exemplo/recados/publicado.json";
const chaves = (geral: boolean, avisos: boolean, oportunidades: boolean, travadas = [false, false, false]) =>
  painelDeTeste({
    preferencias: {
      geral,
      avisos,
      oportunidades,
      travadas: { geral: travadas[0]!, avisos: travadas[1]!, oportunidades: travadas[2]! },
    },
  });

async function montar(painel: PainelDosRecados) {
  api.painel = painel;
  renderComConsultas(
    <>
      <BotaoAbrirRecados />
      <RecadosClient origem={ORIGEM} gavetaPropria={false} />
    </>,
  );
  await screen.findByText("O que este sistema recebe");
}

const pedidos = () => api.patch.mock.calls.map(([, corpo]) => corpo);

beforeEach(() => {
  api.get.mockImplementation(async () => ({ data: api.painel }));
  api.patch.mockImplementation(async (_caminho: string, corpo: unknown) => {
    api.painel = comChavesAplicadas(api.painel as PainelDosRecados, corpo);
    return { data: {} };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Configurações › Recados", () => {
  it("as duas chaves ligadas, a frase do estado e \"Desligar tudo\"", async () => {
    await montar(chaves(true, true, true));
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).toBeChecked();
    expect(screen.getByRole("switch", { name: "Oportunidades" })).toBeChecked();
    expect(screen.getByText("Só quando você abre o sistema, ele baixa o arquivo de recados.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abrir recados" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Desligar tudo" }));
    await waitFor(() =>
      expect(pedidos()).toEqual([{ geral: false, avisos: false, oportunidades: false, origem: "configuracoes" }]),
    );
    // O cabeçalho é calculado no servidor: a tela pede que ele seja refeito.
    await waitFor(() => expect(api.refresh).toHaveBeenCalled());
  });

  it("desligar só Oportunidades nomeia só Oportunidades: os avisos e a chave geral nem vão no pedido", async () => {
    await montar(chaves(true, true, true));
    fireEvent.click(screen.getByRole("switch", { name: "Oportunidades" }));
    await waitFor(() => expect(pedidos()).toEqual([{ oportunidades: false, origem: "configuracoes" }]));
  });

  it("desligar o último tipo ligado desliga também a chave geral", async () => {
    await montar(chaves(true, true, false));
    fireEvent.click(screen.getByRole("switch", { name: "Sobre o sistema" }));
    await waitFor(() => expect(pedidos()).toEqual([{ geral: false, avisos: false, origem: "configuracoes" }]));
  });

  it("ligar um tipo depois de \"Desligar tudo\" NÃO religa o outro por tabela", async () => {
    // A linha do outro tipo ficou `true` no banco; quem manda é o que a tela mostra.
    await montar(chaves(false, true, true));
    expect(screen.getByRole("switch", { name: "Oportunidades" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Desligar tudo" })).toBeNull();
    expect(screen.getByText("Este sistema não busca mais o arquivo de recados.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: "Sobre o sistema" }));
    await waitFor(() =>
      expect(pedidos()).toEqual([{ geral: true, avisos: true, oportunidades: false, origem: "configuracoes" }]),
    );
  });

  it("um tipo travado pelo servidor: chave desabilitada, com o motivo logo abaixo", async () => {
    await montar(chaves(true, true, false, [false, false, true]));
    const travada = screen.getByRole("switch", { name: "Oportunidades" });
    expect(travada).toBeDisabled();
    expect(travada).not.toBeChecked();
    expect(screen.getByText("Desligado na configuração do servidor.")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).toBeEnabled();

    fireEvent.click(travada);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("tudo travado pelo servidor: as duas desabilitadas, sem \"Desligar tudo\" nem \"Abrir recados\"", async () => {
    await montar(chaves(false, false, false, [true, false, false]));
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "Oportunidades" })).toBeDisabled();
    expect(screen.getByText("São dois tipos. Neste servidor, os dois estão desligados.")).toBeInTheDocument();
    expect(screen.getByText("Desligado na configuração do servidor.")).toBeInTheDocument();
    expect(screen.getByText("Desligada na configuração do servidor.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desligar tudo" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Abrir recados" })).toBeNull();
  });

  it("409 do servidor: mensagem humana, e nada de código de erro na tela", async () => {
    api.patch.mockRejectedValueOnce(
      new ApiError(409, "recados_travado_pelo_servidor", { interruptor: "avisos" }, "req-1", "Desligado por quem administra o servidor."),
    );
    await montar(chaves(false, true, true));
    fireEvent.click(screen.getByRole("switch", { name: "Sobre o sistema" }));
    await waitFor(() =>
      expect(api.aviso).toHaveBeenCalledWith(
        "Esta chave está desligada na configuração do servidor, que vale acima desta tela.",
      ),
    );
    expect(api.refresh).not.toHaveBeenCalled();
  });

  it("403 `mfa_required`: leva ao desafio do código, em vez de um erro mudo", async () => {
    api.patch.mockRejectedValueOnce(new ApiError(403, "mfa_required", undefined, "req-2"));
    await montar(chaves(true, true, true));
    fireEvent.click(screen.getByRole("button", { name: "Desligar tudo" }));
    await waitFor(() => expect(api.desafio).toHaveBeenCalled());
  });

  it("marca própria: a chave de Oportunidades não existe, e nada na tela fala de oportunidade", async () => {
    await montar({ ...chaves(true, true, true), marca_propria: true });
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).toBeChecked();
    expect(screen.queryByRole("switch", { name: "Oportunidades" })).toBeNull();
    expect(screen.getByText("Só quando você abre o sistema, ele baixa o arquivo de recados.")).toBeInTheDocument();
    expect(screen.getByText(/^Este sistema mostra no máximo 10 avisos\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/oportunidade|parceir|comercia|dois tipos/i);

    // "Desligar tudo" desliga tudo; a tela passa a dizer que nada é buscado.
    fireEvent.click(screen.getByRole("button", { name: "Desligar tudo" }));
    await waitFor(() =>
      expect(pedidos()).toEqual([{ geral: false, avisos: false, oportunidades: false, origem: "configuracoes" }]),
    );
  });

  it("marca própria com os avisos desligados: tudo desligado, e religar não mexe na chave escondida", async () => {
    await montar({ ...chaves(true, false, true), marca_propria: true });
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).not.toBeChecked();
    expect(screen.getByText("Este sistema não busca mais o arquivo de recados.")).toBeInTheDocument();
    expect(screen.getByText("Desligada. Seu sistema não busca mais nada.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Desligar tudo" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/oportunidade|parceir|comercia|dois tipos/i);

    fireEvent.click(screen.getByRole("switch", { name: "Sobre o sistema" }));
    await waitFor(() => expect(pedidos()).toEqual([{ avisos: true, origem: "configuracoes" }]));
  });

  it("marca própria com os avisos travados no servidor: é \"desligado no servidor\", e fala de UMA chave", async () => {
    await montar({ ...chaves(true, false, true, [false, true, false]), marca_propria: true });
    expect(screen.getByRole("switch", { name: "Sobre o sistema" })).toBeDisabled();
    expect(screen.getByText("Desligado na configuração do servidor.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "A chave foi desligada no arquivo de configuração do servidor, que vale acima desta tela. Este sistema não busca o arquivo de recados.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Desligada na configuração do servidor.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abrir recados" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/oportunidade|parceir|comercia|dois tipos|duas chaves/i);
    // Controle: com a marca do produto a outra chave existe e segue ligada — não é "travado".
    cleanup();
    await montar(chaves(true, false, true, [false, true, false]));
    expect(screen.getByRole("switch", { name: "Oportunidades" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Abrir recados" })).toBeInTheDocument();
  });

  it("Como funciona: todas as linhas, e a origem como texto (não link)", async () => {
    await montar(chaves(true, true, true));
    for (const linha of [
      "O que este sistema faz",
      "Quando começa",
      "O que sai do seu servidor",
      "Quem vê",
      "De onde vem",
      "Limites",
      "Se a busca parar",
      "Última busca",
      "Backup",
      "O que não depende disto",
    ]) {
      expect(screen.getByText(linha)).toBeInTheDocument();
    }
    // O ritmo da busca vai com as exceções: 1 h depois de falha, reinício e religar.
    expect(screen.getByText("O que este sistema faz").nextElementSibling).toHaveTextContent(
      "Só quando você abre o sistema, ele baixa um arquivo de recados. É o mesmo arquivo para todo mundo. O normal é no máximo uma busca a cada 6 horas. Ele busca antes disso 1 hora depois de uma busca que falhou, quando o servidor reinicia e quando você desliga e religa os recados.",
    );
    expect(document.body.textContent).not.toMatch(/No máximo a cada 6 horas/);
    expect(screen.getByText(ORIGEM).tagName).toBe("CODE");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "Rever a apresentação" })).toBeInTheDocument();
  });

  it.each([
    ["nunca_buscou", "Ainda não buscou."],
    ["ainda_nao_buscou_desde_que_religou", "Ainda não buscou desde que você religou."],
    ["sem_confirmacao", "A última que deu certo foi há 3 dias. Nada é mostrado até a próxima busca dar certo."],
    ["indisponivel", "Falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema."],
    ["recusado", "O arquivo foi recusado porque não pôde ser confirmado."],
    ["atualize", "Esta versão não conseguiu ler o arquivo."],
  ] as const)("Última busca em `%s`, sem hora para dizer", async (situacao, texto) => {
    await montar(painelDeTeste({ estado: situacaoDeTeste(situacao) }));
    expect(screen.getByText(texto)).toBeInTheDocument();
  });

  describe("Última busca com a hora do último pedido", () => {
    const horaDe = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const hoje = new Date();
    hoje.setHours(14, 32, 0, 0);
    const outroDia = new Date("2026-01-05T15:07:00.000Z");

    it.each([
      ["ok", "Hoje, às 14:32. Deu certo."],
      ["indisponivel", "Falhou hoje, às 14:32. Seu sistema tenta de novo mais tarde, quando você abrir o sistema."],
      ["recusado", "Hoje, às 14:32. O arquivo foi recusado porque não pôde ser confirmado."],
      ["atualize", "Hoje, às 14:32. Esta versão não conseguiu ler o arquivo."],
    ] as const)("`%s` hoje", async (situacao, texto) => {
      await montar(painelDeTeste({ estado: situacaoDeTeste(situacao, hoje.toISOString()) }));
      expect(screen.getByText(texto)).toBeInTheDocument();
    });

    it.each([
      ["ok", "Deu certo."],
      ["ilegivel", "Falhou. Seu sistema tenta de novo mais tarde, quando você abrir o sistema."],
      ["recusado", "O arquivo foi recusado porque não pôde ser confirmado."],
    ] as const)("`%s` em outro dia: a data entra na frente", async (situacao, frase) => {
      await montar(painelDeTeste({ estado: situacaoDeTeste(situacao, outroDia.toISOString()) }));
      expect(
        screen.getByText(`Em ${outroDia.toLocaleDateString("pt-BR")}, às ${horaDe(outroDia)}. ${frase}`),
      ).toBeInTheDocument();
    });

    it("a falha mostra a hora da TENTATIVA, não a da última confirmação", async () => {
      await montar(
        painelDeTeste({
          estado: { ultima_confirmacao: outroDia.toISOString(), ultima_tentativa: hoje.toISOString(), situacao: "recusado" },
        }),
      );
      expect(
        screen.getByText("Hoje, às 14:32. O arquivo foi recusado porque não pôde ser confirmado."),
      ).toBeInTheDocument();
    });
  });
});

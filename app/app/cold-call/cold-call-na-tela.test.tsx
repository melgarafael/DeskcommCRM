/**
 * Três defeitos da prova pela tela do #3933 (head a46150bf1), cada um com o seu caso:
 *
 * 1. Importar a planilha NA TELA do Cold Call deixava a fila em "(0)" até recarregar: o
 *    QueryClient não refaz consulta no foco e o staleTime é de 30 s, e o ImportarLeads não
 *    avisava ninguém. Agora ele chama `onImportado`, e a tela invalida ["cold-call"].
 * 2. A lixeira "Tirar da fila" media 25×25 px no celular. Alvo de 44 px abaixo de `lg`.
 * 3. No lead que não recebe ligação, o seletor "Resultado Cold Call" seguia ativo, e o Salvar
 *    levava um 403 do servidor. Agora ele fica desabilitado e diz por quê.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api/client";

import { ColdCall, SeletorDoResultado } from "./_client";

// Identidade por padrão; o caso de espanhol liga o dicionário de verdade.
const idioma = vi.hoisted(() => ({ atual: null as "es" | null }));
vi.mock("@/hooks/i18n/useT", async () => {
  const { traduzir } = await import("@/lib/i18n/dicionario");
  return { useT: () => (s: string) => (idioma.atual ? traduzir(s, idioma.atual) : s) };
});
vi.mock("@/hooks/i18n/useLocaleDeData", () => ({ useTagDeIdioma: () => "pt-BR" }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useActiveOrg: () => ({ orgId: "org-1", name: "Clínica", role: "admin" }),
  useUser: () => ({ id: "u", email: "u@x.com" }),
}));
vi.mock("@/hooks/team/useTeamMembers", () => ({ useTeamMembers: () => ({ data: { data: [] } }) }));
vi.mock("./_guia", () => ({ GuiaDoColdCall: () => null, guiaJaVisto: () => true }));
vi.mock("@/lib/api/client", () => ({ apiClient: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn() } }));
// A sessão de ligação lê o canal de voz; aqui ele não está pareado, e a ligação sai pelo discador.
vi.mock("@/hooks/voice/useVoiceSessionStatus", () => ({ useVoiceSessionStatus: () => ({ data: undefined, refetch: vi.fn() }) }));
vi.mock("@/components/voice/VoiceCallContext", () => ({
  useVoiceCall: () => ({ call: null, startCall: vi.fn(), hangUp: vi.fn(), ultimoFim: null }),
}));
// O ImportarLeads de verdade sobe arquivo; aqui ele é só o botão que avisa "importei".
vi.mock("@/app/app/kanban/_components/ImportarLeads", () => ({
  ImportarLeads: ({ onImportado }: { onImportado?: () => void }) => (
    <button type="button" onClick={() => onImportado?.()}>
      importar-falso
    </button>
  ),
}));

const FUNIL = { id: "funil", name: "Cold Call", slug: "cold-call", description: null, position: 1, is_default: false };

function lead(i: number) {
  return {
    id: `lead-${i}`,
    titulo: `Lead ${i}`,
    descricao: null,
    tags: [],
    contato_id: `contato-${i}`,
    tem_foto: false,
    nao_ligar: null,
    contato_nome: `Pessoa ${i}`,
    telefone: `+5511900000${i}`,
    email: null,
    endereco: null,
    conversa_id: null,
    responsavel_id: null,
    etapa: "na-fila",
    etapa_nome: "Na fila",
    tentativas: 0,
    ultima_tentativa_em: null,
    ultimo_resultado: null,
    historico: [],
    criado_em: "2026-11-01T00:00:00Z",
  };
}

function comQuery(ui: ReactNode) {
  // A régua de produção que esconde o defeito: sem refetch no foco e staleTime de 30 s.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  idioma.atual = null;
});
afterEach(cleanup);

describe("importar na tela do Cold Call atualiza a fila", () => {
  it("depois de importar, a fila é lida de novo e mostra quem entrou", async () => {
    vi.mocked(apiClient.get)
      .mockResolvedValueOnce({ data: { funil: FUNIL, roteiro: "", leads: [] } })
      .mockResolvedValue({ data: { funil: FUNIL, roteiro: "", leads: [lead(1)] } });
    render(comQuery(<ColdCall />));
    await screen.findByText("importar-falso");
    expect(screen.queryByText("Lead 1")).toBeNull();

    fireEvent.click(screen.getByText("importar-falso"));

    expect(await screen.findByText("Lead 1")).toBeTruthy();
    expect(vi.mocked(apiClient.get).mock.calls.filter(([p]) => p === "/api/v1/cold-call")).toHaveLength(2);
  });
});

describe("a lixeira de cada linha tem alvo de 44 px no celular", () => {
  it("size-11 abaixo de lg, compacta só a partir de lg", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { funil: FUNIL, roteiro: "", leads: [lead(1)] } });
    render(comQuery(<ColdCall />));
    const lixeira = await screen.findByRole("button", { name: "Tirar da fila: Lead 1" });
    const classes = lixeira.className.split(/\s+/);
    expect(classes).toContain("size-11");
    expect(classes).toContain("lg:size-8");
    // Nada que encolha o alvo no celular por cima do size-11.
    expect(classes.filter((c) => /^(p-1|size-[0-9]|h-[0-9]|w-[0-9])$/.test(c) && c !== "size-11")).toEqual([]);
  });
});

describe("o resultado de quem não recebe ligação", () => {
  for (const motivo of ["bloqueado", "pessoal", "anonimizado"] as const) {
    it(`${motivo}: o seletor fica desabilitado, com o motivo escrito`, () => {
      const aoMudar = vi.fn();
      render(<SeletorDoResultado valor={null} aoMudar={aoMudar} naoLigar={motivo} />);
      const seletor = screen.getByTestId("resultado-cold-call") as HTMLSelectElement;
      expect(seletor.disabled).toBe(true);
      expect(screen.getByTestId("motivo-sem-resultado").textContent).toContain("Não ligar");
      expect(seletor.getAttribute("aria-describedby")).toBe("resultado-cold-call-motivo");
    });
  }

  it("controle: contato comum escolhe o resultado normalmente", () => {
    const aoMudar = vi.fn();
    render(<SeletorDoResultado valor={null} aoMudar={aoMudar} naoLigar={null} />);
    const seletor = screen.getByTestId("resultado-cold-call") as HTMLSelectElement;
    expect(seletor.disabled).toBe(false);
    expect(screen.queryByTestId("motivo-sem-resultado")).toBeNull();
    fireEvent.change(seletor, { target: { value: "nao_atendeu" } });
    expect(aoMudar).toHaveBeenCalledWith("nao_atendeu");
  });
});

describe("quem não recebe ligação chega sem telefone, e a fila segue funcionando", () => {
  // Como a rota devolve: nome e motivo, sem telefone, e-mail, endereço nem conversa.
  const bloqueado = { ...lead(1), nao_ligar: "bloqueado", telefone: null, email: null, endereco: null, conversa_id: null };
  const dados = { data: { funil: FUNIL, roteiro: "", leads: [bloqueado, lead(2)] } };

  it('a linha diz "Não ligar" e o motivo, nunca "Sem telefone", e a contagem conta os dois', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    render(comQuery(<ColdCall />));
    expect(await screen.findByText("Lead 1")).toBeTruthy();
    expect(screen.getByTestId("nao-ligar").textContent).toBe("Não ligar · Pediu para não ser incomodado");
    expect(screen.queryByText("Sem telefone")).toBeNull();
    expect(screen.getByRole("option", { name: "Fila de ligações (2)" })).toBeTruthy();
  });

  it('"Tirar da fila" tira o lead sem telefone', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    vi.mocked(apiClient.post).mockResolvedValue({});
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByRole("button", { name: "Tirar da fila: Lead 1" }));
    const confirmar = screen.getAllByRole("button", { name: "Tirar da fila" }).at(-1)!;
    fireEvent.click(confirmar);
    await vi.waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith("/api/v1/cold-call/resultado", { lead_id: "lead-1", resultado: "removido" }),
    );
  });

  it('"Vamos começar" pula quem não recebe ligação e abre no lead comum', async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("vamos-comecar"));
    expect((await screen.findAllByText("+55119000002")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Lead 1")).toBeNull();
  });
});

it("resumes the session when deals disappear from the refreshed queue", async () => {
  const initial = { data: { funil: FUNIL, roteiro: "", leads: [lead(1), lead(2), lead(3), lead(4)] } };
  const refreshed = { data: { ...initial.data, leads: [lead(1), lead(4)] } };
  vi.mocked(apiClient.get).mockResolvedValueOnce(initial).mockResolvedValue(refreshed);
  vi.mocked(apiClient.post).mockResolvedValue({});
  render(comQuery(<ColdCall />));
  fireEvent.click(await screen.findByTestId("vamos-comecar"));
  expect(screen.getByRole("heading", { name: "Lead 1" })).toBeInTheDocument();

  fireEvent.change(screen.getByTestId("resultado-cold-call"), { target: { value: "nao_atendeu" } });
  fireEvent.click(screen.getByTestId("seguir-no-topo"));
  const unavailable = await screen.findByRole("heading", { name: "Este lead saiu da fila" });
  expect(unavailable).toBeInTheDocument();
  expect(screen.queryByText("Fila concluída")).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Seguinte" }));
  expect(await screen.findByRole("heading", { name: "Lead 4" })).toBeInTheDocument();
  expect(screen.getByTestId("resultado-cold-call")).toHaveValue("");
  expect(apiClient.post).toHaveBeenCalledExactlyOnceWith(
    "/api/v1/cold-call/resultado",
    expect.objectContaining({ lead_id: "lead-1", resultado: "nao_atendeu" }),
  );

  fireEvent.click(screen.getByTestId("seguir-no-topo"));
  expect(await screen.findByRole("heading", { name: "Fila concluída" })).toBeInTheDocument();
});

describe("vários roteiros no funil", () => {
  const ROTEIROS = [
    { id: "abertura", nome: "Primeiro contato", texto: "# Abertura\n- Falo da Clínica" },
    { id: "retomada", nome: "Retomada", texto: "# Retomada\n- Voltando ao contato" },
  ];
  const dados = { data: { funil: FUNIL, roteiro: ROTEIROS[0]!.texto, roteiros: ROTEIROS, roteiro_padrao_id: "abertura", leads: [lead(1)] } };

  it("o seletor começa no padrão, troca o roteiro da tela e o resultado grava qual foi seguido", async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    vi.mocked(apiClient.post).mockResolvedValue({});
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("vamos-comecar"));

    const seletor = (await screen.findByTestId("seletor-de-roteiro")) as HTMLSelectElement;
    expect(seletor.value).toBe("abertura");
    expect(screen.getByText("Falo da Clínica")).toBeTruthy();

    fireEvent.change(seletor, { target: { value: "retomada" } });
    expect(await screen.findByText("Voltando ao contato")).toBeTruthy();

    fireEvent.change(screen.getByTestId("resultado-cold-call"), { target: { value: "nao_atendeu" } });
    fireEvent.click(screen.getByTestId("seguir-no-topo"));
    await vi.waitFor(() =>
      expect(apiClient.post).toHaveBeenCalledWith(
        "/api/v1/cold-call/resultado",
        expect.objectContaining({ lead_id: "lead-1", resultado: "nao_atendeu", roteiro_id: "retomada" }),
      ),
    );
  });

  it("funil de um roteiro só não mostra o seletor e não manda `roteiro_id`", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { funil: FUNIL, roteiro: "# Abertura\n- Falo da Clínica", leads: [lead(1)] },
    });
    vi.mocked(apiClient.post).mockResolvedValue({});
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("vamos-comecar"));
    expect(screen.queryByTestId("seletor-de-roteiro")).toBeNull();

    fireEvent.change(screen.getByTestId("resultado-cold-call"), { target: { value: "nao_atendeu" } });
    fireEvent.click(screen.getByTestId("seguir-no-topo"));
    await vi.waitFor(() => expect(apiClient.post).toHaveBeenCalled());
    const corpo = vi.mocked(apiClient.post).mock.calls[0]![1] as Record<string, unknown>;
    expect(corpo).not.toHaveProperty("roteiro_id");
  });

  it("o editor salva a lista inteira no PUT, com nome e padrão", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { funil: FUNIL, roteiro: ROTEIROS[0]!.texto, roteiros: ROTEIROS, roteiro_padrao_id: "abertura", leads: [] } });
    vi.mocked(apiClient.put).mockResolvedValue({});
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));

    fireEvent.change(await screen.findByTestId("texto-do-roteiro"), { target: { value: "# Abertura\n- Texto novo" } });
    fireEvent.click(screen.getByTestId("salvar-roteiro"));

    await vi.waitFor(() =>
      expect(apiClient.put).toHaveBeenCalledWith(
        "/api/v1/cold-call/roteiros",
        expect.objectContaining({
          roteiro_padrao_id: "abertura",
          roteiros: [
            { id: "abertura", nome: "Primeiro contato", texto: "# Abertura\n- Texto novo" },
            ROTEIROS[1],
          ],
        }),
      ),
    );
  });

  it("criar, excluir e criar de novo não reaproveita o id apagado", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({ data: { funil: FUNIL, roteiro: ROTEIROS[0]!.texto, roteiros: ROTEIROS, roteiro_padrao_id: "abertura", leads: [] } });
    vi.mocked(apiClient.put).mockResolvedValue({});
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));
    const emEdicao = () => (screen.getByTestId("roteiro-em-edicao") as HTMLSelectElement).value;
    await screen.findByTestId("novo-roteiro");

    // Relógio que anda só durante os cliques: duas criações no mesmo milissegundo não são o que a
    // pessoa faz na tela, e o waitFor abaixo precisa do relógio de verdade.
    let agora = 1_800_000_000_000;
    const relogio = vi.spyOn(Date, "now").mockImplementation(() => (agora += 1000));
    fireEvent.click(screen.getByTestId("novo-roteiro"));
    const apagado = emEdicao();
    fireEvent.click(screen.getByTestId("excluir-roteiro"));
    fireEvent.click(screen.getByTestId("novo-roteiro"));
    const criado = emEdicao();
    relogio.mockRestore();
    expect(criado).not.toBe(apagado);

    fireEvent.click(screen.getByTestId("salvar-roteiro"));
    await vi.waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const corpo = vi.mocked(apiClient.put).mock.calls[0]![1] as { roteiros: Array<{ id: string }> };
    expect(corpo.roteiros.map((r) => r.id)).toEqual(["abertura", "retomada", criado]);
  });

  it("em espanhol, o roteiro de funil antigo abre como \"Guion principal\", no seletor e no nome", async () => {
    idioma.atual = "es";
    // É o que a rota manda para funil antigo: o nome de fábrica, em português, vindo de lib/.
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        funil: FUNIL,
        roteiro: "# Abertura\n- Falo da Clínica",
        roteiros: [{ id: "principal", nome: "Roteiro principal", texto: "# Abertura\n- Falo da Clínica" }],
        roteiro_padrao_id: "principal",
        leads: [],
      },
    });
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));

    const seletor = (await screen.findByTestId("roteiro-em-edicao")) as HTMLSelectElement;
    expect(seletor.options[0]!.textContent).toBe("Guion principal");
    expect((screen.getByTestId("nome-do-roteiro") as HTMLInputElement).value).toBe("Guion principal");
  });

  it("salvar em espanhol grava o nome de fábrica canônico, não o traduzido", async () => {
    idioma.atual = "es";
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        funil: FUNIL,
        roteiro: "# Abertura\n- Falo da Clínica",
        roteiros: [{ id: "principal", nome: "Roteiro principal", texto: "# Abertura\n- Falo da Clínica" }],
        roteiro_padrao_id: "principal",
        leads: [],
      },
    });
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));
    await screen.findByTestId("roteiro-em-edicao");

    fireEvent.click(screen.getByTestId("salvar-roteiro"));
    await vi.waitFor(() => expect(apiClient.put).toHaveBeenCalled());
    const corpo = vi.mocked(apiClient.put).mock.calls[0]![1] as { roteiros: Array<{ id: string; nome: string }> };
    expect(corpo.roteiros[0]).toMatchObject({ id: "principal", nome: "Roteiro principal" });
  });

  it("em português, o nome de fábrica já salvo em espanhol volta a aparecer como \"Roteiro principal\"", async () => {
    idioma.atual = null;
    // Linha gravada antes da correção, com a tradução: o nome de fábrica não pode ficar preso nela.
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        funil: FUNIL,
        roteiro: "# Abertura\n- Falo da Clínica",
        roteiros: [{ id: "principal", nome: "Guion principal", texto: "# Abertura\n- Falo da Clínica" }],
        roteiro_padrao_id: "principal",
        leads: [],
      },
    });
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));

    const seletor = (await screen.findByTestId("roteiro-em-edicao")) as HTMLSelectElement;
    expect(seletor.options[0]!.textContent).toBe("Roteiro principal");
    expect((screen.getByTestId("nome-do-roteiro") as HTMLInputElement).value).toBe("Roteiro principal");
  });
});

describe("editor de roteiros não fica atrás da barra de baixo no celular (#6250)", () => {
  const ROTEIROS = [{ id: "abertura", nome: "Primeiro contato", texto: "# Abertura\n- Falo da Clínica" }];

  it("o diálogo desconta --rodape-ocupado na altura e no topo, e mantém o desktop igual", async () => {
    vi.mocked(apiClient.get).mockResolvedValue({
      data: { funil: FUNIL, roteiro: ROTEIROS[0]!.texto, roteiros: ROTEIROS, roteiro_padrao_id: "abertura", leads: [] },
    });
    render(comQuery(<ColdCall />));
    fireEvent.click(await screen.findByTestId("editar-roteiro"));

    const dialogo = await screen.findByRole("dialog");
    const classes = dialogo.className.split(/\s+/);

    // Abaixo de `md` o teto desconta a reserva (barra de baixo + área segura) e
    // o centro recua metade dela — o rodapé do editor fica acima da barra.
    expect(classes).toContain("max-md:max-h-[calc(100dvh-2rem-var(--rodape-ocupado,0px))]");
    expect(classes).toContain("max-md:top-[calc(50%_-_var(--rodape-ocupado,0px)/2)]");
    // Acima de `md` a barra não existe: as classes base do DialogContent seguem intactas.
    expect(classes).toEqual(
      expect.arrayContaining(["max-h-[calc(100dvh-2rem)]", "top-[50%]", "translate-y-[-50%]", "overflow-y-auto"]),
    );
  });
});

describe('Cold call: "sao joao" acha o lead "São João"', () => {
  // #4167: a busca fazia `l.titulo.toLowerCase().includes(termo)` nos dois lados
  // crus — ignora caixa e não ignora acento. O telefone já funcionava e continua.
  const saoJoao = { ...lead(1), titulo: "Padaria São João", telefone: "+5511987654321" };
  const outro = { ...lead(2), titulo: "Mercado Central", telefone: "+5511911112222" };
  const dados = { data: { funil: FUNIL, roteiro: "", leads: [saoJoao, outro] } };

  it("sem acento, o negócio acentuado continua na fila", async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    render(comQuery(<ColdCall />));
    await screen.findByText("Padaria São João");

    const campo = screen.getByRole("textbox", { name: "Buscar por nome ou telefone" });
    fireEvent.change(campo, { target: { value: "sao joao" } });

    expect(screen.getByText("Padaria São João")).toBeTruthy();
    expect(screen.queryByText("Mercado Central")).toBeNull();
  });

  it("o telefone continua achando, mesmo agora que o termo passa pela régua", async () => {
    vi.mocked(apiClient.get).mockResolvedValue(dados);
    render(comQuery(<ColdCall />));
    await screen.findByText("Padaria São João");

    const campo = screen.getByRole("textbox", { name: "Buscar por nome ou telefone" });
    fireEvent.change(campo, { target: { value: "8765" } });

    expect(screen.getByText("Padaria São João")).toBeTruthy();
    expect(screen.queryByText("Mercado Central")).toBeNull();
  });
});

it("pagina os contatos carregados e mantém a seleção ao navegar", async () => {
  vi.mocked(apiClient.get).mockResolvedValue({ data: { funil: FUNIL, roteiro: "", leads: Array.from({ length: 25 }, (_, i) => lead(i)) } });
  render(comQuery(<ColdCall />));
  expect(await screen.findAllByTestId("linha-da-fila")).toHaveLength(20);
  expect(screen.getByText("A paginação considera os contatos carregados.")).toBeInTheDocument();
  const primeiraSelecao = screen.getAllByRole("checkbox", { name: /Selecionar Lead/ })[0]!;
  fireEvent.click(primeiraSelecao);
  fireEvent.click(screen.getByRole("button", { name: "Próxima página" }));
  expect(screen.getAllByTestId("linha-da-fila")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Página anterior" }));
  expect(screen.getAllByRole("checkbox", { name: /Selecionar Lead/ })[0]).toBeChecked();
});

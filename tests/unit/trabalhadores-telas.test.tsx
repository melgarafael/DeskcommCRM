import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const { api, push, papel } = vi.hoisted(() => ({
  api: { atual: {} as Record<string, unknown> },
  push: vi.fn(),
  papel: { atual: "admin" },
}));
vi.mock("@/lib/api/client", () => ({ apiClient: new Proxy({}, { get: (_, m: string) => api.atual[m] }) }));
vi.mock("@/app/app/trabalhadores/_porta", () => ({ portaDosTrabalhadores: vi.fn() }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "o1", timezone: "America/Sao_Paulo", role: papel.atual } }),
}));
const { avisos } = vi.hoisted(() => ({ avisos: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: avisos, warning: avisos, success: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock("@/hooks/pipelines/usePipelinesDaPaleta", () => ({
  usePipelinesDaPaleta: () => ({ data: [{ id: "00000000-0000-4000-8000-000000000050", name: "Vendas" }], isError: false }),
}));

import PaginaNova from "@/app/app/trabalhadores/nova/page";
import { Analise } from "@/components/trabalhadores/Analise";
import { Aprovacoes } from "@/components/trabalhadores/Aprovacoes";
import { Configuracao } from "@/components/trabalhadores/Configuracao";
import { ContadorDeTrabalhadores } from "@/components/shell/ContadorDeTrabalhadores";
import { DetalheDaTarefa } from "@/components/trabalhadores/DetalheDaTarefa";
import { Ensaio } from "@/components/trabalhadores/Ensaio";
import { Equipe } from "@/components/trabalhadores/Equipe";
import { Inicio } from "@/components/trabalhadores/Inicio";
import { NovaTarefa } from "@/components/trabalhadores/NovaTarefa";
import { Resultados } from "@/components/trabalhadores/Resultados";
import { Rotinas } from "@/components/trabalhadores/Rotinas";
import { Tarefas } from "@/components/trabalhadores/Tarefas";
import { TarefasDoAssistente } from "@/components/trabalhadores/TarefasDoAssistente";
import { pedidoEmMaos } from "@/components/trabalhadores/pedidoEmMaos";
import { EVENTO_DE_ROTINA } from "@/components/trabalhadores/rotulos";
import { TEXTOS_TRABALHADORES } from "@/lib/i18n/trabalhadores";
import { criarTarefaSchema, SITUACOES_DA_TAREFA, TAREFA_ENCERRADA, type MotivoDeEncerramento } from "@/lib/trabalhadores/contratos";
import { acaoDoAchadoSchema, pedirTarefaSchema, type CasoDoEnsaio, type EnsaioDetalhe, type ExecucaoDaTarefa, type InicioDosTrabalhadores, type MotivoForaDoEnsaio, type Pendencia, type Rotina, type Trabalhador } from "@/lib/trabalhadores/respostas";

import { analise, criarApi, detalhe, eventos, montar, proposta, tarefa, uuid } from "./helpers/tela-de-trabalhadores";

const s = criarApi();
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;

beforeEach(() => {
  s.limpar();
  push.mockReset();
  avisos.mockReset();
  api.atual = s.cliente;
  window.localStorage.clear();
  papel.atual = "admin";
  s.responder("get /equipe", { data: [] });
  s.responder("get /api/v1/channel-sessions", { data: [{ id: uuid(60), display_name: "Loja", status: "WORKING" }] });
  s.responder("get /contas", { data: { contas: [], executores: [], chaves: [] } });
});
afterEach(cleanup);

const inicio = (campos: Partial<InicioDosTrabalhadores> = {}): { data: InicioDosTrabalhadores } => ({
  data: {
    primeiro_uso: { executor: true, conta: true, trabalhador: true, tarefa: true },
    executores: [
      {
        programa: "claude_code",
        modalidade: "conta",
        saudavel: true,
        respondendo: true,
        visto_em: "2026-12-21T12:00:00Z",
        versao_do_programa: null,
        conta: "conectada",
        conta_valida_ate: null,
      },
    ],
    precisa_de_voce: [],
    trabalhando_agora: [],
    na_fila: 0,
    proxima_rotina: null,
    entregas: [],
    mudancas: { desde: null, itens: [] },
    ...campos,
  },
});

describe("Início", () => {
  it("falha ao carregar mostra o erro, e tentar de novo traz a tela", async () => {
    s.responder("get /inicio", new ApiError(500, "internal", undefined, "r", "x"));
    montar(<Inicio />);
    await screen.findByText("Não foi possível carregar.");
    s.responder("get /inicio", inicio());
    fireEvent.click(botao("Tentar novamente"));
    await screen.findByText("Nada espera por você agora.");
    expect(screen.getByText(/^Ninguém está trabalhando agora\. Peça algo/)).toBeTruthy();
  });

  it("programa parado aparece como parado, com o caminho para resolver", async () => {
    s.responder("get /inicio", inicio({ executores: [] }));
    montar(<Inicio />);
    await screen.findByText("O programa que executa as tarefas não está respondendo.");
    expect(screen.getByRole("link", { name: "Ver o que fazer" }).getAttribute("href")).toBe("/app/settings/trabalhadores");
  });

  it("quem não administra lê a quem pedir, sem botão para a página que não abre", async () => {
    const conta: Pendencia = { tipo: "conta", id: uuid(23), tarefa_id: null, titulo: null, programa: "claude_code", situacao: "vencida", valida_ate: null, em: "2026-12-21T12:00:00Z" };
    const passos = { executor: false, conta: false, trabalhador: false, tarefa: false };
    const casos: [Partial<InicioDosTrabalhadores>, number][] = [
      [{ executores: [], precisa_de_voce: [conta] }, 2],
      [{ primeiro_uso: passos, precisa_de_voce: [conta] }, 3],
    ];
    for (const [campos, vezes] of casos) {
      s.responder("get /inicio", inicio(campos));
      const destinos = () => screen.getAllByRole("link").map((l) => l.getAttribute("href"));
      papel.atual = "admin";
      montar(<Inicio />);
      await screen.findByText("A conta conectada precisa de atenção");
      expect(destinos().filter((h) => h === "/app/settings/trabalhadores")).toHaveLength(vezes);
      expect(screen.queryByText(/Só um administrador muda isso/)).toBeNull();
      cleanup();
      papel.atual = "manager";
      montar(<Inicio />);
      await screen.findByText("A conta conectada precisa de atenção");
      expect(destinos()).not.toContain("/app/settings/trabalhadores");
      expect(screen.getAllByText("Só um administrador muda isso. Peça a quem administra a empresa.")).toHaveLength(vezes);
      cleanup();
    }
  });

  it("quem está trabalhando, o que foi entregue e o que mudou aparecem com nome, conta e caminho", async () => {
    s.responder(
      "get /inicio",
      inicio({
        precisa_de_voce: [{ tipo: "contribuicao", id: uuid(5), tarefa_id: uuid(5), titulo: "Ordenar por prazo", em: "2026-12-21T12:00:00Z" }],
        trabalhando_agora: [{ ...tarefa({ id: uuid(1), titulo: "Ler dezembro", situacao: "em_execucao" }), iniciada_em: "2026-12-21T12:00:00Z", lidas: 3, a_ler: 12 }],
        entregas: [{ id: uuid(2), titulo: "Dúvidas de entrega", resumo: null, tipo: "texto", ref_id: null, tarefa_id: uuid(3), criada_em: "2026-12-21T12:00:00Z", tarefa_titulo: null, trabalhador: { id: uuid(9), nome: "Ana" } } as InicioDosTrabalhadores["entregas"][number]],
        mudancas: { desde: "2026-12-20T12:00:00Z", itens: [
          { tipo: "proposta_aplicada", ref_id: uuid(4), titulo: "Etapa nova", em: "2026-12-21T12:00:00Z" },
          { tipo: "resultado_piorou", ref_id: uuid(6), titulo: "Mover os parados", em: "2026-12-21T11:00:00Z" },
        ] },
      }),
    );
    montar(<Inicio />);
    await screen.findByText(/leu 3 de 12 conversas/);
    const destino = (nome: string) => screen.getByRole("link", { name: nome }).getAttribute("href");
    expect(destino("Acompanhar")).toBe(`/app/trabalhadores/tarefas/${uuid(1)}`);
    expect(destino("Dúvidas de entrega")).toContain(uuid(3));
    expect(screen.getByText(/Resultado pede a sua atenção/)).toBeTruthy();
    expect(destino("Mover os parados")).toBe(`/app/trabalhadores/resultados?tarefa=${uuid(6)}`);
    expect(screen.getByText(/^Ana · /)).toBeTruthy();
    expect(screen.getByText("Mudança aplicada")).toBeTruthy();
    expect(destino("Etapa nova")).toBe(`/app/trabalhadores/propostas/${uuid(4)}`);
    expect(destino("Ver a tarefa")).toBe(`/app/trabalhadores/tarefas/${uuid(5)}`);
    expect(screen.queryByText("Nada espera por você agora.")).toBeNull();
  });

  it("cada pendência leva ao lugar onde se resolve", async () => {
    s.responder(
      "get /inicio",
      inicio({
        precisa_de_voce: [
          { tipo: "pergunta", id: uuid(21), tarefa_id: uuid(1), titulo: "A", texto: "Qual horário?", em: "2026-12-21T12:00:00Z" },
          { tipo: "proposta", id: uuid(22), tarefa_id: uuid(1), titulo: "B", papel_para_aprovar: "admin", em: "2026-12-21T12:00:00Z" },
        ],
      }),
    );
    montar(<Inicio />);
    await screen.findByText("Qual horário?");
    expect(screen.getByRole("link", { name: "Responder" }).getAttribute("href")).toBe(`/app/trabalhadores/tarefas/${uuid(1)}`);
    expect(screen.getByRole("link", { name: "Ver o antes e o depois" }).getAttribute("href")).toBe(
      `/app/trabalhadores/propostas/${uuid(22)}`,
    );
  });

  it("“Já revisei” guarda o instante e a próxima leitura pede só o que veio depois", async () => {
    s.responder("get /inicio", inicio());
    montar(<Inicio />);
    fireEvent.click(await screen.findByRole("button", { name: "Já revisei" }));
    await waitFor(() => expect(s.enviadas("get", "/inicio?desde=")).toHaveLength(1));
  });

  it("primeiro uso: um passo principal e o exemplo sempre rotulado como fictício", async () => {
    s.responder("get /inicio", inicio({ primeiro_uso: { executor: true, conta: false, trabalhador: false, tarefa: false } }));
    montar(<Inicio />);
    await screen.findByText("Uma equipe de IA para melhorar o seu atendimento");
    expect(screen.getAllByText("Feito")).toHaveLength(1);
    expect(screen.queryByText("Exemplo fictício")).toBeNull();
    fireEvent.click(botao("Ver um exemplo de entrega"));
    expect(within(screen.getByRole("region", { name: "Exemplo fictício" })).getByText("Exemplo fictício")).toBeTruthy();
  });
});

describe("Nova tarefa", () => {
  const escrever = (texto: string) =>
    fireEvent.change(screen.getByLabelText("O que você quer que a equipe faça?"), { target: { value: texto } });

  it("investigar manda um corpo que o contrato aceita, com período e sem mandato", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    montar(<NovaTarefa />);
    escrever("O que a IA não soube responder?");
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/app/trabalhadores/tarefas/${uuid(1)}`));
    const corpo = criarTarefaSchema.parse(s.enviadas("post", "/tarefas")[0]!.corpo);
    expect(corpo).toMatchObject({ tipo: "investigar", modo_de_leitura: "rapida", titulo: "O que a IA não soube responder?" });
    expect(corpo.de && corpo.ate && corpo.de < corpo.ate).toBe(true);
    expect(corpo.mandato).toBeUndefined();
    expect(corpo.autonomia).toBeUndefined();
  });

  it("quem veio do modelo já vem escolhido em Quem faz; quem não pode receber tarefa não vai escondido", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    s.responder("get /equipe", { data: [trabalhador({ id: uuid(9), nome: "Montador" }), trabalhador({ id: uuid(10), nome: "Parado", ativo: false })] });
    const enviado = async (quem: string) => {
      const antes = s.enviadas("post", "/tarefas").length;
      const pagina = await PaginaNova({ searchParams: Promise.resolve({ tipo: "preparar", pedido: "Prepare a operação", trabalhador: quem }) });
      montar(pagina);
      await screen.findByRole("option", { name: "Montador" });
      const campo = screen.getByLabelText<HTMLSelectElement>("Quem faz").value;
      fireEvent.click(botao("Criar tarefa"));
      await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(antes + 1));
      cleanup();
      return [campo, (s.enviadas("post", "/tarefas").at(-1)!.corpo as { trabalhador_id: string | null }).trabalhador_id];
    };
    expect(await enviado(uuid(9))).toEqual([uuid(9), uuid(9)]);
    expect(await enviado(uuid(10))).toEqual(["", null]);
    expect(await enviado("torto")).toEqual(["", null]);
  });

  it("canal, funil e a conversa com o Assistente vão no pedido", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    pedidoEmMaos.assistente = { id: uuid(70), caminho: "/app/inbox", conversa_id: uuid(71) };
    montar(<NovaTarefa />);
    escrever("O que a IA não soube responder?");
    await screen.findByRole("option", { name: "Loja" });
    fireEvent.change(screen.getByLabelText("Canal"), { target: { value: uuid(60) } });
    fireEvent.change(screen.getByLabelText("Funil"), { target: { value: uuid(50) } });
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(1));
    expect(pedirTarefaSchema.parse(s.enviadas("post", "/tarefas")[0]!.corpo)).toMatchObject({
      canal_id: uuid(60), pipeline_id: uuid(50), assistente: { id: uuid(70), caminho: "/app/inbox", conversa_id: uuid(71) },
    });
    expect(pedidoEmMaos.assistente).toBeNull();
  });

  it("só a regra escolhida vira mandato, com o teto e o funil escritos", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    montar(<NovaTarefa inicial={{ tipo: "executar", pedido: "Crie tarefas nos negócios parados" }} />);
    fireEvent.change(screen.getByLabelText("No máximo, quantos negócios"), { target: { value: "5" } });
    fireEvent.change(screen.getByLabelText("Só neste funil"), { target: { value: uuid(50) } });
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(1));
    const corpo = criarTarefaSchema.parse(s.enviadas("post", "/tarefas")[0]!.corpo);
    expect(corpo.autonomia).toBe(4);
    expect(corpo.mandato).toMatchObject({ operacoes: ["negocios.tarefa"], max_itens: 5, pipeline_id: uuid(50) });
  });

  it("prazo e fim da regra valem no fuso da empresa, não no do computador", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    montar(<NovaTarefa inicial={{ tipo: "executar", pedido: "Crie tarefas nos negócios parados" }} />);
    fireEvent.change(screen.getByLabelText("A regra vale até"), { target: { value: "2099-01-10" } });
    fireEvent.change(screen.getByLabelText("Prazo"), { target: { value: "2099-01-10T22:30" } });
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(1));
    // São Paulo, três horas atrás de UTC: as duas viradas caem no dia seguinte.
    expect(s.enviadas("post", "/tarefas")[0]!.corpo).toMatchObject({
      prazo_em: "2099-01-11T01:30:00.000Z",
      mandato: { valido_ate: "2099-01-11T02:59:59.000Z" },
    });
  });

  it("regra vazia ou fora do teto não sai da tela", () => {
    montar(<NovaTarefa inicial={{ tipo: "executar", pedido: "Crie tarefas nos negócios parados" }} />);
    fireEvent.change(screen.getByLabelText("No máximo, quantos negócios"), { target: { value: "500" } });
    fireEvent.click(botao("Criar tarefa"));
    expect(screen.getByRole("alert").textContent).toBe("Confira a quantidade e a data da regra.");
    fireEvent.click(screen.getByLabelText("Criar tarefas para a equipe"));
    fireEvent.click(botao("Criar tarefa"));
    expect(screen.getByRole("alert").textContent).toContain("Escolha pelo menos uma coisa");
    expect(s.enviadas("post")).toHaveLength(0);
  });

  it("com regra, avisa quando quem faz ainda não pode executar sozinho, e só então", async () => {
    const um = (n: number, nome: string, autonomia: number, funcoes = ["operador"]) => ({
      id: uuid(n), nome, ativo: true, arquivado_em: null, funcoes, programa: "simulado", modalidade: "simulada", autonomia,
    });
    s.responder("get /equipe", { data: [um(1, "Operador novo", 2), um(2, "Operador liberado", 4), um(3, "Analista liberado", 4, ["analista"]), um(4, "Coordenador liberado", 4, ["coordenador"])] });
    montar(<NovaTarefa inicial={{ tipo: "executar" }} />);
    const aviso = () => screen.queryByText(/pode esperar a sua aprovação/);
    await screen.findByText("Falta para: Operador novo");
    expect(screen.getByText(/“Executa sozinho dentro da regra que você der”/)).toBeTruthy();
    const quem = screen.getByLabelText("Quem faz");
    fireEvent.change(quem, { target: { value: uuid(2) } });
    expect(aviso()).toBeNull();
    fireEvent.change(quem, { target: { value: uuid(3) } });
    expect(screen.getByText("Falta para: Analista liberado")).toBeTruthy();
    // Quem só coordena passa a mudança ao operador, e é dele a permissão que falta.
    fireEvent.change(quem, { target: { value: uuid(4) } });
    expect(screen.getByText("Falta para: Operador novo")).toBeTruthy();
    fireEvent.change(quem, { target: { value: uuid(1) } });
    expect(aviso()).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Preparar mudanças/ }));
    expect(aviso()).toBeNull();
  });

  it("tentar de novo depois de uma falha usa a mesma chave; pedido diferente, chave nova", async () => {
    s.responder("post /tarefas", new ApiError(503, "unavailable", undefined, "r", "x"));
    montar(<NovaTarefa />);
    escrever("Primeiro pedido");
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(1));
    await waitFor(() => expect(botao("Criar tarefa").disabled).toBe(false));
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(2));
    await waitFor(() => expect(botao("Criar tarefa").disabled).toBe(false));
    escrever("Segundo pedido");
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(3));
    const chaves = s.enviadas("post", "/tarefas").map((c) => (c.opcoes as { idempotencyKey: string }).idempotencyKey);
    expect(chaves[0]).toBeTruthy();
    expect(chaves[1]).toBe(chaves[0]);
    expect(chaves[2]).not.toBe(chaves[0]);
  });
});

describe("Tarefas", () => {
  it("vazio convida a pedir a primeira; com filtro, a ver as outras", async () => {
    s.responder("get /tarefas", { data: [] });
    montar(<Tarefas filtro="todas" ver="lista" />);
    await screen.findByText("Nenhuma tarefa ainda");
    cleanup();
    montar(<Tarefas filtro="bloqueadas" ver="lista" />);
    await screen.findByText("Nenhuma tarefa aqui");
    expect(s.enviadas("get", "/tarefas?filtro=bloqueadas")).toHaveLength(1);
  });

  it("busca sem resultado: o botão limpa a busca, e as tarefas voltam", async () => {
    s.responder("get /tarefas", { data: [tarefa({ titulo: "Minha tarefa" })] });
    s.responder("get /tarefas?busca=nada", { data: [] });
    montar(<Tarefas filtro="todas" ver="lista" />);
    await screen.findByRole("link", { name: "Minha tarefa" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nada" } });
    fireEvent.click(botao("Buscar"));
    await screen.findByText("Nenhuma tarefa aqui");
    fireEvent.click(botao("Limpar busca"));
    await screen.findByRole("link", { name: "Minha tarefa" });
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");
  });

  it("no quadro cada tarefa está na coluna da situação dela, e título apagado é dito", async () => {
    s.responder("get /tarefas", {
      data: [tarefa({ id: uuid(1), situacao: "em_revisao", titulo: "Decidir", decisoes_pendentes: 1 }), tarefa({ id: uuid(2), situacao: "concluida", titulo: null })],
    });
    montar(<Tarefas filtro="todas" ver="quadro" />);
    const coluna = await screen.findByRole("region", { name: "Precisa de você" });
    expect(within(coluna).getByRole("link", { name: "Decidir" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Encerradas" })).getByText("Texto apagado por privacidade")).toBeTruthy();
  });
});

describe("tarefa em revisão: a lista, o quadro e o detalhe dizem com quem ela está", () => {
  const decisao = { decisoes_pendentes: 1 };
  const duvida = { sem_confirmacao: 1 };
  const aplicando = { aplicando: true };
  const APLICA = "O sistema está aplicando o que foi aprovado, nada depende de você agora";
  const CONFERE = "Abrir a tarefa e conferir a mudança sem confirmação";
  const TERMINA = "O sistema está terminando esta etapa, nada depende de você agora";
  /** O que o servidor informa, a coluna, o selo, o próximo passo e de quanto em quanto tempo a lista e o detalhe releem. */
  it.each([
    [decisao, "Precisa de você", "Esperando sua decisão", "Decidir a proposta", 30_000, 20_000],
    [{ ...decisao, ...duvida, ...aplicando }, "Precisa de você", "Esperando sua decisão", "Decidir a proposta", 30_000, 20_000],
    [duvida, "Precisa de você", "Mudança sem confirmação", CONFERE, 30_000, 20_000],
    [{ ...duvida, ...aplicando }, "Precisa de você", "Mudança sem confirmação", CONFERE, 30_000, 20_000],
    [aplicando, "Em execução", "Aplicando a mudança", APLICA, 8_000, 4_000],
    [{}, "Em execução", "Terminando a etapa", TERMINA, 8_000, 4_000],
  ])("%j: coluna %s, selo %s", async (pendencias, coluna, selo, passo, naLista, noDetalhe) => {
    const x = { situacao: "em_revisao" as const, titulo: "A tarefa", ...pendencias };
    const ritmo = (qc: ReturnType<typeof montar>["qc"], chave: string) => {
      const consulta = qc.getQueryCache().getAll().find((q) => q.queryKey[1] === chave)!;
      const { refetchInterval } = consulta.observers[0]!.options;
      return typeof refetchInterval === "function" ? refetchInterval(consulta) : refetchInterval;
    };
    const SELOS = ["Esperando sua decisão", "Mudança sem confirmação", "Aplicando a mudança", "Terminando a etapa"];
    const selos = () => SELOS.filter((nome) => screen.queryAllByText(nome).length > 0);
    s.responder("get /tarefas", { data: [tarefa(x)] });
    const { qc } = montar(<Tarefas filtro="todas" ver="lista" />);
    await screen.findByText(selo);
    expect([selos(), ritmo(qc, "tarefas")]).toEqual([[selo], naLista]);
    expect(screen.getByRole("listitem").textContent).toContain(`Próximo passo: ${passo}`);
    cleanup();
    montar(<Tarefas filtro="todas" ver="quadro" />);
    within(await screen.findByRole("region", { name: coluna })).getByRole("link", { name: "A tarefa" });
    cleanup();
    s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos({ situacao: "em_revisao" }) });
    s.responder(`get /tarefas/${uuid(1)}`, { data: detalhe(x) });
    const aberta = montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText(selo);
    expect([selos(), ritmo(aberta.qc, "eventos")]).toEqual([[selo], noDetalhe]);
  });
  it("mudança sem confirmação: o detalhe e o Início levam à proposta que falta conferir", async () => {
    const daTarefa = { id: uuid(2), tarefa_id: uuid(1), titulo: "Etapa nova", sem_confirmacao: 1 };
    s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos({ situacao: "em_revisao" }) });
    s.responder(`get /tarefas/${uuid(1)}`, {
      data: detalhe({
        situacao: "em_revisao",
        sem_confirmacao: 1,
        propostas: [proposta({ ...daTarefa, situacao: "aplicada_em_parte" }), proposta({ id: uuid(3), titulo: "Outra", situacao: "aplicada", sem_confirmacao: 0 })],
      }),
    });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    const aviso = (await screen.findByText(/^O sistema não conseguiu confirmar se ela entrou ou se foi desfeita/)).parentElement!;
    expect(within(aviso).getAllByRole("link").map((l) => [l.textContent, l.getAttribute("href")])).toEqual([
      ["Etapa nova", `/app/trabalhadores/propostas/${uuid(2)}`],
    ]);
    cleanup();
    s.responder("get /inicio", inicio({ precisa_de_voce: [{ tipo: "sem_confirmacao", id: uuid(2), tarefa_id: uuid(1), titulo: "Etapa nova", em: "2026-12-21T12:00:00Z" }] }));
    montar(<Inicio />);
    await screen.findByText("Mudança sem confirmação");
    expect(screen.getByRole("link", { name: "Abrir e conferir" }).getAttribute("href")).toBe(`/app/trabalhadores/propostas/${uuid(2)}`);
  });
  it("a tarefa que falhou diz a causa, o próximo passo e o código para o suporte", async () => {
    const falhou = async (motivo: MotivoDeEncerramento, causa: ExecucaoDaTarefa["causa"], situacao: "falhou" | "bloqueada" = "falhou", anterior?: ExecucaoDaTarefa["causa"]) => {
      const execucao: ExecucaoDaTarefa = {
        id: uuid(70), tentativa: 2, situacao: "falhou", motivo, causa, programa: "codex", modalidade: "conta", modelo: null,
        consumo: detalhe().consumo, teto_de_chamadas: null, continua_de: null, ultimo_sinal_em: null, prazo_em: null,
        criada_em: "2026-12-21T12:00:00Z", iniciada_em: null, encerrada_em: null,
      };
      s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos({ situacao }) });
      const execucoes = anterior ? [{ ...execucao, id: uuid(69), tentativa: 1, causa: anterior }, execucao] : [execucao];
      s.responder(`get /tarefas/${uuid(1)}`, { data: detalhe({ situacao, motivo, execucoes }) });
      montar(<DetalheDaTarefa id={uuid(1)} />);
      const codigo = await screen.findByText(/^Código para o suporte: /);
      const texto = codigo.parentElement!.textContent;
      cleanup();
      return texto;
    };
    expect(await falhou("erro_do_programa", { codigo: "fechou_sozinho", numero: 137 })).toBe(
      "O programa de IA fechou sozinho antes de terminar. Toque em “Tentar de novo”. Se acontecer outra vez, passe o código abaixo a quem cuida do servidor.Código para o suporte: fechou_sozinho-137",
    );
    expect(await falhou("erro_do_programa", { codigo: "faltou_memoria", numero: null })).toMatch(/^A memória não foi suficiente.*Crie outra tarefa.*: faltou_memoria$/);
    // falhou com partes ainda abertas: a tarefa fica bloqueada, e a causa é a mesma
    expect(await falhou("erro_do_programa", { codigo: "fechou_sozinho", numero: 137 }, "bloqueada")).toMatch(/^O programa de IA fechou sozinho.*: fechou_sozinho-137$/);
    // a causa da tentativa anterior não explica a última
    expect(await falhou("erro_do_programa", null, "falhou", { codigo: "faltou_memoria", numero: null })).toMatch(/^O programa de IA encontrou um erro\..*: erro_do_programa$/);
    // executor antigo, e o que o próprio CRM conclui
    expect(await falhou("erro_do_programa", null)).toMatch(/^O programa de IA encontrou um erro\..*: erro_do_programa$/);
    expect(await falhou("sem_entrega", null)).toMatch(/^A execução terminou sem entregar nada\..*: sem_entrega$/);
  });
  it("nas tarefas ligadas, o selo é o mesmo", async () => {
    const ligada = { titulo: "Ligada", situacao: "em_revisao" as const, decisoes_pendentes: 0, sem_confirmacao: 0, aplicando: false };
    s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos() });
    s.responder(`get /tarefas/${uuid(1)}`, {
      data: detalhe({
        mae: { ...ligada, id: uuid(31), aplicando: true },
        dependencias: [{ ...ligada, id: uuid(32), sem_confirmacao: 1 }],
        dependentes: [{ ...ligada, id: uuid(33), decisoes_pendentes: 1 }],
      }),
    });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    const selos = (await screen.findAllByRole("link", { name: "Ligada" })).map((l) => l.nextElementSibling!.textContent);
    expect(selos).toEqual(["Aplicando a mudança", "Mudança sem confirmação", "Esperando sua decisão"]);
  });
  it("na conversa com o Assistente, o selo é o mesmo", async () => {
    s.responder("get /assistente", { data: [{ id: uuid(1), titulo: "A tarefa", situacao: "em_revisao", resultado: null, decisoes_pendentes: 0, sem_confirmacao: 0, aplicando: true }] });
    montar(<TarefasDoAssistente conversa={uuid(70)} aoAbrir={() => {}} />);
    await screen.findByText("Aplicando a mudança");
  });
  it("no celular, as colunas vazias vão para depois das que têm tarefa", async () => {
    s.responder("get /tarefas", { data: [tarefa({ situacao: "na_fila" })] });
    montar(<Tarefas filtro="todas" ver="quadro" />);
    await screen.findByRole("region", { name: "Na fila" });
    const noFim = (nome: string) => screen.getByRole("region", { name: nome }).className.includes("max-sm:order-last");
    expect(["Precisa de você", "Em execução", "Na fila", "Encerradas"].map(noFim)).toEqual([true, true, false, true]);
  });
});

describe("quadro com mais de uma página", () => {
  it("diz que a contagem é parcial até carregar tudo", async () => {
    const pagina = (n: number, has_more: boolean) => ({ data: [tarefa({ id: uuid(n), situacao: "na_fila" })], meta: { has_more, cursor: has_more ? "c1" : null } });
    s.responder("get /tarefas", pagina(1, true));
    s.responder("get /tarefas?cursor=c1", pagina(2, false));
    montar(<Tarefas filtro="todas" ver="quadro" />);
    const titulo = async (nome: RegExp) => within(await screen.findByRole("region", { name: "Na fila" })).findByRole("heading", { name: nome });
    await titulo(/^Na fila\s*1 até aqui$/);
    screen.getByText(/O quadro mostra só as tarefas já carregadas/);
    fireEvent.click(botao("Carregar mais"));
    await titulo(/^Na fila\s*2$/);
    expect(screen.queryByText(/O quadro mostra só as tarefas já carregadas/)).toBeNull();
  });
});

describe("decisão pendente no quadro", () => {
  it("põe a tarefa aberta em Precisa de você, seja qual for a situação", async () => {
    s.responder("get /tarefas", {
      data: SITUACOES_DA_TAREFA.map((situacao, i) => tarefa({ id: uuid(i + 1), titulo: situacao, situacao, decisoes_pendentes: 1 })),
    });
    montar(<Tarefas filtro="todas" ver="quadro" />);
    const de = (nome: string) => within(screen.getByRole("region", { name: nome })).queryAllByRole("link").map((l) => l.textContent);
    await screen.findByRole("region", { name: "Precisa de você" });
    expect(de("Encerradas")).toEqual([...TAREFA_ENCERRADA]);
    expect(de("Precisa de você")).toEqual(SITUACOES_DA_TAREFA.filter((x) => !TAREFA_ENCERRADA.includes(x)));
  });
});

describe("a linha da tarefa", () => {
  it("diz sobre o que é, o próximo passo e há quanto tempo nada acontece", async () => {
    s.responder("get /tarefas", {
      data: [
        tarefa({ id: uuid(1), situacao: "em_revisao", decisoes_pendentes: 1, atualizada_em: "2020-01-01T00:00:00Z", sobre: { nome: "Loja fictícia", mais: 2 } }),
        tarefa({ id: uuid(2), titulo: null, situacao: "falhou", motivo: "texto_redigido", sobre: null }),
      ],
    });
    montar(<Tarefas filtro="todas" ver="lista" />);
    const [uma, outra] = await screen.findAllByRole("listitem");
    expect(uma!.textContent).toContain("Sobre: Loja fictícia e mais 2");
    expect(uma!.textContent).toContain("Próximo passo: Decidir a proposta");
    expect(uma!.textContent).toMatch(/Sem novidade há [\d.]+ dias/);
    expect(outra!.textContent).not.toMatch(/Sobre:|Próximo passo:|Sem novidade/);
  });
});

describe("melhorar o sistema é com a pessoa", () => {
  it("no quadro fica em Precisa de você, e o menu não oferece pausar", async () => {
    s.responder("get /tarefas", {
      data: [
        tarefa({ id: uuid(1), tipo: "contribuir", situacao: "na_fila", titulo: "Melhoria" }),
        tarefa({ id: uuid(2), situacao: "na_fila", titulo: "Análise" }),
      ],
    });
    montar(<Tarefas filtro="todas" ver="quadro" />);
    const minha = await screen.findByRole("region", { name: "Precisa de você" });
    expect(within(minha).getAllByRole("link").map((l) => l.textContent)).toEqual(["Melhoria"]);
    expect(within(screen.getByRole("region", { name: "Na fila" })).getAllByRole("link").map((l) => l.textContent)).toEqual(["Análise"]);

    const opcoes = async (titulo: string) => {
      fireEvent.keyDown(botao(`Comandos de ${titulo}`), { key: "Enter" });
      const nomes = (await screen.findAllByRole("menuitem")).map((m) => m.textContent);
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      return nomes;
    };
    expect(await opcoes("Melhoria")).toEqual(["Cancelar tarefa"]);
    expect(await opcoes("Análise")).toEqual(["Pausar", "Cancelar tarefa"]);
  });

  it("não herda a espera da tarefa de onde a pessoa veio", async () => {
    const aviso = "Esta tarefa só começa quando a tarefa de onde você veio for concluída.";
    montar(<NovaTarefa inicial={{ depende_de: uuid(7) }} />);
    expect(await screen.findByText(aviso)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Melhorar o próprio sistema"));
    expect(screen.queryByText(aviso)).toBeNull();
  });
});

describe("Detalhe da tarefa", () => {
  const caminho = `/tarefas/${uuid(1)}`;

  it("na fila, diz o que falta para começar e onde resolver", async () => {
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    for (const [falta, frase, onde] of [
      ["sem_conta", /^Conectar a conta do trabalhador/, "/app/settings/trabalhadores"],
      ["trabalhador_pausado", /^Ligar de novo o trabalhador/, "/app/trabalhadores/equipe"],
    ] as const) {
      s.responder(`get ${caminho}`, { data: detalhe({ situacao: "na_fila", falta }) });
      montar(<DetalheDaTarefa id={uuid(1)} />);
      expect(await screen.findByText(frase)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Ver o que fazer" }).getAttribute("href")).toBe(onde);
      cleanup();
    }
  });

  it("com um teste pedido, diz que espera por ele; depois, por que o trabalhador voltou", async () => {
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    for (const [situacao, teste, titulo, frase, link] of [
      ["acompanhando", { situacao: "rodando", momento: "esperando" }, "Esperando o teste terminar.", /continua sozinho quando o resultado sair/, "Acompanhar o teste"],
      ["na_fila", { situacao: "concluido", momento: "lendo" }, "O teste terminou, e o trabalhador voltou.", /Ele vai ler o resultado/, "Ver o teste"],
      // Teste que parou não vira resultado.
      ["na_fila", { situacao: "falhou", momento: "lendo" }, "O teste terminou, e o trabalhador voltou.", /Ele não diz se a mudança é boa/, "Ver o teste"],
    ] as const) {
      s.responder(`get ${caminho}`, { data: detalhe({ situacao, teste: { ensaio_id: uuid(61), ...teste } }) });
      montar(<DetalheDaTarefa id={uuid(1)} />);
      expect(await screen.findByText(titulo)).toBeTruthy();
      expect(screen.getByText(frase)).toBeTruthy();
      expect(screen.getByRole("link", { name: link }).getAttribute("href")).toBe(`/app/trabalhadores/ensaios/${uuid(61)}`);
      cleanup();
    }
  });

  it("com a conta no limite, diz até quando espera e que continua sozinha", async () => {
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "na_fila", falta: "limite_da_conta", falta_ate: "2027-01-04T18:30:00Z" }) });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    expect(await screen.findByText(/A tarefa espera até 04\/01\/2027, \d\d:30 e continua sozinha/)).toBeTruthy();
    expect(screen.getByText("Esperando a conta.")).toBeTruthy();
    expect(screen.queryByText("Ainda não começou.")).toBeNull();
    cleanup();
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "na_fila", falta: "limite_da_conta" }) });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    expect(await screen.findByText(/^Esperar o limite da conta voltar/)).toBeTruthy();
    expect(screen.getByText("Ainda não começou.")).toBeTruthy();
  });

  it("quem não administra lê que precisa pedir, sem botão para a página que não abre", async () => {
    papel.atual = "manager";
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    for (const campos of [{ falta: "sem_conta" }, { falta: "programa_parado" }, { motivo: "limite_do_mes" }] as const) {
      s.responder(`get ${caminho}`, { data: detalhe({ situacao: "na_fila", ...campos }) });
      montar(<DetalheDaTarefa id={uuid(1)} />);
      expect(await screen.findByText("Só um administrador muda isso. Peça a quem administra a empresa.")).toBeTruthy();
      expect(screen.queryByRole("link", { name: /^Ver (o que fazer|os limites)$/ })).toBeNull();
      cleanup();
    }
  });

  it("consumo sem medição aparece como não medido", async () => {
    s.responder(`get ${caminho}`, { data: detalhe() });
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText("Descubra o que a IA não soube responder.");
    expect(screen.getAllByText("não medido").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/US\$/)).toBeNull();
  });

  it("evento novo relê a tarefa, e a consulta seguinte pede só do último em diante", async () => {
    s.responder(`get ${caminho}`, { data: detalhe() });
    s.responder(`get ${caminho}/eventos`, {
      data: eventos({
        eventos: [
          { seq: 7, tipo: "execucao_iniciada", ator: "trabalhador", ator_nome: "Analista", execucao_id: null, dados: {}, em: "2026-12-21T12:00:00Z" },
        ],
        ultimo_seq: 7,
      }),
    });
    const { qc } = montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText("Começou a trabalhar");
    await waitFor(() => expect(s.enviadas("get").filter((c) => c.caminho === caminho).length).toBe(2));
    await act(() => qc.refetchQueries({ queryKey: ["trabalhadores", "eventos", uuid(1)] }));
    expect(s.enviadas("get", `${caminho}/eventos`).at(-1)!.caminho).toBe(`${caminho}/eventos?depois=7`);
  });

  it("mudança que não dá para saber se vale não é chamada de recusada na linha do tempo", async () => {
    const evento = (seq: number, motivo: string) => ({ seq, tipo: "item_recusado" as const, ator: "servidor" as const, ator_nome: "Sistema", execucao_id: null, dados: { motivo }, em: "2026-12-21T12:00:00Z" });
    s.responder(`get ${caminho}`, { data: detalhe() });
    s.responder(`get ${caminho}/eventos`, { data: eventos({ eventos: [evento(7, "nao_da_para_saber"), evento(8, "encerrado")], ultimo_seq: 8 }) });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    const titulo = (await screen.findByText(/Não dá para saber se esta mudança está valendo/)).closest("li")!.textContent;
    expect(titulo).toContain("Mudança sem confirmação");
    expect(titulo).not.toContain("recusada");
    expect(screen.getByText("O negócio já foi encerrado.").closest("li")!.textContent).toContain("Mudança recusada na conferência");
  });

  it("responder manda a resposta ligada à pergunta", async () => {
    const pergunta = {
      id: uuid(30),
      tipo: "pergunta" as const,
      texto: "Qual funil devo olhar?",
      autor: null,
      trabalhador: { id: uuid(9), nome: "Analista" },
      responde_a: null,
      aberta: true,
      criado_em: "2026-12-21T12:00:00Z",
    };
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "aguardando_resposta", comentarios: [pergunta] }) });
    s.responder(`get ${caminho}/eventos`, { data: eventos({ situacao: "aguardando_resposta" }) });
    s.responder(`post ${caminho}/comentarios`, { data: { id: uuid(31) } });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    fireEvent.change(await screen.findByLabelText("Sua resposta"), { target: { value: "O de vendas" } });
    fireEvent.click(botao("Responder e continuar"));
    await waitFor(() => expect(s.enviadas("post")).toHaveLength(1));
    expect(s.enviadas("post")[0]!.corpo).toEqual({ tipo: "resposta", texto: "O de vendas", responde_a: uuid(30) });
  });

  const perguntaAberta = {
    id: uuid(30),
    tipo: "pergunta" as const,
    texto: "[redigido]",
    autor: null,
    trabalhador: { id: uuid(9), nome: "Analista" },
    responde_a: null,
    aberta: true,
    criado_em: "2026-12-21T12:00:00Z",
  };

  it("tarefa com o texto apagado não oferece campo de resposta na pergunta aberta", async () => {
    const caso = { situacao: "aguardando_resposta" as const, comentarios: [perguntaAberta] };
    s.responder(`get ${caminho}`, { data: detalhe({ ...caso, titulo: "[redigido]", pedido: "[redigido]" }) });
    s.responder(`get ${caminho}/eventos`, { data: eventos({ situacao: "aguardando_resposta" }) });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText("Passo a passo");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("O trabalhador perguntou e está esperando você")).toBeNull();
  });

  const SEM_AUTOR = "Quem criou esta tarefa, ou a tarefa de onde ela veio, não tem mais acesso. Nada mudou. Se ainda precisar, crie outra tarefa.";
  const semAcesso = () =>
    new ApiError(403, "trabalhadores_autor_sem_acesso", undefined, "r", "Só gerentes e administradores usam os trabalhadores.");

  it("responder numa tarefa cujo autor saiu diz que o problema é de quem criou", async () => {
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "aguardando_resposta", comentarios: [perguntaAberta] }) });
    s.responder(`get ${caminho}/eventos`, { data: eventos({ situacao: "aguardando_resposta" }) });
    s.responder(`post ${caminho}/comentarios`, semAcesso());
    montar(<DetalheDaTarefa id={uuid(1)} />);
    fireEvent.change(await screen.findByLabelText("Sua resposta"), { target: { value: "O de vendas" } });
    fireEvent.click(botao("Responder e continuar"));
    await waitFor(() => expect(avisos).toHaveBeenCalledWith(SEM_AUTOR));
    // O que a pessoa escreveu continua no campo.
    expect((screen.getByLabelText("Sua resposta") as HTMLTextAreaElement).value).toBe("O de vendas");
  });

  it("retomar diz o mesmo; em cancelar, a frase do servidor continua valendo", async () => {
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "pausada", acoes_permitidas: ["retomar", "cancelar"] }) });
    s.responder(`get ${caminho}/eventos`, { data: eventos({ situacao: "pausada" }) });
    s.responder(`post ${caminho}/acoes`, semAcesso());
    montar(<DetalheDaTarefa id={uuid(1)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Retomar" }));
    await waitFor(() => expect(avisos).toHaveBeenCalledWith(SEM_AUTOR));
    avisos.mockReset();
    fireEvent.click(botao("Cancelar tarefa"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancelar tarefa" }));
    await waitFor(() => expect(avisos).toHaveBeenCalled());
    expect(avisos.mock.calls.flat()).not.toContain(SEM_AUTOR);
  });

  it("cancelar só depois de confirmar, e só quando o servidor permite", async () => {
    s.responder(`get ${caminho}`, { data: detalhe() });
    s.responder(`get ${caminho}/eventos`, { data: eventos() });
    s.responder(`post ${caminho}/acoes`, { data: { id: uuid(1), situacao: "cancelada" } });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar tarefa" }));
    expect(s.enviadas("post")).toHaveLength(0);
    const dialogo = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialogo).getByRole("button", { name: "Cancelar tarefa" }));
    await waitFor(() => expect(s.enviadas("post")[0]!.corpo).toEqual({ acao: "cancelar" }));
    cleanup();
    s.responder(`get ${caminho}`, { data: detalhe({ situacao: "concluida", acoes_permitidas: [] }) });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText("Descubra o que a IA não soube responder.");
    expect(screen.queryByRole("button", { name: "Cancelar tarefa" })).toBeNull();
  });

  it("endereço que não existe diz isso", async () => {
    s.responder(`get ${caminho}`, new ApiError(404, "not_found", undefined, "r", "x"));
    s.responder(`get ${caminho}/eventos`, new ApiError(404, "not_found", undefined, "r", "x"));
    montar(<DetalheDaTarefa id={uuid(1)} />);
    await screen.findByText(/Não encontramos o que você abriu/);
  });
});

describe("Análise", () => {
  const caminho = `/analises/${uuid(3)}`;

  it("diz quanto do período foi lido e o que ficou de fora", async () => {
    s.responder(`get ${caminho}`, { data: analise() });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("110 de 214 conversas do período foram lidas inteiras.");
    expect(screen.getByText("94 ficaram fora da amostra escolhida.")).toBeTruthy();
    expect(screen.getByText("4 foram lidas só em parte.")).toBeTruthy();
    expect(screen.getByText("6 foram escolhidas e não chegaram a ser lidas.")).toBeTruthy();
    expect(screen.getByText(/17 áudios, imagens e arquivos/)).toBeTruthy();
    expect(screen.getByText(/vale para o que foi lido/)).toBeTruthy();
  });

  it("sem anexo nas conversas lidas, diz que não havia; sem conversa lida, não afirma nada", async () => {
    const com = (campos: object) => s.responder(`get ${caminho}`, { data: analise({ cobertura: { ...analise().cobertura, ...campos } }) });
    com({ anexos_nao_lidos: 0 });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Só o texto é lido. Nas conversas lidas não havia áudio, imagem nem arquivo.");
    expect(document.body.textContent).not.toContain("0 áudios");
    cleanup();
    com({ anexos_nao_lidos: 1 });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Só o texto foi lido. 1 áudio, imagem ou arquivo ficou de fora.");
    cleanup();
    com({ anexos_nao_lidos: null });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Só o texto foi lido. Esta análise não contou os áudios, as imagens e os arquivos.");
    expect(document.body.textContent).not.toContain("não havia áudio");
    cleanup();
    com({ anexos_nao_lidos: 0, inteiras: 0, parciais: 0 });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("0 de 214 conversas do período foram lidas inteiras.");
    expect(screen.queryByText(/^Só o texto/)).toBeNull();
  });

  it("na contínua, diz desde quando leu e como chegar às mensagens mais antigas", async () => {
    const frase = /de onde parou a última leitura do mesmo trabalhador ou da mesma rotina, até 30 dias para trás\. Mensagens mais antigas pedem uma leitura completa/;
    s.responder(`get ${caminho}`, { data: analise({ modo: "continua" }) });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(frase);
    cleanup();
    s.responder(`get ${caminho}`, { data: analise({ modo: "completa" }) });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("110 de 214 conversas do período foram lidas inteiras.");
    expect(screen.queryByText(frase)).toBeNull();
    cleanup();
    montar(<NovaTarefa />);
    fireEvent.change(screen.getByLabelText("Leitura"), { target: { value: "continua" } });
    expect(screen.getByText(frase)).toBeTruthy();
  });

  it("quando a contínua não alcança a última leitura, diz que trecho ficou sem ler", async () => {
    const a = analise({ modo: "continua" });
    const trecho_pulado = { de: "2026-01-10T15:00:00Z", ate: "2026-02-10T15:00:00Z" };
    s.responder(`get ${caminho}`, { data: { ...a, cobertura: { ...a.cobertura, trecho_pulado } } });
    montar(<Analise id={uuid(3)} />);
    const frase = await screen.findByText(/^O que chegou entre .*10.* e .*10.* ficou sem ler\. Para ver essas mensagens, peça uma leitura completa\.$/);
    expect(frase.textContent).not.toContain("{");
  });

  it("com dois trechos sem ler, mostra os dois, e diz que a próxima leitura pega o recente", async () => {
    const a = analise({ modo: "continua" });
    const trecho_pulado = { de: "2026-01-10T15:00:00Z", ate: "2026-02-08T15:00:00Z" };
    const fica_para_a_proxima = { de: "2026-03-10T15:00:00Z", ate: "2026-03-14T15:00:00Z" };
    s.responder(`get ${caminho}`, { data: { ...a, cobertura: { ...a.cobertura, trecho_pulado, fica_para_a_proxima } } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(/^O que chegou entre .*10.* e .*0?8.* ficou sem ler\. Para ver essas mensagens, peça uma leitura completa\.$/);
    screen.getByText(/^O que chegou entre .*10.* e .*14.* ainda não foi lido\. A próxima leitura contínua pega essas mensagens\.$/);
    cleanup();
    s.responder(`get ${caminho}`, { data: { ...a, cobertura: { ...a.cobertura, fica_para_a_proxima } } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(/A próxima leitura contínua pega essas mensagens/);
    expect(screen.queryByText(/peça uma leitura completa/)).toBeNull();
  });

  it("na contínua, separa desde quando as conversas foram procuradas do período dos números", async () => {
    const a = analise({ modo: "continua", de: "2026-01-16T03:00:00Z", ate: "2026-01-17T03:00:00Z", fuso: "America/Sao_Paulo" });
    s.responder(`get ${caminho}`, { data: { ...a, cobertura: { ...a.cobertura, procurou_desde: "2026-01-10T15:00:00Z" } } });
    montar(<Analise id={uuid(3)} />);
    const frase = await screen.findByText(/^As conversas foram procuradas desde .*10.*, mais as que a leitura anterior não terminou\. Os números são de .*16.*\.$/);
    expect(frase.textContent).not.toContain("{");
    expect(screen.getByText("110 de 214 conversas com novidade foram lidas inteiras.")).toBeTruthy();
  });

  it("nenhuma conversa inteira não é o mesmo que nada encontrado", async () => {
    const a = analise({ achados: [] });
    s.responder(`get ${caminho}`, { data: { ...a, cobertura: { ...a.cobertura, inteiras: 0 } } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(/não dá para concluir nada/);
    expect(screen.queryByText("Nada para apontar no que foi lido.")).toBeNull();
  });

  it("métrica sem valor é não medida; a prova leva à conversa", async () => {
    s.responder(`get ${caminho}`, {
      data: analise({
        metricas: [
          {
            id: uuid(40),
            metrica: "taxa_de_fechamento",
            valor: null,
            numerador: null,
            denominador: null,
            unidade: "proporcao",
            definicao: "Ganhos divididos por encerrados.",
            de: "2026-12-14",
            ate: "2026-12-20",
            fuso: "America/Sao_Paulo",
            calculado_em: "2026-12-21T12:00:00Z",
            ressalvas: ["Poucos negócios encerrados."],
          },
        ],
      }),
    });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Taxa de fechamento");
    expect(screen.getByText("não medido")).toBeTruthy();
    expect(screen.getByText("Ganhos divididos por encerrados.")).toBeTruthy();
    expect(screen.getByText("Poucos negócios encerrados.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir a conversa", hidden: true }).getAttribute("href")).toBe(`/app/inbox/${uuid(6)}`);
  });

  it.each([
    [{ situacao: "conhecida" as const, id: uuid(50), numero: 7, agente: { id: uuid(51), nome: "Recepção" } }, "Quem respondeu foi Recepção, na versão 7."],
    [{ situacao: "desconhecida" as const }, "Não há registro de qual versão da IA deu esta resposta."],
    [null, null],
  ])("o achado diz com qual versão a IA respondeu, ou que não se sabe", async (versao_do_agente, frase) => {
    const a = analise();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, versao_do_agente }] } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Parcelamento sem resposta");
    expect(screen.queryByText(/^Quem respondeu foi|^Não há registro de qual versão/)?.textContent ?? null).toBe(frase);
    expect(document.body.textContent).not.toContain(uuid(50));
  });

  it("com a correção pronta, o achado testa só a conversa dele", async () => {
    const a = analise();
    const comAchado = (campos: object) => s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, ...campos }] } });
    comAchado({ situacao: "em_correcao", tarefa_id: uuid(1), proposta_para_testar: null });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(/^Quando houver uma mudança no agente para aprovar/);
    expect(screen.queryByRole("button", { name: "Testar correção nesta conversa" })).toBeNull();
    cleanup();
    comAchado({ situacao: "em_correcao", tarefa_id: uuid(1), proposta_para_testar: uuid(2) });
    s.responder("post /ensaios", { data: { id: uuid(60) } });
    montar(<Analise id={uuid(3)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Testar correção nesta conversa" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/app/trabalhadores/ensaios/${uuid(60)}`));
    expect(s.enviadas("post", "/ensaios")[0]!.corpo).toEqual({ proposta_id: uuid(2), conversa_id: uuid(6) });
  });

  it("achado em correção pode ser fechado pela pessoa, com o motivo", async () => {
    const a = analise();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, situacao: "em_correcao", tarefa_id: uuid(1) }] } });
    s.responder("post /achados", { data: { id: uuid(4), situacao: "ignorado", tarefa_id: null } });
    montar(<Analise id={uuid(3)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Ignorar" }));
    fireEvent.change(screen.getByLabelText("Por que ignorar?"), { target: { value: "Já foi corrigido" } });
    fireEvent.click(botao("Enviar"));
    await waitFor(() => expect(s.enviadas("post", "/achados")[0]!.corpo).toEqual({ acao: "ignorar", texto: "Já foi corrigido" }));
  });

  it.each(["novo", "em_correcao", "monitorando"])("achado %s: a pessoa marca como resolvido", async (situacao) => {
    const a = analise();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, situacao }] } });
    s.responder("post /achados", { data: { id: uuid(4), situacao: "resolvido", tarefa_id: null } });
    montar(<Analise id={uuid(3)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Marcar como resolvido" }));
    await waitFor(() => expect(s.enviadas("post", "/achados")[0]!.corpo).toEqual({ acao: "resolver" }));
  });

  it("monitorar avisa na hora que nada vigia sem rotina; com rotina, diz que as próximas análises procuram", async () => {
    const a = analise();
    const com = (campos: object) => s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, ...campos }] } });
    const aviso = /^Nada vai vigiar isto até alguém pedir outra análise/;
    com({});
    s.responder("post /achados", { data: { id: uuid(4), situacao: "monitorando", tarefa_id: null } });
    montar(<Analise id={uuid(3)} />);
    const monitorar = await screen.findByRole("button", { name: "Monitorar" });
    expect(screen.queryByText(aviso)).toBeNull();
    com({ situacao: "monitorando", monitoramento: { ultima: null, tem_rotina: false } });
    fireEvent.click(monitorar);
    await screen.findByText(aviso);
    expect(screen.getByRole("link", { name: "Abrir as rotinas" }).getAttribute("href")).toBe("/app/trabalhadores/rotinas");
    cleanup();
    com({ situacao: "monitorando", monitoramento: { ultima: null, tem_rotina: true } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText(/^Há uma rotina que pode ler estas conversas/);
    expect(screen.queryByText(aviso)).toBeNull();
    // Com o texto apagado, nem uma análise pedida o procura.
    cleanup();
    com({ texto: "[redigido]", situacao: "monitorando", monitoramento: { ultima: null, tem_rotina: false } });
    montar(<Analise id={uuid(3)} />);
    await screen.findByText("Monitorando");
    expect(screen.queryByText(aviso)).toBeNull();
  });

  it.each([
    [{ apareceu: false, conversas: 1240 }, /^Não apareceu nas 1\.240 conversas com mensagem nova lidas na análise de .*21.*\. Isso não quer dizer que acabou\./],
    [{ apareceu: false, conversas: 1 }, /^Não apareceu na única conversa com mensagem nova lida na análise de .*21.*\. Isso não quer dizer que acabou\./],
    [{ apareceu: true, conversas: 8 }, /^Apareceu de novo na análise de .*21/],
  ])("o monitorado mostra a última procura, com link (%o)", async (campos, frase) => {
    const a = analise();
    const ultima = { analise_id: uuid(80), em: "2026-12-21T12:00:00Z", ...campos };
    const situacao = campos.apareceu ? "novo" : "monitorando";
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, situacao, monitoramento: { ultima, tem_rotina: true } }] } });
    montar(<Analise id={uuid(3)} />);
    const p = await screen.findByText(frase);
    expect(p.textContent).not.toContain("{");
    expect(within(p).getByRole("link").getAttribute("href")).toBe(`/app/trabalhadores/analises/${uuid(80)}`);
    expect(screen.queryByText("Apareceu de novo") !== null).toBe(campos.apareceu);
  });

  it("o achado que trouxe de volta monitorados leva a cada análise anterior", async () => {
    const a = analise();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, analises_anteriores: [uuid(81)] }] } });
    montar(<Analise id={uuid(3)} />);
    expect((await screen.findByRole("link", { name: "Ver a análise anterior" })).getAttribute("href")).toBe(`/app/trabalhadores/analises/${uuid(81)}`);
    cleanup();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, analises_anteriores: [uuid(81), uuid(82)] }] } });
    montar(<Analise id={uuid(3)} />);
    const links = await screen.findAllByRole("link", { name: /^Ver a análise anterior \(\d\)$/ });
    expect(links.map((l) => l.getAttribute("href"))).toEqual([81, 82].map((n) => `/app/trabalhadores/analises/${uuid(n)}`));
  });

  it("dizer que não confere exige a correção", async () => {
    s.responder(`get ${caminho}`, { data: analise() });
    s.responder("post /achados", { data: { id: uuid(4), situacao: "novo", tarefa_id: null } });
    montar(<Analise id={uuid(3)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Não" }));
    expect(botao("Enviar").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("O que está errado?"), { target: { value: "Isso já foi ensinado" } });
    fireEvent.click(botao("Enviar"));
    await waitFor(() =>
      expect(s.enviadas("post", `/achados/${uuid(4)}/acoes`)[0]!.corpo).toEqual({
        acao: "confere",
        confere: false,
        texto: "Isso já foi ensinado",
      }),
    );
  });
});

describe("para quem vai a tarefa do achado", () => {
  const caminho = `/analises/${uuid(3)}`;
  const abrir = async (mudanca = {}) => {
    const a = analise();
    s.responder(`get ${caminho}`, { data: { ...a, achados: [{ ...a.achados[0]!, ...mudanca }] } });
    s.responder("get /equipe", { data: [trabalhador({ nome: "Ana" }), trabalhador({ id: uuid(91), nome: "Parado", ativo: false })] });
    s.responder("get /api/v1/team/assignable", { data: [{ user_id: uuid(70), role: "agent", full_name: "Marina Prado" }] });
    s.responder("post /achados", { data: { id: uuid(4), situacao: "novo", tarefa_id: null } });
    montar(<Analise id={uuid(3)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Criar tarefa" }));
    await screen.findByRole("option", { name: "Ana" });
  };
  it.each([
    ["ninguém escolhido", "", {}],
    ["um trabalhador", `trabalhador:${uuid(9)}`, { trabalhador_id: uuid(9) }],
    ["uma pessoa da equipe", `pessoa:${uuid(70)}`, { responsavel_id: uuid(70) }],
  ])("%s", async (_, valor, quem) => {
    await abrir();
    await screen.findByRole("option", { name: "Marina Prado" });
    expect(screen.queryByRole("option", { name: "Parado" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Para quem vai a tarefa"), { target: { value: valor } });
    fireEvent.click(botao("Criar a tarefa"));
    await waitFor(() => expect(s.enviadas("post", `/achados/${uuid(4)}/acoes`).map((c) => c.corpo)).toEqual([{ acao: "criar_tarefa", ...quem }]));
    expect(acaoDoAchadoSchema.safeParse({ acao: "criar_tarefa", ...quem }).success).toBe(true);
  });
  it("já foi para uma pessoa: a tela diz, e só oferece trabalhador", async () => {
    await abrir({ tarefa_da_equipe_id: uuid(71) });
    expect(screen.getByText("Uma pessoa da equipe recebeu uma tarefa sobre isto.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Abrir as tarefas" }).getAttribute("href")).toBe("/app/tasks");
    expect(s.enviadas("get", "/api/v1/team")).toHaveLength(0);
    expect(screen.queryByRole("option", { name: "Marina Prado" })).toBeNull();
  });
  it("o servidor só aceita um destino, só em criar tarefa, e sem observação para pessoa", () => {
    const aceita = (v: object) => acaoDoAchadoSchema.safeParse(v).success;
    expect(aceita({ acao: "criar_tarefa", trabalhador_id: uuid(1), texto: "Veja o tom" })).toBe(true);
    expect(aceita({ acao: "criar_tarefa", trabalhador_id: uuid(1), responsavel_id: uuid(2) })).toBe(false);
    expect(aceita({ acao: "criar_tarefa", responsavel_id: uuid(2), texto: "Veja o tom" })).toBe(false);
    expect(aceita({ acao: "monitorar", responsavel_id: uuid(2) })).toBe(false);
    expect(aceita({ acao: "preparar_correcao", trabalhador_id: uuid(1) })).toBe(false);
  });
});

describe("Ensaio e resultados", () => {
  it("o teste mostra as duas respostas e diz que nada foi enviado", async () => {
    s.responder(`get /ensaios/${uuid(60)}`, {
      data: {
        id: uuid(60),
        agente: { id: uuid(61), nome: "Recepção" },
        tarefa_id: null,
        proposta_id: uuid(2),
        situacao: "concluido",
        placar: { casos: 1, melhor: 1, igual: 0, pior: 0, sem_veredito: 0 },
        custo_microdolares: null,
        criado_em: "2026-12-21T12:00:00Z",
        achado_fora: [],
        casos: [
          {
            id: uuid(62),
            ordem: 1,
            reservado: true,
            pergunta: "Vocês parcelam?",
            esperado: null,
            atual: { texto: "Vou verificar.", acoes: [] },
            candidata: { texto: "Sim, em até 6 vezes.", acoes: ["crm_move_lead_stage"] },
            veredito: { resultado: "melhor", motivo: null },
            julgado_por: null, do_achado: false, apagado: false, nao_pode_piorar: false, impede: false, liberado: null,
          },
        ],
      },
    });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText("Vou verificar.");
    expect(screen.getByText("Sim, em até 6 vezes.")).toBeTruthy();
    expect(screen.getByText("Mover oportunidade de etapa")).toBeTruthy();
    expect(screen.queryByText("crm_move_lead_stage")).toBeNull();
    expect(screen.getByText("É só um teste: nenhuma mensagem foi enviada e nada foi alterado.")).toBeTruthy();
  });

  it.each([
    ["pior", "mais_correta", "A de hoje é mais correta."],
    ["melhor", "mais_correta", "A nova é mais correta."],
    ["pior", "inventou", "A nova contradiz a conversa, o que se esperava ou um documento da empresa."],
    ["melhor", "inventou", "A de hoje contradiz a conversa, o que se esperava ou um documento da empresa."],
    ["pior", "equivalente", "No conjunto, a de hoje serve melhor."],
    ["igual", "equivalente", "As duas servem igualmente."],
    ["igual", "mais_clara", "Nenhuma das duas foi melhor que a outra."],
    ["pior", "texto_interno_na_resposta", "A nova mostrou texto interno que o cliente não deveria ver."],
  ] as const)("o motivo diz de qual resposta fala: %s, %s", async (resultado, motivo, frase) => {
    comCaso({ veredito: { resultado, motivo }, julgado_por: "ia" });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText(frase);
  });

  const comCaso = (campos: Partial<CasoDoEnsaio>, fora: MotivoForaDoEnsaio[] = [], protegidas_fora = 0) =>
    s.responder(`get /ensaios/${uuid(60)}`, {
      data: {
        id: uuid(60), agente: { id: uuid(61), nome: "Recepção" }, tarefa_id: uuid(1), proposta_id: uuid(2), situacao: "concluido",
        placar: null, custo_microdolares: null, criado_em: "2026-12-21T12:00:00Z", achado_fora: fora, protegidas_fora,
        casos: [
          {
            id: uuid(62), ordem: 1, reservado: false, pergunta: "Vocês trocam?", esperado: "Dizer que sim.", atual: { texto: "Sim.", acoes: [] },
            candidata: { texto: "Não.", acoes: [] }, veredito: { resultado: "pior", motivo: "foge_do_esperado" }, julgado_por: "ia", do_achado: false,
            apagado: false, nao_pode_piorar: true, impede: true, liberado: null, ...campos,
          },
        ],
      } satisfies EnsaioDetalhe,
    });

  it("resposta apagada com os dados do cliente não vira resposta vazia", async () => {
    comCaso({ candidata: { texto: null, apagada: true, acoes: [] }, atual: { texto: null, acoes: [] } });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText("A resposta foi apagada junto com os dados do cliente.");
    expect(screen.getAllByText("Não respondeu nada.")).toHaveLength(1);
  });

  it("a pergunta que segura a aprovação diz quem comparou e só é liberada com o motivo", async () => {
    comCaso({});
    s.responder(`post /ensaios/${uuid(60)}/liberar`, { data: { id: uuid(62) } });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText("Por causa desta pergunta, a mudança não pode ser aprovada.");
    expect(screen.getByText(/Quem comparou foi uma IA/)).toBeTruthy();
    expect(screen.getByText(/não garante todas as conversas/)).toBeTruthy();
    const liberar = screen.getByRole("button", { name: "Liberar com este motivo", hidden: true }) as HTMLButtonElement;
    expect(liberar.disabled).toBe(true);
    expect(screen.getByText(/Não escreva nome, telefone nem outro dado de cliente/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Por que esta piora é aceitável?"), { target: { value: "A regra mudou." } });
    fireEvent.click(liberar);
    await waitFor(() => expect(s.enviadas("post")[0]!.corpo).toEqual({ caso_id: uuid(62), motivo: "A regra mudou." }));
    cleanup();

    papel.atual = "manager";
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText("Só um administrador pode liberar.");
    cleanup();

    comCaso({ impede: false, liberado: { por: "Marina Prado", em: "2026-12-21T12:00:00Z", motivo: "A regra mudou." } });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText(/^Liberada por Marina Prado em .+, mesmo tendo piorado\.$/);
    expect(screen.queryByText("Por causa desta pergunta, a mudança não pode ser aprovada.")).toBeNull();
  });

  it("a que ficou sem comparação também se libera, e as protegidas que não couberam são contadas", async () => {
    comCaso({ candidata: null, veredito: { resultado: null, motivo: "candidata_nao_respondeu" }, julgado_por: null }, [], 2);
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByLabelText("Por que dá para aprovar sem esta comparação?");
    screen.getByText("Nem toda pergunta que não pode piorar coube neste teste. Ficaram de fora: 2.");
  });

  it("a conversa do achado que saiu do teste é dita, e o resto continua de pé", async () => {
    comCaso({ do_achado: true, apagado: true, pergunta: null, esperado: null, atual: null, candidata: null, veredito: null, julgado_por: null, nao_pode_piorar: false, impede: false }, ["saiu_do_alcance"]);
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText(/^Esta conversa saiu do teste/);
    expect(screen.getByText("Nem toda conversa do achado entrou neste teste.")).toBeTruthy();
    expect(screen.getByText("Conversa do achado")).toBeTruthy();
    expect(screen.queryByText("Ainda sem resposta.")).toBeNull();
  });

  it("resultado sem dado não vira zero", async () => {
    s.responder("get /ensaios", { data: [] });
    s.responder("get /avaliacoes", {
      data: [
        {
          id: uuid(70),
          tarefa_id: uuid(1),
          tarefa_titulo: "Retorno de orçamento",
          proposta_id: uuid(2),
          indicador: "responderam_no_grupo",
          situacao: "sem_dado",
          grupo_total: 12,
          janela_inicio: "2026-12-01T00:00:00Z",
          medir_em: "2026-12-08T00:00:00Z",
          referencia: null,
          resultado: null,
          grau: "insuficiente",
          recomendacao: "esperar",
          ressalvas: [],
        },
      ],
    });
    montar(<Resultados />);
    await screen.findByText(/Isso não quer dizer zero/);
    expect(screen.getByText("Esperar mais dados")).toBeTruthy();
  });

  it("medida sem recomendação mostra o número e diz que a decisão é da pessoa", async () => {
    const medida = {
      id: uuid(71),
      tarefa_id: uuid(1),
      tarefa_titulo: "Retorno de orçamento",
      proposta_id: uuid(2),
      indicador: "responderam_no_grupo",
      situacao: "medida",
      grupo_total: 28,
      janela_inicio: "2026-12-01T00:00:00Z",
      medir_em: "2026-12-08T00:00:00Z",
      referencia: null,
      resultado: {
        metrica: "responderam_no_grupo", valor: 0.25, unidade: "proporcao", numerador: 7, denominador: 28,
        de: "2026-12-01T03:00:00Z", ate: "2026-12-08T03:00:00Z", definicao: "Quantos responderam.",
      },
      grau: "observado",
      recomendacao: null,
      ressalvas: ["Não há período anterior para comparar.", "Parte do grupo saiu do cadastro antes da medição."],
    };
    const frase = "Só com este número, o sistema não recomenda. A decisão é sua.";
    s.responder("get /ensaios", { data: [] });
    s.responder("get /avaliacoes", { data: [medida] });
    montar(<Resultados />);
    await screen.findByText(frase);
    expect(screen.getByText("25% (7 de 28 pessoas)")).toBeTruthy();
    expect(screen.queryByText(/^Recomendação/)).toBeNull();
    // O porquê fica à vista; o resto, em "Como foi medido".
    expect(screen.getByText("Não há período anterior para comparar.").closest("details")).toBeNull();
    expect(screen.getByText("Parte do grupo saiu do cadastro antes da medição.").closest("details")).not.toBeNull();
    cleanup();

    s.responder("get /avaliacoes", { data: [{ ...medida, recomendacao: "ajustar" }, { ...medida, id: uuid(72), situacao: "agendada", resultado: null, grau: null }] });
    montar(<Resultados />);
    await screen.findByText("Ajustar a mudança");
    expect(screen.queryByText(frase)).toBeNull();
    cleanup();

    // Medição pedida sem mudança: não fala em mudança nem em decisão.
    s.responder("get /avaliacoes", { data: [{ ...medida, proposta_id: null }] });
    montar(<Resultados />);
    await screen.findByText("Esta medição não é de uma mudança. Ela só mostra o antes e o depois.");
    expect(screen.queryByText(frase)).toBeNull();
    expect(screen.queryByText(/^Só observado/)).toBeNull();
  });

  it("pergunta que não foi comparada diz por quê", async () => {
    s.responder(`get /ensaios/${uuid(60)}`, {
      data: {
        id: uuid(60), agente: { id: uuid(61), nome: "Recepção" }, tarefa_id: null, proposta_id: null, situacao: "falhou", placar: null,
        custo_microdolares: null, criado_em: "2026-12-21T12:00:00Z",
        achado_fora: [],
        casos: [
          { id: uuid(62), ordem: 1, reservado: false, pergunta: "Vocês parcelam?", esperado: null, atual: null, candidata: null, veredito: { resultado: null, motivo: "verba_esgotada" }, julgado_por: null, do_achado: false, apagado: false, nao_pode_piorar: false, impede: false, liberado: null },
        ],
      },
    });
    montar(<Ensaio id={uuid(60)} />);
    await screen.findByText("O valor reservado para a tarefa acabou antes desta comparação.");
    expect(screen.getByText("Sem comparação")).toBeTruthy();
  });
});

const trabalhador = (campos: Partial<Trabalhador> = {}): Trabalhador => ({
  id: uuid(9),
  nome: "Analista da loja",
  ativo: true,
  funcoes: ["analista"],
  missao: null,
  instrucoes: null,
  ferramentas: null,
  ferramentas_do_perfil: [],
  autonomia: 2,
  programa: "claude_code",
  modalidade: "conta",
  modelo: null,
  conta_id: null,
  limite_por_dia: 6,
  minutos_por_execucao: 20,
  chamadas_por_execucao: 400,
  custo_por_execucao_centavos: 100,
  custo_por_mes_centavos: 1000,
  revisao: 3,
  modelo_de_origem: null,
  arquivado_em: null,
  atualizado_em: "2026-12-21T12:00:00Z",
  revisoes: [],
  numeros: { tarefas_concluidas: 0, em_andamento: 0, achados_confirmados: null, achados_corrigidos: null },
  ...campos,
});

describe("Equipe", () => {
  beforeEach(() => {
    s.responder("get /modelos", { data: [] });
    s.responder("get /contas", { data: { contas: [], executores: [], chaves: [] } });
  });

  it("criar trabalhador e criar agente são caminhos diferentes", async () => {
    montar(<Equipe />);
    await screen.findByText("Ninguém na equipe ainda");
    expect(screen.getByRole("link", { name: "Criar agente" }).getAttribute("href")).toBe("/app/ai/agents/new");
    fireEvent.click(screen.getAllByRole("button", { name: "Criar trabalhador" })[0]!);
    await screen.findByRole("dialog", { name: "Criar trabalhador" });
  });

  it("salvar a edição manda a revisão que a pessoa viu", async () => {
    s.responder("get /equipe", { data: [trabalhador()] });
    s.responder(`patch /equipe/${uuid(9)}`, { data: { id: uuid(9) } });
    montar(<Equipe />);
    fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    fireEvent.change(await screen.findByLabelText("Nome"), { target: { value: "Analista novo" } });
    fireEvent.click(botao("Salvar trabalhador"));
    await waitFor(() => expect(s.enviadas("patch")).toHaveLength(1));
    expect(s.enviadas("patch")[0]!.corpo).toMatchObject({ nome: "Analista novo", revisao: 3 });
  });

  it("depois de usar o modelo, oferece as tarefas sugeridas dele já preenchidas", async () => {
    const modelo = (n: number, titulo: string) => ({
      id: `modelo-${n}`, nome: `Modelo ${n}`, segmento: null, descricao: "Fictício.", funcoes: ["analista"], autonomia: 2,
      tarefas_sugeridas: [{ titulo, pedido: "Leia as conversas & conte", tipo: "investigar" }],
    });
    s.responder("get /modelos", { data: [modelo(1, "Primeira leitura"), modelo(2, "Outra leitura")] });
    s.responder("post /modelos/modelo-1/usar", { data: { id: uuid(9) } });
    montar(<Equipe />);
    fireEvent.click(await screen.findByRole("button", { name: "Usar o modelo Modelo 1" }));
    const link = await screen.findByRole("link", { name: "Primeira leitura" });
    const destino = new URL(link.getAttribute("href")!, "http://x");
    expect(destino.pathname).toBe("/app/trabalhadores/nova");
    expect(Object.fromEntries(destino.searchParams)).toEqual({ tipo: "investigar", pedido: "Leia as conversas & conte", trabalhador: uuid(9) });
    expect(screen.queryByRole("link", { name: "Outra leitura" })).toBeNull();
  });

  it("exportar avisa que o texto livre vai junto; sem texto livre, vai direto", async () => {
    s.responder(`get /equipe/${uuid(9)}/exportar`, { data: { formato: "trabalhador-de-ia", versao: 1, trabalhador: { nome: "Ana", funcoes: ["analista"] } } });
    s.responder("get /equipe", { data: [trabalhador({ missao: null, instrucoes: "Trate a cliente fictícia pelo apelido." })] });
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    const pedidos = () => s.enviadas("get", `/equipe/${uuid(9)}/exportar`);
    montar(<Equipe />);
    fireEvent.click(await screen.findByRole("button", { name: "Exportar" }));
    const aviso = await screen.findByRole("alertdialog", { name: "O arquivo leva o que você escreveu" });
    expect(within(aviso).getByText("Trate a cliente fictícia pelo apelido.")).toBeTruthy();
    expect(pedidos()).toHaveLength(0);
    fireEvent.click(botao("Exportar mesmo assim"));
    await waitFor(() => expect(pedidos()).toHaveLength(1));
    cleanup();
    s.responder("get /equipe", { data: [trabalhador({ missao: null, instrucoes: null })] });
    montar(<Equipe />);
    fireEvent.click(await screen.findByRole("button", { name: "Exportar" }));
    await waitFor(() => expect(pedidos()).toHaveLength(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("arquivo que não é de trabalhador é recusado sem chamar o servidor", async () => {
    const { container } = montar(<Equipe />);
    await screen.findByText("Ninguém na equipe ainda");
    const campo = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const arquivo = new File(['{"formato":"outro"}'], "x.json", { type: "application/json" });
    Object.defineProperty(arquivo, "text", { value: async () => '{"formato":"outro"}' });
    await act(async () => void fireEvent.change(campo, { target: { files: [arquivo] } }));
    expect(s.enviadas("post")).toHaveLength(0);
  });
});

const rotina = (campos: Partial<Rotina> = {}): Rotina => ({
  id: uuid(80),
  titulo: "Revisão da semana",
  pedido: "Leia as conversas",
  tipo: "investigar",
  trabalhador: null,
  gatilho: { gatilho: "horario", periodicidade: "semanal", dia_semana: 1, hora: "08:00", fuso: "America/Sao_Paulo" },
  canal: null,
  funil: null,
  versao: "a".repeat(64),
  dias: 7,
  modo_de_leitura: "rapida",
  max_alvos: null,
  autonomia: 2,
  ativa: true,
  motivo_pausa: null,
  falhas_seguidas: 0,
  proxima_em: "2027-01-04T11:00:00Z",
  ultimo_disparo: null,
  ultima_entrega: null,
  ...campos,
});

describe("Contador do menu", () => {
  it("pede só a contagem, nunca a lista", async () => {
    s.responder("get /tarefas/contagem", { data: { total: 3 } });
    montar(<ContadorDeTrabalhadores compacto={false} />);
    expect((await screen.findByTestId("contador-de-trabalhadores")).textContent).toBe("3");
    expect(s.enviadas("get").map((c) => c.caminho)).toEqual(["/tarefas/contagem"]);
  });
});

describe("Rotinas", () => {
  it("rotina pulada diz por quê", async () => {
    s.responder("get /rotinas", {
      data: [
        rotina({
          ultimo_disparo: { id: uuid(81), situacao: "pulou", motivo: "horario_perdido", tarefa_id: null, quantidade: 0, em: "2026-12-21T11:00:00Z" },
        }),
      ],
    });
    montar(<Rotinas />);
    await screen.findByText(/O servidor estava desligado no horário marcado/);
    expect(screen.getByText(/segunda-feira/)).toBeTruthy();
  });

  it("a última entrega da rotina leva a ela", async () => {
    s.responder("get /rotinas", {
      data: [rotina({ ultima_entrega: { id: uuid(82), titulo: "Semana lida", tipo: "texto", ref_id: null, tarefa_id: uuid(83), criada_em: "2026-12-21T12:00:00Z" } })],
    });
    montar(<Rotinas />);
    expect((await screen.findByRole("link", { name: "Semana lida" })).getAttribute("href")).toContain(uuid(83));
  });

  it("simular mostra o que aconteceria e não cria nada", async () => {
    s.responder("get /rotinas", { data: [rotina()] });
    s.responder(`post /rotinas/${uuid(80)}/simular`, { data: { dispararia: true, motivo: null, quantidade: 4, exemplos: [] } });
    montar(<Rotinas />);
    fireEvent.click(await screen.findByRole("button", { name: "Simular agora" }));
    await screen.findByText("Se rodasse agora, criaria uma tarefa com 4 itens.");
    expect(s.enviadas("post").map((c) => c.caminho)).toEqual([`/rotinas/${uuid(80)}/simular`]);
    s.responder(`post /rotinas/${uuid(80)}/simular`, { data: { dispararia: true, motivo: null, quantidade: 4, cortada: true, exemplos: [] } });
    fireEvent.click(botao("Simular agora"));
    await screen.findByText("Se rodasse agora, criaria uma tarefa com mais de 4 itens.");
    s.responder(`post /rotinas/${uuid(80)}/simular`, { data: { dispararia: true, motivo: null, quantidade: 1, cortada: false, exemplos: [] } });
    fireEvent.click(botao("Simular agora"));
    await screen.findByText("Se rodasse agora, criaria uma tarefa com 1 item.");
    s.responder(`post /rotinas/${uuid(80)}/simular`, { data: { dispararia: true, motivo: null, quantidade: null, cortada: true, exemplos: [] } });
    fireEvent.click(botao("Simular agora"));
    await screen.findByText("Se rodasse agora, criaria uma tarefa. Há conversas demais no período para contar as deste funil.");
  });

  it("quem escolhe canal ou funil sabe que alguns números continuam da empresa inteira", async () => {
    s.responder("get /rotinas", { data: [] });
    s.responder("post /rotinas/previa", { data: { proximas: [] } });
    montar(<Rotinas />);
    fireEvent.click(await screen.findByRole("button", { name: "Nova rotina" }));
    expect(screen.getByText(/do canal e do funil escolhidos\. Alguns números.* continuam da empresa inteira e vêm marcados\./)).toBeTruthy();
  });

  it("criar por acontecimento grava o limiar", async () => {
    s.responder("get /rotinas", { data: [] });
    s.responder("post /rotinas/previa", { data: { proximas: [] } });
    s.responder("post /rotinas", { data: { id: uuid(80) } });
    montar(<Rotinas />);
    fireEvent.click(await screen.findByRole("button", { name: "Nova rotina" }));
    fireEvent.change(screen.getByLabelText("Nome da rotina"), { target: { value: "Negócios parados" } });
    fireEvent.change(screen.getByLabelText("O que a equipe deve fazer?"), { target: { value: "Veja o que aconteceu" } });
    fireEvent.click(screen.getByLabelText("Quando algo acontecer"));
    fireEvent.change(screen.getByLabelText("Depois de quantos dias"), { target: { value: "9" } });
    fireEvent.click(botao("Salvar rotina"));
    await waitFor(() => expect(s.enviadas("post").some((c) => c.caminho === "/rotinas")).toBe(true));
    expect(s.enviadas("post").find((c) => c.caminho === "/rotinas")!.corpo).toMatchObject({
      autonomia: 2,
      gatilho: { gatilho: "evento", evento: "negocio_parado", parametros: { dias: 9 } },
      dias: 16,
    });
  });

  it("negócio parado olha mais longe do que o tempo parado, e avisa quando a pessoa escolhe menos", async () => {
    s.responder("get /rotinas", { data: [] });
    s.responder("post /rotinas/previa", { data: { proximas: [] } });
    montar(<Rotinas />);
    fireEvent.click(await screen.findByRole("button", { name: "Nova rotina" }));
    const olhar = () => screen.getByLabelText("Quantos dias para trás") as HTMLInputElement;
    const parado = (dias: string) => fireEvent.change(screen.getByLabelText("Depois de quantos dias"), { target: { value: dias } });
    const aviso = () => screen.queryByText(/^Olhe mais dias do que o tempo parado/);
    expect(olhar().value).toBe("7");
    fireEvent.click(screen.getByLabelText("Quando algo acontecer"));
    expect(olhar().value).toBe("12");
    parado("90");
    expect(olhar().value).toBe("90");
    parado("30");
    expect(olhar().value).toBe("37");
    expect(aviso()).toBeNull();
    fireEvent.change(olhar(), { target: { value: "30" } });
    expect(aviso()).toBeTruthy();
    parado("29");
    expect(olhar().value).toBe("30");
    expect(aviso()).toBeNull();
  });

  describe("a rotina mudou com o formulário aberto", () => {
    const abrir = async (r: Partial<Rotina> = {}) => {
      s.responder("get /rotinas", { data: [rotina(r)] });
      s.responder("post /rotinas/previa", { data: { proximas: [] } });
      montar(<Rotinas />);
      fireEvent.click(await screen.findByRole("button", { name: "Editar" }));
    };
    const pedido = () => screen.getByLabelText("O que a equipe deve fazer?") as HTMLTextAreaElement;
    const enviado = (n: number) => s.enviadas("patch")[n]!.corpo as Record<string, unknown>;
    const recusar = () => s.responder("patch /rotinas/", new ApiError(409, "trabalhadores_rotina_mudou", undefined, "r", "x"));

    it("salvar manda a versão que a pessoa viu, e só o texto que ela trocou", async () => {
      await abrir();
      s.responder("patch /rotinas/", { data: { id: uuid(80) } });
      fireEvent.change(pedido(), { target: { value: "Leia tudo" } });
      fireEvent.change(await screen.findByLabelText("Funil"), { target: { value: uuid(50) } });
      fireEvent.click(botao("Salvar rotina"));
      await waitFor(() => expect(s.enviadas("patch")).toHaveLength(1));
      expect(enviado(0)).toMatchObject({ versao: "a".repeat(64), pedido: "Leia tudo", pipeline_id: uuid(50), canal_id: null });
      expect(enviado(0)).not.toHaveProperty("titulo");
    });

    it("recusada, oferece recarregar: o que foi digitado fica, o resto é o de agora", async () => {
      await abrir();
      recusar();
      fireEvent.change(pedido(), { target: { value: "Leia tudo" } });
      fireEvent.click(botao("Salvar rotina"));
      await screen.findByText("A rotina mudou depois que você abriu esta tela. Nada foi salvo.");
      expect(botao("Salvar rotina").disabled).toBe(true);
      s.responder("get /rotinas", { data: [rotina({ titulo: "Nome novo", pedido: "Outro pedido", versao: "b".repeat(64) })] });
      fireEvent.click(botao("Recarregar"));
      await waitFor(() => expect((screen.getByLabelText("Nome da rotina") as HTMLInputElement).value).toBe("Nome novo"));
      expect(pedido().value).toBe("Leia tudo");
      s.responder("patch /rotinas/", { data: { id: uuid(80) } });
      fireEvent.click(botao("Salvar rotina"));
      await waitFor(() => expect(s.enviadas("patch")).toHaveLength(2));
      expect(enviado(1)).toMatchObject({ versao: "b".repeat(64), pedido: "Leia tudo" });
      expect(enviado(1)).not.toHaveProperty("titulo");
    });

    const APAGADA = { titulo: "[redigido]", pedido: "[redigido]", versao: "c".repeat(64) };
    const AVISO = /^O texto anterior foi apagado por privacidade\. Confira/;
    const nome = () => screen.getByLabelText("Nome da rotina") as HTMLInputElement;
    const salvarERecarregar = async (agora: Partial<Rotina>) => {
      recusar();
      fireEvent.click(botao("Salvar rotina"));
      await screen.findByRole("button", { name: "Recarregar" });
      s.responder("get /rotinas", { data: [rotina(agora)] });
      fireEvent.click(botao("Recarregar"));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Recarregar" })).toBeNull());
    };

    it.each([
      ["no fim", "Fale com Marina Prado", "Fale com Marina Prado e veja a agenda", "e veja a agenda"],
      ["nas duas pontas", "Fale com Marina Prado", "Hoje, fale com Marina Prado e veja a agenda", "Hoje, e veja a agenda"],
      ["no meio", "Fale com Marina Prado", "Fale cedo com Marina Prado", "cedo"],
      ["uma palavra trocada", "Fale com Ana", "Fale com Bia", "Bia"],
      ["outra ordem, caixa e acento", "Fale com Márcia Prado", "PRADO, Marcia: veja a agenda", "veja a agenda"],
      ["palavra antiga emendada", "Fale com Marina Prado", "Ligue para MarinaPrado amanhã", "Ligue para amanhã"],
      ["palavra antiga cortada", "Fale com Marina Prado", "Fale com Marin e veja a agenda", "e veja a agenda"],
      ["telefone", "Ligue para (11) 99999-1234", "Ligue já para (11) 99999-1234.", "já"],
      ["o dia da semana", "Toda segunda-feira", "Toda sexta-feira", "sexta-feira"],
      ["o mesmo dia com hífen", "Rever segunda-feira", "Rever cedo na segunda-feira", "cedo na"],
      ["hífen que junta palavra antiga a uma nova", "Fale com Marina Prado", "Veja Marina-cliente hoje", "Veja hoje"],
      ["o horário", "Olhe às 10h", "Olhe às 11h", "11h"],
      ["palavra nova que contém uma antiga curta", "Ligue para ela", "Veja os parabéns", "Veja os parabéns"],
      ["nome curto emendado em número", "Ligue para Ana", "Ligue para Ana1 hoje", "hoje"],
      ["nome curto emendado em palavra", "Ligue para Ana", "Ligue para AnaCliente hoje", "hoje"],
      ["nome curto cortado", "Fale com João", "Fale com Joã hoje", "hoje"],
      ["pedaço ao lado do nome inteiro", "Fale com Marina", "Fale com Marina e Marin hoje", "e hoje"],
      ["nome com outra mistura de maiúsculas", "Fale com Ana, João e DeSá", "Veja aNA, JoÃo e desá hoje", "Veja hoje"],
      ["nome emendado em minúsculas", "Fale com João", "Veja Joãozinho e joãosilva hoje", "Veja e hoje"],
      ["linhas novas", "Fale com Marina", "Veja a agenda\nAvise a equipe\n\nMarina volta", "Veja a agenda\nAvise a equipe\n\nvolta"],
    ])("texto apagado não volta, com mudança %s", async (_, antes, digitado, fica) => {
      await abrir({ pedido: antes });
      fireEvent.change(pedido(), { target: { value: digitado } });
      expect(screen.queryByText(AVISO)).toBeNull();
      await salvarERecarregar(APAGADA);
      expect(pedido().value).toBe(fica);
      expect(nome().value).toBe("");
      expect(screen.getAllByText(AVISO)).toHaveLength(2);
      expect(document.getElementById(pedido().getAttribute("aria-describedby")!)!.textContent).toMatch(AVISO);
    });

    it("texto apagado não volta de uma versão anterior nem do outro campo", async () => {
      await abrir({ titulo: "Caso Marina", pedido: "Fale com Marina Prado" });
      fireEvent.change(pedido(), { target: { value: "Fale com Marina Prado cedo" } });
      await salvarERecarregar({ titulo: "Caso Marina", pedido: "Fale com ela", versao: "b".repeat(64) });
      expect(pedido().value).toBe("Fale com Marina Prado cedo");
      expect(screen.queryByText(AVISO)).toBeNull();
      fireEvent.change(nome(), { target: { value: "Agenda de Prado" } });
      await salvarERecarregar(APAGADA);
      expect([nome().value, pedido().value]).toEqual(["Agenda de", "cedo"]);
    });

    it("depois do apagamento, o que a pessoa escreve continua inteiro na recarga seguinte", async () => {
      await abrir({ pedido: "Fale com Marina Prado" });
      fireEvent.change(pedido(), { target: { value: "Fale com Marina Prado cedo" } });
      await salvarERecarregar(APAGADA);
      expect(pedido().value).toBe("cedo");
      fireEvent.change(nome(), { target: { value: "Fale cedo" } });
      fireEvent.change(pedido(), { target: { value: "Fale cedo com a equipe" } });
      await salvarERecarregar({ ...APAGADA, versao: "d".repeat(64) });
      expect([nome().value, pedido().value]).toEqual(["Fale cedo", "Fale cedo com a equipe"]);
    });
  });

  it("cliente esperando em branco segue a espera longa da configuração", async () => {
    s.responder("get /rotinas", { data: [] });
    s.responder("post /rotinas/previa", { data: { proximas: [] } });
    s.responder("post /rotinas", { data: { id: uuid(80) } });
    montar(<Rotinas />);
    fireEvent.click(await screen.findByRole("button", { name: "Nova rotina" }));
    fireEvent.change(screen.getByLabelText("Nome da rotina"), { target: { value: "Quem espera" } });
    fireEvent.change(screen.getByLabelText("O que a equipe deve fazer?"), { target: { value: "Veja quem espera" } });
    fireEvent.click(screen.getByLabelText("Quando algo acontecer"));
    fireEvent.change(screen.getByDisplayValue(EVENTO_DE_ROTINA.negocio_parado), { target: { value: "cliente_aguardando" } });
    fireEvent.click(botao("Salvar rotina"));
    await waitFor(() => expect(s.enviadas("post").some((c) => c.caminho === "/rotinas")).toBe(true));
    const { gatilho } = s.enviadas("post").find((c) => c.caminho === "/rotinas")!.corpo as Rotina;
    expect(gatilho).toEqual({ gatilho: "evento", evento: "cliente_aguardando", parametros: {} });
  });

  it("rotina esperando a conta diz para reconectar e que volta sozinha, sem dizer que foi pausada", async () => {
    s.responder("get /rotinas", { data: [rotina({ motivo_pausa: "login_vencido" })] });
    montar(<Rotinas />);
    expect(await screen.findByText("A rotina está esperando a conta.")).toBeTruthy();
    expect(screen.getByText(/reconecte a conta em .* A rotina volta sozinha\./)).toBeTruthy();
    expect(screen.queryByText("A rotina foi pausada sozinha.")).toBeNull();
  });

  it("rotina pausada porque o texto foi apagado diz como voltar, e o formulário abre em branco", async () => {
    s.responder("get /rotinas", {
      data: [rotina({ ativa: false, motivo_pausa: "texto_redigido", titulo: "[redigido]", pedido: "[redigido]" })],
    });
    s.responder("post /rotinas/previa", { data: { proximas: [] } });
    montar(<Rotinas />);
    await screen.findByText(/foram apagados\. Toque em “Editar”, escreva o nome e o pedido de novo/);
    fireEvent.click(botao("Editar"));
    expect((screen.getByLabelText("Nome da rotina") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("O que a equipe deve fazer?") as HTMLTextAreaElement).value).toBe("");
  });
});

describe("a promessa de aprovação cita o limite autorizado antes", () => {
  const LIMITE = /só muda o que você aprovar ou o que couber no limite que você autorizou antes/i;
  const emEspanhol = (texto: string) => (TEXTOS_TRABALHADORES as Record<string, { es: string }>)[texto]?.es;

  it.each([
    ["primeiro uso", () => <Inicio />],
    ["aprovações vazias", () => <Aprovacoes />],
  ])("%s, em português e em espanhol", async (_, tela) => {
    s.responder("get /inicio", inicio({ primeiro_uso: { executor: false, conta: false, trabalhador: false, tarefa: false } }));
    s.responder("get /propostas", { data: [], meta: { has_more: false } });
    montar(tela());
    const texto = (await screen.findByText(LIMITE)).textContent!;
    expect(emEspanhol(texto)).toMatch(/límite que autoriz/i);
  });
});

describe("O recorte e a origem na tela da tarefa", () => {
  it("mostra canal, funil apagado e o caminho de volta ao Assistente", async () => {
    s.responder(`get /tarefas/${uuid(1)}`, {
      data: detalhe({ origem: "assistente", canal: { nome: "Loja" }, funil: { nome: null }, assistente: { id: uuid(70), caminho: "/app/inbox", conversa_id: uuid(71) } }),
    });
    s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos() });
    montar(<DetalheDaTarefa id={uuid(1)} />);
    const volta = await screen.findByRole("link", { name: "Voltar à conversa com o Assistente" });
    expect(volta.getAttribute("href")).toBe(`/app/inbox?id=${uuid(71)}&assistente=${uuid(70)}`);
    expect(screen.getByText("Só do canal").nextSibling?.textContent).toBe("Loja");
    expect(screen.getByText("Só do funil").nextSibling?.textContent).toBe("não está mais disponível");
  });
});

describe("Configuração da empresa", () => {
  const config = (ativa: boolean) => ({
    data: {
      ativa,
      execucoes_por_dia: 6,
      custo_por_mes_centavos: 1000,
      espera_longa_minutos: 60,
      espera_longa_por_canal: {},
      espera_so_no_horario: false,
      uso: { execucoes_hoje: 0, custo_no_mes_microdolares: null },
    },
  });

  it("desligada, nada de conta é consultado; ligar grava só a chave da empresa", async () => {
    s.responder("get /configuracao", config(false));
    s.responder("put /configuracao", config(true));
    montar(<Configuracao />);
    fireEvent.click(await screen.findByRole("switch"));
    await waitFor(() => expect(s.enviadas("put")[0]!.corpo).toEqual({ ativa: true }));
    expect(s.enviadas("get", "/contas")).toHaveLength(0);
  });

  it("programa que parou: só o comando dele", async () => {
    s.responder("get /configuracao", config(true));
    s.responder("get /contas", {
      data: {
        contas: [],
        executores: ["conta", "chave"].map((modalidade) => ({
          programa: "codex", modalidade, saudavel: true, respondendo: false, visto_em: "2026-12-01T10:00:00Z",
          versao_do_programa: null, conta: null, conta_valida_ate: null,
        })),
        chaves: [],
      },
    });
    montar(<Configuracao />);
    await screen.findByText("bash hostgator-setup-kit/trabalhadores.sh ligar codex");
    expect(screen.queryByText("bash hostgator-setup-kit/trabalhadores.sh ligar claude")).toBeNull();
  });

  it("a espera longa pode mudar por canal e contar só o horário de atendimento", async () => {
    s.responder("get /configuracao", config(true));
    s.responder("put /configuracao", config(true));
    montar(<Configuracao />);
    fireEvent.change(await screen.findByLabelText("Loja"), { target: { value: "15" } });
    expect(screen.getByText(/mesmo com o plantão desligado\. O de quem atende a qualquer hora não conta/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Contar a espera só no horário de atendimento"));
    fireEvent.submit(screen.getByLabelText("Loja").closest("form")!);
    await waitFor(() => expect(s.enviadas("put")).toHaveLength(1));
    expect(s.enviadas("put")[0]!.corpo).toMatchObject({
      espera_longa_minutos: 60, espera_longa_por_canal: { [uuid(60)]: 15 }, espera_so_no_horario: true,
    });
  });

  it("desligar pede confirmação", async () => {
    s.responder("get /configuracao", config(true));
    s.responder("get /contas", { data: { contas: [], executores: [], chaves: [] } });
    s.responder("put /configuracao", config(false));
    montar(<Configuracao />);
    fireEvent.click(await screen.findByRole("switch"));
    expect(s.enviadas("put")).toHaveLength(0);
    fireEvent.click(await screen.findByRole("button", { name: "Desligar trabalhadores" }));
    await waitFor(() => expect(s.enviadas("put")[0]!.corpo).toEqual({ ativa: false }));
  });

  it("quem administra desconecta a conta de um colega, e lê antes o que vai parar e quem pode ligá-la de novo", async () => {
    s.responder("get /configuracao", config(true));
    const conta = {
      id: uuid(92), programa: "codex", modalidade: "conta", situacao: "conectada", titular: { id: uuid(93), nome: "Ana Fictícia" },
      minha: false, posso_desconectar: false, conectada_em: null, valida_ate: null, trabalhadores: 3,
    };
    s.responder("get /contas", { data: { contas: [conta], executores: [], chaves: [] } });
    montar(<Configuracao />);
    await screen.findByText(/Ana Fictícia/);
    expect(screen.queryByRole("button", { name: "Desconectar" })).toBeNull();
    cleanup();
    s.responder("get /contas", { data: { contas: [{ ...conta, posso_desconectar: true }], executores: [], chaves: [] } });
    s.responder("delete /contas", { data: { id: conta.id } });
    montar(<Configuracao />);
    fireEvent.click(await screen.findByRole("button", { name: "Desconectar" }));
    await screen.findByText(/Esta conta é de Ana Fictícia\. 3 trabalhadores usam.*Só essa pessoa pode conectar de novo/);
    expect(s.enviadas("delete")).toHaveLength(0);
    fireEvent.click(botao("Desconectar conta"));
    await waitFor(() => expect(s.enviadas("delete", "/contas")).toHaveLength(1));
    cleanup();
    // A chave é da empresa: qualquer gestor a conecta de novo.
    s.responder("get /contas", { data: { contas: [{ ...conta, modalidade: "chave", posso_desconectar: true }], executores: [], chaves: [] } });
    montar(<Configuracao />);
    fireEvent.click(await screen.findByRole("button", { name: "Desconectar" }));
    await screen.findByText(/Esta conta é de Ana Fictícia/);
    expect(screen.queryByText(/Só essa pessoa/)).toBeNull();
  });

  it("conectar exige a ciência de quem conecta, e gasto sem medição é não medido", async () => {
    s.responder("get /configuracao", config(true));
    s.responder("get /contas", {
      data: {
        contas: [],
        executores: [],
        chaves: [{ id: uuid(90), fornecedor: "anthropic", rotulo: "Chave da loja" }],
      },
    });
    montar(<Configuracao />);
    await screen.findByText("Neste mês: não medido");
    // Sem o programa no ar, o caminho é ligá-lo, e o servidor só aceita o comando com o nome do programa.
    await screen.findByText("bash hostgator-setup-kit/trabalhadores.sh ligar claude");
    screen.getByText("bash hostgator-setup-kit/trabalhadores.sh ligar codex");
    expect(screen.queryByText("bash hostgator-setup-kit/trabalhadores.sh ligar")).toBeNull();
    cleanup();
    s.responder("get /contas", {
      data: {
        contas: [],
        executores: [
          {
            programa: "claude_code",
            modalidade: "chave",
            saudavel: true,
            respondendo: true,
            visto_em: null,
            versao_do_programa: null,
            conta: null,
            conta_valida_ate: null,
          },
        ],
        chaves: [{ id: uuid(90), fornecedor: "anthropic", rotulo: "Chave da loja" }],
      },
    });
    s.responder("post /contas", { data: { id: uuid(91) } });
    montar(<Configuracao />);
    expect(((await screen.findByRole("button", { name: "Conectar conta" })) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /^(Entendo|Esta conta)/ }));
    fireEvent.click(botao("Conectar conta"));
    await waitFor(() => expect(s.enviadas("post", "/contas")).toHaveLength(1));
    expect(s.enviadas("post", "/contas")[0]!.corpo).toEqual({
      programa: "claude_code",
      modalidade: "chave",
      credential_id: uuid(90),
      ciente: true,
    });
  });
});

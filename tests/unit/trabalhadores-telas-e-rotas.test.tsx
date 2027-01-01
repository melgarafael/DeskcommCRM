/** O que as telas mostram do que as rotas mandam: motivos, recusas, texto apagado e campos vazios. */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";

const { api, papel, modulos } = vi.hoisted(() => ({
  api: { atual: {} as Record<string, unknown> },
  papel: { atual: "admin" },
  modulos: { atual: ["trabalhadores"] },
}));
vi.mock("@/lib/api/client", () => ({ apiClient: new Proxy({}, { get: (_, m: string) => api.atual[m] }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({
  useAuth: () => ({ activeOrg: { orgId: "o1", timezone: "America/Sao_Paulo", role: papel.atual } }),
  useCapacidadesLigadas: () => modulos.atual,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/hooks/pipelines/usePipelinesDaPaleta", () => ({ usePipelinesDaPaleta: () => ({ data: [], isError: false }) }));

import { Configuracao } from "@/components/trabalhadores/Configuracao";
import { DetalheDaTarefa } from "@/components/trabalhadores/DetalheDaTarefa";
import { NovaTarefa } from "@/components/trabalhadores/NovaTarefa";
import { PedirAEquipe } from "@/components/trabalhadores/PedirAEquipe";
import { pedidoEmMaos } from "@/components/trabalhadores/pedidoEmMaos";
import { PropostaNaTela } from "@/components/trabalhadores/PropostaNaTela";
import type { PropostaDetalhe, TarefaDetalhe } from "@/lib/trabalhadores/respostas";

import { criarApi, detalhe, eventos, montar, proposta, uuid } from "./helpers/tela-de-trabalhadores";

const s = criarApi();
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;
const pessoa = { id: uuid(70), nome: "Otávio Lima" };
const contas = (campos: Record<string, unknown> = {}) => ({
  data: { contas: [], executores: [], chaves: [], ...campos },
});
const daOutraPessoa = {
  id: uuid(71), programa: "claude_code", modalidade: "conta", minha: false, titular: pessoa,
  situacao: "conectada", valida_ate: null, trabalhadores: 1,
};
const programa = {
  programa: "claude_code", modalidade: "conta", saudavel: true, respondendo: true, visto_em: null,
  versao_do_programa: null, conta: null, conta_valida_ate: null,
};

beforeEach(() => {
  s.limpar();
  api.atual = s.cliente;
  papel.atual = "admin";
  modulos.atual = ["trabalhadores"];
  s.responder("get /equipe", { data: [] });
  s.responder("get /contas", contas());
});
afterEach(cleanup);

const abrirTarefa = (campos: Partial<TarefaDetalhe>) => {
  s.responder(`get /tarefas/${uuid(1)}/eventos`, { data: eventos() });
  s.responder(`get /tarefas/${uuid(1)}`, { data: detalhe(campos) });
  montar(<DetalheDaTarefa id={uuid(1)} />);
};
const abrirProposta = (campos: Partial<PropostaDetalhe>) => {
  s.responder(`get /propostas/${uuid(2)}`, { data: proposta(campos) });
  montar(<PropostaNaTela id={uuid(2)} />);
};

describe("tarefa", () => {
  it.each([
    ["limite_do_dia", /limite de execuções de hoje/, true],
    ["limite_do_mes", /limite de gasto do mês/, true],
    ["conta_de_outra_pessoa", /conta de outra pessoa/, false],
    ["teto_de_acessos", /acessos demais/, false],
  ])("na fila por %s, diz por que espera", async (motivo, frase, temLimite) => {
    abrirTarefa({ situacao: "na_fila", motivo: motivo as never });
    await screen.findByText("Ainda não começou.");
    expect(screen.getByText(frase)).toBeTruthy();
    expect(screen.queryByText(motivo)).toBeNull();
    expect(screen.queryByRole("link", { name: "Ver os limites" }) !== null).toBe(temLimite);
  });

  it.each([
    ["falhou", "sem_saldo", "A tarefa não foi concluída.", /está sem saldo\. Coloque saldo/],
    ["falhou", "codigo_do_futuro", "A tarefa não foi concluída.", /avise quem cuida do servidor/],
    ["cancelada", "tarefa_mae_cancelada", "A tarefa foi cancelada.", /principal foi cancelada\. Se ainda precisar dela, crie outra/],
    ["bloqueada", "dependencia_falhou", "Bloqueada: espera outra tarefa terminar.", /não foi concluída\. Toque em “Retomar”/],
  ])("%s por %s: diz o que houve e o que fazer", async (situacao, motivo, titulo, frase) => {
    abrirTarefa({ situacao: situacao as never, motivo: motivo as never });
    await screen.findByText(titulo);
    expect(screen.getByText(frase)).toBeTruthy();
    expect(document.body.textContent).not.toContain(motivo);
  });

  it("texto apagado é explicado uma vez, e não se comenta nem se repete a tarefa", async () => {
    abrirTarefa({ titulo: "[redigido]", pedido: "[redigido]", situacao: "cancelada", motivo: "texto_redigido", acoes_permitidas: [] });
    await screen.findByText("O texto desta tarefa foi apagado por privacidade.");
    expect(document.body.textContent).not.toContain("[redigido]");
    expect(screen.queryByText("A tarefa foi cancelada.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Virar rotina" })).toBeNull();
    expect(screen.queryByLabelText("Escrever")).toBeNull();
  });

  it("tarefa que veio de um achado mostra o achado como ele está agora", async () => {
    abrirTarefa({
      origem: "achado",
      pedido: "Prepare a correção do achado desta análise.",
      achado: { id: uuid(4), analise_id: uuid(3), titulo: "Parcelamento sem resposta", texto: "Texto lido agora.", situacao: "em_correcao" },
    });
    await screen.findByText("Texto lido agora.");
    expect(document.querySelector("p div")).toBeNull();
    expect(screen.getByRole("link", { name: "Ver a análise e as provas" }).getAttribute("href")).toBe(
      `/app/trabalhadores/analises/${uuid(3)}`,
    );
  });

  it("o período sai em dias civis: o fim guardado é o instante em que o último dia acaba", async () => {
    abrirTarefa({ de: "2026-12-14T03:00:00Z", ate: "2026-12-21T03:00:00Z" });
    const linha = (await screen.findByText("Período")).parentElement!;
    expect(linha.textContent).toMatch(/14.*20/);
    expect(linha.textContent).not.toMatch(/21/);
  });
});

describe("na fila pela conta de outra pessoa", () => {
  it("a tela diz quem conectou", async () => {
    s.responder("get /contas", contas({ contas: [daOutraPessoa] }));
    s.responder("get /equipe", {
      data: [{ id: uuid(9), nome: "Analista da loja", ativo: true, arquivado_em: null, funcoes: ["analista"], programa: "claude_code", modalidade: "conta", autonomia: 2 }],
    });
    abrirTarefa({ situacao: "na_fila", motivo: "conta_de_outra_pessoa" as never });
    await screen.findByText(/Usa a conta de Otávio Lima\. Só quem conectou a conta pode pedir tarefas.*passar a tarefa para outro trabalhador/);
  });
});

describe("contribuir com o sistema", () => {
  it("quem faz é a pessoa: não espera a fila, não pede ajuste e não fala em trabalhador", async () => {
    abrirTarefa({ tipo: "contribuir", situacao: "na_fila", motivo: "limite_do_dia" as never, trabalhador: null, acoes_permitidas: ["pausar", "cancelar"] });
    await screen.findByText("Com você");
    expect(screen.queryByText("Na fila")).toBeNull();
    expect(screen.queryByText("Ainda não começou.")).toBeNull();
    expect(screen.queryByText("Autonomia")).toBeNull();
    expect(screen.queryByRole("button", { name: "Pausar" })).toBeNull();
    expect(screen.queryByLabelText("O que fazer com o texto")).toBeNull();
    expect(document.body.textContent).not.toContain("Pedir ajuste");

    s.responder(`post /tarefas/${uuid(1)}/comentarios`, { data: {} });
    fireEvent.change(screen.getByLabelText("Escrever"), { target: { value: "Vou fazer amanhã." } });
    fireEvent.click(botao("Enviar"));
    await waitFor(() => expect(s.enviadas("post")).toHaveLength(1));
    expect(s.enviadas("post")[0]!.corpo).toMatchObject({ tipo: "comentario", texto: "Vou fazer amanhã." });
  });

  it("nasce sem equipe: nada pede contratação, e o pedido vai sem trabalhador", async () => {
    s.responder("post /tarefas", { data: { id: uuid(1) } });
    montar(<NovaTarefa inicial={{ tipo: "contribuir" }} />);
    fireEvent.change(await screen.findByLabelText("O que você quer que a equipe faça?"), { target: { value: "Ordenar a lista por prazo." } });
    expect(screen.queryByText("Sua equipe ainda não tem ninguém ligado.")).toBeNull();
    expect(screen.queryByLabelText("Quem faz")).toBeNull();
    fireEvent.click(botao("Criar tarefa"));
    await waitFor(() => expect(s.enviadas("post", "/tarefas")).toHaveLength(1));
    expect(s.enviadas("post", "/tarefas")[0]!.corpo).toMatchObject({ tipo: "contribuir", trabalhador_id: null });
  });

  it("administrador baixa o pedido e traz o resultado no formato da rota", async () => {
    const clique = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    abrirTarefa({ tipo: "contribuir", situacao: "na_fila", trabalhador: null });
    s.responder(`get /contribuicoes/${uuid(1)}/pedido`, { data: { nome: "pedido-1.md", conteudo: "# Pedido" } });
    s.responder(`post /contribuicoes/${uuid(1)}/resultado`, { data: { entrega_id: uuid(30) } });
    fireEvent.click(await screen.findByRole("button", { name: "Baixar o pedido" }));
    await screen.findByText(/preparar pedido-1\.md$/);
    expect(clique).toHaveBeenCalledTimes(1);

    fireEvent.click(botao("Guardar o resultado"));
    await screen.findByText("Cole o texto inteiro do arquivo de pesquisa.");
    expect(s.enviadas("post")).toHaveLength(0);

    fireEvent.change(screen.getByLabelText("Pesquisa (arquivo pesquisa.md)"), {
      target: { value: "Ainda não existe nada parecido no projeto; a mudança cabe em um arquivo." },
    });
    fireEvent.click(botao("Guardar o resultado"));
    await waitFor(() => expect(s.enviadas("post", `/contribuicoes/${uuid(1)}/resultado`)).toHaveLength(1));
    expect(Object.keys(s.enviadas("post")[0]!.corpo as object)).toEqual(["pesquisa"]);
    clique.mockRestore();
  });

  it("gerente lê quem pode fazer, sem botão que seria recusado", async () => {
    papel.atual = "manager";
    abrirTarefa({ tipo: "contribuir", situacao: "na_fila" });
    await screen.findByText("Esta melhoria é preparada fora do sistema.");
    expect(screen.queryByRole("button", { name: "Baixar o pedido" })).toBeNull();
    cleanup();
    montar(<NovaTarefa inicial={{}} />);
    await screen.findByLabelText("O que você quer que a equipe faça?");
    expect(screen.queryByText("Melhorar o próprio sistema")).toBeNull();
  });
});

describe("contas", () => {
  it("ligar o login pede o código do servidor e manda sem espaços nem traços", async () => {
    s.responder("get /configuracao", {
      data: { ativa: true, execucoes_por_dia: 6, custo_por_mes_centavos: 1000, espera_longa_minutos: 60, espera_longa_por_canal: {}, espera_so_no_horario: false, uso: { execucoes_hoje: 0, custo_no_mes_microdolares: null } },
    });
    s.responder("get /contas", contas({ executores: [programa] }));
    s.responder("post /contas", { data: { id: uuid(91) } });
    montar(<Configuracao />);
    const codigo = await screen.findByLabelText("Código do servidor");
    fireEvent.click(screen.getByRole("checkbox", { name: /^(Entendo|Esta conta)/ }));
    fireEvent.change(codigo, { target: { value: "abc12" } });
    fireEvent.click(botao("Conectar conta"));
    await screen.findByText("O código tem 10 letras e números. Confira se faltou algum.");
    expect(s.enviadas("post")).toHaveLength(0);

    fireEvent.change(codigo, { target: { value: "abcde-23456" } });
    fireEvent.click(botao("Conectar conta"));
    await waitFor(() => expect(s.enviadas("post", "/contas")).toHaveLength(1));
    expect(s.enviadas("post", "/contas")[0]!.corpo).toEqual({
      programa: "claude_code", modalidade: "conta", codigo: "ABCDE23456", ciente: true,
    });
  });

  it("trabalhador com a conta de outra pessoa aparece, explicado, e não pode ser escolhido", async () => {
    s.responder("get /contas", contas({ contas: [daOutraPessoa] }));
    s.responder("get /equipe", {
      data: [{ id: uuid(9), nome: "Analista da loja", ativo: true, arquivado_em: null, funcoes: ["analista"], programa: "claude_code", modalidade: "conta", autonomia: 2 }],
    });
    montar(<NovaTarefa inicial={{}} />);
    const opcao = (await screen.findByRole("option", {
      name: "Analista da loja (usa a conta de Otávio Lima)",
    })) as HTMLOptionElement;
    expect(opcao.disabled).toBe(true);
  });
});

describe("proposta", () => {
  it("quando algo muda depois da aprovação, mostra o quê e leva à proposta nova", async () => {
    abrirProposta({ situacao: "aprovada" });
    s.responder(
      `post /propostas/${uuid(2)}/aplicar`,
      new ApiError(409, "trabalhadores_proposta_mudou", {
        diferencas: [{ onde: "efeitos", codigo: "agente_da_etapa", antes: null, depois: 4 }],
        nova_proposta_id: uuid(20),
      }, "r", "Algo mudou depois da aprovação."),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Aplicar agora" }));
    const levar = await screen.findByRole("link", { name: "Ver a proposta atualizada" });
    expect(levar.getAttribute("href")).toBe(`/app/trabalhadores/propostas/${uuid(20)}`);
    expect(screen.getByText("Antes: não acontecia. Agora: 4.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("agente_da_etapa");
  });

  it("sugestão sem tarefa e sem prazo abre, e não oferece o que a rota recusa", async () => {
    abrirProposta({ tarefa_id: null, valida_ate: null, origem: "melhoria_da_ia" });
    await screen.findByText("Sem prazo");
    expect(screen.queryByText("Ver a tarefa que preparou isto")).toBeNull();
    expect(screen.queryByRole("button", { name: "Pedir ajuste" })).toBeNull();
    expect(botao("Aprovar e aplicar").disabled).toBe(false);
  });

  it("item que o servidor já deixou de fora mostra o motivo e não entra na conta", async () => {
    const [um, dois, tres] = [0, 1, 2].map((n) => ({ ...proposta().itens[0]!, id: uuid(80 + n), alvo_rotulo: `Negócio ${n + 1}` }));
    abrirProposta({ itens: [um!, dois!, { ...tres!, situacao: "pulado", motivo: "pediu_para_nao_receber" }] });
    await screen.findByText("O cliente pediu para não receber mensagens.");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByRole("checkbox", { name: "Negócio 1" }));
    expect(botao("Aprovar e aplicar 1 de 2").disabled).toBe(false);
  });

  it("melhoria de instrução vai para um agente só: os outros seguem como excluídos", async () => {
    const itens = proposta().itens.map((i, n) => ({ ...i, alvo_tipo: "agente", alvo_rotulo: `Agente ${n + 1}`, acao: "alterar" }));
    abrirProposta({ tarefa_id: null, valida_ate: null, origem: "melhoria_da_ia", operacao: "agente.alterar", itens });
    s.responder(`post /propostas/${uuid(2)}/decidir`, { data: { id: uuid(2), situacao: "aplicada", aplicados: 1, pendentes: 0, incertos: 0 } });
    await screen.findByText("Escolha um agente para aprovar.");
    expect(botao("Aprovar e aplicar").disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Agente 2/ }));
    fireEvent.click(botao("Aprovar e aplicar"));
    await waitFor(() => expect(s.enviadas("post", `/propostas/${uuid(2)}/decidir`)).toHaveLength(1));
    expect(s.enviadas("post")[0]!.corpo).toMatchObject({ decisao: "aprovar", excluidos: [itens[0]!.id] });
    // A sugestão já entra na decisão: aplicar de novo seria recusado.
    expect(s.enviadas("post", `/propostas/${uuid(2)}/aplicar`)).toHaveLength(0);
  });
});

describe("melhoria segurada por uma pergunta que não pode piorar", () => {
  it("o agente segurado diz por quê e leva ao teste; o outro não diz nada", async () => {
    const itens = proposta().itens.map((i, n) => ({
      ...i, alvo_tipo: "agente", alvo_rotulo: `Agente ${n + 1}`, acao: "publicar",
      segura: n === 0 ? { motivo: "ensaio_piorou_caso_protegido" as const, ensaio_id: uuid(60) } : null,
    }));
    abrirProposta({ tarefa_id: null, valida_ate: null, origem: "melhoria_da_ia", operacao: "agente.alterar", itens });
    await screen.findByText("Uma pergunta que não pode piorar piorou em um teste deste agente.");
    screen.getByText(/um administrador precisa abrir o teste e liberar a pergunta/);
    expect(screen.getAllByRole("link", { name: "Abrir o teste" }).map((l) => l.getAttribute("href"))).toEqual([`/app/trabalhadores/ensaios/${uuid(60)}`]);
  });
});

describe("portas em outras telas", () => {
  it("o relatório do dia abre a investigação com o mesmo dia, ligada a ele", () => {
    montar(<PedirAEquipe de="relatorio" relatorio={{ id: uuid(40), dia: "2026-12-20" }} />);
    const href = screen.getByRole("link").getAttribute("href")!;
    const campos = Object.fromEntries(new URL(href, "http://x").searchParams);
    expect(campos).toMatchObject({ tipo: "investigar", de: "2026-12-20", ate: "2026-12-20", vinculo: "relatorio_do_dia", alvo: uuid(40) });
  });

  it("some para quem atende e com o módulo desligado", () => {
    papel.atual = "agent";
    montar(<PedirAEquipe de="agenda" />);
    papel.atual = "admin";
    modulos.atual = [];
    montar(<PedirAEquipe de="agenda" />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a pergunta feita ao Assistente chega escrita na tarefa nova, uma vez só", async () => {
    pedidoEmMaos.texto = "Por que as vendas caíram?";
    montar(<NovaTarefa inicial={{}} />);
    const campo = (await screen.findByLabelText("O que você quer que a equipe faça?")) as HTMLTextAreaElement;
    expect(campo.value).toBe("Por que as vendas caíram?");
    expect(pedidoEmMaos.texto).toBe("");
  });
});

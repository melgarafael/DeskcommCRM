import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import type { CampoDeProposta, ItemDaProposta } from "@/lib/trabalhadores/respostas";

const { api, papel, push } = vi.hoisted(() => ({ push: vi.fn(), api: { atual: {} as Record<string, unknown> }, papel: { atual: "admin" } }));
vi.mock("@/lib/api/client", () => ({ apiClient: new Proxy({}, { get: (_, m: string) => api.atual[m] }) }));
vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => ({ activeOrg: { orgId: "o1", timezone: "America/Sao_Paulo", role: papel.atual } }) }));
const { avisos } = vi.hoisted(() => ({ avisos: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: avisos, warning: avisos, success: vi.fn(), info: vi.fn() } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));

import { PropostaNaTela } from "@/components/trabalhadores/PropostaNaTela";
import { situacaoNaTela } from "@/components/trabalhadores/rotulos";

import { criarApi, montar, proposta, uuid } from "./helpers/tela-de-trabalhadores";

const servidor = criarApi();
const ID = uuid(2);
const caminho = `/propostas/${ID}`;
const andamento = (situacao: string) => ({ data: { id: ID, situacao, aplicados: 0, pendentes: 2, incertos: 0 } });
const botao = (nome: string | RegExp) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;

beforeEach(() => {
  servidor.limpar();
  avisos.mockReset();
  papel.atual = "admin";
  api.atual = servidor.cliente;
  servidor.responder(`get ${caminho}`, { data: proposta() });
  servidor.responder(`post ${caminho}/decidir`, andamento("aprovada"));
  servidor.responder(`post ${caminho}/aplicar`, andamento("aplicando"));
});
afterEach(cleanup);

describe("a pessoa decide sobre o que viu", () => {
  it("aprovar manda a impressão da tela e depois aplica", async () => {
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Aprovar e aplicar" }));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/aplicar`)).toHaveLength(1));
    expect(servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo).toEqual({
      impressao: "impressao-da-primeira-versao",
      decisao: "aprovar",
      excluidos: [],
    });
  });

  it("se a proposta muda enquanto a tela está aberta, nada pode ser decidido até abrir a versão nova", async () => {
    const { qc } = montar(<PropostaNaTela id={ID} />);
    await screen.findByRole("button", { name: "Aprovar e aplicar" });
    const nova = proposta({ impressao: "impressao-da-segunda-versao", titulo: "Outra coisa" });
    servidor.responder(`get ${caminho}`, { data: nova });
    await act(() => qc.invalidateQueries());

    await screen.findByText("A proposta mudou depois que você abriu.");
    // A tela continua mostrando o que a pessoa leu.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Tarefas para negócios parados");
    expect(botao("Aprovar e aplicar").disabled).toBe(true);
    expect(botao("Rejeitar").disabled).toBe(true);
    fireEvent.click(botao("Aprovar e aplicar"));
    expect(servidor.enviadas("post")).toHaveLength(0);

    fireEvent.click(botao("Ver a versão atual"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Outra coisa");
    fireEvent.click(botao("Aprovar e aplicar"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/decidir`)).toHaveLength(1));
    expect(servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo).toMatchObject({
      impressao: "impressao-da-segunda-versao",
    });
  });

  it("item desmarcado vai como excluído, e sem nenhum marcado não se aprova", async () => {
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByLabelText("Negócio 10"));
    fireEvent.click(botao("Aprovar e aplicar 1 de 2"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/decidir`)).toHaveLength(1));
    expect(servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo).toMatchObject({ excluidos: [uuid(10)] });
  });

  it("todos desmarcados: aprovar fica parado", async () => {
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByLabelText("Negócio 10"));
    fireEvent.click(screen.getByLabelText("Negócio 11"));
    expect(botao(/^Aprovar e aplicar/).disabled).toBe(true);
  });

  it("decisão recusada pelo servidor não aplica nada", async () => {
    servidor.responder(`post ${caminho}/decidir`, new ApiError(409, "conflict", undefined, "r", "mudou"));
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Aprovar e aplicar" }));
    await waitFor(() => expect(servidor.enviadas("get", caminho).length).toBeGreaterThan(1));
    expect(servidor.enviadas("post", `${caminho}/aplicar`)).toHaveLength(0);
  });
});

describe("um lote do mesmo tipo", () => {
  const TITULO_LONGO = "Confira a proposta enviada. ".repeat(10).trim();
  const lote = (n: number, campos: (i: number) => Partial<ItemDaProposta> = () => ({})): ItemDaProposta[] =>
    Array.from({ length: n }, (_, i) => ({
      ...proposta().itens[0]!,
      id: uuid(1000 + i),
      ordem: i,
      alvo_id: uuid(3000 + i),
      alvo_rotulo: `Orçamento ${i + 1}`,
      antes: { etapa_id: "Enviado", responsavel_id: null },
      depois: { titulo: "Ligar para retomar", responsavel_id: null },
      ...campos(i),
    }));
  const abrir = async (itens: ItemDaProposta[], mais = {}) => {
    servidor.responder(`get ${caminho}`, { data: proposta({ itens, ...mais }) });
    montar(<PropostaNaTela id={ID} />);
    return screen.findByRole("region", { name: "O que muda" });
  };
  const linhas = () => within(screen.getByRole("list", { name: "O que muda em cada um" })).getAllByRole("listitem");

  it.each([28, 200])("%i negócios: o que é igual aparece uma vez, e cada um vira uma linha", async (n) => {
    const muda = await abrir(lote(n));
    expect(within(muda).getByRole("heading", { name: `Em todos os ${n} negócios` })).toBeTruthy();
    expect(within(muda).getAllByText("Ligar para retomar")).toHaveLength(1);
    expect(within(muda).getAllByRole("checkbox")).toHaveLength(n);
    expect(linhas().map((l) => l.textContent)).toEqual(Array.from({ length: n }, (_, i) => `Orçamento ${i + 1}`));
    // O que a mudança não toca não é dito como se fosse apagado.
    expect(within(muda).getByText("Etapa, como estava: Enviado")).toBeTruthy();
  });

  it("as consequências contam só os marcados", async () => {
    const aviso = (quantidade: number) => ({ classe: "aviso_interno" as const, descricao: "tarefa_para_a_equipe", quantidade });
    const cobranca = { classe: "dispara_automacao" as const, descricao: "cria_cobranca_mensal", quantidade: 1 };
    await abrir(lote(30, (i) => ({ efeitos: i === 0 ? [aviso(1), cobranca] : [aviso(1)] })), { efeitos: [aviso(30), cobranca] });
    const quantidades = () => within(screen.getByRole("region", { name: "Consequências" })).queryAllByText(/^Quantidade/).map((x) => x.textContent);
    expect(quantidades()).toEqual(["Quantidade: 30", "Quantidade: 1"]);
    fireEvent.click(screen.getByLabelText("Orçamento 1"));
    // Só o primeiro criava cobrança.
    expect(quantidades()).toEqual(["Quantidade: 29"]);
    fireEvent.click(botao("Desmarcar todos"));
    expect(quantidades()).toEqual([]);
    screen.getByText("Nenhum item marcado: nada vai mudar.");
    fireEvent.click(botao("Marcar todos"));
    expect(quantidades()).toEqual(["Quantidade: 30", "Quantidade: 1"]);
  });

  it("duas regras do mesmo tipo ficam em linhas separadas ao desmarcar, também com o mesmo nome", async () => {
    const regra = (n: number, quantidade: number, origem: string) => ({
      classe: "dispara_automacao" as const, descricao: "regra_da_etapa", quantidade, origem, origem_id: uuid(7000 + n),
    });
    for (const [um, dois] of [["Regra A", "Regra B"], ["Regra igual", "Regra igual"]] as const) {
      const efeitos = (quantidade: number) => [regra(1, quantidade, um), regra(2, quantidade, dois)];
      await abrir(lote(30, () => ({ efeitos: efeitos(1) })), { efeitos: efeitos(30) });
      fireEvent.click(screen.getByLabelText("Orçamento 1"));
      expect(within(screen.getByRole("region", { name: "Consequências" })).queryAllByText(/^Quantidade/).map((x) => x.textContent)).toEqual(["Quantidade: 29", "Quantidade: 29"]);
      cleanup();
    }
  });

  it("o que ficou pela metade diz o que sobrou e abre para conferir", async () => {
    const etapa = { ...proposta().itens[0]!, alvo_tipo: "etapa", alvo_id: null, alvo_rotulo: null, situacao: "recusado" as const, motivo: "ficou_pela_metade", feito: { tipo: "etapa", id: uuid(8000), funil_id: uuid(8001) } };
    await abrir([etapa], { situacao: "aplicada_em_parte" });
    screen.getByText("A etapa existe, mas sem todos os ajustes pedidos.");
    expect(screen.getByRole("link", { name: "Abrir o funil" }).getAttribute("href")).toBe(`/app/pipelines/${uuid(8001)}`);
  });

  it("quando não dá para saber, a tela diz isso, abre para conferir e não oferece desfazer", async () => {
    const item = { ...proposta().itens[0]!, alvo_tipo: "fluxo_de_retorno", alvo_rotulo: "Retomar", situacao: "incerto" as const, motivo: "nao_da_para_saber", feito: { tipo: "fluxo_de_retorno", id: uuid(8000), funil_id: null } };
    await abrir([item], { situacao: "aplicada_em_parte", itens_com_efeito: 1, itens_sem_confirmacao: 1 });
    expect(screen.getAllByText("Sem confirmação")).toHaveLength(2);
    screen.getByText(/Não dá para saber se esta mudança está valendo\. Abra e confira/);
    expect(screen.getByRole("link", { name: /Abrir o retorno/ }).getAttribute("href")).toBe(`/app/ai/followups/${uuid(8000)}`);
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/Aplicada|Desfeita|Recusado/);
  });

  it.each([[0, 0, "Desfeita"], [1, 1, "Sem confirmação"], [1, 0, "Aplicada em parte"]])("o resto desfeito, com %i valendo e %i sem confirmação: %s", (itens_com_efeito, itens_sem_confirmacao, rotulo) => {
    expect(situacaoNaTela({ situacao: "revertida", itens_com_efeito, itens_sem_confirmacao }).rotulo).toBe(rotulo);
  });

  it("com os dados apagados, duas regras do mesmo tipo seguem separadas também com um item de fora", async () => {
    const regra = (n: number, quantidade: number) => ({ classe: "dispara_automacao" as const, descricao: "regra_da_etapa", quantidade, origem_id: uuid(7000 + n) });
    const itens = lote(3, (i) => ({ efeitos: [regra(1, 1), regra(2, 1)], situacao: i === 0 ? "excluido" : "aplicado" }));
    await abrir(itens, { situacao: "aplicada", efeitos: [regra(1, 3), regra(2, 3)] });
    expect(screen.getAllByText(/^Quantidade/).map((x) => x.textContent)).toEqual(["Quantidade: 2", "Quantidade: 2"]);
  });

  it("depois da decisão, o item deixado de fora não entra na conta", async () => {
    const efeito = { classe: "aviso_interno" as const, descricao: "tarefa_para_a_equipe", quantidade: 1 };
    const itens = lote(3, (i) => ({ efeitos: [efeito], situacao: i === 0 ? "excluido" : "aplicado" }));
    await abrir(itens, { situacao: "aplicada", efeitos: [{ ...efeito, quantidade: 3 }] });
    screen.getByText("Quantidade: 2");
  });

  it("o que difere aparece na linha e fica ligado à caixa; o que não cabe avisa que é preciso abrir", async () => {
    await abrir(
      lote(4, (i) => ({
        antes: { etapa_id: i === 1 ? "Novo" : "Enviado", responsavel_id: null },
        depois: { titulo: i === 3 ? TITULO_LONGO : "Ligar para retomar", responsavel_id: i === 2 ? "Marina" : null },
      })),
    );
    expect(linhas()[1]!.textContent).toContain("Etapa, como estava: Novo");
    expect(linhas()[2]!.textContent).toContain("Responsável: de Ninguém para Marina");
    expect(linhas()[3]!.textContent).toContain("Título: abra para ver");
    expect(linhas()[3]!.textContent).not.toContain("Confira a proposta");
    const caixa = screen.getByRole("checkbox", { name: "Orçamento 3" });
    expect(document.getElementById(caixa.getAttribute("aria-describedby")!)!.textContent).toContain("de Ninguém para Marina");
    // Quem é como a maioria não repete nada; e o que não é de todos não é dito como sendo de todos.
    expect(linhas()[0]!.textContent).toBe("Orçamento 1");
    const maioria = screen.getByRole("heading", { name: /^Na maioria deles/ }).parentElement!;
    expect(maioria.textContent).toContain("Ligar para retomar");
    expect(maioria.textContent).toContain("Etapa, como estava: Enviado");
    expect(maioria.parentElement!.textContent).not.toMatch(/Marina|Novo/);

    const abre = botao("Antes e depois de Orçamento 4");
    expect(abre.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(abre);
    expect(abre.getAttribute("aria-expanded")).toBe("true");
    expect(within(linhas()[3]!).getByText(TITULO_LONGO)).toBeTruthy();
    expect(within(linhas()[3]!).getByText("Etapa")).toBeTruthy();
  });

  it("o que é igual em todos e não cabe em uma linha vai inteiro no alto, onde não há o que abrir", async () => {
    const muda = await abrir(lote(3, () => ({ antes: { texto: TITULO_LONGO } })));
    expect(within(muda).getAllByText(TITULO_LONGO)).toHaveLength(1);
    expect(muda.textContent).not.toContain("abra para ver");
  });

  it("contato e posição na fila ficam no detalhe de cada um, e a posição começa em 1", async () => {
    const muda = await abrir(
      lote(3, (i) => ({ acao: "inscrever", antes: null, depois: { fluxo_id: "Retorno de orçamento", contato_id: `Cliente ${"ABC"[i]}`, vaga: i } })),
    );
    expect(linhas().map((l) => l.textContent)).toEqual(["Orçamento 1", "Orçamento 2", "Orçamento 3"]);
    expect(muda.textContent).not.toMatch(/Contato|Posição/);
    fireEvent.click(botao("Antes e depois de Orçamento 1"));
    expect(linhas()[0]!.textContent).toContain("Cliente A");
    expect(linhas()[0]!.textContent).toMatch(/Posição na fila de envio1$/);
  });

  it("campo que falta em um dos itens não é dado como igual em todos", async () => {
    await abrir(lote(3, (i) => (i === 2 ? { depois: { titulo: "Ligar para retomar", responsavel_id: null, vence_em: null } } : {})));
    expect(linhas()[2]!.textContent).toContain("Prazo: Sem prazo");
    expect(linhas()[0]!.textContent).toBe("Orçamento 1");
  });

  it("sem maioria, cada um mostra o seu; quem não tem o que a maioria tem diz isso", async () => {
    await abrir(lote(3, (i) => ({ antes: null, depois: { titulo: "ABC"[i]!, ...(i === 2 ? {} : { vence_em: "2026-12-30" }) } })));
    expect(linhas().map((l) => l.textContent)).toEqual([
      "Orçamento 1Título: A",
      "Orçamento 2Título: B",
      "Orçamento 3Título: CPrazo: não faz parte desta mudança",
    ]);
  });

  it("quem ficou de fora tem grupo próprio, com o motivo, sem caixa e fora da conta", async () => {
    await abrir(lote(5, (i) => (i > 2 ? { situacao: "pulado", motivo: i === 3 ? "pediu_para_nao_receber" : "encerrado", depois: { titulo: "Outra" } } : {})));
    expect(screen.getByRole("heading", { name: "Em todos os 3 negócios" })).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    const fora = screen.getByRole("region", { name: "Ficaram de fora" });
    expect(within(fora).getAllByRole("listitem")).toHaveLength(2);
    expect(within(fora).getByText("O cliente pediu para não receber mensagens.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "2 ficaram de fora. Ver os motivos" }).getAttribute("href")).toBe(`#${fora.id}`);
  });

  it("desmarcar todos, escolher um e aprovar manda os outros como excluídos; marcar todos volta", async () => {
    await abrir(lote(28));
    fireEvent.click(botao("Desmarcar todos"));
    expect(screen.getByText("0 de 28 marcados")).toBeTruthy();
    expect(botao(/^Aprovar e aplicar/).disabled).toBe(true);
    fireEvent.click(botao("Marcar todos"));
    expect(botao("Aprovar e aplicar").disabled).toBe(false);
    fireEvent.click(botao("Desmarcar todos"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Orçamento 5" }));
    fireEvent.click(botao("Aprovar e aplicar 1 de 28"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/decidir`)).toHaveLength(1));
    const { excluidos } = servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo as { excluidos: string[] };
    expect(excluidos).toHaveLength(27);
    expect(excluidos).not.toContain(uuid(1004));
  });

  it("sem nome, a posição distingue um do outro", async () => {
    await abrir(lote(2, () => ({ alvo_rotulo: null })));
    expect(screen.getAllByRole("checkbox").map((c) => (c as HTMLInputElement).labels![0]!.textContent)).toEqual(["Negócio (1)", "Negócio (2)"]);
  });

  it("um item só, ou itens de tipos diferentes, seguem com o antes e depois abertos", async () => {
    await abrir(lote(1));
    expect(screen.getByText("Ligar para retomar")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Em todos/ })).toBeNull();
    cleanup();
    await abrir(lote(2, (i) => (i === 1 ? { alvo_tipo: "funil", acao: "criar", antes: null, depois: { nome: "Pacientes" } } : {})));
    expect(screen.getByText("Ligar para retomar")).toBeTruthy();
    expect(screen.getByText("Pacientes")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: /^Em todos/ })).toBeNull();
  });
});

describe("colocar clientes em uma sequência", () => {
  const numero = { id: uuid(70), nome: "Loja Centro", telefone: null, conectado: true, so_modelo_apos_24h: false, mudou: false };
  const no = (id: string, type: string, config: CampoDeProposta) => ({ id, type, label: id, position: { x: 0, y: 0 }, config });
  const sequencia = {
    fluxo_id: uuid(60),
    grafo: {
      nodes: [no("i", "trigger", {}), no("a", "action", { mode: "text", body: "Oi! Ainda faz sentido?" }), no("f", "end", { outcome: "exhausted" })],
      edges: [["i", "a"], ["a", "f"]].map(([source, target], n) => ({ id: `l${n}`, source: source!, target: target!, priority: 0, condition: { type: "always" } })),
    },
    modelos: {}, estado_dos_modelos: "iguais" as const, apresentacao: null, numeros: [numero],
  };
  const inscrever = proposta().itens.map((i) => ({ ...i, acao: "inscrever", depois: { canal_id: numero.id }, antes: { numero_telefone: null, numero_conectado: true } }));

  it("o texto e o número aparecem antes da lista e do botão, e a conta segue os marcados", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "negocios.inscrever", itens: inscrever, sequencia }) });
    montar(<PropostaNaTela id={ID} />);
    const quadro = await screen.findByRole("region", { name: "O que o cliente vai receber" });
    expect(within(quadro).getByText("Oi! Ainda faz sentido?")).toBeTruthy();
    expect(quadro.textContent).toContain("Loja Centro (2 clientes)");
    const antes = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(quadro.compareDocumentPosition(screen.getByRole("list", { name: "O que muda em cada um" })) & antes).toBeTruthy();
    expect(quadro.compareDocumentPosition(botao("Aprovar e aplicar")) & antes).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Negócio 10"));
    expect(quadro.textContent).toContain("Loja Centro (1 cliente)");
  });

  it("nas outras propostas o quadro não existe", async () => {
    montar(<PropostaNaTela id={ID} />);
    await screen.findByRole("region", { name: "O que muda" });
    expect(screen.queryByRole("region", { name: "O que o cliente vai receber" })).toBeNull();
  });
});

describe("tudo o que será gravado aparece em palavras", () => {
  const abrir = async (depois: ItemDaProposta["depois"]) => {
    servidor.responder(`get ${caminho}`, { data: proposta({ itens: [{ ...proposta().itens[0]!, depois }] }) });
    montar(<PropostaNaTela id={ID} />);
    return (await screen.findByRole("region", { name: "O que muda" })).textContent!;
  };

  it("tarefa e mudança de etapa: descrição, prioridade, nota e motivos", async () => {
    const texto = await abrir({
      descricao: "Pergunte se a proposta chegou.",
      prioridade: "urgent",
      nota: "Combinado com a equipe",
      motivo_da_perda: "no_response",
      motivo_do_ganho: "Indicação",
    });
    for (const visto of [
      "Descrição", "Pergunte se a proposta chegou.", "Prioridade", "Urgente", "Nota no histórico do negócio", "Combinado com a equipe",
      "Motivo da perda", "Sem resposta do cliente", "Motivo do ganho", "Indicação",
    ]) expect(texto).toContain(visto);
    expect(texto).not.toMatch(/urgent(?!e)|no_response|Outro ajuste/);
  });

  it("motivo de perda que a empresa cadastrou aparece como ela escreveu", async () => {
    expect(await abrir({ motivo_da_perda: "Fechou com outra clínica" })).toContain("Fechou com outra clínica");
  });

  it("o ritmo de envio é uma frase, e o que vier a mais nele também aparece", async () => {
    const ritmo = { por_dia: 20, hora_inicio: 10, hora_fim: 18, fuso: "America/Sao_Paulo" };
    expect(await abrir({ ritmo })).toContain("Até 20 por dia em cada número, das 10h às 18h, no horário de São Paulo (Brasil)");
    cleanup();
    const texto = await abrir({ ritmo: { ...ritmo, pausa_no_domingo: true } });
    expect(texto).toContain("Envios por dia em cada número20");
    expect(texto).toContain("Outro ajuste (pausa no domingo)Sim");
  });

  it("agendamento e voz do agente: onde acontece, categoria e quando responde em áudio", async () => {
    const texto = await abrir({
      category: "vistoria",
      location_kind: "in_person",
      voz_quando: "espelhar",
      inbound_debounce_ms: 7500,
      trigger_config: { concurrency: "one_per_contact", filters: { business_hours: { timezone: "America/Sao_Paulo", weekdays: [1] } } },
    });
    for (const visto of [
      "Vistoria", "Presencial", "Só quando o cliente mandar áudio", "7,5 s", "Uma de cada vez para cada cliente",
      "São Paulo (Brasil)", "segunda-feira",
    ]) expect(texto).toContain(visto);
    expect(texto).not.toMatch(/vistoria|in_person|espelhar|one_per|America\/|Outro ajuste/);
  });

  it("código que esta tela ainda não conhece é dito, e não passa por palavra", async () => {
    expect(await abrir({ location_kind: "holograma" })).toContain("Opção que esta tela ainda não conhece (holograma)");
  });

  it("os passos do retorno mostram tudo o que gravam e para onde cada caminho segue", async () => {
    const no = (id: string, type: string, config: CampoDeProposta) => ({ id, type, label: `Passo ${id.slice(1)}`, position: { x: 0, y: 0 }, config });
    const liga = (id: string, source: string, target: string, condition: CampoDeProposta = { type: "always" }) => ({
      id, source, target, condition, priority: 0,
    });
    const texto = await abrir({
      grafo: {
        nodes: [
          no("n1", "trigger", {}),
          no("n2", "wait", { mode: "fixed", duration_ms: 7_200_000 }),
          no("n3", "action", { mode: "text", body: "Oi, tudo bem?", variacoes: ["Olá! Conseguiu ver?"] }),
          no("n4", "condition", { combinator: "and", checks: [{ field: "steps_taken", op: "gte", value: 2 }] }),
          no("n5", "end", { outcome: "converted" }),
          no("n6", "end", { outcome: "exhausted" }),
        ],
        edges: [
          liga("e1", "n1", "n2"), liga("e2", "n2", "n3"), liga("e3", "n3", "n4"),
          liga("e4", "n4", "n5", { type: "cond_result", value: true }), liga("e5", "n4", "n6", { type: "cond_result", value: false }),
        ],
        settings: { expira_em_horas: 48 },
      },
    });
    for (const visto of [
      "Aguardar: Passo 2", "Tempo fixo", "2 h 0 min", "Oi, tudo bem?", "Outras formas de dizer", "Olá! Conseguiu ver?", "O fluxo já deu pelo menos 2 passos",
      "Sim: Segue para passo 5", "Não: Segue para passo 6", "Deu certo", "Acabou sem resultado", "Encerra sem resposta depois de, em horas",
    ]) expect(texto).toContain(visto);
    expect(texto).not.toMatch(/steps_taken|gte|converted|exhausted|fixed|Outro ajuste|\bn\d\b/);
  });

  it("retorno comum não mostra quantas vezes repete a pergunta, que só vale em roteiro", async () => {
    const no = (id: string, type: string, config: CampoDeProposta) => ({ id, type, label: "Passo", position: { x: 0, y: 0 }, config });
    const grafo = (settings: CampoDeProposta) => ({
      grafo: {
        nodes: [no("n1", "trigger", {}), no("n2", "end", { outcome: "exhausted" })],
        edges: [{ id: "e1", source: "n1", target: "n2", condition: { type: "always" }, priority: 0 }],
        settings,
      },
    });
    for (const settings of [{}, { max_tentativas_pergunta: 3 }] as CampoDeProposta[]) {
      const texto = await abrir(grafo(settings));
      expect(texto).toContain("Acabou sem resultado");
      expect(texto).not.toMatch(/repete a pergunta|Ajustes do retorno/);
      cleanup();
    }
    const texto = await abrir(grafo({ max_tentativas_pergunta: 3, somente_interno: true }));
    expect(texto).toContain("Só para a equipe, sem falar com o clienteSim");
    expect(texto).not.toContain("repete a pergunta");
  });

  it("dois campos que a tela não conhece aparecem, cada um com o seu nome", async () => {
    const texto = await abrir({ cor_do_cartao: "azul", canal_de_origem: "indicação" });
    expect(texto).toContain("Outro ajuste (cor do cartao)");
    expect(texto).toContain("azul");
    expect(texto).toContain("Outro ajuste (canal de origem)");
    expect(texto).toContain("indicação");
  });
});

describe("o que é padrão do sistema fica recolhido, contado e depois do que foi pedido", () => {
  const abrir = async (itens: Partial<ItemDaProposta>[], mais = {}) => {
    servidor.responder(`get ${caminho}`, {
      data: proposta({ itens: itens.map((i, n) => ({ ...proposta().itens[0]!, id: uuid(500 + n), alvo_id: null, alvo_rotulo: null, acao: "criar", ...i })), ...mais }),
    });
    montar(<PropostaNaTela id={ID} />);
    return screen.findByRole("region", { name: "O que muda" });
  };
  const bloco = (dentroDe: HTMLElement) => dentroDe.querySelector("details")!;
  const TIPO = {
    name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person", description: null, location_details: null,
    slot_interval_minutes: null, default_owner_user_id: null, requires_confirmation: false, buffer_before_minutes: 0, buffer_after_minutes: 0,
    minimum_notice_minutes: 30, booking_window_days: 60, levar_dados_do_negocio: false, default_price_cents: null, is_active: false,
    reminder_enabled: false, reminder_email_enabled: false, reminder_channel_session_id: null, reminder_meta_template_id: null,
    reminder_minutes_before: 1440, reminder_extra_offsets_minutes: [],
  };

  it("tipo de agendamento: o pedido e os avisos à vista; o resto no bloco, que diz quantos são", async () => {
    const efeitos = [{ classe: "muda_atendimento_da_ia" as const, descricao: "tipo_passa_a_ser_oferecido", quantidade: 1 }];
    const muda = await abrir([{ alvo_tipo: "tipo_de_agendamento", depois: TIPO }], { efeitos });
    const fechado = bloco(muda);
    expect(fechado.open).toBe(false);
    expect(fechado.querySelector("summary")!.textContent).toBe("Também fica assim (padrão do sistema): 15 itens");
    expect(fechado.querySelectorAll("p.font-medium")).toHaveLength(15);
    expect(fechado.textContent).toContain("Até quantos dias à frente");
    // Fora do valor de sempre, foi pedido; quem ainda falta escolher e o que nasce desligado são avisos.
    const aVista = muda.textContent!.replace(fechado.textContent!, "");
    for (const visto of ["Avaliação", "Antecedência mínima, em minutos", "Ninguém: só há horário quando alguém escolhe o responsável", "Ligado"]) {
      expect(aVista).toContain(visto);
      expect(fechado.textContent).not.toContain(visto);
    }
    expect(muda.textContent!.indexOf("Avaliação")).toBeLessThan(muda.textContent!.indexOf("Também fica assim"));
    expect(screen.getByText("A IA passa a oferecer este tipo de agendamento aos clientes.").closest("details")).toBeNull();
  });

  it("com o lembrete ligado, quando e por onde ele sai fica à vista", async () => {
    const muda = await abrir([{ alvo_tipo: "tipo_de_agendamento", depois: { ...TIPO, reminder_enabled: true } }]);
    expect(bloco(muda).textContent).not.toContain("embrete");
    expect(muda.textContent).toContain("Nenhum: se o número só aceitar modelo, o lembrete não sai e a equipe é avisada");
  });

  it("funil novo: cada etapa separa o que é dela, e hora pedida igual à de sempre não some no bloco", async () => {
    const etapa = { slug: "x", description: null, win_probability: null, expected_duration_hours: null, avisar_na_central: false, agent_id: null, is_won: false, is_lost: false };
    const muda = await abrir([
      {
        alvo_tipo: "funil",
        depois: {
          nome: "Pacientes", descricao: null, is_default: true, vocabulary: ["Contato", "Contatos", "Negócio", "Negócios", "Etapa", "Etapas", "Ganho", "Perdido"],
          etapas: [{ ...etapa, chave: "novo", name: "Chegou", expected_duration_hours: 24 }, { ...etapa, chave: "ganho", name: "Fechou", is_won: true }],
        },
      },
    ]);
    const blocos = [...muda.querySelectorAll("details")];
    expect(blocos.map((b) => b.querySelector("summary")!.textContent!.split(": ")[1])).toEqual(["6 itens", "5 itens", "2 itens"]);
    expect(blocos[0]!.textContent).not.toContain("Tempo esperado");
    expect(blocos[1]!.textContent).not.toContain("É a etapa de ganho");
    expect(blocos[2]!.textContent).toContain("Nomes usados no funil");
    // Virar o funil padrão da empresa muda para onde vai quem chega.
    expect(blocos[2]!.textContent).not.toContain("Funil padrão da empresa");
    expect(muda.textContent).toContain("Funil padrão da empresa");
  });

  it("em lote, o padrão igual em todos fica recolhido no alto", async () => {
    const depois = { titulo: "Ligar", descricao: null, vence_em: null, prioridade: "medium" };
    const muda = await abrir([1, 2, 3].map((n) => ({ alvo_tipo: "negocio", acao: "criar_tarefa", alvo_rotulo: `Orçamento ${n}`, depois })));
    expect(bloco(muda).querySelector("summary")!.textContent).toBe("Também fica assim (padrão do sistema): 3 itens");
    expect(screen.getByText("Ligar").closest("details")).toBeNull();
  });

  it("ao mover, apagar o motivo que havia é mudança e fica à vista", async () => {
    const depois = { etapa_id: uuid(3), motivo_da_perda: null, motivo_do_ganho: null, nota: null };
    const muda = await abrir([{ alvo_tipo: "negocio", acao: "mover", antes: { etapa_id: uuid(4), motivo_da_perda: "price", motivo_do_ganho: null }, depois }]);
    expect(bloco(muda).querySelector("summary")!.textContent).toBe("Também fica assim (padrão do sistema): 2 itens");
    expect(bloco(muda).textContent).not.toContain("Motivo da perda");
    expect(muda.textContent).toContain("Motivo da perda");
  });

  it("mudança em algo que já existe não tem bloco: tudo ali foi pedido", async () => {
    const muda = await abrir([{ alvo_tipo: "tipo_de_agendamento", acao: "alterar", antes: { requires_confirmation: true }, depois: { requires_confirmation: false } }]);
    expect(bloco(muda)).toBeNull();
    expect(muda.textContent).toContain("Precisa de confirmação");
  });
});

it("pedir ajuste numa tarefa cujo autor saiu diz que o problema é de quem criou", async () => {
  servidor.responder(
    `post ${caminho}/decidir`,
    new ApiError(403, "trabalhadores_autor_sem_acesso", undefined, "r", "Só gerentes e administradores decidem propostas."),
  );
  montar(<PropostaNaTela id={ID} />);
  fireEvent.change(await screen.findByLabelText("Comentário"), { target: { value: "Só os do funil de vendas" } });
  fireEvent.click(botao("Pedir ajuste"));
  await waitFor(() =>
    expect(avisos).toHaveBeenCalledWith(
      "Quem criou esta tarefa, ou a tarefa de onde ela veio, não tem mais acesso. Nada mudou. Se ainda precisar, crie outra tarefa.",
    ),
  );
});

describe("tarefa com o texto apagado", () => {
  const apagada = { tarefa_titulo: "[redigido]" };
  it("não oferece pedir ajuste; aprovar e rejeitar continuam", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta(apagada) });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByRole("button", { name: "Aprovar e aplicar" });
    expect(botao("Rejeitar")).toBeTruthy();
    expect(screen.queryByText(/ajuste/i)).toBeNull();
    cleanup();
    servidor.responder(`get ${caminho}`, { data: proposta() });
    montar(<PropostaNaTela id={ID} />);
    expect(await screen.findByRole("button", { name: "Pedir ajuste" })).toBeTruthy();
  });
  it("vencida, não manda pedir outra na tarefa", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta({ ...apagada, valida_ate: "2020-01-01T00:00:00Z" }) });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("O prazo para decidir acabou.");
    expect(screen.queryByRole("link", { name: "Pedir uma nova na tarefa" })).toBeNull();
  });
});

describe("quando não dá para decidir", () => {
  it("quem não tem papel lê o motivo e não vê botão", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta({ posso_decidir: false, papel_para_aprovar: "admin" }) });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Só um administrador pode decidir sobre esta mudança.");
    expect(screen.queryByRole("button", { name: /Aprovar/ })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
  it("prazo vencido não aprova", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta({ valida_ate: "2020-01-01T00:00:00Z" }) });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("O prazo para decidir acabou.");
    expect(screen.queryByRole("button", { name: /Aprovar/ })).toBeNull();
  });
  it("consequência desconhecida trava a aprovação", async () => {
    servidor.responder(`get ${caminho}`, {
      data: proposta({ efeitos: [{ classe: "desconhecido", descricao: "Ação de outro módulo", quantidade: null }] }),
    });
    montar(<PropostaNaTela id={ID} />);
    expect(((await screen.findByRole("button", { name: "Aprovar e aplicar" })) as HTMLButtonElement).disabled).toBe(true);
  });
  it("desfazer pede confirmação com o nome da mudança", async () => {
    servidor.responder(`get ${caminho}`, { data: proposta({ situacao: "aplicada", itens: proposta().itens.map((i) => ({ ...i, situacao: "aplicado" as const })) }) });
    servidor.responder(`post ${caminho}/reverter`, andamento("revertida"));
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Desfazer" }));
    expect(servidor.enviadas("post")).toHaveLength(0);
    await screen.findByText("Desfazer “Tarefas para negócios parados”?");
    fireEvent.click(botao("Desfazer a mudança"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/reverter`)).toHaveLength(1));
  });
});

describe("o que a pessoa lê quando nem tudo entrou", () => {
  const comItens = (situacoes: ItemDaProposta["situacao"][], mais = {}) => {
    const itens = situacoes.map((situacao, n) => ({ ...proposta().itens[0]!, id: uuid(20 + n), alvo_id: uuid(40 + n), alvo_rotulo: `Orçamento ${n + 1}`, situacao }));
    servidor.responder(`get ${caminho}`, { data: proposta({ itens, itens_total: itens.length, itens_com_efeito: situacoes.filter((s) => s === "aplicado" || s === "incerto").length, itens_sem_confirmacao: situacoes.filter((s) => s === "incerto").length, ...mais }) });
    montar(<PropostaNaTela id={ID} />);
  };
  it("nada entrou: diz isso e não oferece desfazer; com um que entrou, foi em parte e se desfaz", async () => {
    comItens(["pulado", "recusado"], { situacao: "aplicada_em_parte" });
    await screen.findByText("Nada foi aplicado");
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
    cleanup();
    // Em dúvida: ninguém sabe ainda, e a tela não afirma nem oferece o que não dá para fazer.
    comItens(["incerto", "recusado"], { situacao: "aplicada_em_parte" });
    expect(await screen.findAllByText("Sem confirmação")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Desfazer" })).toBeNull();
    cleanup();
    comItens(["aplicado", "recusado"], { situacao: "aplicada_em_parte" });
    await screen.findByText("Aplicada em parte");
    expect(botao("Desfazer")).toBeTruthy();
  });
  it("proposta refeita: diz quantos continuam de fora, sem caixa para eles", async () => {
    comItens(["excluido", "pendente", "excluido", "pendente"]);
    await screen.findByText("2 que você tinha deixado de fora continuam de fora.");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(botao("Aprovar e aplicar"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo).toMatchObject({ excluidos: [] }));
  });
});

describe("a sequência no relógio", () => {
  it("mostra quando cada passo aconteceria, o que esperou o horário e onde termina", async () => {
    const grafo: CampoDeProposta = {
      nodes: [
        { id: "a", type: "trigger", label: "Início", position: { x: 0, y: 0 }, config: {} },
        { id: "b", type: "action", label: "Oferta", position: { x: 0, y: 0 }, config: { mode: "text", body: "Oi" } },
        { id: "c", type: "end", label: "Fim", position: { x: 0, y: 0 }, config: { outcome: "exhausted" } },
      ],
      edges: [
        { id: "e1", source: "a", target: "b", priority: 0, condition: { type: "always" } },
        { id: "e2", source: "b", target: "c", priority: 0, condition: { type: "always" } },
      ],
    };
    const passo = { ate: null, adiado: null, varia: null };
    const segunda = "2027-01-04T11:00:00.000Z";
    servidor.responder(`get ${caminho}`, {
      data: proposta({
        operacao: "retorno.fluxo",
        itens: [{
          ...proposta().itens[0]!, alvo_tipo: "fluxo_de_retorno", acao: "criar", depois: { nome: "Retomar", grafo, is_active: false },
          no_tempo: {
            inicio: "2027-01-02T23:00:00.000Z", fuso: "America/Sao_Paulo", com_numero: true, resposta_encerra: true,
            trechos: [{
              saida: null,
              passos: [
                { ...passo, no_id: "a", tipo: "trigger", rotulo: "Início", em: "2027-01-02T23:00:00.000Z" },
                { ...passo, no_id: "b", tipo: "action", rotulo: "Oferta", em: segunda, adiado: "outside_window" },
                { ...passo, no_id: "c", tipo: "end", rotulo: "Fim", em: segunda },
              ],
              fim: { como: "termina", no_id: "c", em: segunda },
            }, { saida: { no_id: "b", ligacao_id: "e2", responde: false }, passos: [], fim: { como: "nao_simulado", no_id: "b", em: segunda } }],
          },
        }],
      }),
    });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Quando cada passo aconteceria");
    expect(screen.getAllByText(/04\/01.*08:00/).length).toBeGreaterThan(0);
    expect(screen.getByText("Esperou abrir o horário de envio.")).toBeTruthy();
    expect(screen.getByText(/A sequência termina em/)).toBeTruthy();
    fireEvent.click(screen.getByText("Outros caminhos"));
    expect(screen.getByText(/Este caminho não foi simulado/)).toBeTruthy();
    expect(screen.getByText(/fica em rascunho/)).toBeTruthy();
    expect(screen.getByText("Se o cliente responder, a sequência termina.")).toBeTruthy();
    expect(screen.getByText(/limite de mensagens por dia não entram nesta conta/)).toBeTruthy();
  });
});

describe("item aplicado abre o que ficou no sistema", () => {
  const base = proposta().itens[0]!;
  const com = (itens: Partial<ItemDaProposta>[]) =>
    servidor.responder(`get ${caminho}`, {
      data: proposta({ situacao: "aplicada", itens: itens.map((i, n) => ({ ...base, id: uuid(10 + n), ordem: n, situacao: "aplicado" as const, ...i })) }),
    });
  const links = () => screen.queryAllByRole("link").map((l) => l.getAttribute("href"));
  it("funil, etapa e agente criados levam à página deles; o desfeito e o que não entrou, não", async () => {
    com([
      { alvo_tipo: "funil", alvo_id: null, alvo_rotulo: null, acao: "criar", feito: { tipo: "funil", id: uuid(81), funil_id: null } },
      { alvo_tipo: "etapa", alvo_id: null, alvo_rotulo: null, acao: "criar", feito: { tipo: "etapa", id: uuid(82), funil_id: uuid(83) } },
      { alvo_tipo: "agente", alvo_id: uuid(84), alvo_rotulo: "Recepção", acao: "publicar", feito: { tipo: "agente", id: uuid(84), funil_id: null } },
      { alvo_tipo: "agente", alvo_id: null, alvo_rotulo: null, acao: "criar", situacao: "revertido", feito: { tipo: "agente", id: uuid(85), funil_id: null } },
      { alvo_tipo: "agente", alvo_id: null, alvo_rotulo: null, acao: "criar", situacao: "recusado", feito: null },
    ]);
    montar(<PropostaNaTela id={ID} />);
    expect((await screen.findByRole("link", { name: /^Abrir o agente.*Recepção$/ })).getAttribute("href")).toBe(`/app/ai/agents/${uuid(84)}`);
    expect(links()).toEqual(expect.arrayContaining([`/app/pipelines/${uuid(81)}`, `/app/pipelines/${uuid(83)}`]));
    expect(document.body.innerHTML).not.toContain(uuid(85));
  });
  it("no lote também, e negócio que saiu do alcance não ganha link", async () => {
    const feito = (n: number) => ({ tipo: "negocio", id: uuid(n), funil_id: null });
    com([{ alvo_id: uuid(90), feito: feito(90) }, { alvo_id: uuid(91), alvo_rotulo: null, feito: feito(91) }]);
    montar(<PropostaNaTela id={ID} />);
    await screen.findByRole("link", { name: /^Abrir o negócio/ });
    expect(links().filter((h) => h?.startsWith("/app/leads/"))).toEqual([`/app/leads/${uuid(90)}`]);
  });
});

describe("vários itens criados abrem resumidos", () => {
  const base = { ...proposta().itens[0]!, alvo_id: null, alvo_rotulo: null, acao: "criar", antes: null };
  const no = (id: string, type: string, config: CampoDeProposta) => ({ id, type, label: "Passo", position: { x: 0, y: 0 }, config });
  const INSTRUCOES = "Você cuida da recepção. ".repeat(20).trim();
  const itens: ItemDaProposta[] = [
    { ...base, id: uuid(30), alvo_tipo: "funil", depois: { nome: "Pacientes", etapas: [{ name: "Chegou" }, { name: "Marcou" }] } },
    {
      ...base, id: uuid(31), alvo_tipo: "agente",
      depois: { nome: "Recepção", system_prompt: INSTRUCOES, modelo: { modelo: "modelo-1", credential_id: null } },
      efeitos: [{ classe: "gasta_credito", descricao: "ia_escreve_a_mensagem", quantidade: null }],
    },
    {
      ...base, id: uuid(32), alvo_tipo: "fluxo_de_retorno",
      depois: {
        nome: "Retomar",
        grafo: {
          nodes: [no("a", "trigger", {}), no("b", "action", { mode: "text", body: "Ainda quer marcar?" }), no("c", "end", { outcome: "exhausted" })],
          edges: [
            { id: "e1", source: "a", target: "b", priority: 0, condition: { type: "always" } },
            { id: "e2", source: "b", target: "c", priority: 0, condition: { type: "always" } },
          ],
        },
      },
      efeitos: [{ classe: "saida_futura", descricao: "gatilho_lead_created", quantidade: null }],
    },
  ];
  const abrir = async (mais = {}) => {
    servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "operacao.montar", itens, ...mais }) });
    montar(<PropostaNaTela id={ID} />);
    const muda = await screen.findByRole("region", { name: "O que muda" });
    return { muda, linhas: () => within(muda).getAllByRole("listitem").map((l) => l.textContent!) };
  };

  it.each([
    [["x".repeat(400)], "1 item, abra para ver"],
    [["x".repeat(400), "y"], "2 itens, abra para ver"],
  ])("lista que não cabe na linha diz quantos valores tem (%#)", async (valores, frase) => {
    const { muda } = await abrir({ itens: [...itens, { ...itens[0]!, id: uuid(77), depois: { nome: "Com lista", palavras: valores } }] });
    expect(muda.textContent).toContain(`: ${frase}`);
  });

  it("cada um traz nome, o essencial e o efeito, e avisa o que só se lê aberto", async () => {
    const { muda, linhas } = await abrir();
    const [funil, agente, retorno] = linhas();
    expect(funil).toContain("Pacientes");
    expect(funil).toContain("Criar · Funil");
    expect(funil).toContain("Etapas: Chegou, Marcou (abra para ver)");
    expect(agente).toContain("Instruções do agente: abra para ler o texto");
    expect(agente).toContain("modelo-1");
    expect(agente).toContain("Gasta crédito");
    expect(retorno).toContain("1 mensagem para o cliente, abra para ler");
    expect(retorno).toContain("Pode enviar mensagem depois");
    expect(muda.textContent).not.toMatch(/Você cuida da recepção|Ainda quer marcar|Antes|nada/);
    expect(muda.textContent).toContain("A aprovação vale para tudo o que eles trazem, também o que está fechado.");
  });

  it("abre um só, ou todos, e aprovar vale para tudo mesmo fechado", async () => {
    const { muda } = await abrir();
    const doAgente = botao("Ver tudo de Recepção");
    expect(doAgente.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(doAgente);
    expect(doAgente.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(doAgente.getAttribute("aria-controls")!)!.textContent).toContain(INSTRUCOES);
    expect(muda.textContent).not.toContain("Ainda quer marcar?");
    fireEvent.click(botao("Abrir todos"));
    expect(muda.textContent).toContain("Ainda quer marcar?");
    expect(muda.textContent).not.toMatch(/Antes|nada/);
    fireEvent.click(botao("Fechar todos"));
    expect(muda.textContent).not.toContain("Ainda quer marcar?");
    fireEvent.click(botao("Aprovar e aplicar"));
    await waitFor(() => expect(servidor.enviadas("post", `${caminho}/decidir`)[0]!.corpo).toMatchObject({ decisao: "aprovar", excluidos: [] }));
  });

  it("um item só aparece inteiro, e mudança no que já existe continua com antes e depois", async () => {
    const { muda } = await abrir({ itens: [itens[1]!] });
    expect(muda.textContent).toContain(INSTRUCOES);
    expect(screen.queryByRole("button", { name: "Abrir todos" })).toBeNull();
    cleanup();
    const mudanca = { ...base, id: uuid(33), alvo_tipo: "agente", alvo_id: uuid(84), alvo_rotulo: "Lia", acao: "alterar", antes: { nome: "Lia" }, depois: { nome: "Bia" } };
    const junto = await abrir({ itens: [...itens, mudanca] });
    expect(junto.linhas()[3]).toContain("NomeAntesLiaDepoisBia");
  });
});

it("voltar para a proposta relê o estado, mesmo com a resposta anterior ainda na memória", async () => {
  servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "agente.alterar", em_teste: uuid(63) }) });
  const { qc, unmount } = montar(<PropostaNaTela id={ID} />);
  qc.setDefaultOptions({ queries: { retry: false, staleTime: 60_000 } });
  await screen.findByText("Há um teste em andamento com uma pergunta que não pode piorar.");
  unmount();
  servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "agente.alterar", em_teste: null }) });
  render(<QueryClientProvider client={qc}><PropostaNaTela id={ID} /></QueryClientProvider>);
  await waitFor(() => expect(screen.queryByText("Há um teste em andamento com uma pergunta que não pode piorar.")).toBeNull());
});

it("avisa que o trabalhador está lendo o teste, e a pessoa continua podendo decidir", async () => {
  const teste = { ensaio_id: uuid(61), situacao: "concluido" as const, momento: "lendo" as const };
  servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "agente.alterar", teste_que_volta: teste }) });
  montar(<PropostaNaTela id={ID} />);
  expect(await screen.findByText("O trabalhador está lendo o resultado do teste.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Aprovar e aplicar" })).toBeTruthy();
  cleanup();
  servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "agente.alterar", situacao: "rejeitada", teste_que_volta: teste }) });
  montar(<PropostaNaTela id={ID} />);
  await screen.findByText("Rejeitada");
  expect(screen.queryByText("O trabalhador está lendo o resultado do teste.")).toBeNull();
});

describe("o teste antes de aprovar", () => {
  const doAgente = (campos: Parameters<typeof proposta>[0] = {}) =>
    servidor.responder(`get ${caminho}`, { data: proposta({ operacao: "agente.alterar", ...campos }) });
  beforeEach(() => {
    push.mockReset();
    servidor.responder("post /ensaios", { data: { id: uuid(60) } });
  });

  it("a pessoa escreve a pergunta, o que veio antes, o esperado e a que não pode piorar", async () => {
    doAgente();
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Adicionar pergunta", hidden: true }));
    expect(botao("Testar antes de aprovar").disabled).toBe(true);
    const escrever = (rotulo: string, value: string) => fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });
    escrever("O que o cliente pergunta", "Vocês trocam?");
    escrever("Antes disso, o cliente disse (opcional)", "Comprei ontem.");
    escrever("Resposta esperada (opcional)", "Dizer que sim.");
    fireEvent.click(screen.getByLabelText("Esta não pode piorar"));
    fireEvent.click(botao("Testar antes de aprovar"));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/app/trabalhadores/ensaios/${uuid(60)}`));
    expect(servidor.enviadas("post", "/ensaios")[0]!.corpo).toEqual({
      proposta_id: ID,
      casos: [{ pergunta: "Vocês trocam?", historico: [{ direction: "inbound", body: "Comprei ontem." }], esperado: "Dizer que sim.", nao_pode_piorar: true }],
    });
  });

  it("a pergunta que piorou é dita com o caminho até ela, e dá para testar de novo", async () => {
    doAgente({ ensaio_id: uuid(61), piorou: { ensaio_id: uuid(60), perguntas: 1 } });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Uma pergunta que não pode piorar piorou no teste.");
    expect(screen.getByRole("link", { name: "Ver o que piorou" }).getAttribute("href")).toBe(`/app/trabalhadores/ensaios/${uuid(60)}`);
    fireEvent.click(botao("Testar de novo"));
    await waitFor(() => expect(servidor.enviadas("post", "/ensaios")[0]!.corpo).toEqual({ proposta_id: ID }));
  });

  it("teste em andamento, pergunta sem comparação, piora anterior e quem pediu o último teste são ditos", async () => {
    doAgente({
      operacao: "agente.reverter", ensaio_id: uuid(61), em_teste: uuid(63), sem_resposta: { ensaio_id: uuid(64), perguntas: 2 }, ja_piorou: { ensaio_id: uuid(65), perguntas: 1 },
      ultimo_teste: { situacao: "concluido", placar: { casos: 2, melhor: 1, igual: 0, pior: 0, sem_veredito: 1 }, por_pessoa: false },
    });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Há um teste em andamento com uma pergunta que não pode piorar.");
    const para = (nome: string) => screen.getByRole("link", { name: nome }).getAttribute("href");
    expect(para("Acompanhar o teste")).toBe(`/app/trabalhadores/ensaios/${uuid(63)}`);
    screen.getByText("2 perguntas que não podem piorar ficaram sem comparação no teste.");
    expect(para("Ver o que faltou")).toBe(`/app/trabalhadores/ensaios/${uuid(64)}`);
    screen.getByText(/já piorou em outro teste deste agente/);
    expect(para("Ver esse teste")).toBe(`/app/trabalhadores/ensaios/${uuid(65)}`);
    screen.getByText("Último teste desta proposta: Concluído");
    screen.getByText(/Quem pediu foi um trabalhador/);
    // Voltar uma versão também se testa: sem o botão, a pergunta que segura não teria saída.
    expect(botao("Testar de novo").disabled).toBe(false);
  });

  it("a conversa do achado tem o próprio botão; a que saiu do alcance é dita, sem botão", async () => {
    doAgente({ conversas_do_achado: [{ conversation_id: uuid(6), contato: "Contato de exemplo" }, { conversation_id: null, contato: null }] });
    montar(<PropostaNaTela id={ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Testar correção nesta conversa" }));
    await waitFor(() => expect(servidor.enviadas("post", "/ensaios")[0]!.corpo).toEqual({ proposta_id: ID, conversa_id: uuid(6) }));
    expect(screen.getByText(/não pode mais ser testada/)).toBeTruthy();
  });

  it("quem não administra vê que pode pedir a um administrador", async () => {
    papel.atual = "manager";
    doAgente({ conversas_do_achado: [{ conversation_id: uuid(6), contato: "Contato de exemplo" }] });
    montar(<PropostaNaTela id={ID} />);
    await screen.findByText("Um administrador pode testar antes de aprovar.");
    expect(screen.queryByRole("button", { name: /^Testar/ })).toBeNull();
  });
});

describe("mudança sem confirmação", () => {
  it.each([
    ["negocios.tarefa", null, "entrou"],
    ["negocios.tarefa", "2026-12-21T12:00:00Z", "foi desfeita"],
    ["operacao.montar", null, "entrou"],
    ["operacao.montar", "2026-12-21T12:00:00Z", "foi desfeita"],
  ] as const)("%s, aplicada em %s: a dúvida é se ela %s", async (operacao, aplicado_em, duvida) => {
    const [um, dois] = proposta().itens;
    servidor.responder(`get ${caminho}`, {
      data: proposta({ operacao, situacao: "aplicada_em_parte", itens: [{ ...um!, situacao: "incerto", motivo: "sem_confirmacao", aplicado_em }, { ...dois!, situacao: "aplicado" }] }),
    });
    const { qc } = montar(<PropostaNaTela id={ID} />);
    await screen.findByText(`O sistema não conseguiu confirmar se esta mudança ${duvida}. Confira antes de repetir.`);
    // A dúvida já está dita inteira: o motivo do item não a repete.
    expect(screen.queryByText(/ainda não conhece|não conseguiu saber/)).toBeNull();
    // O sistema também confere sozinho: a página acompanha.
    const consulta = qc.getQueryCache().getAll().find((q) => q.queryKey[1] === "proposta")!;
    const { refetchInterval } = consulta.observers[0]!.options;
    expect(typeof refetchInterval === "function" && refetchInterval(consulta)).toBe(20_000);
  });

  // Dois do mesmo tipo viram lote; um só, ou de tipos diferentes, aparece item a item.
  describe.each([["em lote", 2, "negocio"], ["um item só", 1, "negocio"], ["de tipos diferentes", 2, "contato"]] as const)("%s", (_nome, quantos, outroTipo) => {
    it.each([
      ["sem_confirmacao", null, /não conseguiu confirmar se esta mudança entrou/],
      ["nao_da_para_saber", null, /Não dá para saber se esta mudança está valendo/],
      ["nao_da_para_saber", "2026-12-21T12:00:00Z", /Não dá para saber se esta mudança está valendo/],
    ] as const)("%s, aplicada em %s: cada item diz a dúvida em uma frase só", async (motivo, aplicado_em, frase) => {
      const [um, dois] = proposta().itens;
      const itens = [{ ...um!, alvo_tipo: "negocio" }, { ...dois!, alvo_tipo: outroTipo }].slice(0, quantos).map((i) => ({ ...i, situacao: "incerto" as const, motivo, aplicado_em }));
      servidor.responder(`get ${caminho}`, { data: proposta({ situacao: "aplicada_em_parte", itens, itens_total: quantos }) });
      montar(<PropostaNaTela id={ID} />);
      expect(await screen.findAllByText(frase)).toHaveLength(quantos);
      expect(screen.getAllByText(/não conseguiu confirmar se esta|Não dá para saber se esta/)).toHaveLength(quantos);
    });
  });
});

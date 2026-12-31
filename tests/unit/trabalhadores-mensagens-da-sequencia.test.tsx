import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CampoDeProposta, NumeroDeSaida, SequenciaDaProposta } from "@/lib/trabalhadores/respostas";

vi.mock("@/hooks/i18n/useT", () => ({ useT: () => (s: string) => s }));
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => ({ activeOrg: { orgId: "o1", timezone: "America/Sao_Paulo", role: "admin" } }) }));

import { MensagensDaSequencia } from "@/components/trabalhadores/MensagensDaSequencia";

import { uuid } from "./helpers/tela-de-trabalhadores";

/** Antes de aprovar, a pessoa lê o que o cliente vai receber. Só textos fictícios. */
afterEach(cleanup);

type Config = { [campo: string]: CampoDeProposta };
type Passo = readonly [id: string, tipo: string, config: Config];
const DIA = 86_400_000;
const FIM: Passo = ["fim", "end", { outcome: "exhausted" }];
const texto = (id: string, body: string, mais: Config = {}): Passo => [id, "action", { mode: "text", body, ...mais }];
const espera = (id: string, dias: number): Passo => [id, "wait", { mode: "fixed", duration_ms: dias * DIA }];

/** Um passo depois do outro, a não ser que as ligações venham prontas. */
function grafo(passos: readonly Passo[], ligacoes?: Array<[string, string, Config?]>): CampoDeProposta {
  const todos: Passo[] = [["inicio", "trigger", {}], ...passos];
  const pares = ligacoes ?? todos.slice(1).map((p, i): [string, string] => [todos[i]![0], p[0]]);
  return {
    nodes: todos.map(([id, type, config]) => ({ id, type, label: id, position: { x: 0, y: 0 }, config })),
    edges: pares.map(([source, target, condition], i) => ({ id: `l${i}`, source, target, priority: 0, condition: condition ?? { type: "always" } })),
  };
}
const NUMERO: NumeroDeSaida = { id: uuid(70), nome: "Loja Centro", telefone: "+5511900000001", conectado: true, mudou: false };
const item = (canal: string | null = NUMERO.id, situacao: "pendente" | "pulado" = "pendente") => ({ situacao, depois: { canal_id: canal } });

function abrir(desenho: CampoDeProposta, mais: Partial<SequenciaDaProposta> = {}, itens = [item()], decidindo = true) {
  const sequencia = { fluxo_id: uuid(60), grafo: desenho, modelos: {}, modelos_mudaram: false, numeros: [NUMERO], ...mais };
  render(<MensagensDaSequencia sequencia={sequencia} itens={itens} decidindo={decidindo} />);
  return screen.getByRole("region", { name: "O que o cliente vai receber" });
}
/** Só o que está à vista: o conteúdo fechado fica no documento, mas a pessoa não o vê. */
const aVista = (quadro: HTMLElement) => {
  const copia = quadro.cloneNode(true) as HTMLElement;
  for (const d of copia.querySelectorAll("details:not([open])")) for (const f of [...d.children]) if (f.tagName !== "SUMMARY") f.remove();
  return copia.textContent!;
};
const passos = (quadro: HTMLElement) => within(quadro).getAllByRole("listitem").map((l) => l.textContent!);

describe("as mensagens na ordem", () => {
  it("cada texto aparece inteiro, com a espera entre eles, e a ordem é a do caminho, não a da gravação", () => {
    // `b` foi gravado antes de `a`.
    const quadro = abrir(grafo([texto("b", "Posso ajudar em algo?"), texto("a", "Oi! Ainda faz sentido?"), espera("e", 1), FIM], [["inicio", "a"], ["a", "e"], ["e", "b"], ["b", "fim"]]));
    expect(quadro.textContent).toContain("2 mensagens no total.");
    const [um, dois, tres, quatro] = passos(quadro);
    expect(um).toBe("Passo 1 · Mensagem 1 de 2Oi! Ainda faz sentido?");
    expect(dois).toContain("Espera 1 dia");
    expect(tres).toBe("Passo 3 · Mensagem 2 de 2Posso ajudar em algo?");
    expect(quatro).toContain("não escreve para o cliente");
  });

  it("sequência longa deixa as duas primeiras à vista, diz quantas faltam e nada some", () => {
    const quadro = abrir(grafo([1, 2, 3, 4, 5].flatMap((n) => [texto(`m${n}`, `Texto número ${n}`), espera(`e${n}`, n)]).concat([FIM])));
    expect(aVista(quadro)).toContain("5 mensagens no total.");
    expect(aVista(quadro)).toContain("Texto número 2");
    expect(aVista(quadro)).not.toContain("Texto número 3");
    expect(aVista(quadro)).toContain("Ver o resto da sequência: mais 3 mensagens");
    for (const n of [3, 4, 5]) expect(quadro.textContent).toContain(`Texto número ${n}`);
  });

  it("as outras versões do texto são contadas e dá para ler todas; a variável é explicada", () => {
    const quadro = abrir(grafo([texto("a", "Oi, {{nome}}!", { variacoes: ["Olá!", "Bom dia!"] }), FIM]));
    expect(aVista(quadro)).toContain("Ver as outras 2 versões que também podem sair");
    expect(quadro.textContent).toMatch(/Olá!.*Bom dia!/);
    expect(quadro.textContent).toContain("O que está entre chaves é trocado pelos dados de cada cliente");
  });

  it("texto muito longo começa cortado e abre inteiro", () => {
    const quadro = abrir(grafo([texto("a", `${"palavra ".repeat(200)}ponto final`), FIM]));
    expect(aVista(quadro)).toContain("Ler a mensagem inteira");
    expect(aVista(quadro)).not.toContain("ponto final");
    expect(quadro.textContent).toContain("ponto final");
  });
});

describe("cada tipo de passo diz a verdade", () => {
  const de = (...lista: Passo[]) => abrir(grafo([...lista, FIM])).textContent!;

  it("mensagem da IA não tem texto pronto: diz isso e mostra a orientação", () => {
    const visto = de(["a", "action", { mode: "ai_message", prompt_hint: "Pergunte se ainda tem interesse." }]);
    expect(visto).toContain("Não há um texto pronto para ler agora.");
    expect(visto).toContain("Pergunte se ainda tem interesse.");
  });

  it("modelo: o texto, o arquivo e o que preenche; sem liberação, sumido ou trocado, diz que não sai ou não mostra", () => {
    const [id, plano] = [uuid(80), uuid(81)];
    const modelo = grafo([["a", "action", { mode: "template", template_id: id, template_values: { "1": { kind: "contact_name" } } }], FIM]);
    const aprovado = { tipo: "aprovado" as const, textos: ["Olá {{1}}, seu orçamento está pronto."], arquivos: ["imagem" as const], pode_sair: true };
    const certo = abrir(modelo, { modelos: { [id]: aprovado } }).textContent!;
    for (const x of ["Olá {{1}}, seu orçamento está pronto.", "Vai junto: Imagem", "Variável 1", "Nome do contato"]) expect(certo).toContain(x);
    cleanup();
    expect(abrir(modelo, { modelos: { [id]: { ...aprovado, pode_sair: false } } }).textContent).toContain("não está liberado para envio");
    cleanup();
    expect(abrir(modelo).textContent).toContain("Este modelo não existe mais");
    cleanup();
    const trocado = abrir(modelo, { modelos_mudaram: true });
    expect(trocado.textContent).toContain("mudou depois que a proposta foi preparada");
    cleanup();
    // No plano B da IA só vale modelo aprovado: resposta pronta ali nunca sai.
    const daIa = grafo([["a", "action", { mode: "ai_message", prompt_hint: "Retome.", fallback_template_id: plano }], FIM]);
    expect(abrir(daIa, { modelos: { [plano]: { ...aprovado, tipo: "pronto" } } }).textContent).toContain("Este modelo não existe mais");
    cleanup();
    expect(abrir(daIa, { modelos: { [plano]: aprovado } }).textContent).toContain("seu orçamento está pronto");
  });

  it("arquivo: nome e tipo; com áudio o texto não chega ao cliente", () => {
    expect(de(texto("a", "Veja a tabela", { media_url: "https://exemplo.test/tabela.pdf" }))).toContain("Vai junto: Arquivo (https://exemplo.test/tabela.pdf)");
    cleanup();
    const audio = de(texto("a", "Transcrição", { media_storage_path: "org/followups/x.ogg", media_name: "recado.ogg" }));
    expect(audio).toContain("Vai junto: Áudio (recado.ogg)");
    expect(audio).toContain("o texto acima não chega ao cliente");
  });

  it("esperas: a IA escolhe dentro da faixa, a data vem do negócio, e o ajuste ligado aparece", () => {
    expect(de(["e", "wait", { mode: "smart", min_ms: 2 * 3_600_000, max_ms: 3 * DIA }])).toContain("Espera entre 2 h 0 min e 3 dias: a IA escolhe quanto");
    cleanup();
    expect(de(["e", "wait", { mode: "until_lead_date", key: "retomar_em" }])).toMatch(/Espera até a data de um campo do negócio.*retomar_em/);
    cleanup();
    expect(de(["e", "wait", { mode: "fixed", duration_ms: 2 * DIA, immune_to_reply: true }])).toMatch(/Espera 2 dias.*Continua esperando mesmo se o cliente responder/);
  });

  it("caminhos: cada um com o nome e para onde segue, e o aviso de que ninguém recebe todas", () => {
    const quadro = abrir(
      grafo(
        [["c", "condition", { combinator: "and", checks: [{ field: "tag", op: "eq", value: "vip" }] }], texto("sim", "Para quem é VIP"), texto("nao", "Para os outros"), FIM],
        [["inicio", "c"], ["c", "sim", { type: "cond_result", value: true }], ["c", "nao"], ["sim", "fim"], ["nao", "fim"]],
      ),
    );
    expect(quadro.textContent).toContain("cada cliente recebe só as do caminho dele");
    const [condicao] = passos(quadro);
    expect(condicao).toContain("não escreve para o cliente");
    expect(condicao).toContain("Segue para passo 2");
    expect(condicao).toContain("Segue para passo 4");
    expect(passos(quadro).at(-1)).toContain("Segue para passo 3");
  });

  it("a pergunta que confirma o que já está no cadastro também escreve, e a frase aparece", () => {
    const pergunta = (if_exists: string): Passo => [
      "p", "match_reply", { branches: [{ id: "sim", label: "Sim", op: "contains", pattern: "sim" }], grace_timeout_ms: 3_600_000, save_to: { kind: "contact_name" }, if_exists },
    ];
    expect(de(pergunta("confirm"))).toContain("O nome que temos é …. Responda SIM para confirmar");
    cleanup();
    expect(de(pergunta("skip"))).toContain("Nenhum passo desta sequência escreve para o cliente.");
  });

  it("o fim que chama outro retorno avisa que o texto dele não está aqui", () => {
    const quadro = abrir(grafo([texto("a", "Oi"), ["f", "end", { outcome: "custom", ao_finalizar: { tipo: "proximo_fluxo", fluxo: uuid(61) } }]]));
    expect(quadro.textContent).toContain("o texto dele não aparece aqui");
  });

  it.each<[string, CampoDeProposta]>([
    ["tipo desconhecido", grafo([texto("a", "Oi"), ["x", "passo_do_futuro", {}], FIM])],
    ["versão que não existe mais", null],
  ])("%s: diz que não dá para mostrar e leva à sequência", (_caso, desenho) => {
    const quadro = abrir(desenho);
    expect(quadro.textContent).toContain("Não dá para mostrar as mensagens aqui: abra a sequência antes de aprovar.");
    expect(within(quadro).getByRole("link", { name: "Abrir a sequência" }).getAttribute("href")).toBe(`/app/ai/followups/${uuid(60)}`);
    expect(quadro.textContent).not.toContain("no total");
  });
});

describe("por onde sai", () => {
  const simples = grafo([texto("a", "Oi"), FIM]);
  const OUTRO: NumeroDeSaida = { id: uuid(71), nome: null, telefone: "+5511900000002", conectado: false, mudou: false };

  it("cada número com o nome e quantos clientes; quem ficou de fora não conta", () => {
    const visto = abrir(simples, { numeros: [NUMERO, OUTRO] }, [item(), item(), item(OUTRO.id), item(OUTRO.id, "pulado")]).textContent!;
    expect(visto).toContain("Sai pelo número: Loja Centro · +5511900000001 (2 clientes)");
    expect(visto).toContain("Sai pelo número: +5511900000002 (1 cliente)");
    expect(visto).toContain("Este número está desconectado");
  });

  it("número que mudou depois da proposta é dito, e só enquanto se decide", () => {
    const mudou = { numeros: [{ ...NUMERO, mudou: true }] };
    expect(abrir(simples, mudou).textContent).toContain("Este número mudou ou caiu depois que a proposta foi preparada.");
    cleanup();
    expect(abrir(simples, mudou, [item()], false).textContent).not.toContain("mudou ou caiu");
  });
});

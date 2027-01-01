import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CampoDeProposta, NumeroDeSaida, RecusaDoModelo, SaidaDoModelo, SequenciaDaProposta } from "@/lib/trabalhadores/respostas";

const idioma = vi.hoisted(() => ({ es: false }));
vi.mock("@/hooks/i18n/useT", async () => {
  const { TEXTOS_TRABALHADORES } = await import("@/lib/i18n/trabalhadores");
  const es: Record<string, { es: string } | undefined> = TEXTOS_TRABALHADORES;
  return { useT: () => (s: string) => (idioma.es ? (es[s]?.es ?? s) : s) };
});
vi.mock("@/hooks/auth/AuthProvider", () => ({ useAuth: () => ({ activeOrg: { orgId: "o1", timezone: "America/Sao_Paulo", role: "admin" } }) }));

import { MensagensDaSequencia, escreve } from "@/components/trabalhadores/MensagensDaSequencia";
import { NODE_TYPES, type FlowNode } from "@/lib/followup/graph-schema";
import { processNode } from "@/lib/followup/node-handlers";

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
const NUMERO: NumeroDeSaida = { id: uuid(70), nome: "Loja Centro", telefone: "+5511900000001", conectado: true, so_modelo_apos_24h: false, mudou: false };
const item = (canal: string | null = NUMERO.id, situacao: "pendente" | "pulado" = "pendente") => ({ situacao, depois: { canal_id: canal } });

function abrir(desenho: CampoDeProposta, mais: Partial<SequenciaDaProposta> = {}, itens = [item()], decidindo = true) {
  const sequencia = { fluxo_id: uuid(60), grafo: desenho, modelos: {}, estado_dos_modelos: "iguais" as const, apresentacao: null, numeros: [NUMERO], ...mais };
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

  const MODELO = grafo([["a", "action", { mode: "template", template_id: uuid(80), template_values: { "1": { kind: "contact_name" } } }], texto("b", "Depois"), FIM]);
  const MODELO_SO: Passo = ["a", "action", { mode: "template", template_id: uuid(80) }];
  const DA_IA = grafo([["a", "action", { mode: "ai_message", prompt_hint: "Retome.", fallback_template_id: uuid(81) }], FIM]);
  const saida = (mais: Partial<SaidaDoModelo> = {}): SaidaDoModelo => ({ canais: [NUMERO.id], texto: "Olá {{1}}, seu orçamento está pronto.", arquivos: [], recusa: null, usa_cadastro: true, ...mais });
  const com = (...saidas: SaidaDoModelo[]) => ({ modelos: { a: { tipo: "aprovado" as const, saidas } } });

  it("modelo: o texto, o que preenche, e que ele é lido na hora do envio e para sem o dado do cadastro", () => {
    const visto = abrir(MODELO, com(saida())).textContent!;
    for (const x of ["Olá {{1}}, seu orçamento está pronto.", "Variável 1", "Nome do contato", "sai o texto novo", "Se faltar um desses dados no cadastro"]) expect(visto).toContain(x);
    expect(visto).not.toContain("a sequência para aqui: as seguintes");
  });

  it.each<[RecusaDoModelo, string]>([
    ["nao_existe", "não existe mais"],
    ["fora_do_numero", "QR code não envia modelo aprovado"],
    ["nao_liberado", "não está liberado para envio neste número"],
    ["pede_arquivo_ou_link", "pede uma imagem, um arquivo ou um link que a sequência não preenche"],
    ["variavel_sem_origem", "Falta dizer de onde sai um dos dados"],
    ["arquivo_recusado", "não pode ser enviado"],
  ])("modelo que o motor recusa (%s): diz por quê, e que a sequência para ali", (recusa, frase) => {
    const visto = abrir(MODELO, com(saida({ recusa, arquivos: ["imagem"] }))).textContent!;
    expect(visto).toContain(frase);
    expect(visto).toContain("Esta mensagem não sai, e a sequência para aqui: as seguintes também não saem.");
    expect(visto).not.toContain("sai o texto novo");
  });

  it("texto diferente em cada número: cada um com o nome, e só os de quem está marcado", () => {
    const outro: NumeroDeSaida = { ...NUMERO, id: uuid(71), nome: "Loja Norte", telefone: null };
    const mais = { numeros: [NUMERO, outro], ...com(saida(), saida({ canais: [outro.id], texto: "Texto do Norte" })) };
    const visto = abrir(MODELO, mais, [item(), item(outro.id)]).textContent!;
    expect(visto).toMatch(/Pelo número Loja Centro · \+5511900000001.*seu orçamento.*Pelo número Loja Norte.*Texto do Norte/);
    cleanup();
    expect(abrir(MODELO, mais, [item(), item(outro.id, "pulado")]).textContent).not.toContain("Texto do Norte");
  });

  it("plano B da IA: recusado, diz que a sequência para se ele for preciso; sem número que o use, não aparece", () => {
    const visto = abrir(DA_IA, com(saida({ recusa: "variavel_sem_origem" }))).textContent!;
    expect(visto).toContain("Se ele for preciso, nada sai e a sequência para aqui");
    cleanup();
    expect(abrir(DA_IA, com()).textContent).not.toContain("só aceitar modelo");
  });

  it("modelo que mudou e proposta sem o registro têm frases próprias; depois de decidida, ninguém manda aprovar", () => {
    const mudou = abrir(MODELO, { estado_dos_modelos: "mudaram" }).textContent!;
    expect(mudou).toContain("mudou depois que a proposta foi preparada");
    expect(mudou).toContain("Se você aprovar, ela volta com o texto de agora");
    cleanup();
    const antiga = abrir(MODELO, { estado_dos_modelos: "sem_registro" }).textContent!;
    expect(antiga).toContain("é de antes de a tela guardar o texto dos modelos");
    expect(antiga).not.toContain("mudou depois");
    cleanup();
    expect(abrir(MODELO, { estado_dos_modelos: "mudaram" }, [item()], false).textContent).not.toMatch(/Se você aprovar|proposta nova/);
  });

  describe("número oficial: o que não é modelo aprovado só sai em 24 horas", () => {
    const OFICIAL: NumeroDeSaida = { ...NUMERO, id: uuid(72), nome: "Oficial", telefone: null, so_modelo_apos_24h: true };
    const no = (desenho: CampoDeProposta, mais: Partial<SequenciaDaProposta> = {}) => abrir(desenho, { numeros: [OFICIAL], ...mais }, [item(OFICIAL.id)]).textContent!;
    const FRASE = "Por este número, texto que não é modelo aprovado só sai até 24 horas depois da última mensagem do cliente. Para quem está parado há mais tempo, a mensagem não chega e a sequência pode parar aqui.";
    const TEXTO = grafo([texto("a", "Oi"), FIM]);
    const dele = (mais: Partial<SaidaDoModelo> = {}) => saida({ canais: [OFICIAL.id], usa_cadastro: false, ...mais });
    const SO_MODELO = grafo([MODELO_SO, FIM]);

    it("texto fixo, resposta pronta, IA sem plano B e pergunta de confirmação: avisa", () => {
      const pronto = { modelos: { a: { tipo: "pronto" as const, saidas: [dele()] } } };
      expect(no(TEXTO)).toContain(FRASE);
      cleanup();
      expect(no(SO_MODELO, pronto)).toContain(FRASE);
      cleanup();
      expect(no(grafo([["a", "action", { mode: "ai_message", prompt_hint: "Retome." }], FIM]))).toContain(FRASE);
      cleanup();
      expect(no(grafo([SALVA("confirm"), FIM]))).toContain(FRASE);
    });
    it.each([
      ["um número só", [OFICIAL], "Por este número, el texto"],
      ["números misturados", [NUMERO, OFICIAL], "Por el número Oficial, el texto"],
    ])("em espanhol, %s", (_caso, numeros, comeco) => {
      idioma.es = true;
      try {
        render(<MensagensDaSequencia sequencia={{ fluxo_id: uuid(60), grafo: TEXTO, modelos: {}, estado_dos_modelos: "iguais", apresentacao: null, numeros }} itens={numeros.map((n) => item(n.id))} decidindo />);
        expect(document.body.textContent).toContain(`${comeco} que no es una plantilla aprobada solo sale hasta 24 horas después del último mensaje del cliente. Para quien lleva más tiempo sin escribir, el mensaje no llega y la secuencia puede detenerse aquí.`);
        expect(document.body.textContent).not.toContain("modelo aprovado");
      } finally {
        idioma.es = false;
      }
    });
    it("número por QR code não mostra", () => {
      expect(abrir(TEXTO).textContent).not.toContain("24 horas");
    });
    it("só modelo aprovado não mostra", () => {
      expect(no(SO_MODELO, com(dele()))).not.toContain("24 horas");
    });
    it("IA: com plano B que sai, não diz que para; com plano B recusado, diz", () => {
      expect(no(DA_IA, com(dele()))).not.toMatch(/24 horas|a sequência (pode parar|para) aqui/);
      cleanup();
      expect(no(DA_IA, com(dele({ recusa: "nao_liberado" })))).toContain(FRASE);
    });
    it("números misturados: diz qual é, e só enquanto alguém marcado sai por ele", () => {
      const mais = { numeros: [NUMERO, OFICIAL] };
      expect(abrir(TEXTO, mais, [item(), item(OFICIAL.id)]).textContent).toContain("Pelo número Oficial, texto que não é modelo aprovado");
      cleanup();
      expect(abrir(TEXTO, mais, [item(), item(OFICIAL.id, "pulado")]).textContent).not.toContain("24 horas");
    });
  });

  const SALVA = (if_exists: string): Passo => [
    "p", "match_reply", { branches: [{ id: "sim", label: "Sim", op: "contains", pattern: "sim" }], grace_timeout_ms: 3_600_000, save_to: { kind: "contact_name" }, if_exists },
  ];
  it("mensagem antes de uma pergunta que o cadastro já responde: pode não sair", () => {
    const aviso = "Não sai para quem já tem no cadastro a informação que o passo seguinte pede.";
    expect(de(texto("a", "Qual é o seu nome?"), SALVA("skip"))).toContain(aviso);
    cleanup();
    expect(de(texto("a", "Qual é o seu nome?"), SALVA("overwrite"))).not.toContain(aviso);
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
  const OUTRO: NumeroDeSaida = { id: uuid(71), nome: null, telefone: "+5511900000002", conectado: false, so_modelo_apos_24h: false, mudou: false };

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

describe("sequência que volta", () => {
  const SO: Config = { type: "always" };
  const pelo = (branch_id: string): Config => ({ type: "branch", branch_id });
  const REPETE: Passo = ["r", "repeat", { max_count: 3 }];

  it("repetição contada: diz até quantas vezes, e qual passo volta", () => {
    const visto = abrir(grafo([REPETE, texto("a", "Como foi a visita?"), FIM], [["inicio", "r"], ["r", "a", pelo("body")], ["a", "r"], ["r", "fim", pelo("done")]]));
    expect(visto.textContent).toContain("1 mensagem, que pode sair mais de uma vez: a sequência tem volta.");
    expect(visto.textContent).toContain("Pode sair até 3 vezes para o mesmo cliente.");
    expect(passos(visto)[1]).toContain("Volta para passo 1: o que vem de lá até aqui pode se repetir");
  });

  it("a mensagem que já sai antes de a repetição começar conta uma vez a mais", () => {
    const visto = abrir(grafo([texto("a", "Oi"), REPETE, FIM], [["inicio", "a"], ["a", "r"], ["r", "a", pelo("body")], ["r", "fim", pelo("done")]]));
    expect(visto.textContent).toContain("Pode sair até 4 vezes");
  });

  it("volta com espera e sem contagem: não inventa um número", () => {
    const visto = abrir(grafo([texto("a", "Oi"), espera("e", 1), texto("b", "Ainda aí?")], [["inicio", "a"], ["a", "e"], ["e", "b"], ["b", "e", SO]]));
    expect(visto.textContent).toContain("2 mensagens diferentes, e alguma pode sair mais de uma vez");
    const [a, , b] = passos(visto);
    expect(a).not.toContain("Pode sair");
    expect(b).toContain("sem um limite de vezes");
    expect(b).toContain("Volta para passo 2");
  });
});

it("a apresentação que a empresa põe no primeiro texto aparece quando existe", () => {
  const simples = grafo([texto("a", "Oi"), FIM]);
  expect(abrir(simples, { apresentacao: "Sou a assistente virtual da Loja." }).textContent).toContain("Sou a assistente virtual da Loja.");
  cleanup();
  expect(abrir(simples).textContent).not.toContain("esta apresentação");
});

/** O motor é quem diz quais passos enviam. Tipo novo sem exemplo aqui, ou que envia sem a tela saber, reprova. */
describe("a tela e o motor concordam sobre quem escreve", () => {
  const ramo = { branches: [{ id: "sim", label: "Sim", op: "contains", pattern: "sim" }], grace_timeout_ms: 3_600_000 };
  const EXEMPLOS: Record<(typeof NODE_TYPES)[number], Config[]> = {
    trigger: [{}],
    wait: [{ mode: "fixed", duration_ms: DIA }, { mode: "smart", min_ms: DIA, max_ms: 2 * DIA }],
    condition: [{ combinator: "and", checks: [{ field: "tag", op: "eq", value: "vip" }] }],
    ai_classify: [{ classes: ["sim"], grace_timeout_ms: 3_600_000 }],
    match_reply: [ramo, ...["skip", "overwrite", "confirm"].map((if_exists) => ({ ...ramo, save_to: { kind: "contact_name" }, if_exists }))],
    repeat: [{ max_count: 2 }],
    collect: [{ field: { kind: "contact", key: "name" }, prompt: "Seu nome?" }],
    skill: [{ skill_name: "agenda" }],
    action: [{ mode: "text", body: "Oi" }, { mode: "ai_message", prompt_hint: "Oi" }, { mode: "template", template_id: uuid(80) }],
    internal_task: [{ title: "Ligar" }],
    move_lead: [{ stage_id: uuid(90) }],
    edit_lead_tag: [{ tag: "vip" }],
    end: [{ outcome: "exhausted" }],
  };
  it.each(NODE_TYPES.map((tipo) => [tipo]))("%s", (tipo) => {
    expect(EXEMPLOS[tipo], "tipo de passo novo: diga aqui um exemplo dele").toBeDefined();
    for (const config of EXEMPLOS[tipo]) {
      const no = { id: "x", type: tipo, label: "x", position: { x: 0, y: 0 }, config } as unknown as FlowNode;
      const r = processNode({
        node: no,
        edges: [{ id: "l", source: "x", target: "fim", priority: 0, condition: { type: "always" } }],
        enrollment: { id: "i", steps_taken: 0 },
        lead: { contact_name: "Pessoa fictícia", tags: [], custom_fields: {} },
        clock: () => new Date("2026-01-01T12:00:00Z"),
        waitElapsed: false,
      } as unknown as Parameters<typeof processNode>[0]);
      expect(r.kind === "enqueue_turn" && r.purpose === "send_message", JSON.stringify(config)).toBe(escreve(no));
    }
  });
});

/**
 * O AGRADECIMENTO VAI UMA VEZ POR PESSOA, NUNCA PARA BOT NEM PARA O DONO, E O SORTEIO É REPRODUZÍVEL.
 *
 * A decisão de `scripts/agradecimento-no-merge.mjs` é exercitada aqui sem o GitHub;
 * a entrada e saída (`gh api`) só a primeira execução real prova. No fim, as
 * propriedades de segurança do workflow, lidas por conteúdo como em
 * `tests/unit/acolhida-nao-toca-no-fork.test.ts`.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  ANCORA,
  decidirIssue,
  decidirPr,
  escolherCandidatos,
  grupoDoSorteio,
  jaAgradecido,
  injetar,
  janelaDaRodada,
  PAUSA_ENTRE_BUSCAS_MS,
  relatoAnterior,
  rodar,
  semFechadasPeloAutor,
  mergeAnterior,
  relatoAtendido,
  textoDoAgradecimento,
  textoDoAgradecimentoDeIssue,
  type IssueFechada,
} from "../../scripts/agradecimento-no-merge.mjs";

const pr = (numero: number, login: string, mergedAt: string, tipo = "User") => ({
  numero,
  login,
  tipo,
  mergedAt,
  titulo: `PR ${numero}`,
});

describe("quem recebe", () => {
  it("bot e dono nunca; de cada pessoa, só o merge mais antigo da janela", () => {
    const { candidatos, pulados } = escolherCandidatos(
      [
        pr(10, "dependabot[bot]", "2026-12-22T01:00:00Z", "Bot"),
        pr(11, "renovate", "2026-12-22T01:00:00Z", "Bot"),
        pr(12, "MelgaRafael", "2026-12-22T01:00:00Z"),
        pr(14, "ana", "2026-12-22T03:00:00Z"),
        pr(13, "Ana", "2026-12-22T02:00:00Z"),
        pr(15, "bia", "2026-12-22T02:00:00Z"),
      ],
      "melgarafael",
    );
    expect(candidatos.map((c) => c.numero).sort()).toEqual([13, 15]);
    expect(Object.fromEntries(pulados.map((p) => [p.pr.numero, p.motivo]))).toEqual({
      10: "bot",
      11: "bot",
      12: "dono do repositório",
      14: "não é o primeiro da pessoa: #13 antes",
    });
  });

  it("merge anterior desde o lançamento tira a vez — empate no segundo desempata pelo número", () => {
    const atual = pr(20, "ana", "2026-12-23T00:00:00Z");
    expect(mergeAnterior(atual, [atual])).toBeNull();
    expect(mergeAnterior(atual, [atual, pr(5, "ana", "2026-12-22T00:00:00Z")])?.numero).toBe(5);
    expect(mergeAnterior(atual, [atual, pr(19, "ana", "2026-12-23T00:00:00Z")])?.numero).toBe(19);
    expect(mergeAnterior(atual, [atual, pr(21, "ana", "2026-12-23T00:00:00Z")])).toBeNull();
  });

  it("a âncora de uma rodada anterior impede o segundo comentário", () => {
    const corpo = textoDoAgradecimento({ login: "ana", titulo: "x", grupo: "controle" });
    expect(jaAgradecido(["outro comentário", corpo])).toBe(true);
    expect(jaAgradecido(["<!-- triagem-de-pr:v1:pass=1 -->"])).toBe(false);
  });
});

describe("o sorteio", () => {
  it("é a paridade do último hex do sha256 do login em minúsculas, e o desligar manda a estrela a todos", () => {
    for (const login of ["ana", "Bia", "webtecnica", "samirhvbr", "x-y"]) {
      const ultimo = createHash("sha256").update(login.toLowerCase()).digest("hex").slice(-1);
      const esperado = parseInt(ultimo, 16) % 2 === 0 ? "estrela" : "controle";
      expect(grupoDoSorteio(login)).toBe(esperado);
      expect(grupoDoSorteio(login.toUpperCase())).toBe(esperado);
      expect(grupoDoSorteio(login, false)).toBe("estrela");
    }
  });
});

describe("o texto", () => {
  it("os dois grupos recebem o mesmo agradecimento; só o da estrela tem o pedido", () => {
    const com = textoDoAgradecimento({ login: "ana", titulo: "Corrige X", grupo: "estrela" });
    const sem = textoDoAgradecimento({ login: "ana", titulo: "Corrige X", grupo: "controle" });
    expect(com.startsWith(`${ANCORA} grupo=estrela -->`)).toBe(true);
    expect(sem.startsWith(`${ANCORA} grupo=controle -->`)).toBe(true);
    expect(com).toContain("**Star**");
    expect(sem).not.toMatch(/estrela|Star/);
    expect(com.replace(/\n\nUm pedido à parte[^\n]*/, "").replace("estrela", "controle")).toBe(sem);
    expect(com).toContain("CONTRIBUTING.md#pegando-uma-issue--o-protocolo");
  });

  it("o título do PR não menciona ninguém nem quebra o code span", () => {
    const t = textoDoAgradecimento({ login: "ana", titulo: "chama @org/time e `x`\nlinha", grupo: "controle" });
    expect(t).toContain("`` chama @org/time e `x` linha ``");
  });

  it("a porta para a próxima contribuição aponta para uma seção que existe", () => {
    expect(readFileSync(join(process.cwd(), "CONTRIBUTING.md"), "utf8")).toContain(
      "### Pegando uma issue — o protocolo",
    );
  });
});

// ---- a segunda porta: a issue resolvida ----

const issue = (numero: number, login: string, closedAt: string, extra: Partial<IssueFechada> = {}): IssueFechada => ({
  numero,
  login,
  tipo: "User",
  closedAt,
  titulo: `Issue ${numero}`,
  estado: "completed",
  associacao: "NONE",
  rotulos: [],
  ...extra,
});

/**
 * O que o GitHub devolveria para uma pessoa cujas issues são `issues`. As duas leituras saem do MESMO
 * mundo, como no GitHub: a elegibilidade enxerga só as resolvidas (`relatoAtendido`); a memória, tudo.
 */
const lerIssue = (o: { comentarios?: Record<number, string[]>; issues?: IssueFechada[]; prMesclado?: boolean; fechadaPor?: Record<number, string> }) => ({
  corpos: (n: number) => o.comentarios?.[n] ?? [],
  relatosDaPessoa: () => (o.issues ?? []).filter(relatoAtendido),
  fechadaPor: (n: number) => o.fechadaPor?.[n] ?? null,
  itensDaPessoa: () => (o.issues ?? []).map((i) => ({ numero: i.numero, comentarios: (o.comentarios?.[i.numero] ?? []).length })),
  temPrMesclado: () => o.prMesclado ?? false,
});
const lerPr = (o: Parameters<typeof lerIssue>[0] & { merges?: ReturnType<typeof pr>[] }) => ({
  ...lerIssue(o),
  mergesDaPessoa: () => o.merges ?? [],
});
const agradecimento = (grupo: "estrela" | "controle" = "estrela") => textoDoAgradecimento({ login: "ana", titulo: "x", grupo });

describe("quem é da casa não é agradecido por PR", () => {
  it("o deskcomm-bot (COLLABORATOR) é pulado; quem é de fora, de qualquer outra associação, continua", () => {
    const { candidatos, pulados } = escolherCandidatos(
      [
        { ...pr(90, "deskcomm-bot", "2027-01-06T00:00:00Z"), associacao: "COLLABORATOR" },
        { ...pr(91, "membro", "2027-01-06T00:00:00Z"), associacao: "MEMBER" },
        { ...pr(92, "ana", "2027-01-06T00:00:00Z"), associacao: "CONTRIBUTOR" },
        { ...pr(93, "bia", "2027-01-06T00:00:00Z"), associacao: "NONE" },
        { ...pr(94, "caio", "2027-01-06T00:00:00Z"), associacao: "FIRST_TIME_CONTRIBUTOR" },
      ],
      "melgarafael",
    );
    expect(candidatos.map((c) => c.numero)).toEqual([92, 93, 94]);
    expect(Object.fromEntries(pulados.map((p) => [p.pr.numero, p.motivo]))).toEqual({ 90: "da casa", 91: "da casa" });
  });
});

describe("issue resolvida: quem recebe", () => {
  it("só `completed`, de quem é de fora, sem rótulo de não-conserto", () => {
    expect(relatoAtendido(issue(1, "ana", "2027-01-06T00:00:00Z"))).toBe(true);
    expect(relatoAtendido(issue(1, "ana", "2027-01-06T00:00:00Z", { associacao: "CONTRIBUTOR" }))).toBe(true);
    // `not_planned` e duplicada pela API: nunca um agradecimento por "resolvido".
    expect(relatoAtendido(issue(2, "ana", "2027-01-06T00:00:00Z", { estado: "not_planned" }))).toBe(false);
    expect(relatoAtendido(issue(3, "ana", "2027-01-06T00:00:00Z", { estado: "duplicate" }))).toBe(false);
    expect(relatoAtendido(issue(4, "ana", "2027-01-06T00:00:00Z", { estado: null }))).toBe(false);
    // fechada como `completed` mas rotulada como não-conserto
    expect(relatoAtendido(issue(5, "ana", "2027-01-06T00:00:00Z", { rotulos: ["bug", "duplicate"] }))).toBe(false);
    expect(relatoAtendido(issue(6, "ana", "2027-01-06T00:00:00Z", { rotulos: ["triagem:recusado"] }))).toBe(false);
    // fechada pelo próprio autor: "obrigado, foi resolvida" não cabe; por outra pessoa, ou sem saber quem, cabe
    expect(relatoAtendido(issue(8, "Ana", "2027-01-06T00:00:00Z", { fechadaPor: "ana" }))).toBe(false);
    expect(relatoAtendido(issue(8, "ana", "2027-01-06T00:00:00Z", { fechadaPor: "melgarafael" }))).toBe(true);
    expect(relatoAtendido(issue(8, "ana", "2027-01-06T00:00:00Z", { fechadaPor: null }))).toBe(true);
    // a casa: o `deskcomm-bot` é um usuário comum (type User) e só a associação o separa
    for (const associacao of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      expect(relatoAtendido(issue(7, "deskcomm-bot", "2027-01-06T00:00:00Z", { associacao }))).toBe(false);
    }
  });

  it("bot e dono nunca; de cada pessoa, só a issue resolvida mais antiga da janela", () => {
    const { candidatos, pulados } = escolherCandidatos(
      [
        issue(10, "dependabot[bot]", "2027-01-06T01:00:00Z", { tipo: "Bot" }),
        issue(11, "MelgaRafael", "2027-01-06T01:00:00Z"),
        issue(13, "ana", "2027-01-06T03:00:00Z"),
        issue(12, "Ana", "2027-01-06T02:00:00Z"),
      ],
      "melgarafael",
    );
    expect(candidatos.map((c) => c.numero)).toEqual([12]);
    expect(Object.fromEntries(pulados.map((p) => [p.pr.numero, p.motivo]))).toEqual({
      10: "bot",
      11: "dono do repositório",
      13: "não é o primeiro da pessoa: #12 antes",
    });
  });

  it("a vez é da primeira issue resolvida da pessoa — a segunda não recebe nada", () => {
    const primeira = issue(20, "ana", "2027-01-06T00:00:00Z");
    const segunda = issue(21, "ana", "2027-01-07T00:00:00Z");
    expect(decidirIssue(primeira, lerIssue({ issues: [primeira, segunda] }))).toEqual({ grupo: grupoDoSorteio("ana") });
    expect(decidirIssue(segunda, lerIssue({ issues: [primeira, segunda] }))).toEqual({
      motivo: "já teve relato resolvido desde o lançamento (#20)",
    });
  });
});

describe("uma vez por pessoa, somando PR e issue", () => {
  it("quem já recebeu por PR não recebe por issue", () => {
    const i = issue(30, "ana", "2027-01-08T00:00:00Z");
    // a âncora está no PR dela; a issue só enxerga isso pelo PR mesclado desde o lançamento
    const r = decidirIssue(i, lerIssue({ issues: [i], prMesclado: true }));
    expect(r).toEqual({ motivo: "tem PR mesclado desde o lançamento, é da vez do agradecimento de PR" });
  });

  // O defeito medido na triagem do #6830: a issue JÁ agradecida sai da lista de "relatos atendidos" e a
  // âncora dela deixa de ser lida. A memória olha tudo; só a elegibilidade filtra.
  describe.each([
    ["a issue agradecida é reaberta", { estado: null as string | null }],
    ["a issue agradecida ganha `duplicate`", { rotulos: ["duplicate"] }],
    ["a issue agradecida é refechada como `not_planned`", { estado: "not_planned" }],
  ])("%s", (_nome, mudanca) => {
    const comentarios: Record<number, string[]> = { 40: ["oi", agradecimento("controle")] };
    const agradecida = issue(40, "ana", "2027-01-06T00:00:00Z", mudanca);

    it("o controle: a issue sai mesmo da lista de elegíveis (senão o teste não prova nada)", () => {
      expect(relatoAtendido(agradecida)).toBe(false);
    });

    it("a próxima issue resolvida da pessoa não recebe um segundo comentário", () => {
      const nova = issue(41, "ana", "2027-01-09T00:00:00Z");
      expect(decidirIssue(nova, lerIssue({ comentarios, issues: [agradecida, nova] }))).toEqual({ motivo: "já agradecido em #40" });
    });

    it("o próximo PR mesclado da pessoa também não", () => {
      const p = pr(50, "ana", "2027-01-10T00:00:00Z");
      expect(decidirPr(p, lerPr({ comentarios, issues: [agradecida], merges: [p] }))).toEqual({ motivo: "já agradecido em #40" });
    });
  });

  it("quem já recebeu por issue (ainda resolvida) não recebe por PR, nem em outra issue", () => {
    const antiga = issue(40, "ana", "2027-01-06T00:00:00Z");
    const nova = issue(41, "ana", "2027-01-09T00:00:00Z");
    const comentarios: Record<number, string[]> = { 40: ["oi", agradecimento("controle")] };
    const p = pr(50, "ana", "2027-01-10T00:00:00Z");
    expect(decidirPr(p, lerPr({ comentarios, issues: [antiga, nova], merges: [p] }))).toEqual({ motivo: "já agradecido em #40" });
    // issue reaberta e fechada de novo depois da outra: `closed_at` mudou, a antiga virou "a segunda" — a âncora ainda barra
    const reaberta = issue(40, "ana", "2027-01-12T00:00:00Z");
    expect(decidirIssue(nova, lerIssue({ comentarios, issues: [nova, reaberta] }))).toEqual({ motivo: "já agradecido em #40" });
  });

  it("a memória não lê comentários de item sem comentário, e para na primeira âncora", () => {
    const lidos: number[] = [];
    const itens = [
      { numero: 1, comentarios: 0 },
      { numero: 2, comentarios: 3 },
      { numero: 3, comentarios: 1 },
      { numero: 4, comentarios: 1 },
    ];
    const p = pr(50, "ana", "2027-01-10T00:00:00Z");
    const r = decidirPr(p, {
      corpos: (n) => {
        lidos.push(n);
        return n === 3 ? [agradecimento()] : [];
      },
      mergesDaPessoa: () => [p],
      itensDaPessoa: () => itens,
    });
    expect(r).toEqual({ motivo: "já agradecido em #3" });
    expect(lidos).toEqual([50, 2, 3]); // o próprio PR, depois só os que têm comentário, parando no #3
  });

  it("a âncora na própria issue impede o segundo comentário", () => {
    const i = issue(60, "ana", "2027-01-06T00:00:00Z");
    expect(decidirIssue(i, lerIssue({ comentarios: { 60: [agradecimento()] }, issues: [i] }))).toEqual({ motivo: "já agradecido" });
  });

  it("o PR sem nenhuma âncora e sem relato anterior comenta", () => {
    const p = pr(70, "ana", "2027-01-06T00:00:00Z");
    expect(decidirPr(p, lerPr({ merges: [p] }))).toEqual({
      grupo: grupoDoSorteio("ana"),
    });
  });
});

describe("grupo de controle e lançamento", () => {
  it("a issue sorteia pelo mesmo critério do PR, e desligar o sorteio manda a estrela a todos", () => {
    for (const login of ["ana", "Bia", "webtecnica", "samirhvbr", "x-y"]) {
      const i = issue(80, login, "2027-01-06T00:00:00Z");
      expect(decidirIssue(i, lerIssue({ issues: [i] }))).toEqual({ grupo: grupoDoSorteio(login) });
      expect(decidirIssue(i, lerIssue({ issues: [i] }), false)).toEqual({ grupo: "estrela" });
    }
    // há, de fato, as duas faces entre esses logins
    const grupos = new Set(["ana", "Bia", "webtecnica", "samirhvbr", "x-y"].map((l) => grupoDoSorteio(l)));
    expect(grupos).toEqual(new Set(["estrela", "controle"]));
  });

  it("o grupo de controle recebe o agradecimento sem o pedido de estrela; o outro, com ele", () => {
    const com = textoDoAgradecimentoDeIssue({ login: "ana", titulo: "Botão some", grupo: "estrela" });
    const sem = textoDoAgradecimentoDeIssue({ login: "ana", titulo: "Botão some", grupo: "controle" });
    expect(com.startsWith(`${ANCORA} grupo=estrela -->`)).toBe(true);
    expect(sem.startsWith(`${ANCORA} grupo=controle -->`)).toBe(true);
    expect(com).toContain("**Star**");
    expect(sem).not.toMatch(/estrela|Star/);
    expect(sem).toContain("obrigado por ter relatado");
    // a âncora do texto da issue é a que o caminho do PR enxerga
    expect(jaAgradecido([sem])).toBe(true);
  });

  it("nada em troca da estrela: o pedido diz que não depende dela", () => {
    const t = textoDoAgradecimentoDeIssue({ login: "ana", titulo: "x", grupo: "estrela" });
    expect(t).toContain("nada aqui depende disto");
    expect(t).not.toMatch(/em troca|se você der|caso dê/i);
  });

  it("antes do lançamento a rodada não olha nada; depois, só a janela", () => {
    const lancamento = "2027-01-05T00:00:00Z";
    const em = (iso: string) => Date.parse(iso);
    // 04/01: a janela inteira cai antes do lançamento
    expect(janelaDaRodada({ agora: em("2027-01-04T12:00:00Z"), lancamento })).toBeNull();
    // 05/01 00:20: ainda dentro da folga de 30 min
    expect(janelaDaRodada({ agora: em("2027-01-05T00:20:00Z"), lancamento })).toBeNull();
    // 05/01 03:00: a janela começa no lançamento, não 6 h antes
    const j = janelaDaRodada({ agora: em("2027-01-05T03:00:00Z"), lancamento });
    expect(j && new Date(j.desde).toISOString()).toBe("2027-01-05T00:00:00.000Z");
    expect(j && new Date(j.ate).toISOString()).toBe("2027-01-05T02:30:00.000Z");
  });
});

// ---- a rodada inteira, contra um GitHub de mentira ----
//
// As consultas e o `--jq` vivem em strings que nenhuma função pura enxerga. Este GitHub avalia a consulta
// (`is:`, `author:`, `closed:`, `updated:`...) e o `--jq` (só os caminhos que o script usa) sobre itens
// no formato REAL da API — então tirar um filtro, um campo do `--jq` ou a leitura de `closed_by` muda o
// que o script decide, e o teste vê.

interface ItemGh {
  number: number;
  user: { login: string; type: string };
  author_association: string;
  state: "open" | "closed";
  state_reason: string | null;
  closed_at: string | null;
  updated_at: string;
  title: string;
  labels: { name: string }[];
  comments: number;
  pull_request?: { merged_at: string | null };
  closed_by?: string;
}

const LANCA = "2027-01-05T00:00:00Z";
const AGORA = Date.parse("2027-01-06T12:00:00Z"); // janela de 6 h: 06:00 a 11:30
const NA_JANELA = "2027-01-06T09:00:00Z";

const itemIssue = (number: number, login: string, extra: Partial<ItemGh> = {}): ItemGh => ({
  number,
  user: { login, type: "User" },
  author_association: "NONE",
  state: "closed",
  state_reason: "completed",
  closed_at: NA_JANELA,
  updated_at: NA_JANELA,
  title: `Issue ${number}`,
  labels: [],
  comments: 0,
  closed_by: "melgarafael",
  ...extra,
});
const itemPr = (number: number, login: string, extra: Partial<ItemGh> = {}): ItemGh => ({
  ...itemIssue(number, login, { state_reason: null, closed_by: undefined, pull_request: { merged_at: NA_JANELA } }),
  ...extra,
});

function githubDeMentira(itens: ItemGh[], comentarios: Record<number, string[]> = {}) {
  const chamadas = { buscas: [] as string[][], leiturasDeFechadoPor: 0, outras: 0, postados: [] as { numero: number; corpo: string }[], pausas: [] as number[] };
  const valor = (args: string[], chave: string) => args[args.indexOf(chave) + 1] ?? "";
  const gh = (args: string[], entrada?: string): string => {
    const rota = args.find((a) => a.startsWith("repos/") || a === "search/issues") ?? "";
    if (rota === "search/issues") {
      chamadas.buscas.push(args);
      const q = args.find((a) => a.startsWith("q="))!.slice(2);
      const achados = itens.filter((it) =>
        q.split(" ").every((t) => {
          const [k, v = ""] = [t.slice(0, t.indexOf(":")), t.slice(t.indexOf(":") + 1)];
          if (t === "is:issue") return !it.pull_request;
          if (t === "is:pr") return !!it.pull_request;
          if (t === "is:merged") return !!it.pull_request?.merged_at;
          if (t === "is:closed") return it.state === "closed";
          if (k === "reason") return it.state_reason === v;
          if (k === "author") return it.user.login.toLowerCase() === v.toLowerCase();
          if (k === "updated") return it.updated_at >= v.replace(">=", "");
          if (k === "closed" || k === "merged") {
            const [de, ate] = v.split("..");
            const quando = k === "closed" ? it.closed_at : it.pull_request?.merged_at;
            return !!quando && quando >= de! && quando <= ate!;
          }
          return true; // repo:, base:
        }),
      );
      const jq = valor(args, "--jq");
      if (jq === ".total_count") return `${achados.length}\n`;
      const campos = [...jq.matchAll(/(\w+): (\[\.labels\[\]\.name\]|\.[\w.]+)/g)];
      return achados
        .map((it) =>
          JSON.stringify(
            Object.fromEntries(
              campos.map(([, k, caminho]) => [
                k,
                caminho === "[.labels[].name]"
                  ? it.labels.map((l) => l.name)
                  : caminho!.slice(1).split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], it),
              ]),
            ),
          ),
        )
        .join("\n");
    }
    const m = rota.match(/^repos\/[^/]+\/[^/]+\/issues\/(\d+)(\/comments)?/);
    if (!m) throw new Error(`rota inesperada: ${args.join(" ")}`);
    const numero = Number(m[1]);
    if (args.includes("POST")) {
      const corpo = (JSON.parse(entrada!) as { body: string }).body;
      chamadas.postados.push({ numero, corpo });
      comentarios[numero] = [...(comentarios[numero] ?? []), corpo];
      return `https://github.com/x/y/issues/${numero}#c\n`;
    }
    if (m[2]) return (comentarios[numero] ?? []).map((c) => JSON.stringify(c)).join("\n");
    chamadas.leiturasDeFechadoPor++;
    // O `--jq` também é aplicado aqui: trocar o campo por um que não existe devolve vazio, como o gh faria.
    const it = itens.find((i) => i.number === numero);
    const bruto = { ...it, closed_by: it?.closed_by ? { login: it.closed_by } : null };
    const caminho = valor(args, "--jq").match(/^\.([\w.]+) \/\/ empty$/)?.[1];
    if (!caminho) throw new Error(`--jq inesperado na leitura de closed_by: ${valor(args, "--jq")}`);
    const lido = caminho.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | null | undefined)?.[p], bruto);
    return `${lido ?? ""}\n`;
  };
  return { gh, chamadas };
}

function rodada(itens: ItemGh[], comentarios: Record<number, string[]> = {}) {
  const g = githubDeMentira(itens, comentarios);
  const desfaz = injetar({ gh: g.gh, dormir: (ms) => g.chamadas.pausas.push(ms) });
  const corre = () =>
    rodar({ env: { REPO: "o/r", DONO: "melgarafael", LANCAMENTO: LANCA }, ensaio: false, agora: AGORA });
  return { ...g, corre, desfaz };
}
/** Uma rodada completa; devolve o que foi postado e as chamadas. */
function umaRodada(itens: ItemGh[], comentarios: Record<number, string[]> = {}) {
  const r = rodada(itens, comentarios);
  try {
    r.corre();
  } finally {
    r.desfaz();
  }
  return r.chamadas;
}

describe("a rodada inteira (consultas e --jq exercitados)", () => {
  it("controle positivo: quem relata, de fora, e foi atendido por outra pessoa recebe UM comentário — e a rodada seguinte não repete", () => {
    const itens = [itemIssue(100, "ana")];
    const comentarios: Record<number, string[]> = {};
    const r = rodada(itens, comentarios);
    try {
      r.corre();
      expect(r.chamadas.postados.map((p) => p.numero)).toEqual([100]);
      expect(r.chamadas.postados[0]!.corpo).toContain("obrigado por ter relatado");
      // a rodada da hora seguinte enxerga o próprio comentário (a issue está atualizada) e não repete
      itens[0]!.comments = 1;
      r.corre();
      expect(r.chamadas.postados).toHaveLength(1);
    } finally {
      r.desfaz();
    }
  });

  it("a memória enxerga a issue já agradecida e REABERTA (a consulta da memória não filtra por `is:closed reason:completed`)", () => {
    const agradecida = itemIssue(40, "ana", {
      state: "open",
      state_reason: null,
      closed_at: null,
      updated_at: "2027-01-05T10:00:00Z",
      comments: 1,
    });
    const nova = itemIssue(41, "ana");
    const { postados } = umaRodada([agradecida, nova], {
      40: [textoDoAgradecimentoDeIssue({ login: "ana", titulo: "x", grupo: "controle" })],
    });
    expect(postados).toEqual([]);
  });

  it("quem fecha a própria issue não é agradecido; fechada por outra pessoa, é (a leitura de `closed_by` está viva)", () => {
    expect(umaRodada([itemIssue(50, "ana", { closed_by: "ana" })]).postados).toEqual([]);
    expect(umaRodada([itemIssue(50, "ana", { closed_by: "melgarafael" })]).postados.map((p) => p.numero)).toEqual([50]);
  });

  it("a primeira issue fechada pela própria autora não tira a vez da segunda, legítima", () => {
    const primeira = itemIssue(90, "ana", { closed_by: "ana", closed_at: "2027-01-05T10:00:00Z", updated_at: "2027-01-05T10:00:00Z" });
    const segunda = itemIssue(91, "ana", { closed_by: "melgarafael" });
    expect(umaRodada([primeira, segunda]).postados.map((p) => p.numero)).toEqual([91]);
  });

  it("quem é da casa não é agradecido, nem por issue nem por PR (o `author_association` está no --jq)", () => {
    const { postados } = umaRodada([
      itemIssue(60, "deskcomm-bot", { author_association: "COLLABORATOR" }),
      itemPr(61, "deskcomm-bot", { author_association: "COLLABORATOR" }),
    ]);
    expect(postados).toEqual([]);
    // controle: de fora, o mesmo PR é agradecido
    expect(umaRodada([itemPr(61, "bia", { author_association: "CONTRIBUTOR" })]).postados.map((p) => p.numero)).toEqual([61]);
  });

  it("37 issues resolvidas da mesma pessoa NÃO geram 37 leituras de `closed_by`", () => {
    const antigas = Array.from({ length: 36 }, (_, i) =>
      itemIssue(200 + i, "angelus", { closed_at: `2027-01-05T${String(1 + (i % 9)).padStart(2, "0")}:00:00Z`, updated_at: NA_JANELA }),
    );
    const { postados, leiturasDeFechadoPor } = umaRodada([...antigas, itemIssue(300, "angelus")]);
    expect(postados).toEqual([]); // já tem relato anterior: a vez dele passou
    expect(leiturasDeFechadoPor).toBeLessThanOrEqual(2);
  });

  it("`temPrMesclado` pede uma página de um item, sem `--paginate`", () => {
    const { buscas } = umaRodada([itemIssue(70, "ana")]);
    const dele = buscas.find((a) => a.find((x) => x.startsWith("q="))?.includes("is:pr is:merged author:ana"));
    expect(dele, "a busca de PR mesclado por pessoa precisa existir nesta rodada").toBeDefined();
    expect(dele).toContain("per_page=1");
    expect(dele).not.toContain("--paginate");
  });

  it("espaça as buscas: nenhuma colada na outra, abaixo de 30 por minuto", () => {
    const r = rodada([itemIssue(80, "ana"), itemIssue(81, "bia"), itemPr(82, "caio")]);
    try {
      r.corre();
    } finally {
      r.desfaz();
    }
    expect(r.chamadas.buscas.length).toBeGreaterThanOrEqual(6);
    expect(r.chamadas.pausas).toHaveLength(r.chamadas.buscas.length - 1);
    expect(Math.min(...r.chamadas.pausas)).toBeGreaterThanOrEqual(2000);
    expect(PAUSA_ENTRE_BUSCAS_MS * 29).toBeGreaterThan(60_000); // 30 buscas não cabem em menos de um minuto
  });
});

describe("`closed_by` só é lido quando a decisão precisa", () => {
  const i = (numero: number, closedAt: string, login = "ana") => ({
    numero,
    login,
    tipo: "User",
    closedAt,
    titulo: "x",
    estado: "completed",
    associacao: "NONE",
    rotulos: [],
  });

  it("o relato anterior para na primeira issue que não foi fechada pelo autor", () => {
    const lidas: number[] = [];
    const quem = (n: number) => (lidas.push(n), n === 3 ? "melgarafael" : "ana");
    const candidata = i(9, "2027-01-09T00:00:00Z");
    const relatos = [1, 2, 3, 4, 5, 6, 7].map((n) => i(n, `2027-01-0${n}T00:00:00Z`));
    expect(relatoAnterior(candidata, [...relatos, candidata], quem)?.numero).toBe(3);
    expect(lidas).toEqual([1, 2, 3]);
  });

  it("sem relato anterior além dos fechados por ela mesma, a candidata continua sendo a primeira", () => {
    const candidata = i(9, "2027-01-09T00:00:00Z");
    expect(relatoAnterior(candidata, [i(1, "2027-01-02T00:00:00Z"), candidata], () => "ana")).toBeNull();
  });

  it("na janela, descarta as fechadas pela pessoa até a primeira que não foi e não lê as seguintes", () => {
    const lidas: number[] = [];
    const quem = (n: number) => (lidas.push(n), n === 1 ? "ana" : "melgarafael");
    const out = semFechadasPeloAutor([i(1, "2027-01-06T01:00:00Z"), i(2, "2027-01-06T02:00:00Z"), i(3, "2027-01-06T03:00:00Z")], quem);
    expect(out.map((x) => x.numero)).toEqual([2, 3]);
    expect(lidas).toEqual([1, 2]);
  });
});

describe("o workflow", () => {
  const linhas = readFileSync(join(process.cwd(), ".github/workflows/agradecimento.yml"), "utf8")
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("#"));
  const texto = linhas.join("\n");

  it("roda só por relógio ou à mão, só no repositório do dono, com o mínimo de permissão", () => {
    expect(texto).toMatch(/^on:\n {2}schedule:\n {4}- cron: "[^"]+"\n {2}workflow_dispatch:\n/m);
    expect(texto).not.toMatch(/pull_request/);
    expect(texto).toMatch(/^permissions:\n {2}contents: read\n {2}pull-requests: write\n {2}issues: write\n\n/m);
    expect(texto).toContain("if: github.repository_owner == 'melgarafael'");
  });

  it("nenhum `${{ }}` em `run:` — os valores entram por `env:`", () => {
    const runs = linhas.filter((l) => /^\s+(?:- )?run:/.test(l));
    expect(runs).toEqual(["        run: node scripts/agradecimento-no-merge.mjs"]);
  });
});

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
  janelaDaRodada,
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
const lerIssue = (o: { comentarios?: Record<number, string[]>; issues?: IssueFechada[]; prMesclado?: boolean }) => ({
  corpos: (n: number) => o.comentarios?.[n] ?? [],
  relatosDaPessoa: () => (o.issues ?? []).filter(relatoAtendido),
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

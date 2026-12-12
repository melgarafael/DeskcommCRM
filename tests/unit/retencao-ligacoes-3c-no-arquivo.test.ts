import { describe, expect, it } from "vitest";

import { podarArquivoDeWebhooks } from "@/lib/channels/retencao-do-arquivo";

/**
 * O CORPO DAS LIGAÇÕES DO 3C FICA MAIS TEMPO — e SÓ o delas (fork Ruston,
 * 12/12/2026).
 *
 * O painel comercial lê as ligações (`3c.call-history-was-created`) do
 * `webhook_events_log`; com o corpo esvaziado em D+7 o histórico sumia em uma
 * semana. O conserto é uma EXCEÇÃO por `event_type` exato, e não o prazo geral:
 * o geral vale para WAHA/Meta e para `3c.campanha_fora_do_filtro` (lead de
 * outro cliente), e a cascata LGPD não limpa este arquivo — só a poda limpa.
 *
 * O dublê aqui é uma tabela em memória que AVALIA os filtros (inclusive o `or`
 * do passo geral), para que o caso reprove se o UPDATE perder o filtro ou se o
 * `event_type` nulo cair fora do passo geral.
 */

const DIA = 86_400_000;
const LIGACAO = "3c.call-history-was-created";

interface Linha {
  id: string;
  event_type: string | null;
  received_at: string;
  archived_at: string | null;
  raw_body: string | null;
}

type Pred = (l: Linha) => boolean;

/** `event_type.is.null,event_type.not.in.("a","b")` — a única forma de `or` que a poda usa. */
function interpretaOr(expr: string): Pred {
  const m = /^event_type\.is\.null,event_type\.not\.in\.\((.*)\)$/.exec(expr);
  if (!m) throw new Error(`or não suportado pelo dublê: ${expr}`);
  const lista = (m[1] ?? "").split(",").map((v) => v.replace(/^"|"$/g, ""));
  return (l) => l.event_type === null || !lista.includes(l.event_type);
}

function tabela(linhas: Linha[]) {
  const admin = {
    from() {
      const preds: Pred[] = [];
      let op: "select" | "update" | "delete" = "select";
      let valores: Partial<Linha> = {};
      let limite = Infinity;
      let ordem: keyof Linha = "received_at";
      const executa = () => {
        let alvo = linhas.filter((l) => preds.every((p) => p(l)));
        alvo = [...alvo].sort((a, b) => String(a[ordem]).localeCompare(String(b[ordem])));
        alvo = alvo.slice(0, limite);
        if (op === "update") for (const l of alvo) Object.assign(l, valores);
        if (op === "delete") for (const l of alvo) linhas.splice(linhas.indexOf(l), 1);
        return { data: alvo.map((l) => ({ ...l })), error: null };
      };
      const q: Record<string, unknown> = {
        select: () => q,
        update: (v: Partial<Linha>) => { op = "update"; valores = v; return q; },
        delete: () => { op = "delete"; return q; },
        is: (c: keyof Linha) => { preds.push((l) => l[c] === null); return q; },
        eq: (c: keyof Linha, v: unknown) => { preds.push((l) => l[c] === v); return q; },
        lt: (c: keyof Linha, v: string) => { preds.push((l) => String(l[c]) < v); return q; },
        lte: (c: keyof Linha, v: string) => { preds.push((l) => String(l[c]) <= v); return q; },
        or: (expr: string) => { preds.push(interpretaOr(expr)); return q; },
        order: (c: keyof Linha) => { ordem = c; return q; },
        limit: (n: number) => { limite = n; return q; },
        then: (r: (v: unknown) => unknown) => Promise.resolve(executa()).then(r),
      };
      return q;
    },
  };
  return admin as never;
}

const haDias = (d: number) => new Date(Date.now() - d * DIA).toISOString();
const linha = (id: string, event_type: string | null, dias: number): Linha => ({
  id,
  event_type,
  received_at: haDias(dias),
  archived_at: null,
  raw_body: "{corpo}",
});

const OPCOES = {
  diasComCorpo: 7,
  diasParaApagar: 365,
  excecoes: [{ eventType: LIGACAO, diasComCorpo: 90 }],
};

const corpoDe = (linhas: Linha[], id: string) => linhas.find((l) => l.id === id)?.raw_body;

describe("a exceção das ligações do 3C", () => {
  it("(a) ligação do 3C com 10 dias MANTÉM o corpo", async () => {
    const linhas = [linha("lig10", LIGACAO, 10), linha("waha10", "waha.message", 10)];
    await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "lig10")).toBe("{corpo}");
    // Mesma idade, prazos diferentes: a de outro provedor segue o geral.
    expect(corpoDe(linhas, "waha10")).toBeNull();
  });

  it("(a') o UPDATE geral não leva a ligação que está ANTES do corte do lote", async () => {
    // A ligação (9 dias) é mais velha que a última linha do lote geral (8 dias):
    // o `lte(received_at, corte)` a alcançaria se o UPDATE não repetisse o filtro.
    const linhas = [linha("lig9", LIGACAO, 9), linha("waha8", "waha.message", 8)];
    await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "lig9")).toBe("{corpo}");
    expect(corpoDe(linhas, "waha8")).toBeNull();
  });

  it("(b) ligação do 3C com 91 dias PERDE o corpo", async () => {
    const linhas = [linha("lig91", LIGACAO, 91)];
    const r = await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "lig91")).toBeNull();
    expect(linhas[0]?.archived_at).toBeTypeOf("string");
    expect(r.esvaziadas).toBe(1);
  });

  it("(c) WAHA/outro provedor com 10 dias perde (prazo geral)", async () => {
    const linhas = [linha("waha", "waha.message", 10), linha("meta", "meta.messages", 10)];
    await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "waha")).toBeNull();
    expect(corpoDe(linhas, "meta")).toBeNull();
  });

  it("(d) `3c.campanha_fora_do_filtro` com 10 dias perde — lead de outro cliente não ganha prazo", async () => {
    const linhas = [linha("fora", "3c.campanha_fora_do_filtro", 10)];
    await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "fora")).toBeNull();
  });

  it("(e) `event_type` nulo com 10 dias perde — o `not in` sozinho deixaria o nulo de fora", async () => {
    const linhas = [linha("nulo", null, 10)];
    await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(corpoDe(linhas, "nulo")).toBeNull();
  });

  it("(f) idempotente: a segunda rodada não escreve nada", async () => {
    const linhas = [
      linha("lig91", LIGACAO, 91),
      linha("lig10", LIGACAO, 10),
      linha("waha", "waha.message", 10),
      linha("nulo", null, 10),
    ];
    const primeira = await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(primeira.esvaziadas).toBe(3);
    const carimbos = linhas.map((l) => l.archived_at);
    const segunda = await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(segunda).toEqual({ esvaziadas: 0, apagadas: 0, temMais: false });
    expect(linhas.map((l) => l.archived_at)).toEqual(carimbos);
    expect(corpoDe(linhas, "lig10")).toBe("{corpo}");
  });

  it("`temMais` acende se o lote da exceção encher, mesmo com o geral vazio", async () => {
    const linhas = [linha("l1", LIGACAO, 95), linha("l2", LIGACAO, 94), linha("l3", LIGACAO, 93)];
    const r = await podarArquivoDeWebhooks(tabela(linhas), { ...OPCOES, lote: 2 });
    expect(r).toMatchObject({ esvaziadas: 2, temMais: true });
  });

  it("o passo 2 (apagar a linha) não conhece exceção", async () => {
    const linhas = [linha("ligVelha", LIGACAO, 400), linha("wahaVelha", "waha.message", 400)];
    const r = await podarArquivoDeWebhooks(tabela(linhas), OPCOES);
    expect(r.apagadas).toBe(2);
    expect(linhas).toHaveLength(0);
  });
});

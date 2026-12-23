import { describe, expect, it, vi } from "vitest";

import { parseCsv } from "@/lib/contacts/csv";
import { lerPlanilhaDeLeads } from "@/lib/leads/planilha";

import {
  dividirEmLotes,
  enviarEmLotes,
  FalhaDoLote,
  lerPlanilhaEmLotes,
  linhaNaPlanilha,
  type Lote,
} from "./lotes";
import { CSV_MAX_DATA_ROWS } from "./texto";

function planilha(n: number, cabecalho = "nome;telefone"): string {
  const linhas = [cabecalho];
  for (let i = 1; i <= n; i += 1) linhas.push(`Pessoa ${i};1199999${String(i).padStart(4, "0")}`);
  return linhas.join("\r\n");
}

function lotesDe(texto: string, opcoes?: Parameters<typeof dividirEmLotes>[1]) {
  const r = dividirEmLotes(texto, opcoes);
  if ("erro" in r) throw new Error(r.erro);
  return r;
}

describe("dividirEmLotes", () => {
  it("rejects an unclosed field before sending even the first complete batch", () => {
    const text = 'nome,telefone,obs\nAna,11999990001,ok\nBia,11999990002,"texto\nLeo,11999990003,ok';
    expect(dividirEmLotes(text, { linhasPorLote: 1 })).toEqual({
      erro: "O CSV terminou com aspas abertas. Feche as aspas do campo e tente novamente.",
    });
  });

  it("1.201 linhas viram lotes de 500, 500 e 201, cada um com o cabeçalho", () => {
    const r = lotesDe(planilha(1201));
    expect(r.totalDeLinhas).toBe(1201);
    expect(r.lotes.map((l) => l.linhasOriginais.length)).toEqual([500, 500, 201]);
    for (const lote of r.lotes) {
      expect(parseCsv(lote.texto)[0]).toEqual(["nome", "telefone"]);
    }
  });

  it("nenhum lote passa do teto da rota, nem se pedirem mais", () => {
    const r = lotesDe(planilha(1200), { linhasPorLote: 10_000 });
    expect(Math.max(...r.lotes.map((l) => l.linhasOriginais.length))).toBe(CSV_MAX_DATA_ROWS);
  });

  it("cada lote é lido pela rota com as MESMAS células da planilha original", () => {
    const original = 'nome,obs\n"Silva, Maria","disse ""oi""\nem duas linhas"\nJoão;x,y\n';
    const r = lotesDe(original, { linhasPorLote: 1 });
    expect(r.lotes).toHaveLength(2);
    expect(parseCsv(r.lotes[0]!.texto)[1]).toEqual(["Silva, Maria", 'disse "oi"\nem duas linhas']);
    expect(parseCsv(r.lotes[1]!.texto)[1]).toEqual(["João;x", "y"]);
  });

  it("o erro da linha 2 do terceiro lote é a linha 1.002 da planilha", () => {
    const r = lotesDe(planilha(1201));
    expect(linhaNaPlanilha(r.lotes[2]!, 2)).toBe(1002);
    expect(linhaNaPlanilha(r.lotes[0]!, 2)).toBe(2);
    expect(linhaNaPlanilha(r.lotes[1]!, 501)).toBe(1001);
  });

  it("linha em branco não conta e não desalinha a numeração", () => {
    const r = lotesDe("nome,telefone\nAna,1\n,\n\nBia,2\n");
    expect(r.totalDeLinhas).toBe(2);
    expect(r.lotes[0]!.linhasOriginais).toEqual([2, 5]);
  });

  it.each([";", "\t"])("detects %j after empty lines without shifting source rows", (delimiter) => {
    const header = ["nome", "telefone"].join(delimiter);
    const row = ["Silva, Ana", "11999990001"];
    const data = ['"Silva, Ana"', row[1]].join(delimiter);
    const batch = lotesDe(`\uFEFF\r\n\r\n${header}\r\n${data}\r\n`).lotes[0]!;

    expect(parseCsv(batch.texto)).toEqual([["nome", "telefone"], row]);
    expect(batch.linhasOriginais).toEqual([4]);
  });

  it("numera como o Excel: quebra dentro da célula não conta como linha nova", () => {
    const r = lotesDe('nome,obs\nAna,"primeira\r\nsegunda"\nBia,erro\n');
    expect(r.lotes[0]!.linhasOriginais).toEqual([2, 3]);
    expect(linhaNaPlanilha(r.lotes[0]!, 3)).toBe(3);
  });

  it("recusa uma linha que não cabe em um lote", () => {
    expect(dividirEmLotes("nome\n" + "x".repeat(100), { bytesPorLote: 50 })).toEqual({
      erro: "Uma linha da planilha é grande demais para importar. Reduza o conteúdo dela e tente novamente. Linha:",
      complemento: " 2",
    });
  });

  it("quebra por bytes antes de chegar às linhas", () => {
    const grande = "x".repeat(1000);
    const texto = ["nome", ...Array.from({ length: 50 }, () => grande)].join("\n");
    const r = lotesDe(texto, { bytesPorLote: 10_000 });
    expect(r.lotes.length).toBeGreaterThan(1);
    for (const l of r.lotes)
      expect(new TextEncoder().encode(l.texto).length).toBeLessThanOrEqual(10_000);
  });

  it("planilha só com cabeçalho é recusada", () => {
    expect(dividirEmLotes("nome,telefone\n")).toEqual({
      erro: "CSV vazio ou sem linhas de dados.",
    });
  });

  it("o lote de negócios lê igual na rota de leads", () => {
    const r = lotesDe("Negócio;Contato;Telefone\nVenda A;Ana;11999990001\n");
    const lido = lerPlanilhaDeLeads(r.lotes[0]!.texto);
    expect("erro" in lido).toBe(false);
    if (!("erro" in lido)) expect(lido.leads[0]!.title).toBe("Venda A");
  });
});

describe("lerPlanilhaEmLotes", () => {
  it("decodifica cp1252 como a rota faz", async () => {
    const bytes = new Uint8Array([
      ...new TextEncoder().encode("nome\n"),
      0x41,
      0xe7,
      0xe3,
      0x6f,
      0x0a,
    ]);
    const r = await lerPlanilhaEmLotes(new Blob([bytes]));
    if ("erro" in r) throw new Error(r.erro);
    expect(parseCsv(r.lotes[0]!.texto)[1]).toEqual(["Ação"]);
  });
});

describe("enviarEmLotes", () => {
  const lotes: Lote[] = [0, 1, 2].map((i) => ({ texto: `l${i}`, linhasOriginais: [i] }));
  const semEspera = () => Promise.resolve();

  it("envia em sequência, um de cada vez", async () => {
    let emVoo = 0;
    let picoDeVoo = 0;
    const enviar = vi.fn(async (l: Lote) => {
      emVoo += 1;
      picoDeVoo = Math.max(picoDeVoo, emVoo);
      await Promise.resolve();
      emVoo -= 1;
      return l.texto;
    });
    const d = await enviarEmLotes(lotes, enviar, {
      reenviarComSeguranca: true,
      esperar: semEspera,
    });
    expect(d).toEqual({ resultados: ["l0", "l1", "l2"] });
    expect(picoDeVoo).toBe(1);
  });

  it("com dedup no servidor, falha de rede reenvia o mesmo lote", async () => {
    const enviar = vi
      .fn()
      .mockResolvedValueOnce("ok0")
      .mockRejectedValueOnce(new FalhaDoLote("rede", null))
      .mockResolvedValueOnce("ok1")
      .mockResolvedValueOnce("ok2");
    const d = await enviarEmLotes(lotes, enviar, {
      reenviarComSeguranca: true,
      esperar: semEspera,
    });
    expect(d.resultados).toEqual(["ok0", "ok1", "ok2"]);
    expect(enviar).toHaveBeenCalledTimes(4);
  });

  it("sem dedup no servidor, NUNCA reenvia sozinho — para e diz onde", async () => {
    const enviar = vi
      .fn()
      .mockResolvedValueOnce("ok0")
      .mockRejectedValueOnce(new FalhaDoLote("timeout", 504));
    const d = await enviarEmLotes(lotes, enviar, {
      reenviarComSeguranca: false,
      esperar: semEspera,
    });
    expect(d).toEqual({ resultados: ["ok0"], parouNoLote: 1, motivo: "timeout" });
    expect(enviar).toHaveBeenCalledTimes(2);
  });

  it("recusa do conteúdo (422) não é reenviada nem com dedup", async () => {
    const enviar = vi.fn().mockRejectedValue(new FalhaDoLote("Cabeçalho inválido", 422));
    const d = await enviarEmLotes(lotes, enviar, {
      reenviarComSeguranca: true,
      esperar: semEspera,
    });
    expect(d.parouNoLote).toBe(0);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it("recusa da rota é marcada como recusa; rede e 5xx não", async () => {
    const recusa = await enviarEmLotes(
      lotes,
      vi.fn().mockRejectedValue(new FalhaDoLote("Cabeçalho inválido", 422)),
      { reenviarComSeguranca: false },
    );
    expect(recusa).toEqual({
      resultados: [],
      parouNoLote: 0,
      motivo: "Cabeçalho inválido",
      recusado: true,
    });

    for (const status of [null, 429, 504]) {
      const d = await enviarEmLotes(
        lotes,
        vi.fn().mockRejectedValue(new FalhaDoLote("x", status)),
        {
          reenviarComSeguranca: false,
        },
      );
      expect(d.recusado).toBeUndefined();
    }
  });

  it("retoma do lote em que parou", async () => {
    const enviar = vi.fn(async (l: Lote) => l.texto);
    const d = await enviarEmLotes(lotes, enviar, { reenviarComSeguranca: false, aPartirDe: 2 });
    expect(d.resultados).toEqual(["l2"]);
  });

  it("parar depois do lote atual", async () => {
    let cancelar = false;
    const enviar = vi.fn(async (l: Lote) => {
      cancelar = true;
      return l.texto;
    });
    const d = await enviarEmLotes(lotes, enviar, {
      reenviarComSeguranca: true,
      cancelado: () => cancelar,
    });
    expect(d).toEqual({ resultados: ["l0"], parouNoLote: 1, cancelado: true });
  });
});

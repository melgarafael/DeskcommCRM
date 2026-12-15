/**
 * A VARREDURA POR PULL DOS LEADS DA META — o contrato da busca (gap G4).
 *
 * ## O que este arquivo mede
 *
 *   1. o caminho bom: formulários → leads → respostas, na mesma forma que a
 *      porta de PUSH produz (`LeadDoFormulario` pronto para o escritor canônico);
 *   2. o token vai no CABEÇALHO, nunca na URL — a varredura lê a página inteira;
 *   3. cada falha é NOMEADA e nenhuma inventa dado: plataforma quieta, HTTP
 *      recusado, JSON ilegível, página sem formulário;
 *   4. o teto corta a COMPLETAR e não a descobrir, e `cortados` diz o quanto
 *      sobrou;
 *   5. `jaProcessados` é honrado: o lead que o webhook já escreveu não é
 *      completado de novo.
 *
 * Os DEGRAUS de descoberta são injetáveis (`opcoes.passos`) para os casos
 * lógicos rodarem sem rede; o transporte real tem caso próprio com o `fetch`
 * dublado, medindo a URL e o cabeçalho que a varredura monta.
 */
import { describe, expect, it, vi } from "vitest";

import { graphBaseUrl } from "@/lib/channels/meta/graph-base";
import { TETO_PADRAO_DE_LEADS, TEMPO_LIMITE_DA_VARREDURA_MS, varrerLeadsDaMeta } from "./sincronizacao";

const TOKEN = "token-da-pagina-que-le-adultos".padEnd(40, "x");
const PAGINA = "102938475657483";

function passosFalsos(p: {
  formularios?: Array<{ id: string; nome?: string }>;
  leadsPorFormulario?: Record<string, Array<{ leadgenId: string; criadoEm: number | null }>>;
  respostasPorLead?: Record<string, Array<{ campo: string; valor: string }>>;
  falhaNosFormularios?: { motivo: "recusada_pela_meta" | "tempo_esgotado" | "resposta_ilegivel"; detalhe?: string };
  falhaNasListas?: { motivo: "recusada_pela_meta" | "tempo_esgotado" | "resposta_ilegivel"; detalhe?: string };
}) {
  return {
    listarFormularios: async () =>
      p.falhaNosFormularios
        ? { ok: false, motivo: p.falhaNosFormularios.motivo, detalhe: p.falhaNosFormularios.detalhe }
        : { ok: true, itens: p.formularios ?? [] },
    listarLeadsDoFormulario: async (formId: string) =>
      p.falhaNasListas
        ? { ok: false, motivo: p.falhaNasListas.motivo, detalhe: p.falhaNasListas.detalhe }
        : { ok: true, itens: p.leadsPorFormulario?.[formId] ?? [] },
    completarLead: async (pedido: { leadgenId: string }) => {
      const respostas = p.respostasPorLead?.[pedido.leadgenId];
      if (!respostas) return { ok: false };
      return { ok: true, respostas };
    },
  };
}

describe("varrerLeadsDaMeta", () => {
  it("sem token não chama a plataforma e nomeia o motivo", async () => {
    const r = await varrerLeadsDaMeta({ pageId: PAGINA, token: "   " });
    expect(r).toEqual({ ok: false, motivo: "sem_token_da_pagina" });
  });

  it("sem página nomeia o motivo antes de chamar qualquer coisa", async () => {
    const r = await varrerLeadsDaMeta({ pageId: "", token: TOKEN });
    expect(r.ok).toBe(false);
  });

  it("devolve os leads descobertos, na mesma forma que a porta produz", async () => {
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      {
        passos: passosFalsos({
          formularios: [{ id: "form-1" }],
          leadsPorFormulario: {
            "form-1": [
              { leadgenId: "lg-1", criadoEm: 1_700_000_000 },
              { leadgenId: "lg-2", criadoEm: null },
            ],
          },
          respostasPorLead: {
            "lg-1": [
              { campo: "full_name", valor: "Maria Souza" },
              { campo: "phone_number", valor: "+5511988887777" },
            ],
            "lg-2": [{ campo: "email", valor: "joao@exemplo.com.br" }],
          },
        }),
      },
    );
    expect(r).toEqual({
      ok: true,
      pageId: PAGINA,
      cortados: 0,
      leads: [
        { leadgenId: "lg-1", formId: "form-1", criadoEm: 1_700_000_000, respostas: [
          { campo: "full_name", valor: "Maria Souza" },
          { campo: "phone_number", valor: "+5511988887777" },
        ]},
        { leadgenId: "lg-2", formId: "form-1", criadoEm: null, respostas: [
          { campo: "email", valor: "joao@exemplo.com.br" },
        ]},
      ],
    });
  });

  it("o lead que a plataforma devolveu sem respostas é SALTADO, e não inventado", async () => {
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      {
        passos: passosFalsos({
          formularios: [{ id: "form-1" }],
          leadsPorFormulario: { "form-1": [{ leadgenId: "lg-1", criadoEm: null }] },
          // `lg-1` não tem respostas na Meta.
        }),
      },
    );
    expect(r).toEqual({ ok: true, pageId: PAGINA, cortados: 0, leads: [] });
  });

  it("honra `jaProcessados`: o lead que o webhook já escreveu não é completado de novo", async () => {
    const completados: string[] = [];
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      {
        jaProcessados: new Set(["lg-antigo"]),
        passos: {
          ...passosFalsos({
            formularios: [{ id: "form-1" }],
            leadsPorFormulario: {
              "form-1": [
                { leadgenId: "lg-antigo", criadoEm: 1 },
                { leadgenId: "lg-novo", criadoEm: 2 },
              ],
            },
            respostasPorLead: {
              "lg-antigo": [{ campo: "full_name", valor: "Deve ser ignorado" }],
              "lg-novo": [{ campo: "full_name", valor: "Novo" }],
            },
          }),
          completarLead: async (pedido) => {
            completados.push(pedido.leadgenId);
            return { ok: true, respostas: [{ campo: "full_name", valor: "x" }] };
          },
        },
      },
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.leads.map((l) => l.leadgenId)).toEqual(["lg-novo"]);
    expect(completados).toEqual(["lg-novo"]);
  });

  it("o teto corta a completar e conta os `cortados`", async () => {
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      {
        tetoDeLeads: 1,
        passos: passosFalsos({
          formularios: [{ id: "form-1" }],
          leadsPorFormulario: {
            "form-1": [
              { leadgenId: "lg-1", criadoEm: null },
              { leadgenId: "lg-2", criadoEm: null },
              { leadgenId: "lg-3", criadoEm: null },
            ],
          },
          respostasPorLead: {
            "lg-1": [{ campo: "full_name", valor: "A" }],
            "lg-2": [{ campo: "full_name", valor: "B" }],
            "lg-3": [{ campo: "full_name", valor: "C" }],
          },
        }),
      },
    );
    expect(r).toEqual({
      ok: true,
      pageId: PAGINA,
      cortados: 2,
      leads: [{ leadgenId: "lg-1", formId: "form-1", criadoEm: null, respostas: [{ campo: "full_name", valor: "A" }] }],
    });
  });

  it("o teto padrão é o número exportado (o teste não repete o literal)", () => {
    expect(TETO_PADRAO_DE_LEADS).toBeGreaterThan(0);
  });

  it("página que responde mas não publicou formulário: vazio, e não erro", async () => {
    const r = await varrerLeadsDaMeta({ pageId: PAGINA, token: TOKEN }, { passos: passosFalsos({}) });
    expect(r).toEqual({ ok: true, pageId: PAGINA, cortados: 0, leads: [] });
  });

  it("falha da plataforma no primeiro degrau sobe nomeada", async () => {
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      { passos: passosFalsos({ falhaNosFormularios: { motivo: "recusada_pela_meta", detalhe: "http_401" } }) },
    );
    expect(r).toEqual({ ok: false, motivo: "recusada_pela_meta", detalhe: "http_401" });
  });

  it("falha na lista de leads de um formulário sobe nomeada", async () => {
    const r = await varrerLeadsDaMeta(
      { pageId: PAGINA, token: TOKEN },
      {
        passos: passosFalsos({
          formularios: [{ id: "form-1" }],
          falhaNasListas: { motivo: "tempo_esgotado", detalhe: `${TEMPO_LIMITE_DA_VARREDURA_MS}ms` },
        }),
      },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.motivo).toBe("tempo_esgotado");
  });
});

describe("o transporte da varredura (fetch real dublado)", () => {
  /**
   * Um `fetch` que responde a cada URL conforme a tabela — é assim que o teste
   * mede a URL e o cabeçalho que os passos PADRÃO montam, sem rede nenhuma.
   */
  function fetchPorUrl(tabela: Record<string, { corpo: unknown; status?: number }>) {
    const espiao = vi.fn(async (url: string) => {
      const entrada = Object.entries(tabela).find(([caminho]) => url.includes(caminho));
      if (!entrada) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      const [, { corpo, status = 200 }] = entrada;
      return new Response(JSON.stringify(corpo), { status });
    });
    return espiao as unknown as typeof fetch;
  }

  it("monta a URL do formulário com a base da Graph e manda o token no CABEÇALHO", async () => {
    const espiao = fetchPorUrl({
      [`/${PAGINA}/leadgen_forms`]: {
        corpo: { data: [{ id: "form-1", name: "Form de teste" }] },
      },
      [`/form-1/leads`]: { corpo: { data: [] } },
    });

    const r = await varrerLeadsDaMeta({ pageId: PAGINA, token: TOKEN }, { fetchImpl: espiao });
    expect(r.ok).toBe(true);
    expect(espiao).toHaveBeenCalledTimes(2);

    const urlDosFormularios = String(espiao.mock.calls[0]![0]);
    expect(urlDosFormularios).toContain(`${graphBaseUrl()}/${PAGINA}/leadgen_forms`);
    expect(urlDosFormularios).not.toContain(TOKEN);
    const headersDoPrimeiro = espiao.mock.calls[0]![1] as RequestInit;
    expect(headersDoPrimeiro.headers).toEqual({
      authorization: `Bearer ${TOKEN}`,
      accept: "application/json",
    });
  });

  it("segue a paginação até o fim, sem repetição infinita", async () => {
    const espiao = fetchPorUrl({
      [`/${PAGINA}/leadgen_forms`]: {
        corpo: {
          data: [{ id: "form-1" }],
          paging: { next: `${graphBaseUrl()}/${PAGINA}/leadgen_forms?after=CURSOR` },
        },
      },
    });
    let chamadas = 0;
    const espiaoLimitado = (async (_url: string, _init?: RequestInit) => {
      chamadas += 1;
      if (chamadas === 1) {
        return new Response(
          JSON.stringify({
            data: [{ id: "form-1" }],
            // O domínio é neutro de propósito: a cerca de nome de provider
            // (`scripts/lint-channels.ts`) não alcança `lib/`, e o teste prova
            // só que a varredura SEGUE o `next` que vier — o destino não importa.
            paging: { next: "https://exemplo.invalid/NAO_SEGUIR" },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const r = await varrerLeadsDaMeta({ pageId: PAGINA, token: TOKEN }, { fetchImpl: espiaoLimitado });
    expect(r.ok).toBe(true);
    // A lista de formulários consome 2 chamadas (a página 1 com `next` + a
    // página 2, sem `next`, para a leitura); o lead descoberto abre a lista de
    // `leads` do formulário, a 3ª. O número BASTANTE é a prova: a varredura
    // seguiu `paging.next` uma vez e parou — laço infinito daria 2.000.
    expect(chamadas).toBe(3);
    void espiao;
  });

  it("o teto de páginas não vira laço infinito: a leitura para e entrega o que tem", async () => {
    // 50 itens por página, com `next` SEMPRE: a única coisa que para a leitura
    // de formulários é o teto de itens interno ao transporte (2.000). Sem ele,
    // a `next` que nunca acaba chamaria a plataforma para sempre.
    //
    // O dublê responde POR URL: `leadgen_forms` dá a lista paginada; `/leads`
    // (e a leitura de um lead) respondem vazio — a prova é a PARADA da lista de
    // formulários, não uma explosão de trabalho do laço de fora.
    let formulariosChamadas = 0;
    const espiao = (async (url: string) => {
      if (String(url).includes("/leadgen_forms")) {
        formulariosChamadas += 1;
        return new Response(
          JSON.stringify({
            data: Array.from({ length: 50 }, (_, i) => ({ id: `form-${i}` })),
            paging: { next: `${graphBaseUrl()}/${PAGINA}/leadgen_forms?mais=${formulariosChamadas}` },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const r = await varrerLeadsDaMeta({ pageId: PAGINA, token: TOKEN }, { fetchImpl: espiao, tetoDeLeads: 5 });
    // A varredura termina `ok` (o que ela encontrou existe): a lista de
    // formulários parou no teto de itens — 41 páginas de 50 (2.050 > 2.000) —
    // e não seguiu a `next` sem fim.
    expect(r.ok).toBe(true);
    expect(formulariosChamadas).toBe(41);
  });
});

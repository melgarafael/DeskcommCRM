/**
 * Prova de `lerProvaDaAtribuicaoMeta` (gap G10): a leitura tabela-primeira
 * com fallback no jsonb, sem banco.
 *
 *   1. linha completa na tabela → sai `origem: "tabela"`;
 *   2. linha incompleta (uuid ruim / instante ausente) → NÃO inventa: cai no
 *      jsonb, que a RPC gravou em dupla;
 *   3. sem linha nenhuma + jsonb presente → `origem: "jsonb"`;
 *   4. tabela inexistente na instalação (erro de leitura) → cai no jsonb,
 *      nunca derruba o despacho;
 *   5. nem tabela nem jsonb → `null` ("sem_prova_causal" no despacho).
 */
import { describe, expect, it } from "vitest";

import { lerProvaDaAtribuicaoMeta } from "./atribuicao-meta";

const CLIQUE = "W_sBk0aZxY9z";
const MSG = "33333333-3333-4333-8333-333333333333";
const CONVA = "44444444-4444-4444-8444-444444444444";
const QUANDO = "2026-07-01T10:00:00.000Z";

const jsonb = (prova?: unknown) =>
  prova === undefined ? {} : { meta_capi_lead_birth_v1: prova };

const jsonbCompleto = {
  platform: "meta_ads",
  source_type: "ad",
  ctwa_clid: CLIQUE,
  message_id: MSG,
  conversation_id: CONVA,
  captured_at: QUANDO,
};

function adminCom(tabela: { data?: unknown; error?: unknown }): unknown {
  const final = {
    maybeSingle: () =>
      Promise.resolve({
        data: tabela.data ?? null,
        error: tabela.error ?? null,
      }),
  };
  const encadeado = {
    eq: () => encadeado,
    order: () => encadeado,
    limit: () => final,
  };
  return { from: () => ({ select: () => encadeado }) };
}

describe("tabela primeiro", () => {
  it("linha completa na tabela serve a prova com origem 'tabela'", async () => {
    const admin = adminCom({
      data: { ctwa_clid: CLIQUE, message_id: MSG, conversation_id: CONVA, captured_at: QUANDO },
    });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb());
    expect(prova).toEqual({
      plataforma: "meta_ads",
      source_type: "ad",
      ctwa_clid: CLIQUE,
      message_id: MSG,
      conversation_id: CONVA,
      captured_at: QUANDO,
      origem: "tabela",
    });
  });

  it("linha sem uuid de mensagem não inventa âncora: cai no jsonb", async () => {
    const admin = adminCom({
      data: { ctwa_clid: CLIQUE, message_id: "não-uuid", conversation_id: CONVA, captured_at: QUANDO },
    });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb(jsonbCompleto));
    expect(prova?.origem).toBe("jsonb");
    expect(prova?.message_id).toBe(MSG);
  });

  it("linha com instante ilegível não é prova: cai no jsonb", async () => {
    const admin = adminCom({
      data: { ctwa_clid: CLIQUE, message_id: MSG, conversation_id: CONVA, captured_at: "amanhã" },
    });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb(jsonbCompleto));
    expect(prova?.origem).toBe("jsonb");
  });

  it("sem linha, o jsonb legado responde com origem 'jsonb'", async () => {
    const admin = adminCom({ data: null });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb(jsonbCompleto));
    expect(prova?.origem).toBe("jsonb");
    expect(prova?.ctwa_clid).toBe(CLIQUE);
  });
});

describe("falha da leitura da tabela", () => {
  it("tabela inexistente na instalação: erro de leitura não derruba, cai no jsonb", async () => {
    const admin = adminCom({ error: { message: 'relation "public.meta_ad_attributions" does not exist' } });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb(jsonbCompleto));
    expect(prova?.origem).toBe("jsonb");
    expect(prova?.ctwa_clid).toBe(CLIQUE);
  });

  it("tabela em erro E sem jsonb: `null` (sem prova causal)", async () => {
    const admin = adminCom({ error: { message: "falha" } });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb());
    expect(prova).toBeNull();
  });
});

describe("sem prova nenhuma", () => {
  it("sem linha e sem jsonb: `null` — o despacho responde 'sem_prova_causal'", async () => {
    const admin = adminCom({ data: null });
    const prova = await lerProvaDaAtribuicaoMeta(admin as never, "org", "lead", jsonb());
    expect(prova).toBeNull();
  });

  it("jsonb com prova em formato ruim não é prova: `null`", async () => {
    const admin = adminCom({ data: null });
    const prova = await lerProvaDaAtribuicaoMeta(
      admin as never,
      "org",
      "lead",
      jsonb({ platform: "outra", ctwa_clid: "x" }),
    );
    expect(prova).toBeNull();
  });
});

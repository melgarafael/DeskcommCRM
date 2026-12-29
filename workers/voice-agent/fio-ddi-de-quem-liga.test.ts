/**
 * TESTE DO FIO: a ligação sem DDI acha a ficha que o WhatsApp criou.
 *
 * Aqui o resolvedor é o de verdade, sobre um banco em memória que FILTRA. Os
 * outros testes de fio trocam o resolvedor por um dublê e não veriam o defeito:
 * o tronco entrega `11999990000`, a ficha é `+5511999990000`, e a ligação criava
 * uma segunda ficha, que não herdava nem o bloqueio.
 *
 * SABOTAGEM: em `lerNumeroDeQuemLiga`, devolver sempre `comoChegou` derruba os
 * casos do +55; tirar a consulta da `alternativa` derruba o do estrangeiro e o
 * do bloqueio na ficha antiga.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;

const fakes = vi.hoisted(() => ({
  tabelas: {} as Record<string, Array<Record<string, unknown>>>,
  hangup: vi.fn<(...a: Array<unknown>) => unknown>(),
  continuar: vi.fn<(...a: Array<unknown>) => unknown>(),
  garantir: vi.fn<(...a: Array<unknown>) => unknown>(async () => ({ criado: true })),
}));

vi.mock("@/lib/supabase/admin", () => {
  function consulta(tabela: string) {
    const filtros: Array<(l: Linha) => boolean> = [];
    const achadas = () => (fakes.tabelas[tabela] ?? []).filter((l) => filtros.every((f) => f(l)));
    const elo = {
      select: () => elo,
      eq: (c: string, v: unknown) => (filtros.push((l) => l[c] === v), elo),
      in: (c: string, vs: Array<unknown>) => (filtros.push((l) => vs.includes(l[c])), elo),
      is: (c: string, v: unknown) => (filtros.push((l) => (l[c] ?? null) === v), elo),
      limit: async (n: number) => ({ data: achadas().slice(0, n), error: null }),
      maybeSingle: async () => ({ data: achadas()[0] ?? null, error: null }),
      insert: (linha: Linha) => {
        const nova = { id: `${tabela}-nova`, ...linha };
        (fakes.tabelas[tabela] ??= []).push(nova);
        const r = { data: nova, error: null };
        return {
          select: () => ({ single: async () => r }),
          then: (ok: (x: unknown) => unknown) => Promise.resolve(r).then(ok),
        };
      },
    };
    return elo;
  }
  return {
    createAdminClient: () => ({
      from: consulta,
      rpc: (_nome: string, { p_number }: { p_number: string }) => ({
        single: async () => ({
          data: fakes.tabelas.phone_numbers!.find((l) => l.number === p_number) ?? null,
          error: null,
        }),
      }),
    }),
  };
});

vi.mock("@/lib/voip/ariClient", () => ({
  connectAriEvents: () => undefined,
  hangupChannel: (...args: Array<unknown>) => fakes.hangup(...args),
  setChannelVariable: async () => undefined,
  continueDialplan: (...args: Array<unknown>) => fakes.continuar(...args),
}));
vi.mock("@/lib/leads/nascimento-do-lead", () => ({
  garantirLeadDaConversa: (...args: Array<unknown>) => fakes.garantir(...args),
}));
vi.mock("@/lib/ai/agents", () => ({ getActiveVoiceAgent: async () => null }));
vi.mock("@/lib/ai/knowledge/busca", () => ({
  buscarConhecimento: async () => ({ trechos: [] }),
  resolverAcervoDoAgente: async () => [],
}));
vi.mock("@/lib/organizacao/operante", () => ({ ehOperante: () => true }));

import { handleStasisStart } from "./index";

const ORG = "org-do-fio";

function preparar(linha: string, contatos: Array<Linha> = [], country: string | null = null) {
  fakes.tabelas = {
    organizations: [{ id: ORG, country }],
    phone_numbers: [
      { number: linha, organization_id: ORG, routing_mode: "ai", default_ai_agent_id: null, is_active: true },
    ],
    contacts: contatos.map((c) => ({ organization_id: ORG, ...c })),
    contact_phones: [],
    voice_calls: [],
  };
}

const ligar = (numero: string, exten = "s") =>
  handleStasisStart({
    type: "StasisStart",
    channel: { id: "canal-do-fio", dialplan: { exten }, caller: { number: numero } },
  });

beforeEach(() => vi.clearAllMocks());

describe("fio do DDI de quem liga", () => {
  it.each([
    ["tronco de DID único", "+551131350000", "s"],
    ["tronco que informa o número discado", "551131350000", "551131350000"],
    ["linha cadastrada sem DDI, organização sem país declarado", "1131350000", "1131350000"],
  ])("%s: usa a ficha do WhatsApp, sem criar outra", async (_caso, linha, exten) => {
    preparar(linha, [{ id: "do-whatsapp", phone_number: "+5511999990000" }]);
    await ligar("11999990000", exten);
    expect(fakes.tabelas.contacts).toHaveLength(1);
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({
      contact_id: "do-whatsapp",
      peer_phone: "+5511999990000",
    });
    expect(fakes.garantir.mock.calls[0]![1]).toMatchObject({ contactId: "do-whatsapp" });
  });

  it("ficha bloqueada recusa a ligação que chega sem DDI", async () => {
    preparar("+551131350000", [{ id: "bloq", phone_number: "+5511999990000", is_blocked: true }]);
    await ligar("11999990000");
    expect(fakes.hangup).toHaveBeenCalledTimes(1);
    expect(fakes.continuar).not.toHaveBeenCalled();
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({ end_reason: "contact_blocked" });
  });

  it("bloqueio feito na ficha antiga, gravada sem o 55, continua valendo", async () => {
    preparar("+551131350000", [
      { id: "do-whatsapp", phone_number: "+5511999990000" },
      { id: "antiga", phone_number: "+11999990000", is_blocked: true },
    ]);
    await ligar("11999990000");
    expect(fakes.hangup).toHaveBeenCalledTimes(1);
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({ contact_id: "do-whatsapp" });
  });

  it("bloqueio na ficha gravada com o 00 na frente continua valendo", async () => {
    // Antes desta leitura, `00351912345678` virava a ficha `+00351912345678`.
    preparar("+551131350000", [
      { id: "antiga-00", phone_number: "+00351912345678", is_blocked: true },
    ]);
    await ligar("00351912345678");
    expect(fakes.hangup).toHaveBeenCalledTimes(1);
    expect(fakes.continuar).not.toHaveBeenCalled();
    expect(fakes.tabelas.contacts).toHaveLength(1);
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({
      contact_id: "antiga-00",
      peer_phone: "+351912345678",
      end_reason: "contact_blocked",
    });
  });

  it("número com 00 desconhecido nasce em E.164, sem a marca de presunção", async () => {
    preparar("+551131350000");
    await ligar("00351912345678");
    expect(fakes.tabelas.contacts![0]).toMatchObject({ phone_number: "+351912345678" });
    expect(fakes.tabelas.contacts![0]!.source_metadata).not.toHaveProperty("ddi_presumido");
  });

  it("número desconhecido nasce com +55 e com a presunção marcada", async () => {
    preparar("+551131350000");
    await ligar("11999990000");
    expect(fakes.tabelas.contacts![0]).toMatchObject({
      phone_number: "+5511999990000",
      source_metadata: { origem: "chamada_recebida", ddi_presumido: "55" },
    });
  });

  it("estrangeiro já cadastrado, cujos dígitos caberiam no Brasil, é achado pela leitura literal", async () => {
    preparar("+551131350000", [{ id: "madri", phone_number: "+34912345678" }]);
    await ligar("34912345678");
    expect(fakes.tabelas.contacts).toHaveLength(1);
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({ contact_id: "madri", peer_phone: "+34912345678" });
  });

  it.each([
    ["linha portuguesa, mesmo em organização brasileira", "+351211234567", "BR"],
    ["linha sem DDI em organização portuguesa", "211234567", "PT"],
  ])("%s: o 55 não é presumido", async (_caso, linha, pais) => {
    preparar(linha, [], pais);
    await ligar("11999990000");
    expect(fakes.tabelas.contacts![0]).toMatchObject({
      phone_number: "+11999990000",
      source_metadata: { origem: "chamada_recebida" },
    });
    expect(fakes.tabelas.contacts![0]!.source_metadata).not.toHaveProperty("ddi_presumido");
  });

  it("chamada anônima não cria ficha e segue para o atendimento", async () => {
    preparar("+551131350000");
    await ligar("anonymous");
    expect(fakes.tabelas.contacts).toHaveLength(0);
    expect(fakes.continuar).toHaveBeenCalledTimes(1);
    expect(fakes.tabelas.voice_calls![0]).toMatchObject({ contact_id: null, peer_phone: "anonymous" });
  });
});

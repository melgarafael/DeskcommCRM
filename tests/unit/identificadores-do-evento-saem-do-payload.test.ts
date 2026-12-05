/**
 * O MÍNIMO da etapa (#5391) é conferido contra o payload que VAI SAIR, não
 * contra uma lista paralela.
 *
 * O CR da #5391 apontou o defeito: `envio.handler.ts` montava o conjunto
 * "disponível" à parte (`ph` se há telefone, `fbc`/`fbp` do clique). Enquanto
 * o transporte mandava exatamente esses campos, os dois concordavam por
 * coincidência; no dia em que o transporte passasse a mandar e-mail e nome, a
 * lista paralela diria "presente" para um e-mail que a normalização descartou
 * e o evento sairia sem ele — com `sent` no livro-razão.
 *
 * A cura foi a fonte única: `transporte.identificadoresNoEvento` responde
 * lendo a MESMA montagem do `user_data`. Este teste prende a igualdade — se
 * alguém voltar a responder por lista própria (por exemplo trocando o corpo da
 * função por `telefone ? ["ph"] : []`), `fbc`/`fbp`, que ESTÃO no fio, somem
 * da resposta e o teste cai.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { transporteMeta } from "@/lib/plataformas-de-anuncio/meta/conversions";
import { identificadoresQueFaltam } from "@/lib/conversoes/identificadores-da-conversao";
import { transporteGoogle } from "@/lib/plataformas-de-anuncio/google/conversions";
import { montarEvento } from "@/lib/plataformas-de-anuncio/google/data-manager";
import type { ConversaoOffline, CredencialDeConversao } from "@/lib/plataformas-de-anuncio/types";

const ORG = "11111111-1111-1111-1111-111111111111";
const LEAD = "22222222-2222-2222-2222-222222222222";

const credencialMeta: CredencialDeConversao = {
  datasetId: "123456789012345",
  accessToken: "tok",
  testEventCode: null,
};

const credencialGoogle = (enviarTelefone: boolean): CredencialDeConversao => ({
  datasetId: "1234567890",
  accessToken: "tok",
  testEventCode: null,
  google: {
    refreshToken: "refresh",
    customerId: "1234567890",
    loginCustomerId: null,
    conversionActionId: "777",
    enviarTelefone,
  },
});

const conversao = (parcial: Partial<ConversaoOffline> = {}): ConversaoOffline => ({
  organizationId: ORG,
  leadId: LEAD,
  evento: "Purchase",
  eventoId: `${LEAD}:Purchase`,
  // Recente, e não uma data fixa: o transporte recusa evento com mais de 7
  // dias (`IDADE_MAXIMA_MS`), então uma data cravada no teste vira bomba de
  // tempo — ele reprova sozinho uma semana depois de escrito, sem ninguém
  // tocar no código.
  ocorridoEm: new Date(Date.now() - 60_000),
  cliqueDeOrigem: "",
  identidadeDoNavegador: { fbc: "fb.1.1700000000.FBC", fbp: "fb.1.1700000000.FBP" },
  telefone: "5511988887777",
  valorCentavos: 497_00,
  moeda: "BRL",
  ...parcial,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("o que o evento leva é respondido pela montagem do payload (#5391)", () => {
  it("META: a resposta é exatamente as chaves do `user_data` que sai no fio", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    const conversaoDaVenda = conversao();
    const resposta = transporteMeta.identificadoresNoEvento(credencialMeta, conversaoDaVenda);
    await transporteMeta.enviar(credencialMeta, conversaoDaVenda);

    const init = spy.mock.calls[0]?.[1] as RequestInit;
    const enviado = JSON.parse(String(init.body)) as {
      data: Array<{ user_data: Record<string, unknown> }>;
    };
    const chavesNoFio = Object.keys(enviado.data[0]!.user_data);

    // `fbc`/`fbp` são o caso que a lista paralela perdia: ela só olhava
    // telefone e cookies do clique de PÁGINA, e um `fbc` do formulário (o que
    // este evento leva) não estava no código dela por nome nenhum.
    expect(chavesNoFio).toEqual(expect.arrayContaining(["fbc", "fbp", "ph"]));
    expect([...resposta].sort()).toEqual([...chavesNoFio].sort());
  });

  it("META: sem telefone e sem cookies só o clique vai ao `user_data` — e ele não é vocabulário da etapa", () => {
    expect(
      transporteMeta.identificadoresNoEvento(
        credencialMeta,
        conversao({ identidadeDoNavegador: undefined, telefone: null, cliqueDeOrigem: "ctwa-1" }),
      ),
    ).toEqual(["ctwa_clid"]);
  });

  it("GOOGLE: o `ph` só conta quando o opt-in liga — a mesma régua do payload", () => {
    expect(
      transporteGoogle.identificadoresNoEvento(credencialGoogle(false), conversao()),
    ).toEqual([]);
    expect(transporteGoogle.identificadoresNoEvento(credencialGoogle(true), conversao())).toEqual([
      "ph",
    ]);
  });

  it("GOOGLE: e-mail e nome NÃO são contados — o transporte ainda não os manda", () => {
    // A regra da etapa pode pedir `em`; até a fatia do transporte que o envia,
    // a resposta honesta é "ausente", e é ela que faz o evento pular com
    // motivo em vez de sair sem o dado.
    expect(transporteGoogle.identificadoresNoEvento(credencialGoogle(true), conversao())).not.toContain(
      "em",
    );
    expect(transporteMeta.identificadoresNoEvento(credencialMeta, conversao())).not.toContain("em");
  });
});

describe("GOOGLE pela Data Manager: a guarda responde pela montagem DELA (#5494)", () => {
  const credencialDataManager: CredencialDeConversao = {
    ...credencialGoogle(true),
    google: { ...credencialGoogle(true).google!, api: "data_manager" },
  };
  const comEmail = (identificadores: readonly string[]) =>
    conversao({
      identificadores,
      dadosDoContato: { telefone: "5511988887777", email: "maria@exemplo.com" },
    });

  it("etapa que escolhe e exige e-mail: a guarda vê o e-mail AUSENTE, porque ele não sai", () => {
    // A montagem da Data Manager só leva telefone. Responder pelo upload
    // legado contaria `em` como presente e o evento sairia `sent` sem ele.
    const conversaoDaEtapa = comEmail(["ph", "em"]);
    const noEvento = transporteGoogle.identificadoresNoEvento(credencialDataManager, conversaoDaEtapa);

    expect(noEvento).toEqual(["ph"]);
    expect(identificadoresQueFaltam(["em"], noEvento)).toEqual(["em"]);
    expect(JSON.stringify(montarEvento(credencialDataManager, conversaoDaEtapa))).not.toContain(
      "emailAddress",
    );
  });

  it("etapa que não escolheu o telefone: ele não sai, e a guarda não o conta", () => {
    const conversaoDaEtapa = comEmail(["em"]);

    expect(
      transporteGoogle.identificadoresNoEvento(credencialDataManager, conversaoDaEtapa),
    ).toEqual([]);
    const evento = montarEvento(credencialDataManager, conversaoDaEtapa);
    expect(evento.events[0]).not.toHaveProperty("userData");
    expect(evento).not.toHaveProperty("encoding");
  });

  it("sem escolha, o telefone do opt-in sai como hoje", () => {
    const evento = montarEvento(credencialDataManager, conversao());

    expect(transporteGoogle.identificadoresNoEvento(credencialDataManager, conversao())).toEqual([
      "ph",
    ]);
    expect(evento.events[0]?.userData?.userIdentifiers).toHaveLength(1);
  });
});

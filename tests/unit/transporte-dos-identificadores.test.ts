/**
 * O TRANSPORTE dos identificadores escolhidos por etapa (#5391).
 *
 * Os dois lados que este arquivo vigia, e que se perdem juntos:
 *  - o identificador ESCOLHIDO chega ao fio no formato que o provedor espera
 *    (hash do valor normalizado; IP/navegador/`fbc`/`fbp` em claro);
 *  - o identificador NÃO escolhido não chega — nem como string vazia hasheada,
 *    nem como campo herdado do payload antigo.
 *
 * A prova de fio é feita no transporte de verdade (`transporteMeta.enviar`),
 * com `fetch` dublado: o que se lê é o corpo que sairia para a Meta, não o
 * objeto intermediário.
 */
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  IDENTIFICADORES_DA_META,
  IDENTIFICADORES_DO_GOOGLE,
  montarUserDataDaMeta,
  montarUserIdentifiersDoGoogle,
  normalizarEscolhidos,
  type DadosDoContato,
} from "@/lib/conversoes/identificadores-do-envio";
import { lerAtribuicao } from "@/lib/conversoes/leitura-da-atribuicao";
import { transporteMeta } from "@/lib/plataformas-de-anuncio/meta/conversions";
import type { ConversaoOffline, CredencialDeConversao } from "@/lib/plataformas-de-anuncio/types";

const sha = (valor: string) => createHash("sha256").update(valor).digest("hex");

const CREDENCIAL: CredencialDeConversao = {
  datasetId: "123456789012345",
  accessToken: "token-de-teste",
  testEventCode: null,
  meta: { pageId: null, whatsappBusinessAccountId: null },
};

const CONTATO: DadosDoContato = {
  telefone: "55 (11) 98888-7777",
  email: "  Maria.Silva@Exemplo.com ",
  nome: "Maria Silva",
  nascimento: "1990-02-03",
  idContato: "33333333-3333-4333-8333-333333333333",
  ip: "203.0.113.9",
  userAgent: "Mozilla/5.0 (teste)",
  fbc: "fb.1.1700000000000.abc",
  fbp: "fb.1.1700000000000.def",
};

/** Conversão de ETAPA da Meta, vinda da página (sem clique). */
function conversao(extra: Partial<ConversaoOffline> = {}): ConversaoOffline {
  return {
    organizationId: "11111111-1111-4111-8111-111111111111",
    leadId: "22222222-2222-4222-8222-222222222222",
    evento: "MetaEtapa:44444444-4444-4444-8444-444444444444",
    eventoId: "22222222-2222-4222-8222-222222222222:MetaEtapa",
    ocorridoEm: new Date(),
    cliqueDeOrigem: "",
    identidadeDoNavegador: { fbc: CONTATO.fbc!, fbp: CONTATO.fbp! },
    telefone: CONTATO.telefone!,
    valorCentavos: null,
    moeda: "BRL",
    eventoNaPlataforma: "InitiateCheckout",
    ...extra,
  };
}

function aceito() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));
}

/** O `user_data` que sairia para a Meta. */
async function userDataNoFio(extra: Partial<ConversaoOffline>) {
  const spy = aceito();
  const resultado = await transporteMeta.enviar(CREDENCIAL, conversao(extra));
  expect(resultado.tipo).toBe("ok");
  const corpo = JSON.parse(String((spy.mock.calls[0]![1] as RequestInit).body)) as {
    data: { user_data: Record<string, unknown> }[];
  };
  return corpo.data[0]!.user_data;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("o que a etapa escolheu chega ao fio, no formato da Meta", () => {
  it("cada identificador pedido vira o campo do provedor, com hash do valor normalizado", async () => {
    const userData = await userDataNoFio({
      identificadores: [
        "ph",
        "em",
        "fn",
        "ln",
        "db",
        "external_id",
        "client_ip_address",
        "client_user_agent",
      ],
      dadosDoContato: CONTATO,
    });

    // Hashable em array; normalizado ANTES do hash (telefone sem máscara,
    // e-mail sem espaços e minúsculo, nascimento YYYYMMDD).
    expect(userData.ph).toEqual([sha("5511988887777")]);
    expect(userData.em).toEqual([sha("maria.silva@exemplo.com")]);
    expect(userData.fn).toEqual([sha("maria")]);
    expect(userData.ln).toEqual([sha("silva")]);
    expect(userData.db).toEqual([sha("19900203")]);
    expect(userData.external_id).toEqual([sha(CONTATO.idContato!)]);
    // Os técnicos NÃO vão em hash.
    expect(userData.client_ip_address).toBe("203.0.113.9");
    expect(userData.client_user_agent).toBe("Mozilla/5.0 (teste)");
  });

  it("o que não foi escolhido NÃO vai — mesmo estando no contato", async () => {
    const userData = await userDataNoFio({
      identificadores: ["em"],
      dadosDoContato: CONTATO,
    });

    expect(userData.em).toEqual([sha("maria.silva@exemplo.com")]);
    expect(userData).not.toHaveProperty("ph");
    expect(userData).not.toHaveProperty("fn");
    expect(userData).not.toHaveProperty("ln");
    expect(userData).not.toHaveProperty("db");
    expect(userData).not.toHaveProperty("external_id");
    expect(userData).not.toHaveProperty("client_ip_address");
    expect(userData).not.toHaveProperty("fbc");
    expect(userData).not.toHaveProperty("fbp");
  });

  it("sem lista escolhida, o payload é o de hoje (telefone + identidade de página)", async () => {
    const userData = await userDataNoFio({ dadosDoContato: CONTATO });

    expect(userData.ph).toEqual([sha("5511988887777")]);
    expect(userData.fbc).toBe(CONTATO.fbc);
    expect(userData.fbp).toBe(CONTATO.fbp);
    expect(userData).not.toHaveProperty("em");
  });

  it("nome fora do vocabulário não vira campo, e repetição vale uma", async () => {
    const userData = await userDataNoFio({
      identificadores: ["em", "em", "senha", "cartao"],
      dadosDoContato: CONTATO,
    });

    expect(Object.keys(userData).sort()).toEqual(["em"]);
  });

  it("dado ausente não vira hash de string vazia", async () => {
    const userData = await userDataNoFio({
      identificadores: ["ph", "em", "fn", "db"],
      dadosDoContato: { telefone: CONTATO.telefone },
    });

    expect(userData.ph).toEqual([sha("5511988887777")]);
    expect(userData).not.toHaveProperty("em");
    expect(userData).not.toHaveProperty("fn");
    expect(userData).not.toHaveProperty("db");
    expect(JSON.stringify(userData)).not.toContain(sha(""));
  });

  it("lista corrompida (não-array) cai no padrão, não em lista vazia", async () => {
    const userData = await userDataNoFio({
      identificadores: "ph,em" as unknown as readonly string[],
      dadosDoContato: CONTATO,
    });

    expect(userData.ph).toEqual([sha("5511988887777")]);
  });
});

describe("o envio ao Google obedece à mesma escolha", () => {
  const hasheadoDoTelefone = sha("+5511988887777");

  it("e-mail escolhido vai hasheado; nome não é campo do UserIdentifier; telefone fora da lista", () => {
    const identificadores = montarUserIdentifiersDoGoogle(
      normalizarEscolhidos(["em", "fn", "ln"], IDENTIFICADORES_DO_GOOGLE, ["ph"]),
      CONTATO,
      hasheadoDoTelefone,
    );

    expect(identificadores).toEqual([{ hashedEmail: sha("maria.silva@exemplo.com") }]);
  });

  it("um UserIdentifier por identificador: telefone e e-mail em objetos separados", () => {
    // O `UserIdentifier` da API é um `oneof`: um campo por objeto. Dois campos
    // no mesmo objeto é payload que a API não descreve.
    const identificadores = montarUserIdentifiersDoGoogle(
      normalizarEscolhidos(["ph", "em"], IDENTIFICADORES_DO_GOOGLE, ["ph"]),
      CONTATO,
      hasheadoDoTelefone,
    );

    expect(identificadores).toEqual([
      { hashedPhoneNumber: hasheadoDoTelefone },
      { hashedEmail: sha("maria.silva@exemplo.com") },
    ]);
    for (const identificador of identificadores) expect(Object.keys(identificador)).toHaveLength(1);
  });

  it("com só telefone escolhido, é o único identificador do upload", () => {
    const identificadores = montarUserIdentifiersDoGoogle(
      normalizarEscolhidos(["ph"], IDENTIFICADORES_DO_GOOGLE, ["ph"]),
      CONTATO,
      hasheadoDoTelefone,
    );

    expect(identificadores).toEqual([{ hashedPhoneNumber: hasheadoDoTelefone }]);
  });

  it("sem lista, o padrão é o telefone do opt-in — o payload de hoje", () => {
    const identificadores = montarUserIdentifiersDoGoogle(
      normalizarEscolhidos(undefined, IDENTIFICADORES_DO_GOOGLE, ["ph"]),
      undefined,
      hasheadoDoTelefone,
    );

    expect(identificadores).toEqual([{ hashedPhoneNumber: hasheadoDoTelefone }]);
  });
});

describe("o vocabulário do transporte", () => {
  it("a Meta tem os campos que a documentação lista; o Google não aceita endereço", () => {
    expect([...IDENTIFICADORES_DA_META]).toEqual([
      "ph",
      "em",
      "fn",
      "ln",
      "db",
      "ct",
      "st",
      "zp",
      "country",
      "external_id",
      "client_ip_address",
      "client_user_agent",
      "fbc",
      "fbp",
    ]);
    expect([...IDENTIFICADORES_DO_GOOGLE]).toEqual(["ph", "em"]);
  });

  it("endereço só entra quando o contato tem o dado", () => {
    const semEndereco = montarUserDataDaMeta(["ct", "st", "zp", "country"], {
      telefone: CONTATO.telefone,
    });
    expect(semEndereco).toEqual({});

    const comEndereco = montarUserDataDaMeta(["ct", "st", "zp", "country"], {
      cidade: "São Paulo",
      estado: "SP",
      cep: "01.310-100",
      pais: "BR",
    });
    // Cidade e estado: só letras, acento FICA (`sãopaulo`) — a régua da fatia 1.
    // CEP: só letras/dígitos, o ponto e o traço saem (`01.310-100` → `01310100`).
    expect(comEndereco).toEqual({
      ct: [sha("sãopaulo")],
      st: [sha("sp")],
      zp: [sha("01310100")],
      country: [sha("br")],
    });
  });
});

describe("nome e e-mail com a régua da Meta (#5391, fatia 2)", () => {
  // A `main` não envia `em`/`fn`/`ln` por nenhum transporte, então não havia
  // valor anterior a preservar: a régua do `identificadorEmHash` do #5495 entra
  // direto neste transporte. Nome com acento e sobrenome composto são os casos
  // que a régua antiga (`semPontuacao`: NFD sem acento, sem espaço) quebrava —
  // `José` virava `jose` e `de Souza Lima` virava `desouzalima`, hashes que não
  // casam com o que a Meta calculou do mesmo contato.
  const NOME_COMPOSTO: DadosDoContato = {
    nome: "José  de Souza Lima",
    email: "maria@maria",
  };

  it("nome com acento e sobrenome composto saem no fio com acento e espaço", async () => {
    const userData = await userDataNoFio({
      identificadores: ["fn", "ln", "em"],
      dadosDoContato: NOME_COMPOSTO,
    });

    expect(userData.fn).toEqual([
      "d994e1d001886fe5b45b1267bd1fa2b752ac50742579bd3dad7b2a2aa0ed6866",
    ]); // sha256("josé")
    expect(userData.ln).toEqual([
      "e62fb6ac8faced33b88bfcf2b6c63f37d2898c345c9a24c033506509471a53bf",
    ]); // sha256("de souza lima")
    // Os hashes da régua antiga ficam proibidos explicitamente: foram eles que
    // o autor do #5495 apontou no comentário de 19:15 do #5494.
    expect(JSON.stringify(userData)).not.toContain(
      "1ec4ed037766aa181d8840ad04b9fc6e195fd37dedc04c98a5767a67d3758ece",
    ); // sha256("jose")
    expect(JSON.stringify(userData)).not.toContain(
      "cbe25204ac8701b37bb6c32dde5905023310d0c22a08a8659a95d949f81cc612",
    ); // sha256("desouzalima")
  });

  it("e-mail torto devolve ausente: o campo NÃO vai no payload da Meta", async () => {
    // `maria@maria` não tem forma de e-mail. Com a régua antiga ele virava
    // hash e contava como identificador presente no mínimo do #5484. Com a
    // régua do `identificadorEmHash("em")` do #5495, o torto é `null` — e o
    // campo simplesmente não entra no `user_data`.
    expect(
      await userDataNoFio({ identificadores: ["em"], dadosDoContato: NOME_COMPOSTO }),
    ).toEqual({});
  });

  it("e-mail com forma de e-mail continua indo, aparado e em minúsculas", async () => {
    const contatoValido = await userDataNoFio({
      identificadores: ["em"],
      dadosDoContato: { ...NOME_COMPOSTO, email: "  Maria.Souza@Exemplo.com " },
    });
    expect(contatoValido.em).toEqual([sha("maria.souza@exemplo.com")]);
  });

  it("no Google: e-mail torto fora do upload, e nome nunca entra", () => {
    const upload = montarUserIdentifiersDoGoogle(
      normalizarEscolhidos(["fn", "ln", "em"], IDENTIFICADORES_DO_GOOGLE, ["ph"]),
      NOME_COMPOSTO,
      null,
    );
    // O e-mail torto não entra, e nome/sobrenome não são campo do
    // `UserIdentifier` (só existem dentro de `addressInfo`).
    expect(upload).toEqual([]);
  });
});

describe("o clique-para-WhatsApp não leva a identidade da página (#5494, item 1)", () => {
  it("com `ctwa_clid`, `fbc`/`fbp` ficam fora mesmo vindo no retrato do contato", async () => {
    // `lerAtribuicao` põe os cookies no `dadosDoContato` também no ramo do
    // clique; quem tem `ctwa_clid` veio de uma conversa, e o cookie não é dele.
    const userData = await userDataNoFio({
      cliqueDeOrigem: "ARctwaClid123",
      dadosDoContato: CONTATO,
    });

    expect(userData.ctwa_clid).toBe("ARctwaClid123");
    expect(userData.ph).toEqual([sha("5511988887777")]);
    expect(userData).not.toHaveProperty("fbc");
    expect(userData).not.toHaveProperty("fbp");
  });

  it("nem quando a etapa os escolhe explicitamente", async () => {
    const userData = await userDataNoFio({
      cliqueDeOrigem: "ARctwaClid123",
      identificadores: ["ph", "fbc", "fbp"],
      dadosDoContato: CONTATO,
    });

    expect(userData).not.toHaveProperty("fbc");
    expect(userData).not.toHaveProperty("fbp");
  });
});

describe("o `ph` do LeadSubmitted: mudança DELIBERADA de vetor", () => {
  // A `main` hasheia o telefone COMO ELE CHEGA. No LeadSubmitted ele chega com
  // `+` (`lib/conversoes/nascimento-meta.handler.ts` lê `contacts.phone_number`,
  // que é E.164), então o hash de hoje é o de `+55 (11) 98888-7777`:
  //
  //   0385b8568246d41d6bff25864c095f6cebb52c7e273ee7f88e5ff1b2c426e169
  //
  // A Meta compara com o hash do número que ELA tem do usuário: só dígitos, sem
  // `+`. Este transporte passa o telefone por `identificadorEmHash("ph", ...)`
  // antes do hash (`identificadores-do-envio.ts`), então o LeadSubmitted passa
  // a sair com:
  //
  //   fde042094c292fe26c1752aa7760e8090d8dbc01a0f464054c0da6b72d18e8ad
  //
  // É mudança de PROPÓSITO, não efeito colateral: a correspondência é o que se
  // ganha. O teste do #5495 (`phNoFio("LeadSubmitted", "+55…")`) travava o
  // valor ANTIGO (`META_PH_COM_MAIS = 0385b8…`); o revisor autorizou atualizar
  // essa expectativa neste ramo, e ela agora espera o vetor novo (`META_PH`).
  const TELEFONE_COM_MAIS = "+55 (11) 98888-7777";

  it("sai de número só-dígitos: fde042…, e não o 0385b8… de hoje", async () => {
    const userData = await userDataNoFio({
      telefone: TELEFONE_COM_MAIS,
      eventoNaPlataforma: "LeadSubmitted",
    });

    expect(userData.ph).toEqual([
      "fde042094c292fe26c1752aa7760e8090d8dbc01a0f464054c0da6b72d18e8ad",
    ]);
    expect(JSON.stringify(userData)).not.toContain(
      "0385b8568246d41d6bff25864c095f6cebb52c7e273ee7f88e5ff1b2c426e169",
    );
  });
});

describe("o endereço do contato chega ao fio pelo caminho de leitura (#5391)", () => {
  const ORG = "11111111-1111-4111-8111-111111111111";
  const ID = "33333333-3333-4333-8333-333333333333";

  const CONTATO_COM_ENDERECO = {
    phone_number: "+55 (11) 98888-7777",
    name: "Maria Silva",
    email: null,
    birthdate: null,
    zip_code: "01.310-100",
    city: "São Paulo",
    state: "SP",
    is_anonymized: false,
    is_blocked: false,
    consent: null,
    source_metadata: { ad_platform: "site", ad_source_id: null, utm_source: "instagram" },
  };

  /** O `contacts` que o worker leria; guarda a lista de colunas pedida. */
  function adminDeContato(contato: Record<string, unknown>) {
    const selects: string[] = [];
    const construtor = {
      select: (colunas: string) => {
        selects.push(colunas);
        return construtor;
      },
      eq: () => construtor,
      maybeSingle: async () => ({ data: contato, error: null }),
    };
    return { cliente: { from: () => construtor }, selects };
  }

  it("zp/ct/st vêm de zip_code/city/state e saem no formato da Meta", async () => {
    const { cliente, selects } = adminDeContato(CONTATO_COM_ENDERECO);

    const leitura = await lerAtribuicao(cliente as never, ORG, ID);
    expect(leitura.temAtribuicao).toBe(true);
    if (!leitura.temAtribuicao) return;

    // Sem estas colunas no `select` o banco não devolve o dado, e o campo nunca
    // sai — é o defeito que este teste vigia.
    expect(selects[0]).toContain("zip_code");
    expect(selects[0]).toContain("city");
    expect(selects[0]).toContain("state");
    // `contatoRestringido` olha `is_personal`: sem a coluna no `select`, a
    // marca de pessoal nunca chega à guarda.
    expect(selects[0]).toContain("is_personal");

    const userData = await userDataNoFio({
      identificadores: ["ct", "st", "zp"],
      dadosDoContato: leitura.atribuicao.dadosDoContato,
    });

    expect(userData).toEqual({
      ct: [sha("sãopaulo")],
      st: [sha("sp")],
      zp: [sha("01310100")],
    });
  });

  it("contato restringido continua sem o endereço — só o telefone de hoje", async () => {
    const { cliente } = adminDeContato({ ...CONTATO_COM_ENDERECO, is_anonymized: true });

    const leitura = await lerAtribuicao(cliente as never, ORG, ID);
    expect(leitura.temAtribuicao).toBe(true);
    if (!leitura.temAtribuicao) return;

    expect(leitura.atribuicao.dadosDoContato?.cep).toBeUndefined();
    expect(leitura.atribuicao.dadosDoContato?.cidade).toBeUndefined();

    const userData = await userDataNoFio({
      identificadores: ["ph", "ct", "st", "zp"],
      dadosDoContato: leitura.atribuicao.dadosDoContato,
    });
    expect(userData.ph).toEqual([sha("5511988887777")]);
    expect(userData).not.toHaveProperty("ct");
    expect(userData).not.toHaveProperty("zp");
  });

  it("contato marcado como pessoal também não leva e-mail nem endereço", async () => {
    const { cliente, selects } = adminDeContato({
      ...CONTATO_COM_ENDERECO,
      email: "maria@exemplo.com",
      is_personal: true,
    });

    const leitura = await lerAtribuicao(cliente as never, ORG, ID);
    expect(leitura.temAtribuicao).toBe(true);
    if (!leitura.temAtribuicao) return;

    expect(selects[0]).toContain("is_personal");
    expect(leitura.atribuicao.dadosDoContato).toEqual({ telefone: "5511988887777" });
  });
});

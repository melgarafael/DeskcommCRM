/**
 * Normalização e hash dos identificadores do contato (#5391, fatia 1).
 *
 * O defeito que este arquivo vigia não dá erro: a plataforma casa o hash que
 * recebe com o hash que ELA calculou do mesmo dado. Um espaço, uma maiúscula ou
 * um traço a mais, e o evento é aceito com 200 e não casa com ninguém.
 *
 * Por isso as asserções são em VALOR CONHECIDO, calculado fora deste código:
 * os dois exemplos da página da Meta e os hashes que a `main` já mandava antes
 * de o cálculo vir para cá. Comparar hash com hash da mesma função passaria
 * verde com a função quebrada.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { telefoneCriptografado } from "./google/telefone";
import {
  IDENTIFICADORES_COM_HASH,
  identificadorEmHash,
  normalizarCep,
  normalizarEmail,
  normalizarIdentificador,
  normalizarIdExterno,
  normalizarLocal,
  normalizarNascimento,
  normalizarNome,
  normalizarPais,
  sha256Hex,
  telefoneE164,
  telefoneSoDigitos,
} from "./identificadores";
import { INTERNOS, transporteMeta } from "./meta/conversions";

describe("sha256Hex", () => {
  it("devolve o SHA-256 em hexadecimal minúsculo (vetor de teste do próprio algoritmo)", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("não prepara o valor: maiúscula e espaço mudam o hash", () => {
    expect(sha256Hex("ABC")).not.toBe(sha256Hex("abc"));
    expect(sha256Hex(" abc")).not.toBe(sha256Hex("abc"));
  });
});

describe("os exemplos da página da Meta dão o hash que ela publica", () => {
  it("e-mail: `John_Smith@gmail.com`", () => {
    expect(normalizarEmail("John_Smith@gmail.com")).toBe("john_smith@gmail.com");
    expect(identificadorEmHash("em", " John_Smith@gmail.com ")).toBe(
      "62a14e44f765419d10fea99367361a727c12365e2520f32218d505ed9aa0f62f",
    );
  });

  it("telefone: `(650)555-1212` com o código do país", () => {
    expect(telefoneSoDigitos("+1 (650) 555-1212")).toBe("16505551212");
    expect(identificadorEmHash("ph", "+1 (650) 555-1212")).toBe(
      "e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176",
    );
  });
});

describe("nada muda no que já saía (os hashes que a main mandava)", () => {
  // Calculados com `createHash("sha256")` direto, antes de o cálculo vir para
  // este módulo. Se um destes mudar, o telefone de TODO contato passa a sair
  // com outro hash, e a plataforma deixa de reconhecer quem já reconhecia.
  //
  // O mesmo contato saía com DOIS hashes de telefone, conforme o caminho. O
  // banco guarda `contacts.phone_number` sempre com `+`. Etapa e venda passam
  // por `lerAtribuicao`, que tira o `+`; os dois `LeadSubmitted`
  // (`clique-meta.handler.ts` e `nascimento-meta.handler.ts`) passam o valor
  // cru. O #5494 ligou o seletor da etapa ao fio e, com ele, o `ph` passa por
  // `identificadorEmHash` (só dígitos): o `+` deixa de entrar no hash do
  // `LeadSubmitted`, e é essa a única mudança de vetor — autorizada pelo
  // revisor no #5494. `INTERNOS.hash` NÃO mudou: segue aparando e pondo em
  // minúsculas, e é ele que trava o preparo histórico abaixo.
  const META_PH = "fde042094c292fe26c1752aa7760e8090d8dbc01a0f464054c0da6b72d18e8ad";
  const META_PH_COM_MAIS = "0385b8568246d41d6bff25864c095f6cebb52c7e273ee7f88e5ff1b2c426e169";
  const GOOGLE_PH = "5df0490aaa3fc91a1c05363e24bd74e3e10c270ee7b5032ea7a24f505e58dbd5";

  it("Meta: etapa e venda mandam o hash do telefone só com dígitos", () => {
    expect(INTERNOS.hash("5511988887777")).toBe(META_PH);
  });

  it("Meta: o LeadSubmitted manda o telefone como o banco guarda, com o `+` dentro do hash", () => {
    // Não é o que a página pede (só dígitos), e é defeito antigo. Fica travado
    // para que a correção seja decisão com número medido, e não efeito
    // colateral de quem ligar o normalizador ao envio.
    expect(INTERNOS.hash("+5511988887777")).toBe(META_PH_COM_MAIS);
    expect(META_PH_COM_MAIS).not.toBe(META_PH);
  });

  it("Meta: o `hash` do transporte continua aparando e pondo em minúsculas", () => {
    expect(INTERNOS.hash("  ABC ")).toBe(sha256Hex("abc"));
  });

  it("Meta: o identificador `ph` novo dá o hash de dígitos, com ou sem o `+` na entrada", () => {
    expect(identificadorEmHash("ph", "+5511988887777")).toBe(META_PH);
    expect(identificadorEmHash("ph", "+55 (11) 98888-7777")).toBe(META_PH);
    expect(identificadorEmHash("ph", "5511988887777")).toBe(META_PH);
  });

  it("Google: o telefone criptografado continua sendo o hash do E.164 com `+`", () => {
    expect(telefoneCriptografado("5531999998888")).toBe(GOOGLE_PH);
    expect(telefoneCriptografado("+55 (31) 99999-8888")).toBe(GOOGLE_PH);
  });

  it("Meta e Google NÃO compartilham o hash do telefone: um vai sem `+`, o outro com", () => {
    expect(identificadorEmHash("ph", "5531999998888")).not.toBe(GOOGLE_PH);
  });

  describe("no fio: o `user_data.ph` que o transporte da Meta manda", () => {
    // Travar só a função de hash não basta: quem normalizar o telefone ANTES de
    // chamá-la muda o que sai sem tocar nela. Aqui a prova é o corpo do POST.
    afterEach(() => vi.restoreAllMocks());

    async function phNoFio(evento: "Purchase" | "LeadSubmitted", telefone: string) {
      let corpo = "";
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        corpo = String((init as RequestInit).body);
        return new Response('{"events_received":1}', { status: 200 });
      });
      await transporteMeta.enviar(
        { datasetId: "1", accessToken: "t", testEventCode: null },
        {
          organizationId: "11111111-1111-4111-8111-111111111111",
          leadId: null,
          evento,
          // Evento de etapa só sai com o nome que a Meta usa, como nos handlers.
          ...(evento === "Purchase" ? {} : { eventoNaPlataforma: evento }),
          eventoId: "x",
          ocorridoEm: new Date(),
          cliqueDeOrigem: "CLIQUE",
          telefone,
          valorCentavos: evento === "Purchase" ? 25_000 : null,
          moeda: "BRL",
        },
      );
      expect(corpo).not.toContain(telefone);
      return JSON.parse(corpo).data[0].user_data.ph as unknown;
    }

    it("etapa e venda chegam só com dígitos, e sai o hash dos dígitos", async () => {
      expect(await phNoFio("Purchase", "5511988887777")).toEqual([META_PH]);
    });

    it("o LeadSubmitted chega com o `+` do banco, e o transporte manda o hash dos dígitos", async () => {
      // O valor CRU do banco continua com `+` (e `INTERNOS.hash` dele é
      // META_PH_COM_MAIS); o transporte, desde o #5494, normaliza o `ph` por
      // `identificadorEmHash` antes do hash, então o fio leva só dígitos.
      expect(await phNoFio("LeadSubmitted", "+5511988887777")).toEqual([META_PH]);
    });
  });
});

describe("telefone", () => {
  it("Meta: só dígitos, sem zeros à esquerda", () => {
    expect(telefoneSoDigitos("0055 11 98888-7777")).toBe("5511988887777");
    expect(telefoneSoDigitos("5511988887777")).toBe("5511988887777");
  });

  it("Google: E.164 com `+`, como já era", () => {
    expect(telefoneE164("+55 (31) 99999-8888")).toBe("+5531999998888");
    expect(telefoneE164("5531999998888")).toBe("+5531999998888");
  });

  it.each([
    ["curto demais", "1234567"],
    ["longo demais", "1".repeat(16)],
    ["sem dígito", "sem telefone"],
    ["vazio", ""],
    ["nulo", null],
    ["número, não texto", 5511988887777],
  ])("%s não vira identificador em nenhuma das duas plataformas", (_caso, valor) => {
    expect(telefoneSoDigitos(valor)).toBeNull();
    expect(telefoneE164(typeof valor === "string" ? valor : null)).toBeNull();
  });

  it("a régua de tamanho é a mesma nas duas: 8 e 15 dígitos entram", () => {
    for (const n of [8, 15]) {
      expect(telefoneSoDigitos("1".repeat(n))).toHaveLength(n);
      expect(telefoneE164("1".repeat(n))).toHaveLength(n + 1);
    }
  });
});

describe("e-mail", () => {
  it("apara e põe em minúsculas", () => {
    expect(normalizarEmail("  Maria.Souza@Exemplo.COM.br ")).toBe("maria.souza@exemplo.com.br");
  });

  it("é a régua da Meta: os pontos e o `+` do Gmail ficam", () => {
    // O Google pede tirá-los; a Meta não. Tirar aqui mudaria o hash que ela espera.
    expect(normalizarEmail("Maria.Souza+Promo@Gmail.com")).toBe("maria.souza+promo@gmail.com");
  });

  it.each([
    "sem-arroba.com",
    "a@b",
    "duas palavras@exemplo.com",
    "@exemplo.com",
    "",
    "   ",
    null,
    42,
  ])("o que não tem forma de e-mail (%s) não vira identificador", (valor) => {
    expect(normalizarEmail(valor)).toBeNull();
    expect(identificadorEmHash("em", valor)).toBeNull();
  });
});

describe("nome e sobrenome", () => {
  it("minúsculas, sem pontuação, um espaço só entre as palavras", () => {
    expect(normalizarNome("  Maria  ")).toBe("maria");
    expect(normalizarNome("Souza   Lima")).toBe("souza lima");
    expect(normalizarNome("D'Ávila")).toBe("dávila");
    expect(normalizarNome("Maria-Clara")).toBe("mariaclara");
    expect(normalizarNome("Jr.")).toBe("jr");
  });

  it("os acentos ficam: a página pede UTF-8, não a-z", () => {
    expect(normalizarNome("JOSÉ")).toBe("josé");
    expect(normalizarNome("Conceição")).toBe("conceição");
  });

  it("a mesma letra acentuada escrita de dois jeitos dá o mesmo valor", () => {
    // `é` pré-composto e `e` + acento combinante são textos diferentes e
    // hashes diferentes; a forma NFC junta os dois.
    expect(normalizarNome("José")).toBe(normalizarNome("José"));
    expect(identificadorEmHash("fn", "José")).toBe(identificadorEmHash("fn", "José"));
  });

  it("`fn` e `ln` usam a mesma regra, e o hash é o do valor preparado", () => {
    expect(identificadorEmHash("fn", " Maria ")).toBe(
      "94aec9fbed989ece189a7e172c9cf41669050495152bc4c1dbf2a38d7fd85627",
    );
    expect(identificadorEmHash("ln", " Maria ")).toBe(identificadorEmHash("fn", "maria"));
  });

  it("só pontuação, ou nada, não vira identificador", () => {
    expect(normalizarNome("...")).toBeNull();
    expect(normalizarNome("")).toBeNull();
    expect(normalizarNome(null)).toBeNull();
  });
});

describe("cidade e estado", () => {
  it("só letras, em minúsculas: sem espaço, número ou pontuação", () => {
    expect(normalizarLocal("São Paulo")).toBe("sãopaulo");
    expect(normalizarLocal("Rio de Janeiro (RJ)")).toBe("riodejaneirorj");
    expect(normalizarLocal("SP")).toBe("sp");
    expect(normalizarLocal("St. Louis")).toBe("stlouis");
  });

  it("`ct` e `st` dão o hash do valor preparado", () => {
    expect(identificadorEmHash("ct", "São Paulo")).toBe(
      "3eda1428ae1aece064071f8d40f08fe2bc59ffa66c171a163caf15122ec4d7f0",
    );
    expect(identificadorEmHash("st", " são paulo ")).toBe(identificadorEmHash("ct", "São Paulo"));
  });

  it("sem letra nenhuma não vira identificador", () => {
    expect(normalizarLocal("123")).toBeNull();
    expect(normalizarLocal(" - ")).toBeNull();
  });
});

describe("CEP", () => {
  it("sem espaço e sem traço: o CEP brasileiro vai inteiro", () => {
    expect(normalizarCep("01310-100")).toBe("01310100");
    expect(normalizarCep(" 01310 100 ")).toBe("01310100");
    expect(identificadorEmHash("zp", "01310-100")).toBe(
      "9a4a139dfbfcd2fc89a3cb4302dad65a35abd8d29a56c09a962b69c5cf3bca40",
    );
  });

  it("código postal com letra fica em minúsculas", () => {
    expect(normalizarCep("SW1A 1AA")).toBe("sw1a1aa");
  });

  it("nos Estados Unidos vão só os cinco primeiros dígitos, e é o país que decide", () => {
    expect(normalizarCep("90210-1234", "US")).toBe("90210");
    expect(normalizarCep("90210", " us ")).toBe("90210");
    // O mesmo traço, em outro país, não corta nada.
    expect(normalizarCep("01310-100", "BR")).toBe("01310100");
  });

  it("sem país conhecido o código vai inteiro: não se adivinha que é americano", () => {
    expect(normalizarCep("90210-1234")).toBe("902101234");
    expect(normalizarCep("90210-1234", null)).toBe("902101234");
    expect(normalizarCep("90210-1234", "Estados Unidos")).toBe("902101234");
  });

  it("o ponto e o resto da pontuação saem junto com o traço", () => {
    expect(normalizarCep("01.310-100")).toBe("01310100");
    expect(normalizarCep("01310.100")).toBe("01310100");
    expect(identificadorEmHash("zp", "01.310-100")).toBe(
      "9a4a139dfbfcd2fc89a3cb4302dad65a35abd8d29a56c09a962b69c5cf3bca40",
    );
  });

  it("ZIP americano que não começa por cinco dígitos não vira identificador", () => {
    expect(normalizarCep("902", "US")).toBeNull();
    expect(normalizarCep("9021A", "US")).toBeNull();
    // Fora dos Estados Unidos o tamanho não é conferido: há código de três dígitos.
    expect(normalizarCep("101", "IS")).toBe("101");
  });

  it("curto demais não vira identificador", () => {
    expect(normalizarCep("1")).toBeNull();
    expect(normalizarCep("-")).toBeNull();
    expect(normalizarCep("1", "US")).toBeNull();
  });
});

describe("país", () => {
  it("duas letras da ISO, em minúsculas", () => {
    expect(normalizarPais(" BR ")).toBe("br");
    expect(identificadorEmHash("country", "BR")).toBe(
      "885036a0da3dff3c3e05bc79bf49382b12bc5098514ed57ce0875aba1aa2c40d",
    );
  });

  it.each(["Brasil", "BRA", "b", "5 5", ""])("`%s` não é código de país", (valor) => {
    expect(normalizarPais(valor)).toBeNull();
  });
});

describe("nascimento", () => {
  const AGORA = new Date("2026-11-30T12:00:00Z");

  it("a data do banco vira AAAAMMDD", () => {
    expect(normalizarNascimento("1997-02-16", AGORA)).toBe("19970216");
    expect(normalizarNascimento("1997-02-16T00:00:00+00:00", AGORA)).toBe("19970216");
    expect(normalizarNascimento("19970216", AGORA)).toBe("19970216");
    expect(identificadorEmHash("db", "1997-02-16")).toBe(
      "01acdbf6ec7b4f478a225f1a246e5d6767eeab1a7ffa17f025265b5b94f40f0c",
    );
  });

  it("data com dupla leitura não entra: não se chuta dia e mês", () => {
    expect(normalizarNascimento("03/04/1990", AGORA)).toBeNull();
    expect(normalizarNascimento("16-02-1997", AGORA)).toBeNull();
  });

  it("dia que não existe no calendário não entra", () => {
    expect(normalizarNascimento("1997-02-30", AGORA)).toBeNull();
    expect(normalizarNascimento("1997-13-01", AGORA)).toBeNull();
    expect(normalizarNascimento("2024-02-29", AGORA)).toBe("20240229");
    expect(normalizarNascimento("2023-02-29", AGORA)).toBeNull();
  });

  it("data no futuro não entra, mesmo dentro do ano corrente", () => {
    expect(normalizarNascimento("2026-12-31", AGORA)).toBeNull();
    expect(normalizarNascimento("2026-12-02", AGORA)).toBeNull();
    expect(normalizarNascimento("2026-11-30", AGORA)).toBe("20261130");
  });

  it("quem nasceu hoje no fuso mais adiantado não é recusado", () => {
    // AGORA é meio-dia de 30/11 em UTC; em UTC+14 já é 1º/12.
    expect(normalizarNascimento("2026-12-01", AGORA)).toBe("20261201");
  });

  it("antes de 1900 ou depois de hoje não entra", () => {
    expect(normalizarNascimento("1899-12-31", AGORA)).toBeNull();
    expect(normalizarNascimento("2027-01-01", AGORA)).toBeNull();
    expect(normalizarNascimento("1900-01-01", AGORA)).toBe("19000101");
    expect(normalizarNascimento("2026-01-01", AGORA)).toBe("20260101");
  });
});

describe("id do contato no CRM", () => {
  it("aparado e em minúsculas", () => {
    expect(normalizarIdExterno(" 33333333-AAAA-4333-8333-333333333333 ")).toBe(
      "33333333-aaaa-4333-8333-333333333333",
    );
    expect(normalizarIdExterno("")).toBeNull();
  });
});

describe("a porta única: identificador pelo nome que a plataforma usa", () => {
  it("a lista é a dos campos que viajam em hash — nenhum dos que vão em claro", () => {
    expect([...IDENTIFICADORES_COM_HASH]).toEqual([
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
    ]);
    for (const emClaro of ["client_ip_address", "client_user_agent", "fbc", "fbp"])
      expect(IDENTIFICADORES_COM_HASH as readonly string[]).not.toContain(emClaro);
  });

  it("cada identificador passa pela regra dele", () => {
    expect(normalizarIdentificador("ph", "+55 11 98888-7777")).toBe("5511988887777");
    expect(normalizarIdentificador("em", "A@B.co")).toBe("a@b.co");
    expect(normalizarIdentificador("zp", "01310-100")).toBe("01310100");
    expect(normalizarIdentificador("country", "br")).toBe("br");
  });

  it("o país do contato chega ao CEP, e só a ele", () => {
    expect(normalizarIdentificador("zp", "90210-1234", { pais: "US" })).toBe("90210");
    expect(identificadorEmHash("zp", "90210-1234", { pais: "US" })).toBe(
      "b83c588da0c6931625f42e0948054a3ade722bfd02c27816305742ed7390ac6c",
    );
    expect(identificadorEmHash("zp", "01310-100", { pais: "BR" })).toBe(
      "9a4a139dfbfcd2fc89a3cb4302dad65a35abd8d29a56c09a962b69c5cf3bca40",
    );
    // Quem não usa o país dá o mesmo hash com ele ou sem ele. O nascimento é o
    // caso que importa: o segundo parâmetro dele é o relógio, não o contexto.
    expect(identificadorEmHash("db", "1997-02-16", { pais: "US" })).toBe(
      "01acdbf6ec7b4f478a225f1a246e5d6767eeab1a7ffa17f025265b5b94f40f0c",
    );
    expect(identificadorEmHash("ph", "+1 (650) 555-1212", { pais: "US" })).toBe(
      "e323ec626319ca94ee8bff2e4c87cf613be6ea19919ed1364124e16807ab3176",
    );
  });

  it.each(IDENTIFICADORES_COM_HASH)(
    "`%s` ausente, vazio ou que não é texto não vira hash de texto vazio",
    (tipo) => {
      for (const ausente of [null, undefined, "", "   ", 0, {}])
        expect(identificadorEmHash(tipo, ausente)).toBeNull();
    },
  );

  it("o que sai é sempre SHA-256 em hexadecimal, nunca o dado em claro", () => {
    for (const [tipo, valor] of [
      ["em", "maria@exemplo.com"],
      ["ph", "5511988887777"],
      ["fn", "Maria"],
    ] as const) {
      const hash = identificadorEmHash(tipo, valor);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
      expect(hash).not.toContain("maria");
    }
  });
});

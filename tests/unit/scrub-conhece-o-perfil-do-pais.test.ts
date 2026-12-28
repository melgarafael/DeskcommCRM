// @vitest-environment node
/**
 * O SCRUB DA TELEMETRIA CONHECE O PERFIL DO PAÍS (#2418).
 *
 * O scrub (`lib/sentry/scrub.ts`) é o que o Sentry e o Jev usam; a máscara de
 * ingestão para a IA já conhecia o perfil desde o #2416 e este não. Medido na
 * main, com a ingestão já corrigida: o NIF com prefixo `PT123456789` saía
 * inteiro, o IBAN saía `PT50 [PHONE] [PHONE] 9015 4` (a cadeia de telefone
 * comia os blocos de 4 dígitos por dentro), o código postal `1000-001` não caía
 * e, no Brasil, `+55-11-98765-4321` saía inteiro enquanto `+55.11.98765.4321`
 * saía `+55.[PHONE]` — o separador depois do `55` era só espaço.
 *
 * Todos os resultados são EXATOS de propósito (a régua do #2416): um `toContain`
 * passaria com o dado pela metade apagado, que é justamente o defeito.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scrubMessage } from "@/lib/sentry/scrub";

describe("scrub da telemetria com os padrões do perfil do país", () => {
  it("NIF português com prefixo sai inteiro — agora, apagado por inteiro", () => {
    expect(scrubMessage("nif PT123456789 ok")).toBe("nif [NIF] ok");
  });

  it("IBAN português sai inteiro — a cadeia de telefone não o parte mais", () => {
    expect(scrubMessage("pagamento PT50 0002 0123 1234 5678 9015 4 ok")).toBe(
      "pagamento [IBAN] ok",
    );
  });

  it("código postal português, com hífen e com espaço", () => {
    expect(scrubMessage("morada 1000-001 Lisboa")).toBe("morada [CODIGO_POSTAL] Lisboa");
    expect(scrubMessage("morada 1000 001 Lisboa")).toBe("morada [CODIGO_POSTAL] Lisboa");
  });

  it("celular brasileiro com hífen e com ponto depois do +55", () => {
    expect(scrubMessage("zap +55-11-98765-4321 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("zap +55.11.98765.4321 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("zap +55 (11) 98765-4321 ok")).toBe("zap [PHONE] ok");
  });

  // O perfil entra COMPLEMENTANDO a cadeia, não no lugar dela: o que já saía
  // apagado tem de sair no mesmo formato de antes, senão este fix trocaria um
  // vazamento por outra regressão (#2345, #2416).
  it("o que já saía apagado continua com o mesmo resultado exato de antes", () => {
    expect(scrubMessage("zap +55 11 98765-4321 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("nif 123 456 789 ok")).toBe("nif [PHONE] ok");
    expect(scrubMessage("zap +351 912 345 678 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("zap +351912345678 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("doc 123.456.789-09 ok")).toBe("doc [CPF] ok");
    expect(scrubMessage("zap +49 30 12345678 ok")).toBe("zap [PHONE] ok");
    expect(scrubMessage("em 2026-09-23T18:46:39Z")).toBe("em 2026-09-23T18:46:39Z");

    // Efeito NOVO e declarado: o CEP brasileiro tambem e padrao do perfil, e
    // aplicar todos os perfis faz o scrub apaga-lo. Antes saia inteiro — e sair
    // apagado aqui e menos vazamento, nao mais.
    expect(scrubMessage("cep 01310-100 ok")).toBe("cep [CEP] ok");
  });

  // O `(?!55)` do padrão internacional não tinha teste. Tirá-lo muda estas duas
  // saídas — a segunda para PIOR: `[PHONE] 321`, três dígitos do número soltos.
  it("+55 com dígitos a mais ou em blocos de 3 sai como antes — o (?!55) segura", () => {
    expect(scrubMessage("+55 11 98765432100")).toBe("+55 11 [PHONE]");
    expect(scrubMessage("+55 11 987 654 321")).toBe("+55 11 [PHONE]");
  });

  // Sem esta linha o scrub poderia voltar a ter três regex copiadas de cabeça
  // e este teste continuaria verde — a mesma armadilha do #100 que o próprio
  // arquivo documenta.
  it("o scrub lê o registro de perfis, e não regex escrita à mão aqui", () => {
    const fonte = readFileSync(join(__dirname, "..", "..", "lib", "sentry", "scrub.ts"), "utf8");
    expect(fonte).toMatch(/from "@\/lib\/legal\/perfil-do-pais"/);
    expect(fonte).toMatch(/PERFIS_DO_PAIS/);
    expect(fonte).toMatch(/aplicarPadroesDoPerfil\(/);
  });
});

// A conferência de campo personalizado (`lib/mcp/conferencia-de-campos.ts`) não
// é telemetria: ela pergunta ao Jev se o valor CRU ("CEP é 01310-100?") foi dito
// nas mensagens que saem do scrub. Com `[CEP]` no lugar do CEP, a conferência
// recusaria o que o cliente digitou. Por isso ela poupa SÓ o trecho igual ao
// valor em conferência — que já vai ao Jev pela pergunta — e o resto da
// mensagem passa por todos os perfis, como a telemetria. Resultados exatos.
describe("poupar — o valor em conferência fica, o resto passa pelos perfis (#2418)", () => {
  const casos: Array<[entrada: string, poupar: string[], esperado: string]> = [
    ["meu cep é 01310-100", ["01310-100"], "meu cep é 01310-100"],
    ["zap +55-11-98765-4321 ok", ["+55-11-98765-4321"], "zap +55-11-98765-4321 ok"],
    ["cep 01310-100, nif PT123456789", ["01310-100"], "cep 01310-100, nif [NIF]"],
    ["cep 01310-100, iban PT50 0002 0123 1234 5678 9015 4", ["01310-100"], "cep 01310-100, iban [IBAN]"],
    ["cep 01310-100, lote 9333 443", ["01310-100"], "cep 01310-100, lote [CODIGO_POSTAL]"],
    ["cep 01310-100 e o do trabalho 04538-133", ["01310-100"], "cep 01310-100 e o do trabalho [CEP]"],
    ["cep 01310-100, cpf 123.456.789-09", ["01310-100"], "cep 01310-100, cpf [CPF]"],
    // Só o trecho INTEIRO: o valor dentro de outro número não abre buraco nele.
    ["nif PT123456789 e 123", ["123"], "nif [NIF] e 123"],
    ["iban PT50 0002 0123 1234 5678 9015 4", ["5678"], "iban [IBAN]"],
    ["iban PT50 0002 0123 1234 5678 9015 4", ["PT50"], "iban [IBAN]"],
    ["nif 123 456 789 ok", ["456"], "nif [PHONE] ok"],
    ["tel +351 912 345 678", ["912"], "tel [PHONE]"],
    // Nem dentro de um e-mail ou de um telefone: a máscara cobre o dado
    // inteiro, e o trecho dela não é igual ao valor.
    ["email joao@gmail.com", ["joao"], "email [EMAIL]"],
    ["email maria.1985@gmail.com", ["1985"], "email [EMAIL]"],
    ["email maria_1985@gmail.com", ["1985"], "email [EMAIL]"],
    ["email maria-1985@gmail.com", ["1985"], "email [EMAIL]"],
    ["email joao@gmail.com", ["gmail.com"], "email [EMAIL]"],
    ["email maria.souza@empresa.com.br", ["souza"], "email [EMAIL]"],
    ["email maria@empresa.com.br", ["com.br"], "email [EMAIL]"],
    ["tel +1 (415) 555-2671", ["1"], "tel [PHONE]"],
    ["tel +1 (415) 555-2671", ["415"], "tel [PHONE]"],
    ["tel +351 (912) 345 678", ["351"], "tel [PHONE]"],
    ["tel +351 (912) 345 678", ["912"], "tel [PHONE]"],
    // O valor que É o dado inteiro volta ao original.
    ["email joao@gmail.com", ["joao@gmail.com"], "email joao@gmail.com"],
    ["tel +1 (415) 555-2671", ["+1 (415) 555-2671"], "tel +1 (415) 555-2671"],
    ["tel +351 (912) 345 678 ok", ["+351 (912) 345 678"], "tel +351 (912) 345 678 ok"],
    ["cpf 123.456.789-09, cep 01310-100", ["123.456.789-09"], "cpf 123.456.789-09, cep [CEP]"],
    [
      "iban PT50 0002 0123 1234 5678 9015 4 e cep 01310-100",
      ["PT50 0002 0123 1234 5678 9015 4"],
      "iban PT50 0002 0123 1234 5678 9015 4 e cep [CEP]",
    ],
    // Solto na frase, com pontuação comum, ele segue poupado.
    ["nasci em 1985, email maria@gmail.com", ["1985"], "nasci em 1985, email [EMAIL]"],
    ["meu cep é 01310-100.", ["01310-100"], "meu cep é 01310-100."],
    // Nada a poupar: a saída é a da telemetria.
    ["meu cep é 01310-100", [], "meu cep é [CEP]"],
    ["meu cep é 01310-100", ["  "], "meu cep é [CEP]"],
  ];

  it.each(casos)("%s (poupa %j)", (entrada, poupar, esperado) => {
    expect(scrubMessage(entrada, { poupar })).toBe(esperado);
  });

  it("sem `poupar`, a telemetria segue com todos os perfis", () => {
    expect(scrubMessage("cep 01310-100, nif PT123456789")).toBe("cep [CEP], nif [NIF]");
  });

  it("valor que não aparece na mensagem: a saída é a da telemetria", () => {
    const mensagens = [
      "cep 01310-100, nif PT123456789",
      "email maria.1985@gmail.com, tel +1 (415) 555-2671",
      "iban PT50 0002 0123 1234 5678 9015 4 e cpf 123.456.789-09",
      "id 2a7f3c1e-9b4d-4e2a-8f6c-1d3e5b7a9c0f, zap +55-11-98765-4321",
      "chave apikey_0123456789abcdef_0123456789abcdef e sk_live_abcdefgh123",
    ];
    for (const m of mensagens) expect(scrubMessage(m, { poupar: ["valor-ausente"] })).toBe(scrubMessage(m));
  });

  it("UUID em maiúsculas passa intacto também quando há valor poupado", () => {
    const entrada = "id 2A7F3C1E-9B4D-4E2A-8F6C-1D3E5B7A9C0F tel 11 98765-4321 cep 01310-100";
    const esperado = "id 2A7F3C1E-9B4D-4E2A-8F6C-1D3E5B7A9C0F tel [PHONE] cep 01310-100";
    expect(scrubMessage(entrada, { poupar: ["01310-100"] })).toBe(esperado);
    expect(scrubMessage(entrada, { poupar: ["valor-ausente"] })).toBe(scrubMessage(entrada));
  });

  it("vários valores poupados ao mesmo tempo", () => {
    expect(
      scrubMessage("cep 01310-100, cpf 123.456.789-09, tel +1 (415) 555-2671, email joao@gmail.com", {
        poupar: ["01310-100", "123.456.789-09", "joao", "415"],
      }),
    ).toBe("cep 01310-100, cpf 123.456.789-09, tel [PHONE], email [EMAIL]");
  });

  it("trecho mascarado de 300 mil caracteres não estoura a pilha", () => {
    const email = `${"a".repeat(300_000)}@gmail.com`;
    expect(scrubMessage(`email ${email} cep 01310-100`, { poupar: ["01310-100"] })).toBe(
      "email [EMAIL] cep 01310-100",
    );
    expect(scrubMessage(`email ${email}`, { poupar: [email] })).toBe(`email ${email}`);
  });
});

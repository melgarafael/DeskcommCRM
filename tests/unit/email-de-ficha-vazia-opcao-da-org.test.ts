/**
 * A OPÇÃO POR ORGANIZAÇÃO DO E-MAIL DE FICHA VAZIA — o espelho de
 * `telefone-de-ficha-vazia-opcao-da-org.test.ts`.
 *
 * As mesmas três provas, pela mesma razão (cada uma poderia falhar sozinha em
 * silêncio):
 *
 *   1. A RÉGUA de leitura é "só o booleano `true` liga", e a chave é PRÓPRIA:
 *      ligar o telefone não liga o e-mail, nem o contrário.
 *   2. A opção tem SUPERFÍCIE: cartão na tela de Distribuição de atendimento e
 *      action que MESCLA o jsonb e audita a mudança.
 *   3. A opção fala os idiomas que o telefone fala.
 *
 * O comportamento condicionado (ligado grava, desligado propõe) é medido no
 * caminho real, em `lib/contacts/proposta-de-dado.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { AUDIT_ACTIONS } from "@/lib/audit/actions";
import { traduzir } from "@/lib/i18n/dicionario";
import { emailDeFichaVaziaLigado, telefoneDeFichaVaziaLigado } from "@/lib/schemas/settings";

const RAIZ = join(__dirname, "..", "..");

describe("emailDeFichaVaziaLigado", () => {
  it.each([
    ["settings ausente", undefined],
    ["settings nulo", null],
    ["settings vazio", {}],
    ["crm nulo", { crm: null }],
    ["crm array", { crm: [] }],
    ["crm string", { crm: "ligado" }],
    ["chave ausente", { crm: { cliente_pela_agenda: true } }],
    ["false explícito", { crm: { email_de_ficha_vazia: false } }],
    ["string 'true'", { crm: { email_de_ficha_vazia: "true" } }],
    ["número 1", { crm: { email_de_ficha_vazia: 1 } }],
    ["settings array", [{ crm: { email_de_ficha_vazia: true } }]],
  ])("%s → DESLIGADO (o padrão de toda instalação)", (_nome, settings) => {
    expect(emailDeFichaVaziaLigado(settings)).toBe(false);
  });

  it("só o booleano true liga, e as outras chaves não interferem", () => {
    expect(emailDeFichaVaziaLigado({ crm: { email_de_ficha_vazia: true } })).toBe(true);
    expect(
      emailDeFichaVaziaLigado({
        visibility_mode: "all",
        crm: { cliente_pela_agenda: true, email_de_ficha_vazia: true },
      }),
    ).toBe(true);
  });

  it("a chave do e-mail e a do telefone são independentes", () => {
    const soTelefone = { crm: { telefone_de_ficha_vazia: true } };
    expect(telefoneDeFichaVaziaLigado(soTelefone)).toBe(true);
    expect(emailDeFichaVaziaLigado(soTelefone)).toBe(false);

    const soEmail = { crm: { email_de_ficha_vazia: true, telefone_de_ficha_vazia: false } };
    expect(emailDeFichaVaziaLigado(soEmail)).toBe(true);
    expect(telefoneDeFichaVaziaLigado(soEmail)).toBe(false);
  });
});

describe("a opção tem tela e tem caminho de escrita", () => {
  const ler = (rel: string) => readFileSync(join(RAIZ, rel), "utf8");

  it("a tela de Configurações renderiza o interruptor, lido pela régua do servidor", () => {
    const pagina = ler("app/app/settings/atendimento/page.tsx");
    expect(pagina).toContain("emailDeFichaVaziaLigado");
    expect(pagina).toContain("<EmailDeFichaVazia");
    // O mesmo padrão de permissão do cartão do telefone.
    expect(pagina).toMatch(/<EmailDeFichaVazia[\s\S]{0,200}podeMudar=\{podeAdministrarEmpresa\(user, activeOrg\)\}/);
  });

  it("a action MESCLA o jsonb, cobra administrador e audita a mudança", () => {
    const action = ler("app/actions/settings/definirEmailDeFichaVazia.ts");
    expect(action).toContain("...settings,");
    expect(action).toContain("...crm,");
    expect(action).toContain("email_de_ficha_vazia: entrada.data");
    expect(action).toContain("podeAdministrarEmpresa(user, org)");
    expect(action).toContain("mfaEmDivida()");
    expect(action).toContain('"crm.email_de_ficha_vazia_alterado"');
    // A action do e-mail não pode gravar a chave do telefone por engano de cópia.
    expect(action).not.toContain("telefone_de_ficha_vazia:");
  });

  it("a ação de auditoria da mudança está na lista fechada", () => {
    expect(AUDIT_ACTIONS as readonly string[]).toContain("crm.email_de_ficha_vazia_alterado");
  });

  it("o ramo do e-mail lê a opção antes de gravar, trava no UPDATE e deixa o rastro", () => {
    const regra = ler("lib/contacts/proposta-de-dado.ts");
    expect(regra).toContain("lerEmailDeFichaVazia");
    expect(regra).toContain('.is("email", null)');
    expect(regra).toContain("registrarEmailAplicadoNaTimeline");
  });
});

describe("a opção fala os idiomas do telefone", () => {
  const TEXTOS = [
    "E-mail informado pelo cliente entra sozinho na ficha sem e-mail",
    "Quando o cliente diz o e-mail numa conversa e a ficha do contato está SEM e-mail, o endereço é gravado na hora, sem esperar alguém confirmar — e aparece na linha do tempo do contato quando ele tem um negócio aberto. Nunca troca o e-mail de quem já tem um, e um e-mail que já é de outro contato continua esperando uma pessoa. Vem desligada.",
    "Ligado: o e-mail de um cadastro sem e-mail entra sozinho, e fica registrado na linha do tempo quando o contato tem um negócio aberto.",
    "Desligado: todo e-mail informado vira proposta, como o resto do dado ouvido na conversa.",
  ];

  const catalogos = {
    en: JSON.parse(readFileSync(join(RAIZ, "lib/i18n/traducoes/en.json"), "utf8")) as Record<string, string>,
    "zh-CN": JSON.parse(readFileSync(join(RAIZ, "lib/i18n/traducoes/zh-CN.json"), "utf8")) as Record<
      string,
      string
    >,
  };

  it("os textos do cartão são os que a tela usa", () => {
    const cartao = readFileSync(join(RAIZ, "app/app/settings/atendimento/_emailDeFichaVazia.tsx"), "utf8");
    for (const texto of TEXTOS) {
      expect(cartao, `o cartão não usa: ${texto.slice(0, 40)}…`).toContain(JSON.stringify(texto));
    }
  });

  it("o espanhol está no dicionário (é o idioma que o guarda de i18n cobra)", () => {
    for (const texto of TEXTOS) {
      expect(traduzir(texto, "es"), `sem espanhol: ${texto.slice(0, 40)}…`).not.toBe(texto);
    }
  });

  it.each(Object.keys(catalogos))("o catálogo %s tem as mesmas chaves", (codigo) => {
    const catalogo = catalogos[codigo as keyof typeof catalogos];
    for (const texto of TEXTOS) {
      expect(catalogo[texto], `sem ${codigo}: ${texto.slice(0, 40)}…`).toBeTruthy();
    }
  });
});

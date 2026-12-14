/**
 * `configuracaoDoChatSchema` aceita a pausa do chat (`pausado`), booleana (F2, Task 7),
 * e o teto de respostas da IA para visitante anônimo (`teto_anonimo`), inteiro de 1 a 200 (F4, Task 2).
 */
import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import {
  CHAVE_DO_TEMA,
  ICONES_DE_ATALHO,
  configuracaoDoChatSchema,
  lerTemaDoChat,
  temaDoChatSchema,
  temaParaGravar,
} from "@/lib/channels/webchat/config";

import {
  CONFIG_COMPLETA_DA_VERSAO_ANTERIOR,
  reguaDaVersaoAnterior,
  TEMA_COMPLETO,
} from "../../../tests/unit/helpers/webchat-regua-da-versao-anterior";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

describe("configuracaoDoChatSchema: pausado", () => {
  it("aceita pausado verdadeiro e falso", () => {
    expect(configuracaoDoChatSchema.safeParse({ pausado: true }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ pausado: false }).success).toBe(true);
  });

  it("recusa pausado que não é booleano", () => {
    expect(configuracaoDoChatSchema.safeParse({ pausado: "sim" }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ pausado: 1 }).success).toBe(false);
  });

  it("pausado é opcional: a configuração sem ele continua válida", () => {
    expect(configuracaoDoChatSchema.safeParse({ titulo: "Oi" }).success).toBe(true);
  });
});

describe("configuracaoDoChatSchema: formato e posicao", () => {
  it("aceita formato e posicao validos", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ formato: "painel", posicao: "esquerda" }).success,
    ).toBe(true);
  });

  it("aceita somente formato", () => {
    expect(configuracaoDoChatSchema.safeParse({ formato: "pagina" }).success).toBe(true);
  });

  it("aceita somente posicao", () => {
    expect(configuracaoDoChatSchema.safeParse({ posicao: "esquerda" }).success).toBe(true);
  });

  it("recusa formato fora da lista", () => {
    expect(configuracaoDoChatSchema.safeParse({ formato: "invalido" }).success).toBe(false);
  });

  it("recusa posicao fora da lista", () => {
    expect(configuracaoDoChatSchema.safeParse({ posicao: "centro" }).success).toBe(false);
  });

  it("formato e posicao sao opcionais: ausente continua valido", () => {
    expect(configuracaoDoChatSchema.safeParse({ pausado: true }).success).toBe(true);
  });
});

describe("configuracaoDoChatSchema: ajustes da janela (Tarefa 10a)", () => {
  it("aceita avatar_url https", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ avatar_url: "https://example.com/avatar.png" }).success,
    ).toBe(true);
  });

  it("aceita avatar_url com ate 300 caracteres", () => {
    const url = "https://" + "a".repeat(288) + ".com";
    expect(url.length).toBe(300);
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: url }).success).toBe(true);
  });

  it("recusa avatar_url com 301 caracteres", () => {
    const url = "https://" + "a".repeat(289) + ".com";
    expect(url.length).toBe(301);
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: url }).success).toBe(false);
  });

  it("recusa avatar_url http://", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ avatar_url: "http://example.com/a.png" }).success,
    ).toBe(false);
  });

  it("recusa avatar_url javascript:", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ avatar_url: "javascript:alert(1)" }).success,
    ).toBe(false);
  });

  it("recusa avatar_url data:", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ avatar_url: "data:image/png;base64,abc" }).success,
    ).toBe(false);
  });

  it("recusa avatar_url texto que nao e URL", () => {
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: "nao e uma url" }).success).toBe(false);
  });

  it("aceita avatar_url vazio: é o pedido de tirar o avatar", () => {
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: "" }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: "http://x.com/a.png" }).success).toBe(false);
  });

  it("avatar_url ausente e valido", () => {
    expect(configuracaoDoChatSchema.safeParse({}).success).toBe(true);
  });

  it("aceita auto_abrir_segundos 0 e 120", () => {
    expect(configuracaoDoChatSchema.safeParse({ auto_abrir_segundos: 0 }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ auto_abrir_segundos: 120 }).success).toBe(true);
  });

  it("recusa auto_abrir_segundos 121, -1 e 1.5", () => {
    expect(configuracaoDoChatSchema.safeParse({ auto_abrir_segundos: 121 }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ auto_abrir_segundos: -1 }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ auto_abrir_segundos: 1.5 }).success).toBe(false);
  });

  it("aceita som true e false", () => {
    expect(configuracaoDoChatSchema.safeParse({ som: true }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ som: false }).success).toBe(true);
  });

  it("som nao booleano e recusado", () => {
    expect(configuracaoDoChatSchema.safeParse({ som: "sim" }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ som: 1 }).success).toBe(false);
  });

  it("aceita ate 5 respostas rapidas de ate 80 caracteres", () => {
    expect(
      configuracaoDoChatSchema
        .safeParse({ respostas_rapidas: ["Sim", "Nao", "Talvez", "Aguarde", "Obrigado"] })
        .success,
    ).toBe(true);
    expect(
      configuracaoDoChatSchema.safeParse({ respostas_rapidas: ["a".repeat(80)] }).success,
    ).toBe(true);
  });

  it("recusa 6 respostas rapidas", () => {
    expect(
      configuracaoDoChatSchema
        .safeParse({ respostas_rapidas: ["1", "2", "3", "4", "5", "6"] })
        .success,
    ).toBe(false);
  });

  it("recusa resposta rapida com 81 caracteres", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ respostas_rapidas: ["a".repeat(81)] }).success,
    ).toBe(false);
  });

  it("recusa resposta rapida vazia", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ respostas_rapidas: [""] }).success,
    ).toBe(false);
  });

  it("respostas_rapidas ausente e valido", () => {
    expect(configuracaoDoChatSchema.safeParse({}).success).toBe(true);
  });
});

describe("configuracaoDoChatSchema: teto_anonimo", () => {
  it("aceita 1 e 200", () => {
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: 1 }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: 200 }).success).toBe(true);
  });

  it("recusa 0, 201 e fracionário", () => {
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: 0 }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: 201 }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: 1.5 }).success).toBe(false);
  });

  it("recusa texto no teto_anonimo", () => {
    expect(configuracaoDoChatSchema.safeParse({ teto_anonimo: "vinte" }).success).toBe(false);
  });

  it("teto_anonimo é opcional: ausente continua válido", () => {
    expect(configuracaoDoChatSchema.safeParse({ pausado: true }).success).toBe(true);
  });
});

describe("temaDoChatSchema: bolha (tema da bolha)", () => {
  it("aceita a bolha completa", () => {
    const lido = temaDoChatSchema.safeParse({
      bolha: {
        texto: "Olá! Como posso ajudar?",
        imagem_url: "https://cdn.example.com/mascote.gif",
        cor: "#0b3d91",
      },
    });
    expect(lido.success).toBe(true);
  });

  it("bolha é opcional, e cada campo dela também", () => {
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ bolha: { texto: "Oi" } }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ bolha: { cor: "#ABCDEF" } }).success).toBe(true);
  });

  it("aceita bolha vazia: é o pedido de tirar o tema da bolha", () => {
    expect(temaDoChatSchema.safeParse({ bolha: {} }).success).toBe(true);
  });

  it("apara o texto e a URL", () => {
    const lido = temaDoChatSchema.parse({
      bolha: { texto: "  Oi  ", imagem_url: "  https://cdn.example.com/a.png " },
    });
    expect(lido.bolha).toEqual({ texto: "Oi", imagem_url: "https://cdn.example.com/a.png" });
  });

  it.each([
    ["texto vazio", { texto: "" }],
    ["texto só de espaços", { texto: "   " }],
    ["texto com 61 caracteres", { texto: "a".repeat(61) }],
    ["texto que não é texto", { texto: 5 }],
    ["imagem http", { imagem_url: "http://cdn.example.com/a.png" }],
    ["imagem javascript:", { imagem_url: "javascript:alert(1)" }],
    ["imagem data:", { imagem_url: "data:image/png;base64,abc" }],
    ["imagem que não é URL", { imagem_url: "mascote.png" }],
    ["imagem vazia", { imagem_url: "" }],
    ["imagem com 301 caracteres", { imagem_url: "https://" + "a".repeat(289) + ".com" }],
    ["cor por nome", { cor: "red" }],
    ["cor curta", { cor: "#123" }],
    ["cor com alfa", { cor: "#11223344" }],
    ["campo fora da lista", { texto: "Oi", onclick: "alert(1)" }],
  ])("recusa %s", (_nome, bolha) => {
    expect(temaDoChatSchema.safeParse({ bolha }).success).toBe(false);
  });

  it("aceita texto com exatamente 60 caracteres e imagem com exatamente 300", () => {
    const url = "https://" + "a".repeat(288) + ".com";
    expect(url.length).toBe(300);
    expect(
      temaDoChatSchema.safeParse({ bolha: { texto: "a".repeat(60), imagem_url: url } }).success,
    ).toBe(true);
  });
});

describe("temaDoChatSchema: tema da janela (cor secundária, fonte, online)", () => {
  it("aceita o tema completo", () => {
    expect(
      temaDoChatSchema.safeParse({ cor_secundaria: "#ff5500", fonte: "sora", mostrar_online: true })
        .success,
    ).toBe(true);
  });

  it("os três campos são opcionais", () => {
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
  });

  it("cor_secundaria aceita #rrggbb e o vazio, que é o pedido de tirar", () => {
    expect(temaDoChatSchema.safeParse({ cor_secundaria: "#ABCDEF" }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ cor_secundaria: "" }).success).toBe(true);
  });

  it.each(["red", "#123", "#11223344", "rgb(0,0,0)", "#12345g", " ", "#ff5500;color:red"])(
    "recusa cor_secundaria %j",
    (cor_secundaria) => {
      expect(temaDoChatSchema.safeParse({ cor_secundaria }).success).toBe(false);
    },
  );

  it.each(["sistema", "sora", "inter"])("aceita fonte %s", (fonte) => {
    expect(temaDoChatSchema.safeParse({ fonte }).success).toBe(true);
  });

  it.each(["Sora", "roboto", "", "https://fonts.example.com/x.woff2", 1])("recusa fonte %j", (fonte) => {
    expect(temaDoChatSchema.safeParse({ fonte }).success).toBe(false);
  });

  it("mostrar_online só aceita booleano", () => {
    expect(temaDoChatSchema.safeParse({ mostrar_online: true }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ mostrar_online: false }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ mostrar_online: "sim" }).success).toBe(false);
    expect(temaDoChatSchema.safeParse({ mostrar_online: 1 }).success).toBe(false);
  });
});

describe("temaDoChatSchema: avatar_tamanho", () => {
  it.each(["normal", "grande"])("aceita %s", (avatar_tamanho) => {
    expect(temaDoChatSchema.safeParse({ avatar_tamanho }).success).toBe(true);
  });

  it.each(["enorme", "Grande", "", 56, true])("recusa %j", (avatar_tamanho) => {
    expect(temaDoChatSchema.safeParse({ avatar_tamanho }).success).toBe(false);
  });

  it("é opcional", () => {
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
  });
});

describe("temaDoChatSchema: mostrar_digitando", () => {
  it("só aceita booleano, e é opcional", () => {
    expect(temaDoChatSchema.safeParse({ mostrar_digitando: true }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ mostrar_digitando: false }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ mostrar_digitando: "sim" }).success).toBe(false);
    expect(temaDoChatSchema.safeParse({ mostrar_digitando: 1 }).success).toBe(false);
  });
});

/** --- O tema mora numa chave irmã: a régua da versão anterior --- */

describe("volta de versão: `metadata.webchat` só leva o que a versão anterior aceita", () => {
  it("a chave do tema é `webchat_tema`, irmã de `webchat`", () => {
    expect(CHAVE_DO_TEMA).toBe("webchat_tema");
  });

  it("um metadata com a configuração completa em `webchat` e o tema completo em `webchat_tema` passa na régua da versão anterior", () => {
    const metadata = {
      webchat: configuracaoDoChatSchema.parse(CONFIG_COMPLETA_DA_VERSAO_ANTERIOR),
      [CHAVE_DO_TEMA]: temaDoChatSchema.parse(TEMA_COMPLETO),
    };
    // É isto que a versão anterior faz ao ler a conexão: o schema dela sobre `metadata.webchat`.
    const lidaPelaVersaoAnterior = reguaDaVersaoAnterior.safeParse(metadata.webchat);
    expect(lidaPelaVersaoAnterior.success).toBe(true);
    expect(lidaPelaVersaoAnterior.data).toEqual(CONFIG_COMPLETA_DA_VERSAO_ANTERIOR);
  });

  it("o schema de `webchat` de hoje aceita exatamente as chaves da versão anterior, nem uma a mais", () => {
    expect(Object.keys(configuracaoDoChatSchema.shape).sort()).toEqual(
      Object.keys(reguaDaVersaoAnterior.shape).sort(),
    );
  });

  it.each(Object.entries(TEMA_COMPLETO))(
    "campo de tema `%s` dentro de `webchat` é recusado hoje, e derrubaria a configuração na versão anterior",
    (campo, valor) => {
      const comCampoDeTema = { ...CONFIG_COMPLETA_DA_VERSAO_ANTERIOR, [campo]: valor };
      expect(configuracaoDoChatSchema.safeParse(comCampoDeTema).success).toBe(false);
      expect(reguaDaVersaoAnterior.safeParse(comCampoDeTema).success).toBe(false);
    },
  );

  it("nenhum campo do tema tem o mesmo nome de um campo de `webchat`", () => {
    const daConfiguracao = new Set(Object.keys(configuracaoDoChatSchema.shape));
    for (const campo of Object.keys(temaDoChatSchema.shape)) expect(daConfiguracao.has(campo)).toBe(false);
  });

  it("o tema completo passa no schema do tema, e campo de `webchat` dentro do tema é recusado", () => {
    expect(temaDoChatSchema.safeParse(TEMA_COMPLETO).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ ...TEMA_COMPLETO, titulo: "Oi" }).success).toBe(false);
    expect(temaDoChatSchema.safeParse({ ...TEMA_COMPLETO, pausado: true }).success).toBe(false);
  });
});

describe("lerTemaDoChat: leitura tolerante", () => {
  it("tema válido sai como está", () => {
    expect(lerTemaDoChat(TEMA_COMPLETO)).toEqual(TEMA_COMPLETO);
  });

  it.each([
    ["ausente", undefined],
    ["nulo", null],
    ["texto", "sora"],
    ["lista", ["sora"]],
    ["número", 5],
    ["campo desconhecido", { fonte: "sora", campo_de_uma_versao_futura: true }],
    ["valor fora da régua", { fonte: "comic" }],
    ["bolha com campo desconhecido", { bolha: { texto: "Oi", onclick: "alert(1)" } }],
    ["cor que não é hex", { cor_secundaria: "red" }],
  ])("tema %s vira sem tema, sem lançar", (_nome, bruto) => {
    expect(lerTemaDoChat(bruto)).toEqual({});
  });
});

describe("temaParaGravar: o que não muda nada não vai para o banco", () => {
  it.each<[string, z.input<typeof temaDoChatSchema>, z.input<typeof temaDoChatSchema>]>([
    ["tema completo fica inteiro", TEMA_COMPLETO, TEMA_COMPLETO],
    ["vazio continua vazio", {}, {}],
    ["cor secundária em branco (pedido de tirar) some", { cor_secundaria: "", fonte: "sora" }, { fonte: "sora" }],
    ["bolha vazia (pedido de tirar) some", { bolha: {}, mostrar_online: true }, { mostrar_online: true }],
    ["fonte do sistema some", { fonte: "sistema" }, {}],
    ["avatar normal some", { avatar_tamanho: "normal" }, {}],
    ["booleanos em falso somem", { mostrar_online: false, mostrar_digitando: false }, {}],
    [
      "tudo no valor de tirar devolve vazio",
      { bolha: {}, cor_secundaria: "", fonte: "sistema", mostrar_online: false, avatar_tamanho: "normal", mostrar_digitando: false },
      {},
    ],
    ["bolha só com a frase fica", { bolha: { texto: "Oi" } }, { bolha: { texto: "Oi" } }],
    ["textos em branco (pedido de tirar) somem", { subtitulo: "", boas_vindas_titulo: "", placeholder: "" }, {}],
    ["lista de atalhos vazia (pedido de tirar) some", { atalhos: [] }, {}],
    ["aceite ao enviar em falso some", { aceite_ao_enviar: false }, {}],
    ["texto sobre a cor no automático some", { texto_sobre_cor: "automatico" }, {}],
    ["texto sobre a cor claro fica", { texto_sobre_cor: "claro" }, { texto_sobre_cor: "claro" }],
    ["texto sobre a cor escuro fica", { texto_sobre_cor: "escuro" }, { texto_sobre_cor: "escuro" }],
    [
      "textos, atalhos e aceite preenchidos ficam",
      { subtitulo: "Atendimento", atalhos: [{ rotulo: "Orçamento", icone: "obra" }], aceite_ao_enviar: true },
      { subtitulo: "Atendimento", atalhos: [{ rotulo: "Orçamento", icone: "obra" }], aceite_ao_enviar: true },
    ],
  ])("%s", (_nome, entrada, esperado) => {
    expect(temaParaGravar(entrada)).toEqual(esperado);
  });

  it("o que sai passa de novo no schema do tema", () => {
    expect(temaDoChatSchema.safeParse(temaParaGravar(TEMA_COMPLETO)).success).toBe(true);
  });
});

describe("temaDoChatSchema: cabeçalho, boas-vindas, campo de mensagem e aceite", () => {
  it.each([
    ["subtitulo", 60],
    ["boas_vindas_titulo", 80],
    ["placeholder", 60],
  ] as const)("%s aceita de 1 a %i caracteres, e o vazio como pedido de tirar", (campo, maximo) => {
    expect(temaDoChatSchema.safeParse({ [campo]: "a" }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ [campo]: "a".repeat(maximo) }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ [campo]: "" }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ [campo]: "a".repeat(maximo + 1) }).success).toBe(false);
    expect(temaDoChatSchema.safeParse({ [campo]: "   " }).success).toBe(false);
    expect(temaDoChatSchema.safeParse({ [campo]: 5 }).success).toBe(false);
  });

  it("apara os textos", () => {
    expect(temaDoChatSchema.parse({ subtitulo: "  Atendimento  " }).subtitulo).toBe("Atendimento");
  });

  it("aceite_ao_enviar só aceita booleano, e é opcional", () => {
    expect(temaDoChatSchema.safeParse({ aceite_ao_enviar: true }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ aceite_ao_enviar: false }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ aceite_ao_enviar: "sim" }).success).toBe(false);
  });
});

describe("temaDoChatSchema: atalhos", () => {
  const atalho = { rotulo: "Quero um orçamento", icone: "obra" };

  it("aceita de 1 a 8 atalhos, com ou sem `secundario`, e a lista vazia como pedido de tirar", () => {
    expect(temaDoChatSchema.safeParse({ atalhos: [atalho] }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ atalhos: [{ ...atalho, secundario: true }] }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ atalhos: Array.from({ length: 8 }, () => atalho) }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ atalhos: [] }).success).toBe(true);
  });

  it.each(ICONES_DE_ATALHO)("aceita o ícone %s", (icone) => {
    expect(temaDoChatSchema.safeParse({ atalhos: [{ rotulo: "Oi", icone }] }).success).toBe(true);
  });

  it("a lista de ícones tem os doze combinados, sem repetição", () => {
    expect([...ICONES_DE_ATALHO].sort()).toEqual(
      ["carrinho", "casa", "chat", "documento", "duvida", "estrela", "ferramenta", "local", "loja", "obra", "pessoa", "telefone"],
    );
  });

  it.each([
    ["nove atalhos", Array.from({ length: 9 }, () => atalho)],
    ["rótulo vazio", [{ ...atalho, rotulo: "" }]],
    ["rótulo só de espaços", [{ ...atalho, rotulo: "   " }]],
    ["rótulo com 61 caracteres", [{ ...atalho, rotulo: "a".repeat(61) }]],
    ["rótulo com inversão de direção (U+202E)", [{ ...atalho, rotulo: "Sim \u202Eoãn" }]],
    ["rótulo com quebra de linha", [{ ...atalho, rotulo: "Uma\nDuas" }]],
    ["rótulo com caractere nulo", [{ ...atalho, rotulo: "Oi\u0000" }]],
    ["ícone fora da lista", [{ ...atalho, icone: "foguete" }]],
    ["ícone que é marcação", [{ ...atalho, icone: "<svg onload=alert(1)>" }]],
    ["ícone ausente", [{ rotulo: "Oi" }]],
    ["campo desconhecido", [{ ...atalho, href: "https://exemplo.com" }]],
    ["secundario que não é booleano", [{ ...atalho, secundario: "sim" }]],
    ["lista que não é lista", "obra"],
  ])("recusa %s", (_nome, atalhos) => {
    expect(temaDoChatSchema.safeParse({ atalhos }).success).toBe(false);
  });

  it("apara o rótulo", () => {
    expect(temaDoChatSchema.parse({ atalhos: [{ rotulo: "  Oi  ", icone: "chat" }] }).atalhos).toEqual([
      { rotulo: "Oi", icone: "chat" },
    ]);
  });

  it("descrição e resposta pronta são opcionais: sem elas o atalho sai como sempre saiu", () => {
    expect(temaDoChatSchema.parse({ atalhos: [atalho] }).atalhos).toEqual([atalho]);
  });

  it("aceita descrição de 1 a 60 e resposta pronta de 1 a 500, aparadas", () => {
    const lido = temaDoChatSchema.parse({
      atalhos: [{ ...atalho, descricao: "  Construtora, engenharia e outros ", resposta: "  Claro! Para qual cidade?  " }],
    });
    expect(lido.atalhos).toEqual([
      { ...atalho, descricao: "Construtora, engenharia e outros", resposta: "Claro! Para qual cidade?" },
    ]);
    expect(temaDoChatSchema.safeParse({ atalhos: [{ ...atalho, descricao: "a".repeat(60) }] }).success).toBe(true);
    expect(temaDoChatSchema.safeParse({ atalhos: [{ ...atalho, resposta: "a".repeat(500) }] }).success).toBe(true);
  });

  it("a resposta pronta aceita várias linhas, linhas [[...]] e endereço; a quebra do Windows vira a comum", () => {
    const resposta = "Temos lojas em duas cidades:\r\nhttps://exemplo.com/lojas\r\n[[Campinas]]\r\n[[Santos]]";
    expect(temaDoChatSchema.parse({ atalhos: [{ ...atalho, resposta }] }).atalhos![0]!.resposta).toBe(
      "Temos lojas em duas cidades:\nhttps://exemplo.com/lojas\n[[Campinas]]\n[[Santos]]",
    );
  });

  it.each([
    ["descrição vazia", { descricao: "" }],
    ["descrição só de espaços", { descricao: "   " }],
    ["descrição com 61 caracteres", { descricao: "a".repeat(61) }],
    ["descrição com quebra de linha", { descricao: "Uma\nDuas" }],
    ["descrição com inversão de direção (U+202E)", { descricao: "Sim \u202Eoãn" }],
    ["descrição que não é texto", { descricao: 1 }],
    ["resposta vazia", { resposta: "" }],
    ["resposta só de espaços e quebras", { resposta: " \n " }],
    ["resposta com 501 caracteres", { resposta: "a".repeat(501) }],
    ["resposta com caractere nulo", { resposta: "Oi\u0000" }],
    ["resposta com inversão de direção (U+202E)", { resposta: "Sim \u202Eoãn" }],
    ["resposta que não é texto", { resposta: ["Oi"] }],
  ])("recusa %s", (_nome, extra) => {
    expect(temaDoChatSchema.safeParse({ atalhos: [{ ...atalho, ...extra }] }).success).toBe(false);
  });
});

describe("temaDoChatSchema: texto_sobre_cor", () => {
  it.each(["automatico", "claro", "escuro"])("aceita %s", (texto_sobre_cor) => {
    expect(temaDoChatSchema.safeParse({ texto_sobre_cor }).success).toBe(true);
  });

  it.each(["branco", "preto", "Claro", "#ffffff", "", 1, true])("recusa %j", (texto_sobre_cor) => {
    expect(temaDoChatSchema.safeParse({ texto_sobre_cor }).success).toBe(false);
  });

  it("é opcional, e não é campo de `webchat` (a régua da versão anterior o recusa lá)", () => {
    expect(temaDoChatSchema.safeParse({}).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ texto_sobre_cor: "claro" }).success).toBe(false);
    expect(reguaDaVersaoAnterior.safeParse({ texto_sobre_cor: "claro" }).success).toBe(false);
  });
});

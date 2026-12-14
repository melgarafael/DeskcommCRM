/**
 * `configuracaoDoChatSchema` aceita a pausa do chat (`pausado`), booleana (F2, Task 7),
 * e o teto de respostas da IA para visitante anônimo (`teto_anonimo`), inteiro de 1 a 200 (F4, Task 2).
 */
import { describe, expect, it, vi } from "vitest";

import { configuracaoDoChatSchema } from "@/lib/channels/webchat/config";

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

describe("configuracaoDoChatSchema: bolha (tema da bolha)", () => {
  it("aceita a bolha completa", () => {
    const lido = configuracaoDoChatSchema.safeParse({
      bolha: {
        texto: "Olá! Como posso ajudar?",
        imagem_url: "https://cdn.example.com/mascote.gif",
        cor: "#0b3d91",
      },
    });
    expect(lido.success).toBe(true);
  });

  it("bolha é opcional, e cada campo dela também", () => {
    expect(configuracaoDoChatSchema.safeParse({}).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ bolha: { texto: "Oi" } }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ bolha: { cor: "#ABCDEF" } }).success).toBe(true);
  });

  it("aceita bolha vazia: é o pedido de tirar o tema da bolha", () => {
    expect(configuracaoDoChatSchema.safeParse({ bolha: {} }).success).toBe(true);
  });

  it("apara o texto e a URL", () => {
    const lido = configuracaoDoChatSchema.parse({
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
    expect(configuracaoDoChatSchema.safeParse({ bolha }).success).toBe(false);
  });

  it("aceita texto com exatamente 60 caracteres e imagem com exatamente 300", () => {
    const url = "https://" + "a".repeat(288) + ".com";
    expect(url.length).toBe(300);
    expect(
      configuracaoDoChatSchema.safeParse({ bolha: { texto: "a".repeat(60), imagem_url: url } }).success,
    ).toBe(true);
  });
});

describe("configuracaoDoChatSchema: tema da janela (cor secundária, fonte, online)", () => {
  it("aceita o tema completo", () => {
    expect(
      configuracaoDoChatSchema.safeParse({ cor_secundaria: "#ff5500", fonte: "sora", mostrar_online: true })
        .success,
    ).toBe(true);
  });

  it("os três campos são opcionais", () => {
    expect(configuracaoDoChatSchema.safeParse({ titulo: "Oi" }).success).toBe(true);
  });

  it("cor_secundaria aceita #rrggbb e o vazio, que é o pedido de tirar", () => {
    expect(configuracaoDoChatSchema.safeParse({ cor_secundaria: "#ABCDEF" }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ cor_secundaria: "" }).success).toBe(true);
  });

  it.each(["red", "#123", "#11223344", "rgb(0,0,0)", "#12345g", " ", "#ff5500;color:red"])(
    "recusa cor_secundaria %j",
    (cor_secundaria) => {
      expect(configuracaoDoChatSchema.safeParse({ cor_secundaria }).success).toBe(false);
    },
  );

  it.each(["sistema", "sora", "inter"])("aceita fonte %s", (fonte) => {
    expect(configuracaoDoChatSchema.safeParse({ fonte }).success).toBe(true);
  });

  it.each(["Sora", "roboto", "", "https://fonts.example.com/x.woff2", 1])("recusa fonte %j", (fonte) => {
    expect(configuracaoDoChatSchema.safeParse({ fonte }).success).toBe(false);
  });

  it("mostrar_online só aceita booleano", () => {
    expect(configuracaoDoChatSchema.safeParse({ mostrar_online: true }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_online: false }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_online: "sim" }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_online: 1 }).success).toBe(false);
  });
});

describe("configuracaoDoChatSchema: avatar_tamanho", () => {
  it.each(["normal", "grande"])("aceita %s", (avatar_tamanho) => {
    expect(configuracaoDoChatSchema.safeParse({ avatar_tamanho }).success).toBe(true);
  });

  it.each(["enorme", "Grande", "", 56, true])("recusa %j", (avatar_tamanho) => {
    expect(configuracaoDoChatSchema.safeParse({ avatar_tamanho }).success).toBe(false);
  });

  it("é opcional", () => {
    expect(configuracaoDoChatSchema.safeParse({ avatar_url: "https://cdn.example.com/a.gif" }).success).toBe(true);
  });
});

describe("configuracaoDoChatSchema: mostrar_digitando", () => {
  it("só aceita booleano, e é opcional", () => {
    expect(configuracaoDoChatSchema.safeParse({ mostrar_digitando: true }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_digitando: false }).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({}).success).toBe(true);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_digitando: "sim" }).success).toBe(false);
    expect(configuracaoDoChatSchema.safeParse({ mostrar_digitando: 1 }).success).toBe(false);
  });
});

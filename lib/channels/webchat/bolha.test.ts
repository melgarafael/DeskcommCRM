/**
 * `aparenciaDaBolha` decide o que a rota pública da bolha devolve. O que este teste trava: sem
 * tema de bolha nada muda (tudo `null`), a cor do chat só vale quando há tema de bolha, o texto
 * sobre a cor sai pelo contraste, e NENHUM outro campo da configuração sai junto.
 */
import { describe, expect, it, vi } from "vitest";

import { aparenciaDaBolha } from "./bolha";
import type { ConfiguracaoDoChat, TemaDoChat } from "./config";

vi.mock("@/lib/env", () => ({ env: { NEXT_PUBLIC_APP_URL: "https://crm.example.com" } }));
vi.mock("@/lib/webhooks/url-publica", () => ({ enderecoDaPropriaMaquina: () => false }));

const SEM_TEMA = { texto: null, imagem_url: null, cor: null, cor_texto: null, janela_com_tema: false };

/** Luminância relativa WCAG de um hex #rrggbb. Só para o teste medir o lado do texto. */
function luminancia(hex: string): number {
  const canal = (i: number): number => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * canal(0) + 0.7152 * canal(1) + 0.0722 * canal(2);
}

describe("aparenciaDaBolha", () => {
  it.each<[string, ConfiguracaoDoChat, TemaDoChat]>([
    ["configuração e tema vazios", {}, {}],
    ["só a cor do chat, sem tema de bolha", { cor: "#0b3d91" }, {}],
    ["bolha vazia (tema tirado), mesmo com a cor do chat", { cor: "#0b3d91" }, { bolha: {} }],
    ["outros campos, sem bolha", { titulo: "Atendimento", avatar_url: "https://cdn.example.com/a.png" }, {}],
  ])("%s: tudo nulo, a bolha fica como sempre foi", (_nome, config, tema) => {
    expect(aparenciaDaBolha(config, tema)).toEqual(SEM_TEMA);
  });

  it("só a frase, sem cor em lugar nenhum: a cor fica nula (o cinza de sempre)", () => {
    expect(aparenciaDaBolha({}, { bolha: { texto: "Olá! Como posso ajudar?" } })).toEqual({
      texto: "Olá! Como posso ajudar?",
      imagem_url: null,
      cor: null,
      cor_texto: null,
      janela_com_tema: false,
    });
  });

  it("tema da janela sem tema de bolha: a bolha fica nula, e só o aviso de janela com tema sai", () => {
    expect(aparenciaDaBolha({ cor: "#0b3d91" }, { cor_secundaria: "#ff5500", fonte: "sora" })).toEqual({
      ...SEM_TEMA,
      janela_com_tema: true,
    });
  });

  it.each<[string, TemaDoChat, boolean]>([
    ["só a bolha", { bolha: { texto: "Oi" } }, false],
    ["só o indicador de digitação", { mostrar_digitando: true }, false],
    ["subtítulo", { subtitulo: "Atendimento" }, true],
    ["atalhos", { atalhos: [{ rotulo: "Orçamento", icone: "obra" }] }, true],
    ["aceite ao enviar", { aceite_ao_enviar: true }, true],
    ["valores de tirar o tema", { cor_secundaria: "", fonte: "sistema", subtitulo: "", atalhos: [] }, false],
  ])("janela_com_tema com %s", (_nome, tema, esperado) => {
    expect(aparenciaDaBolha({}, tema).janela_com_tema).toBe(esperado);
  });

  it("com tema de bolha e sem cor própria, vale a cor do chat", () => {
    const a = aparenciaDaBolha({ cor: "#0b3d91" }, { bolha: { texto: "Oi" } });
    expect(a.cor).toBe("#0b3d91");
  });

  it("a cor da bolha vence a cor do chat", () => {
    const a = aparenciaDaBolha({ cor: "#0b3d91" }, { bolha: { cor: "#ffeb3b" } });
    expect(a.cor).toBe("#ffeb3b");
  });

  it("cor clara dá texto escuro, cor escura dá texto claro", () => {
    const clara = aparenciaDaBolha({}, { bolha: { cor: "#ffeb3b" } });
    const escura = aparenciaDaBolha({}, { bolha: { cor: "#0b3d91" } });
    expect(luminancia(clara.cor_texto!)).toBeLessThan(0.1);
    expect(luminancia(escura.cor_texto!)).toBeGreaterThan(0.8);
  });

  it("a imagem sai como foi gravada", () => {
    const a = aparenciaDaBolha({}, { bolha: { imagem_url: "https://cdn.example.com/mascote.gif" } });
    expect(a.imagem_url).toBe("https://cdn.example.com/mascote.gif");
  });

  it("cor do chat que não é hex (linha antiga, gravada por fora) não vira cor da bolha", () => {
    const a = aparenciaDaBolha({ cor: "red" } as never, { bolha: { texto: "Oi" } });
    expect(a.cor).toBeNull();
    expect(a.cor_texto).toBeNull();
  });

  it("só saem os quatro campos de aparência, com a configuração inteira preenchida", () => {
    const a = aparenciaDaBolha({
      titulo: "Atendimento",
      saudacao: "Bem-vindo",
      cor: "#0b3d91",
      coleta: { nome: "obrigatorio", telefone: "opcional", email: "oculto" },
      pausado: false,
      formato: "bolha",
      posicao: "esquerda",
      avatar_url: "https://cdn.example.com/avatar.png",
      auto_abrir_segundos: 10,
      som: true,
      respostas_rapidas: ["Sim"],
      aberturas: [
        { botao: "Vendas", agent_id: "11111111-1111-4111-8111-111111111111", texto: "texto interno da abertura" },
      ],
      teto_anonimo: 50,
    }, {
      bolha: { texto: "Oi", imagem_url: "https://cdn.example.com/m.png", cor: "#112233" },
      cor_secundaria: "#ff5500",
      fonte: "sora",
      mostrar_online: true,
      avatar_tamanho: "grande",
      mostrar_digitando: true,
    });
    // Da janela sai só o sim ou não: nenhum valor do tema dela (cor secundária, fonte, atalhos).
    expect(Object.keys(a).sort()).toEqual(["cor", "cor_texto", "imagem_url", "janela_com_tema", "texto"]);
    expect(a.janela_com_tema).toBe(true);
    const serializado = JSON.stringify(a);
    expect(serializado).not.toContain("#ff5500");
    expect(serializado).not.toContain("sora");
    expect(serializado).not.toContain("texto interno da abertura");
    expect(serializado).not.toContain("11111111-1111-4111-8111-111111111111");
    expect(serializado).not.toContain("avatar");
  });
});

describe("aparenciaDaBolha: texto_sobre_cor", () => {
  const VERDE = "#0db044";

  it("automático (ou ausente): a cor do texto sai pelo contraste", () => {
    const ausente = aparenciaDaBolha({}, { bolha: { cor: VERDE } }).cor_texto;
    const automatico = aparenciaDaBolha({}, { bolha: { cor: VERDE }, texto_sobre_cor: "automatico" }).cor_texto;
    expect(automatico).toBe(ausente);
    expect(ausente).not.toBe("#ffffff");
  });

  it("claro: branco sobre a cor da bolha, mesmo onde o cálculo escolheria escuro", () => {
    expect(aparenciaDaBolha({}, { bolha: { cor: VERDE }, texto_sobre_cor: "claro" }).cor_texto).toBe("#ffffff");
  });

  it("escuro: tinta escura sobre a cor da bolha, mesmo onde o cálculo escolheria claro", () => {
    expect(aparenciaDaBolha({}, { bolha: { cor: "#0b3d91" }, texto_sobre_cor: "escuro" }).cor_texto).toBe("#15203b");
  });

  it("vale também quando a bolha herda a cor do chat", () => {
    expect(aparenciaDaBolha({ cor: VERDE }, { bolha: { texto: "Oi" }, texto_sobre_cor: "claro" }).cor_texto).toBe("#ffffff");
  });

  it("sem cor de bolha, a cor do texto continua nula (a bolha usa o cinza e o branco de sempre)", () => {
    expect(aparenciaDaBolha({}, { bolha: { texto: "Oi" }, texto_sobre_cor: "escuro" }).cor_texto).toBeNull();
  });

  it("sozinho, não é tema de bolha nem de janela", () => {
    expect(aparenciaDaBolha({ cor: VERDE }, { texto_sobre_cor: "claro" })).toEqual({ ...SEM_TEMA });
  });
});

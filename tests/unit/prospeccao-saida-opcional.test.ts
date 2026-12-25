import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { DICIONARIO, traduzir } from "@/lib/i18n/dicionario";
import { ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";
import { entradasDaAbordagem } from "@/lib/prospecting/estrategia-site";
import { campaignConfigSchema, incluiFraseDeSaida } from "@/lib/prospecting/schema";
import {
  aberturaSoCumprimenta,
  corpoDaPrimeiraMensagem,
  saidaVaiNaPrimeiraMensagem,
} from "@/lib/prospecting/saida-da-abordagem";

/**
 * A FRASE DE SAÍDA VIRA OPCIONAL POR CAMPANHA (#5819).
 *
 * O padrão é LIGADO: quem nunca mexeu continua com a frase "responda PARAR" na
 * abertura, e a configuração gravada antes desta chave existir segue byte a byte
 * igual. Desligada, a mensagem sai sem a frase — e TODO o resto continua:
 * a detecção de PARAR/SAIR bloqueia o contato, e teto diário, intervalo e
 * anti-repetição seguem valendo.
 */

const RAIZ = path.resolve(__dirname, "../..");

const BASE = {
  agent_id: "00000000-0000-4000-8000-000000000001",
  channel_session_id: "00000000-0000-4000-8000-000000000002",
  pipeline_id: "00000000-0000-4000-8000-000000000003",
  stage_id: "00000000-0000-4000-8000-000000000004",
  qualified_stage_id: "00000000-0000-4000-8000-000000000005",
  instruction: "Aborde a empresa citando o segmento.",
  qualification: "Confirme se é a pessoa certa.",
  legal_basis_ref: "legitimo_interesse",
  ofertas: ["site"],
} as const;

const DADOS = {
  name: "Padaria do Zé",
  category: "Padaria",
  address: "Rua A, 10",
  website: null,
  rating: null,
  socials: [] as string[],
};

function fonte(arquivo: string): string {
  return fs.readFileSync(path.join(RAIZ, arquivo), "utf8");
}

describe("(a) ligada e ausente = comportamento de hoje", () => {
  it("campanha sem a chave continua LIGADA", () => {
    const parsed = campaignConfigSchema.parse(BASE);
    expect(parsed.incluir_frase_de_saida).toBeUndefined();
    expect(incluiFraseDeSaida(parsed)).toBe(true);
  });

  it("o corpo da 1ª mensagem leva a frase, colada ao texto do modelo", () => {
    const parsed = campaignConfigSchema.parse(BASE);
    expect(saidaVaiNaPrimeiraMensagem(parsed)).toBe(true);
    const corpo = corpoDaPrimeiraMensagem("Oi, tudo bem?", parsed, "pt-BR");
    expect(corpo).toContain("Oi, tudo bem?");
    expect(corpo).toContain("PARAR");
  });

  it("no modo da 2ª mensagem a abertura continua só cumprindo", () => {
    const parsed = campaignConfigSchema.parse({
      ...BASE,
      exit_offer: "second_message",
    });
    expect(aberturaSoCumprimenta(parsed)).toBe(true);
    const { instrucao } = entradasDaAbordagem({
      config: parsed,
      data: DADOS,
      site: null,
      estrategia: null,
    });
    expect(instrucao).toContain("só cumprimenta");
  });
});

describe("(b) desligada = mensagem sem a frase é aceita", () => {
  it("o schema aceita a campanha e o corpo sai sem PARAR", () => {
    const parsed = campaignConfigSchema.parse({
      ...BASE,
      incluir_frase_de_saida: false,
    });
    expect(parsed.incluir_frase_de_saida).toBe(false);
    expect(incluiFraseDeSaida(parsed)).toBe(false);
    expect(saidaVaiNaPrimeiraMensagem(parsed)).toBe(false);
    expect(corpoDaPrimeiraMensagem("Oi, tudo bem?", parsed, "pt-BR")).toBe("Oi, tudo bem?");
  });

  it("desligada não reintroduz a exigência de 'só cumprimenta'", () => {
    const parsed = campaignConfigSchema.parse({
      ...BASE,
      exit_offer: "second_message",
      incluir_frase_de_saida: false,
    });
    expect(aberturaSoCumprimenta(parsed)).toBe(false);
    const { instrucao } = entradasDaAbordagem({
      config: parsed,
      data: DADOS,
      site: null,
      estrategia: null,
    });
    expect(instrucao).not.toContain("só cumprimenta");
  });
});

describe("(c) desligada aceita mensagem com frase (o texto do dono não a força)", () => {
  it("mesmo com texto_da_saida gravado, a frase não entra", () => {
    const parsed = campaignConfigSchema.parse({
      ...BASE,
      incluir_frase_de_saida: false,
      texto_da_saida: "Para não receber, responda PARAR.",
    });
    const corpo = corpoDaPrimeiraMensagem("Oi, tudo bem?", parsed, "pt-BR");
    expect(corpo).not.toContain("PARAR");
    expect(corpo).toBe("Oi, tudo bem?");
  });
});

describe("(d) a detecção de parar/sair continua bloqueando", () => {
  it("as palavras da saída seguem reconhecidas", () => {
    for (const pedido of ["PARAR", "parar.", "sair", "SAIR", "BAJA", "STOP"]) {
      expect(ehPedidoDeOptOut(pedido), `"${pedido}" deixou de ser opt-out`).toBe(true);
    }
  });

  it("o caminho que bloqueia o contato não pergunta pela frase", () => {
    // A flag governa a MENSAGEM, nunca a detecção: o arquivo que trata a
    // resposta não pode nem conhecer a chave, senão um dia ela desliga isso.
    expect(fonte("lib/channels/pos-entrada.ts")).not.toContain("incluir_frase_de_saida");
  });
});

describe("(e) teto, intervalo e anti-repetição não mudam", () => {
  it("desligar mantém os mesmos números da campanha", () => {
    const parsed = campaignConfigSchema.parse({
      ...BASE,
      incluir_frase_de_saida: false,
    });
    expect(parsed.daily_limit).toBe(10);
    expect(parsed.interval_minutes).toBe(15);
    expect(parsed.funnel_entry).toBe("on_start");
  });

  it("o ritmo e a régua de quem já é contato não conhecem a chave", () => {
    // `ritmo-da-esteira-fria.ts` é o teto/intervalo; `store.ts` guarda a
    // anti-repetição (quem já é contato do CRM não é abordado). Nenhum dos dois
    // pode passar a olhar a frase de saída — desligá-la não afrouxa nada disso.
    for (const arquivo of [
      "lib/prospecting/ritmo-da-esteira-fria.ts",
      "lib/prospecting/store.ts",
    ]) {
      expect(fonte(arquivo), `${arquivo} passou a olhar a frase de saída`).not.toContain(
        "incluir_frase_de_saida",
      );
    }
  });
});

describe("i18n: as frases novas da tela têm espanhol", () => {
  const CHAVES = [
    "Incluir a frase de saída na mensagem",
    "Ligada, a mensagem diz como a pessoa para de receber. Desligada, ela sai sem essa frase; o resto da campanha não muda.",
    "Sem a frase, quem não quiser mais receber pode denunciar a mensagem como spam — e a denúncia não chega ao sistema: o número que pode ser bloqueado é o seu. A resposta PARAR ou SAIR continua bloqueando o contato, e o limite diário, o intervalo e o anti-repetição seguem valendo.",
    "Sem frase de saída",
  ];

  it.each(CHAVES)("a chave literal %s tem tradução", (chave) => {
    const entrada = (DICIONARIO as Record<string, { es?: string }>)[chave];
    expect(entrada?.es, `falta o espanhol de "${chave}"`).toBeTruthy();
    expect(traduzir(chave, "es")).not.toBe(chave);
  });
});

describe("(f) a tela: o selo da campanha e o Iniciar com a frase desligada", () => {
  const tela = () => fonte("app/app/prospecting/_client.tsx");

  it("a campanha sem a frase mostra o selo enquanto existir, não só ao configurar", () => {
    expect(tela()).toMatch(
      /campaign\.config\?\.incluir_frase_de_saida === false && \(\s*<Badge[^>]*>\s*\{t\("Sem frase de saída"\)\}/,
    );
  });

  it("texto de saída inválido só trava o Iniciar quando a frase está ligada (o campo some desligada)", () => {
    expect(tela()).toMatch(
      /\(config\.incluir_frase_de_saida !== false &&\s*problemaDoTextoDaSaida !== null\) \|\|/,
    );
  });
});

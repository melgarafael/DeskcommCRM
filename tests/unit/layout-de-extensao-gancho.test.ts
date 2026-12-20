import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { configuracaoAoSalvar } from "@/lib/extensions/configuracao-da-tela";
import { layoutAplicavel } from "@/lib/extensions/layout";
import { checkCompatibility, parseManifest } from "@/lib/extensions/manifest";

/**
 * LAYOUT DE EXTENSÃO (issue #5977) — a outra ponta do contrato:
 *
 *   - o MANIFESTO declara `contributions.layout = { id }` de lista fechada do
 *     host e precisa da permissão `layout.apply`;
 *   - a ESCOLHA da organização mora em `configuration.layout` e o merge do
 *     cartão grava e REMOVE a chave, preservando o tema gravado (o mecanismo
 *     não muda cores);
 *   - o perfil `connected` continua fora de apresentação.
 *
 * SABOTAGEM medida (escrita antes da execução, log em /tmp/5977-sabot.log):
 *  - S3: remover a checagem de cobertura de `layout.apply` em
 *    `checkCompatibility` ⇒ o caso "layout sem a permissão é incompatível" deve
 *    REPROVAR.
 *  - S4: apagar o `delete comTema.layout` de `configuracaoAoSalvar` ⇒ o caso
 *    "remover a disposição volta ao padrão" deve REPROVAR.
 */

const encoder = new TextEncoder();

const contribuicaoDeLayout = { layout: { id: "inbox-em-trilho" } } as const;

const manifestoBase = {
  format_version: 1,
  profile: "declarative",
  publisher: "comunidade-layouts",
  name: "inbox-em-trilho",
  version: "1.0.0",
  license: "MIT",
  host_api: { min: 1, max: 2 },
  permissions: ["navigation.inbox", "layout.apply"],
  dependencies: [],
  data: { mode: "none" },
  display: {
    title: { "pt-BR": "Inbox em trilho" },
    summary: { "pt-BR": "Deixa a ficha do contato recolhida no trilho." },
    category: "productivity",
    icon: "ListChecks",
  },
  configuration: { density: "comfortable", show_description: true },
  contributions: {
    crm_cards: [
      {
        id: "como-usar",
        title: { "pt-BR": "Como usar" },
        description: { "pt-BR": "Ative a extensão e escolha a disposição nas configurações dela." },
        icon: "Lightbulb",
        blocks: [
          {
            heading: { "pt-BR": "Trilho do contato" },
            body: { "pt-BR": "A ficha do contato nasce recolhida e a conversa ganha o espaço." },
          },
        ],
        action: { label: { "pt-BR": "Abrir Inbox" }, capability: "inbox.open" },
      },
    ],
    ...contribuicaoDeLayout,
  },
} as const;

function textoManifesto(alteracoes: Record<string, unknown> = {}): Uint8Array {
  return encoder.encode(JSON.stringify({ ...manifestoBase, ...alteracoes }));
}

describe("layout de extensão — o manifesto declara a disposição", () => {
  it("aceita a disposição de exemplo da lista fechada do host", () => {
    const manifesto = parseManifest(textoManifesto());
    expect(manifesto.contributions.layout).toEqual({ id: "inbox-em-trilho" });
  });

  it("recusa disposição fora da lista fechada", () => {
    expect(() =>
      parseManifest(
        textoManifesto({
          contributions: { ...manifestoBase.contributions, layout: { id: "inbox-livre" } },
        }),
      ),
    ).toThrow();
  });

  it("recusa layout com chaves extras — o contrato não vira CSS livre", () => {
    expect(() =>
      parseManifest(
        textoManifesto({
          contributions: {
            ...manifestoBase.contributions,
            layout: { id: "inbox-em-trilho", css: "body { color: red }" },
          },
        }),
      ),
    ).toThrow();
  });

  it("perfil conectado não pode contribuir layout", () => {
    expect(() =>
      parseManifest(
        textoManifesto({
          profile: "connected",
          permissions: ["area.conversas.leitura"],
          data: { mode: "none" },
          configuration: {},
          contributions: { layout: { id: "inbox-em-trilho" } },
        }),
      ),
    ).toThrow();
  });

  it("layout sem a permissão que o anuncia é incompatível", () => {
    const resultado = checkCompatibility({
      host_api: { min: 1, max: 2 },
      permissions: ["navigation.inbox"],
      contributions: { layout: { id: "inbox-em-trilho" } },
    });
    expect(resultado).toEqual({ compatible: false, reason: "permission_unsupported" });
  });

  it("layout com a permissão `layout.apply` é compatível", () => {
    const resultado = checkCompatibility({
      host_api: { min: 1, max: 2 },
      permissions: ["navigation.inbox", "layout.apply"],
      contributions: { layout: { id: "inbox-em-trilho" } },
    });
    expect(resultado).toEqual({ compatible: true, reason: null });
  });
});

describe("layout de extensão — gravar e remover a escolha sem tocar no tema", () => {
  const linha = (configuracao: { layout?: unknown }) => ({
    configuracao,
    contribuicao: contribuicaoDeLayout,
  });

  it("remover a disposição apaga a chave e volta ao padrão do produto", () => {
    const configuracao = configuracaoAoSalvar(
      { density: "comfortable", show_description: true, layout: "inbox-em-trilho" },
      { density: "comfortable", show_description: true, layout: { escolha: null } },
      null,
      "inbox-em-trilho",
    );
    expect("layout" in configuracao).toBe(false);
    expect(layoutAplicavel([linha(configuracao)])).toBeNull();
  });

  it("escolher ou remover layout preserva o tema gravado da organização", () => {
    const gravada = {
      density: "compact" as const,
      show_description: false,
      theme: "plum" as const,
    };
    const comLayout = configuracaoAoSalvar(
      gravada,
      { density: "compact", show_description: false, layout: { escolha: "inbox-em-trilho" } },
      "plum",
      "inbox-em-trilho",
    );
    expect(comLayout.theme).toBe("plum");
    expect(comLayout.layout).toBe("inbox-em-trilho");

    const semLayout = configuracaoAoSalvar(
      comLayout,
      { density: "compact", show_description: false, layout: { escolha: null } },
      "plum",
      "inbox-em-trilho",
    );
    expect(semLayout.theme).toBe("plum");
    expect("layout" in semLayout).toBe(false);
  });

  it("salvar densidade preserva a disposição gravada", () => {
    const salva = configuracaoAoSalvar(
      { density: "comfortable", show_description: true, layout: "inbox-em-trilho" },
      { density: "compact", show_description: false },
      null,
      "inbox-em-trilho",
    );
    expect(salva.layout).toBe("inbox-em-trilho");
    expect(salva.density).toBe("compact");
  });
});

/**
 * O CONSUMIDOR REAL do gancho (ADR-0005 D10; doc de decisão 535, opção A): o
 * pacote de exemplo do repositório passa pelo schema do HOST, não por uma
 * cópia das regras. Se o contrato mudar e o exemplo parar de instalar, é aqui
 * que quebra — e não na prova pela tela de alguém.
 */
describe("pacote de exemplo deskcomm/inbox-em-trilho", () => {
  const caminho = join(
    __dirname,
    "..",
    "..",
    "extensoes",
    "exemplos",
    "deskcomm",
    "inbox-em-trilho-1.0.0.json",
  );
  const manifesto = parseManifest(new Uint8Array(readFileSync(caminho)));

  it("é válido e compatível com este host, e declara a disposição com a permissão", () => {
    expect(checkCompatibility(manifesto)).toEqual({ compatible: true, reason: null });
    expect(manifesto.contributions.layout).toEqual({ id: "inbox-em-trilho" });
    expect(manifesto.permissions).toContain("layout.apply");
  });

  it("nasce desligado: a configuração padrão do pacote não escolhe disposição", () => {
    expect("layout" in manifesto.configuration).toBe(false);
  });
});

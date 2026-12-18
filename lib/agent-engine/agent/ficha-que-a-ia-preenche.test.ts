/**
 * CERCAS dos itens 1 a 7 do parecer do mantenedor no PR #5456 (issue #5317).
 *
 * Este arquivo é só leitura de fonte (roda no projeto `cercas`, sem jsdom e
 * sem importar a cadeia do runtime): prova que cada conserto está no lugar
 * certo de cada arquivo. O comportamento em si (rodar as funções) mora em
 * `ficha-comportamento.test.ts` e na ponte `ficha-no-turno-da-ponte.test.ts`.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ler = (caminho: string): string => readFileSync(caminho, "utf8");

const FICHA = "lib/agent-engine/agent/ficha-que-a-ia-preenche.ts";
const TURNO = "lib/agent-engine/agent/inbound-turn.ts";
const PONTE = "lib/agent-engine/edge/crm/mcp-tools.ts";
const SETTINGS = "lib/schemas/settings.ts";
const TELA = "app/app/settings/tenant/pipelines/_client.tsx";
const DICIONARIO = "lib/i18n/dicionario.ts";

describe("#5456 — item 1: o valor atual do negócio aberto chega ao bloco", () => {
  it("o turno carrega o custom_fields do negócio aberto e o entrega ao bloco", () => {
    const turno = ler(TURNO);
    expect(turno).toContain("carregarValoresAtuaisDaFichaDoTurno(");
    expect(turno).toMatch(/const valoresAtuaisDaFicha =[\s\S]*?carregarValoresAtuaisDaFichaDoTurno\(/);
    expect(turno).toMatch(/blocosDoSistemaDoTurno\(\{[\s\S]*?valoresAtuaisDaFicha,/);
    expect(turno).toMatch(/input\.toolIds\.includes\(FERRAMENTA_DA_FICHA\)[\s\S]*?blocoDaFichaNoSistema\(input\.camposDaFicha \?\? \[\], input\.valoresAtuaisDaFicha\)/);
  });

  it("a leitura é do negócio aberto do contato, só quando ele é um só (a régua da escrita)", () => {
    const ficha = ler(FICHA);
    expect(ficha).toContain("export async function carregarValoresAtuaisDaFichaDoTurno");
    expect(ficha).toContain("from crm_leads where organization_id = $1 and contact_id = $2 and status = 'open' limit 2");
    expect(ficha).toContain("if ((rows ?? []).length !== 1) return null;");
  });

  it("sem valores lidos o bloco não afirma VAZIO — diz que não foi lido", () => {
    const ficha = ler(FICHA);
    expect(ficha).toContain("const conheceValores = valoresAtuais !== undefined && valoresAtuais !== null;");
    expect(ficha).toContain('"valor atual não foi lido — confira no card antes de sobrescrever"');
    expect(ficha).toContain('"Nesta chamada o valor atual não foi lido: não afirme se o campo está vazio ou preenchido;"');
  });
});

describe("#5456 — item 2: desmarcar 'A IA pode ler' apaga preenchimento e orientação", () => {
  it("o helper de settings apaga ia_pode_ler, ia_preenche e ia_preenche_quando", () => {
    const settings = ler(SETTINGS);
    expect(settings).toContain("export function aplicarIaPodeLer");
    expect(settings).toContain("delete semLeitura.ia_pode_ler;");
    expect(settings).toContain("delete semLeitura.ia_preenche;");
    expect(settings).toContain("delete semLeitura.ia_preenche_quando;");
  });

  it("o handler da tela usa aplicarIaPodeLer(f, ev.target.checked)", () => {
    const tela = ler(TELA);
    expect(tela).toContain("next[i] = aplicarIaPodeLer(f, ev.target.checked)");
  });
});

describe("#5456 — item 3: a opção não acrescenta ferramenta de escrita", () => {
  it("conjuntoComAFichaDaIA não appenda crm_update_lead", () => {
    const ficha = ler(FICHA);
    expect(ficha).not.toContain("return [...toolIds, FERRAMENTA_DA_FICHA]");
    expect(ficha).toContain("if (campos.length === 0) return toolIds as string[];");
  });

  it("a tela avisa que a opção só vale se a versão publicada já traz a ferramenta", () => {
    const tela = ler(TELA);
    expect(tela).toContain(
      "Só tem efeito quando a versão publicada do agente já traz a ferramenta crm_update_lead; esta opção não acrescenta ferramenta ao agente.",
    );
    const dicionario = ler(DICIONARIO);
    expect(dicionario).toContain("Solo tiene efecto cuando la versión publicada del agente");
  });
});

describe("#5456 — item 4: a frase da tela não promete trava que o código não faz", () => {
  it("a tela diz que a regra é instrução ao modelo, não trava no banco", () => {
    const tela = ler(TELA);
    expect(tela).not.toContain("e não sobrescreve o que uma pessoa da equipe escreveu");
    expect(tela).toContain("essa regra é instrução ao modelo, não uma trava no banco");
    const dicionario = ler(DICIONARIO);
    expect(dicionario).toContain("esa regla es una instrucción al modelo, no una traba en la base");
  });
});

describe("#5456 — item 5: lead_id obrigatório manda usar o id do contexto", () => {
  it("a descrição e o bloco trocam 'NÃO peça id de negócio' por 'use o id do contexto; não pergunte ao cliente'", () => {
    const ficha = ler(FICHA);
    expect(ficha).not.toMatch(/NÃO peça nem informe id de negócio/);
    const obrigatorios = ficha.match(/`lead_id` é obrigatório/g) ?? [];
    expect(obrigatorios.length).toBeGreaterThanOrEqual(2);
    const perguntar = ficha.match(/pergunte ao cliente/g) ?? [];
    expect(perguntar.length).toBeGreaterThanOrEqual(2);
  });
});

describe("#5456 — item 6: o comentário da ponte diz a verdade", () => {
  it("não diz que o turno carrega na ponte; diz que ausente é opção desligada", () => {
    const ponte = ler(PONTE);
    expect(ponte).not.toContain("Ausente = o turno carrega aqui");
    expect(ponte).toContain("opção desligada neste turno — esta borda não carrega nada");
    expect(ponte).toContain("...(options?.camposDaFicha ? { camposQueAIAPreenche: options.camposDaFicha } : {})");
  });
});

describe("#5456 — item 7: fragmento em .changes/", () => {
  it("existe fragmento da #5317 com impacto capacidade_nova", () => {
    expect(existsSync(".changes")).toBe(true);
    const arquivos = readdirSync(".changes").filter((f) => f.endsWith(".md"));
    const meu = arquivos.find((f) => f.includes("5317"));
    expect(meu, "fragmento da #5317 em .changes/").toBeDefined();
    const texto = ler(`.changes/${meu}`);
    expect(texto).toContain("impacto: capacidade_nova");
    expect(texto).toContain("secao: adicionado");
    expect(texto).toContain("Contribuição de @webtecnica, a partir da issue #5317.");
  });
});

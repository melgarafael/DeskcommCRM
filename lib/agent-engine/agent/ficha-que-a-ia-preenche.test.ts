/**
 * Os DOIS ESTADOS da opção "A IA preenche este campo" (issue #5317).
 *
 * A pergunta da issue é "por que o modelo não chama a ferramenta da ficha?".
 * Este teste não pergunta ao modelo: prova por CONSTRUÇÃO o que entra no
 * conjunto de ferramentas e no `system` com a opção ligada, e que com ela
 * desligada (o padrão) nada muda. Se alguém apagar a fiação, o primeiro bloco
 * reprova antes de qualquer chamada de modelo.
 */
import { describe, expect, it } from "vitest";

import { pickToolsFromMcp } from "@/lib/ai/runtime/tools";
import { campoLiberadoParaIa } from "@/lib/leads/campos-do-funil";
import type { McpAuthResult } from "@/lib/mcp/auth";
import type { McpContext } from "@/lib/mcp/types";
import type { CustomFieldDef } from "@/lib/schemas/settings";

import {
  blocoDaFichaNoSistema,
  camposDaFichaQueAIAPreenche,
  carregarCamposDaFichaDoTurno,
  conjuntoComAFichaDaIA,
  descricaoDaFicha,
  FERRAMENTA_DA_FICHA,
} from "./ficha-que-a-ia-preenche";

const BAIRRO: CustomFieldDef = {
  key: "bairro_da_obra",
  label: "Bairro da obra",
  type: "text",
  ia_preenche: true,
  ia_preenche_quando: "quando o cliente disser onde a obra fica",
};

const TELHADO: CustomFieldDef = {
  key: "tipo_de_telhado",
  label: "Tipo de telhado",
  type: "select",
  options: [
    { value: "ceramica", label: "Cerâmica" },
    { value: "metalico", label: "Metálico" },
  ],
  ia_preenche: true,
};

/** Um funil como a tela grava: `fields` dentro de `settings`. */
const funil = (fields: unknown[]) => ({ fields });

describe("#5317 — desligada por padrão: nada muda", () => {
  it("funil sem a marca não entrega campo nenhum", () => {
    const settings = funil([
      { key: "bairro_da_obra", label: "Bairro da obra", type: "text", ia_pode_ler: true },
      { key: "observacao", label: "Observação", type: "text" },
    ]);
    expect(camposDaFichaQueAIAPreenche([settings])).toEqual([]);
  });

  it("`ia_preenche: false` é desmarcado — só o `true` explícito liga", () => {
    expect(
      camposDaFichaQueAIAPreenche([funil([{ ...BAIRRO, ia_preenche: false }])]),
    ).toEqual([]);
  });

  it("o conjunto de ferramentas volta IDÊNTICO e a descrição não ganha texto", () => {
    const ids = ["crm_get_lead", "crm_list_leads"];
    expect(conjuntoComAFichaDaIA(ids, [])).toBe(ids);
    expect(descricaoDaFicha([])).toBe("");
    expect(blocoDaFichaNoSistema([])).toBe("");
  });
});

describe("#5317 — ligada: o campo alvo entra no conjunto e no prompt", () => {
  const campos = camposDaFichaQueAIAPreenche([funil([BAIRRO, TELHADO])]);

  it("lê os campos marcados do funil, na ordem declarada", () => {
    expect(campos.map((c) => c.key)).toEqual(["bairro_da_obra", "tipo_de_telhado"]);
  });

  it("⭐ põe `crm_update_lead` no CONJUNTO mesmo sem estar na versão publicada", () => {
    const ids = ["crm_get_lead"];
    expect(conjuntoComAFichaDaIA(ids, campos)).toContain(FERRAMENTA_DA_FICHA);
    // e não duplica quando já estava lá
    const comFicha = ["crm_get_lead", FERRAMENTA_DA_FICHA];
    expect(conjuntoComAFichaDaIA(comFicha, campos)).toEqual([
      "crm_get_lead",
      FERRAMENTA_DA_FICHA,
    ]);
  });

  it("⭐ a DESCRIÇÃO da ferramenta declara chave, tipo, opções e orientação", () => {
    const texto = descricaoDaFicha(campos);
    expect(texto).toContain('custom_fields["bairro_da_obra"]');
    expect(texto).toContain("Bairro da obra (text)");
    expect(texto).toContain("quando o cliente disser onde a obra fica");
    expect(texto).toContain('"ceramica" (Cerâmica)');
    // o gatilho, e a proibição de pedir id — a falha medida na issue
    expect(texto).toMatch(/Quando o cliente informar ou confirmar/);
    expect(texto).toMatch(/NÃO peça nem informe id de negócio/);
  });

  it("⭐ o bloco do `system` mostra o campo VAZIO como alvo e manda gravar no turno", () => {
    const bloco = blocoDaFichaNoSistema(campos, { tipo_de_telhado: "ceramica" });
    expect(bloco).toContain("## A ficha do negócio deste contato");
    expect(bloco).toContain("`bairro_da_obra`");
    expect(bloco).toContain("VAZIO — é este que você preenche");
    expect(bloco).toMatch(/já preenchido: ceramica/);
    expect(bloco).toContain("crm_update_lead");
    expect(bloco).toMatch(/não\s+sobrescreva/);
    expect(bloco).toMatch(/não escreva o dado apenas na anotação do contato/);
  });

  it("a descrição do turno REAL sai com o alvo: pickToolsFromMcp", () => {
    const ctx = {
      organizationId: "11111111-1111-1111-1111-111111111111",
      actor: { kind: "agent", id: "22222222-2222-2222-2222-222222222222" },
      requestId: "job-1",
    } as unknown as McpContext;
    const auth = {
      organizationId: ctx.organizationId,
      role: "agent",
      actor: ctx.actor,
      apiTokenId: null,
      scopes: ["mcp:read", "mcp:write"],
    } as unknown as McpAuthResult;
    const montar = (camposQueAIAPreenche: readonly CustomFieldDef[]) =>
      pickToolsFromMcp({
        supabase: {} as never,
        ctx,
        auth,
        toolIds: ["crm_get_lead"],
        handoffToolEnabled: false,
        handoffSignal: { triggered: false },
        pipelineIds: [],
        camposQueAIAPreenche,
      });

    // DESLIGADA: a ferramenta da ficha nem existe no turno
    expect(montar([])[FERRAMENTA_DA_FICHA]).toBeUndefined();

    // LIGADA: existe e a descrição que o modelo lê nomeia a chave do funil
    const comOpcao = montar(campos);
    const ferramentaDaFicha = comOpcao[FERRAMENTA_DA_FICHA];
    if (ferramentaDaFicha === undefined) {
      throw new Error(`${FERRAMENTA_DA_FICHA} não entrou no conjunto com a opção ligada`);
    }
    expect(ferramentaDaFicha).toBeDefined();
    expect(ferramentaDaFicha.description).toContain('custom_fields["bairro_da_obra"]');
  });
});

describe("#5317 — as cercas da opção", () => {
  it("campo do CONTATO e tipos `file`/`currency` ficam fora", () => {
    const campos = camposDaFichaQueAIAPreenche([
      funil([
        { key: "cpf", label: "CPF", type: "text", escopo: "contato", ia_preenche: true },
        { key: "contrato", label: "Contrato", type: "file", ia_preenche: true },
        { key: "valor", label: "Valor", type: "currency", ia_preenche: true },
        BAIRRO,
      ]),
    ]);
    expect(campos.map((c) => c.key)).toEqual(["bairro_da_obra"]);
  });

  it("a mesma chave em dois funis vira UMA linha: a primeira definição vence", () => {
    const campos = camposDaFichaQueAIAPreenche([
      funil([BAIRRO]),
      funil([{ ...BAIRRO, label: "Bairro (outro funil)", ia_preenche_quando: "outra regra" }]),
    ]);
    expect(campos).toHaveLength(1);
    const [primeiraDefinicao] = campos;
    if (primeiraDefinicao === undefined) {
      throw new Error("a mesma chave em dois funis sumiu: esperava a primeira definição");
    }
    expect(primeiraDefinicao.label).toBe("Bairro da obra");
  });

  it("`ia_preenche` liga a LEITURA junto (o modelo precisa ver o valor atual)", () => {
    expect(campoLiberadoParaIa({ ia_pode_ler: undefined, ia_preenche: true })).toBe(true);
    expect(campoLiberadoParaIa({ ia_pode_ler: false, ia_preenche: undefined })).toBe(false);
  });
});

describe("#5317 — a leitura do funil nunca derruba o turno", () => {
  it("sem funil do agente não consulta nada", async () => {
    let consultou = false;
    const campos = await carregarCamposDaFichaDoTurno(
      {
        query: async () => {
          consultou = true;
          return { rows: [] };
        },
      },
      "org-1",
      [],
    );
    expect(campos).toEqual([]);
    expect(consultou).toBe(false);
  });

  it("erro de leitura vira lista vazia (o turno segue como hoje)", async () => {
    const avisos: string[] = [];
    const campos = await carregarCamposDaFichaDoTurno(
      {
        query: async () => {
          throw new Error("crm_pipelines fora");
        },
      },
      "org-1",
      ["33333333-3333-3333-3333-333333333333"],
      { warn: (msg) => avisos.push(msg) },
    );
    expect(campos).toEqual([]);
    expect(avisos).toHaveLength(1);
  });
});

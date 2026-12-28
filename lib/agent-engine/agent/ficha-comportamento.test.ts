/**
 * COMPORTAMENTO dos DOIS ESTADOS da opção "A IA preenche este campo" (issue
 * #5317) e dos itens 1 a 5 do parecer do mantenedor no PR #5456.
 *
 * A pergunta da issue é "por que o modelo não chama a ferramenta da ficha?".
 * Este teste não pergunta ao modelo: prova por CONSTRUÇÃO o que entra no
 * conjunto de ferramentas e no `system` com a opção ligada, e que com ela
 * desligada (o padrão) nada muda — e que a leitura do valor atual vem do
 * negócio aberto e nunca derruba o turno.
 *
 * Fica no projeto `produto` porque importa a cadeia de schemas do repositório;
 * as CERCAS estruturais (`--project cercas`) moram em
 * `ficha-que-a-ia-preenche.test.ts`, e a prova da ponte real em
 * `ficha-no-turno-da-ponte.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { campoLiberadoParaIa } from "@/lib/leads/campos-do-funil";
import { aplicarIaPodeLer, type CustomFieldDef } from "@/lib/schemas/settings";

import {
  blocoDaFichaNoSistema,
  camposDaFichaQueAIAPreenche,
  carregarCamposDaFichaDoTurno,
  carregarValoresAtuaisDaFichaDoTurno,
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
    expect(camposDaFichaQueAIAPreenche([funil([{ ...BAIRRO, ia_preenche: false }])])).toEqual([]);
  });

  it("o conjunto de ferramentas volta IDÊNTICO e a descrição não ganha texto", () => {
    const ids = ["crm_get_lead", "crm_list_leads"];
    expect(conjuntoComAFichaDaIA(ids, [])).toBe(ids);
    expect(descricaoDaFicha([])).toBe("");
    expect(blocoDaFichaNoSistema([])).toBe("");
  });
});

describe("#5317 — ligada: o campo alvo entra no prompt e NÃO traz ferramenta", () => {
  const campos = camposDaFichaQueAIAPreenche([funil([BAIRRO, TELHADO])]);

  it("lê os campos marcados do funil, na ordem declarada", () => {
    expect(campos.map((c) => c.key)).toEqual(["bairro_da_obra", "tipo_de_telhado"]);
  });

  it("⭐ NÃO põe `crm_update_lead` no CONJUNTO quando a versão publicada não o tem (#5456, item 3)", () => {
    const ids = ["crm_get_lead"];
    const resultado = conjuntoComAFichaDaIA(ids, campos);
    expect(resultado).not.toContain(FERRAMENTA_DA_FICHA);
    expect(resultado).toEqual(["crm_get_lead"]);
    const comFicha = ["crm_get_lead", FERRAMENTA_DA_FICHA];
    expect(conjuntoComAFichaDaIA(comFicha, campos)).toEqual(["crm_get_lead", FERRAMENTA_DA_FICHA]);
  });

  it("⭐ a DESCRIÇÃO da ferramenta declara chave, tipo, opções e orientação", () => {
    const texto = descricaoDaFicha(campos);
    expect(texto).toContain('custom_fields["bairro_da_obra"]');
    expect(texto).toContain("Bairro da obra (text)");
    expect(texto).toContain("quando o cliente disser onde a obra fica");
    expect(texto).toContain('"ceramica" (Cerâmica)');
    expect(texto).toMatch(/Quando o cliente informar ou confirmar/);
    expect(texto).toContain("use o id do contexto; não pergunte ao cliente");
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
    expect(bloco).toContain("use o id do contexto; não pergunte ao cliente");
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

describe("#5456 — comportamento dos itens 1, 2 e 5", () => {
  const campos = camposDaFichaQueAIAPreenche([funil([BAIRRO, TELHADO])]);

  it("item 1: sem valoresAtuais o bloco NÃO afirma VAZIO nem preenchido", () => {
    const bloco = blocoDaFichaNoSistema(campos);
    expect(bloco).not.toContain("VAZIO — é este que você preenche");
    expect(bloco).not.toContain("já preenchido:");
    expect(bloco).toMatch(/valor atual não foi lido/);
    expect(bloco).toMatch(/não afirme se o campo está vazio ou preenchido/);
  });

  it("item 1: lê o custom_fields do negócio aberto do contato", async () => {
    const consultas: Array<{ sql: string; params?: unknown[] }> = [];
    const valores = await carregarValoresAtuaisDaFichaDoTurno(
      {
        query: async (sql, params) => {
          consultas.push({ sql, params });
          return {
            rows: [
              {
                id: "neg-1",
                organization_id: "org-1",
                pipeline_id: "fun-1",
                status: "open",
                last_activity_at: "2026-12-01T00:00:00Z",
                created_at: "2026-11-01T00:00:00Z",
                custom_fields: { bairro_da_obra: "Centro" },
              },
            ],
          };
        },
      },
      "org-1",
      "contato-1",
    );
    expect(valores).toEqual({ bairro_da_obra: "Centro" });
    expect(consultas[0]?.sql).toMatch(/from crm_leads/);
    expect(consultas[0]?.sql).toMatch(/status = 'open'/);
    expect(consultas[0]?.sql).toMatch(/organization_id = \$1/);
    expect(consultas[0]?.params).toEqual(["org-1", "contato-1"]);
  });

  it("item 1: negócio ambíguo ou erro → null (o bloco não chuta o estado)", async () => {
    const ambiguo = await carregarValoresAtuaisDaFichaDoTurno(
      {
        query: async () => ({
          rows: [
            {
              id: "a",
              organization_id: "org-1",
              pipeline_id: "f",
              status: "open",
              last_activity_at: "2026-12-01T00:00:00Z",
              created_at: "2026-11-01T00:00:00Z",
              custom_fields: {},
            },
            {
              id: "b",
              organization_id: "org-1",
              pipeline_id: "f",
              status: "open",
              last_activity_at: "2026-12-01T00:00:00Z",
              created_at: "2026-11-01T00:00:00Z",
              custom_fields: {},
            },
          ],
        }),
      },
      "org-1",
      "contato-1",
    );
    expect(ambiguo).toBeNull();

    const avisos: string[] = [];
    const falha = await carregarValoresAtuaisDaFichaDoTurno(
      {
        query: async () => {
          throw new Error("crm_leads fora");
        },
      },
      "org-1",
      "contato-1",
      { warn: (msg) => avisos.push(msg) },
    );
    expect(falha).toBeNull();
    expect(avisos).toHaveLength(1);
  });

  it("item 1: dois negócios abertos com datas de verdade (Date, como o pg entrega) → null, a mesma régua da escrita", async () => {
    // O driver `pg` entrega `timestamptz` como `Date`, não string. Com dois
    // abertos e atividades DIFERENTES, a leitura antiga escolhia o mais recente
    // e mostrava o valor dele, enquanto a gravação pelo id do contexto é recusada
    // (`leadIdDoContatoDoTurno` exige um aberto só). A leitura segue a escrita.
    const valores = await carregarValoresAtuaisDaFichaDoTurno(
      {
        query: async () => ({
          rows: [
            {
              id: "recente",
              organization_id: "org-1",
              pipeline_id: "f",
              status: "open",
              last_activity_at: new Date("2026-12-10T12:00:00Z"),
              created_at: new Date("2026-12-01T00:00:00Z"),
              custom_fields: { bairro_da_obra: "Centro" },
            },
            {
              id: "antigo",
              organization_id: "org-1",
              pipeline_id: "f",
              status: "open",
              last_activity_at: new Date("2026-11-02T12:00:00Z"),
              created_at: new Date("2026-11-01T00:00:00Z"),
              custom_fields: { bairro_da_obra: "Moema" },
            },
          ],
        }),
      },
      "org-1",
      "contato-1",
    );
    expect(valores).toBeNull();
  });

  it("item 2: desmarcar 'A IA pode ler' apaga ia_preenche e ia_preenche_quando", () => {
    const campo: CustomFieldDef = {
      key: "bairro_da_obra",
      label: "Bairro da obra",
      type: "text",
      ia_pode_ler: true,
      ia_preenche: true,
      ia_preenche_quando: "quando o cliente disser onde a obra fica",
    };
    const desligado = aplicarIaPodeLer(campo, false);
    expect(desligado).not.toHaveProperty("ia_pode_ler");
    expect(desligado).not.toHaveProperty("ia_preenche");
    expect(desligado).not.toHaveProperty("ia_preenche_quando");
    expect(campoLiberadoParaIa(desligado)).toBe(false);
    expect(aplicarIaPodeLer({ key: "x", label: "X", type: "text" }, true)).toMatchObject({
      ia_pode_ler: true,
    });
  });

  it("item 5: a descrição e o bloco mandam usar o id do contexto, não perguntar", () => {
    const texto = descricaoDaFicha(campos);
    expect(texto).toContain("`lead_id` é obrigatório: use o id do contexto; não pergunte ao cliente");
    expect(texto).not.toMatch(/NÃO peça nem informe id de negócio/);
    const bloco = blocoDaFichaNoSistema(campos, {});
    expect(bloco).toContain("`lead_id` é obrigatório: use o id do contexto; não pergunte ao cliente");
  });
});

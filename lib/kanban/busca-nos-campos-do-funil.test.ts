/**
 * A busca do quadro nos campos de texto do funil (#6412, fatia 1).
 *
 * O quadro compara título, descrição e dados do contato, mas não olhava
 * `custom_fields`: o n.º da fatura ou o código interno gravado num campo do
 * funil não achava o negócio. As definições vêm de `camposDoFunil` (o mesmo
 * leitor do `settings.fields` que a ficha usa), e a busca inclui:
 *
 *  - `text`/`textarea` pelo valor gravado;
 *  - `select`/`multiselect` pelo RÓTULO das opções cujo `value` é o guardado;
 *  - nada dos outros tipos (número, data, arquivo…) nem de campo do contato.
 */
import { describe, expect, it } from "vitest";

import { camposDoFunil } from "@/lib/leads/campos-do-funil";
import { applyFilters, type ContextoDosFiltros } from "@/lib/kanban/filters";
import type { Lead } from "@/lib/types/leads";

const SETTINGS = {
  fields: [
    { key: "codigo_interno", label: "Código interno", type: "text" },
    { key: "observacoes", label: "Observações", type: "textarea" },
    {
      key: "canal",
      label: "Canal da venda",
      type: "select",
      options: [
        { value: "loja_online", label: "Loja online" },
        { value: "venda_direta", label: "Venda direta" },
      ],
    },
    {
      key: "equipamentos",
      label: "Tipo de equipamento",
      type: "multiselect",
      options: [
        { value: "ar_condicionado", label: "Ar condicionado" },
        { value: "paineis", label: "Painéis solares" },
        { value: "bomba", label: "Bomba de calor" },
      ],
    },
    { key: "n_fatura", label: "N.º fatura", type: "number" },
    { key: "data_instalacao", label: "Data de instalação", type: "date" },
    { key: "anexos", label: "Anexos", type: "file" },
    { key: "nota_do_contato", label: "Nota do contato", type: "text", escopo: "contato" },
  ],
};

const campos = camposDoFunil(SETTINGS);
const contexto: ContextoDosFiltros = { camposDoFunil: campos };

const card = (id: string, extra: Partial<Lead>): Lead =>
  ({
    id,
    title: "Negócio",
    description: null,
    status: "open",
    tags: [],
    custom_fields: {},
    ...extra,
  }) as Lead;

const leads = [
  card("codigo", { custom_fields: { codigo_interno: "TD-001" } }),
  card("texto-livre", { custom_fields: { observacoes: "Cliente pediu retorno urgente" } }),
  card("canal-loja", { custom_fields: { canal: "loja_online" } }),
  card("canal-direta", { custom_fields: { canal: "venda_direta" } }),
  card("multiplos", { custom_fields: { equipamentos: ["paineis", "bomba"] } }),
  card("sem-acento", { custom_fields: { codigo_interno: "revisao tecnica" } }),
  card("com-acento", { custom_fields: { observacoes: "coração aberto" } }),
  card("numero", { custom_fields: { n_fatura: "888777" } }),
  card("data", { custom_fields: { data_instalacao: "2030-05-06" } }),
  card("arquivo", { custom_fields: { anexos: "contrato_assinado.pdf" } }),
  card("do-contato", { custom_fields: { nota_do_contato: "informacao do contato" } }),
];

const buscar = (search: string, ctx: ContextoDosFiltros | null = contexto) =>
  applyFilters(leads, { search }, ctx ?? undefined).map((l) => l.id);

describe("applyFilters — busca nos campos de texto do funil (#6412, fatia 1)", () => {
  it("acha pelo valor de um campo `text`", () => {
    expect(buscar("TD-001")).toEqual(["codigo"]);
  });

  it("acha pelo valor de um campo `textarea`", () => {
    expect(buscar("retorno urgente")).toEqual(["texto-livre"]);
  });

  it("`select` casa pelo rótulo da opção — não pelo valor interno", () => {
    expect(buscar("Loja online")).toEqual(["canal-loja"]);
    expect(buscar("loja_online")).toEqual([]);
  });

  it("`multiselect` acha por qualquer rótulo marcado", () => {
    expect(buscar("Painéis solares")).toEqual(["multiplos"]);
    expect(buscar("Bomba de calor")).toEqual(["multiplos"]);
  });

  it("normaliza acento dos dois lados (simetria)", () => {
    expect(buscar("revisão")).toEqual(["sem-acento"]);
    expect(buscar("coracao")).toEqual(["com-acento"]);
    expect(buscar("paineis solares")).toEqual(["multiplos"]);
  });

  it("campos de número, data e arquivo NÃO entram — e campo do contato também não", () => {
    expect(buscar("888777")).toEqual([]);
    expect(buscar("2030-05-06")).toEqual([]);
    expect(buscar("contrato_assinado")).toEqual([]);
    expect(buscar("informacao do contato")).toEqual([]);
  });

  it("sem campos no contexto, a busca não olha `custom_fields` — comportamento de hoje", () => {
    expect(buscar("TD-001", null)).toEqual([]);
    expect(buscar("Negócio", null)).toHaveLength(leads.length);
  });

  describe("busca só de algarismos: dígitos campo a campo, e só em valor com forma de telefone", () => {
    const buscarEm = (cards: Lead[], search: string) =>
      applyFilters(cards, { search }, contexto).map((l) => l.id);

    it("não junta números de campos diferentes", () => {
      const doisCampos = card("dois-campos", {
        custom_fields: { codigo_interno: "TD-17", observacoes: "05 unidades" },
      });
      expect(buscarEm([doisCampos], "1705")).toEqual([]);
    });

    it("não junta números soltos dentro de um texto livre", () => {
      const pedido = card("pedido", { custom_fields: { observacoes: "Pedido 1, item 2" } });
      expect(buscarEm([pedido], "12")).toEqual([]);
    });

    it("um telefone guardado num campo de texto é achado pelos dígitos", () => {
      const whats = card("whats-em-texto", { custom_fields: { codigo_interno: "(11) 91234-5678" } });
      expect(buscarEm([whats], "11912345678")).toEqual(["whats-em-texto"]);
      expect(buscarEm([whats], "912345678")).toEqual(["whats-em-texto"]);
      expect(buscarEm([whats], "91234 5678")).toEqual(["whats-em-texto"]);
    });
  });

  it("contexto sem os campos continua compatível (campo opcional)", () => {
    const soCategoria: ContextoDosFiltros = { categoriaDo: () => undefined };
    expect(buscar("TD-001", soCategoria)).toEqual([]);
    expect(buscar("TD-001", {})).toEqual([]);
  });
});

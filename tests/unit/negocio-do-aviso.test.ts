import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { resolverNegocioDosAvisos } from "@/lib/ai/inbox-negocio";
import type { Database } from "@/lib/database.types";

/**
 * Issue #5351 — o aviso da Central nem sempre aponta para o negócio: a tarefa
 * aponta para `crm_tasks.id` e a conversa aponta para o contato. Sem traduzir,
 * o mesmo negócio parado aparece em três linhas e o aviso que pede decisão se
 * perde. A tradução é feita aqui, em lote, e o que não der para provar fica
 * `null` — o aviso continua na lista, solto.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const NEGOCIO_A = "00000000-0000-4000-8000-0000000000a1";
const NEGOCIO_B = "00000000-0000-4000-8000-0000000000a2";
const NEGOCIO_INVISIVEL = "00000000-0000-4000-8000-0000000000a3";
const CONTATO = "00000000-0000-4000-8000-0000000000c1";
const TAREFA_A = "00000000-0000-4000-8000-0000000000b1";
const TAREFA_SOLTA = "00000000-0000-4000-8000-0000000000b2";
const TAREFA_DE_NEGOCIO_INVISIVEL = "00000000-0000-4000-8000-0000000000b3";
const CONVERSA_B = "00000000-0000-4000-8000-0000000000d1";

type Linha = Record<string, unknown>;
type Fonte = Linha[] | "erro";

type Tabelas = Database["public"]["Tables"];
type Coluna<N extends keyof Tabelas> = keyof Tabelas[N]["Row"] & string;

/**
 * As colunas que o dublê aceita em filtro e ordenação, conferidas contra o
 * `Row` de `lib/database.types.ts`: pôr aqui uma coluna que a tabela não tem
 * reprova o tsc, e filtrar por uma coluna fora da lista reprova o teste. Foi
 * assim que `.is("archived_at", null)` em `crm_leads` — coluna que não existe —
 * passou verde contra um dublê que aceitava qualquer chave.
 */
const COLUNAS = {
  crm_tasks: ["id", "lead_id", "organization_id"] satisfies Array<Coluna<"crm_tasks">>,
  conversations: ["id", "contact_id", "organization_id"] satisfies Array<Coluna<"conversations">>,
  crm_leads: ["id", "contact_id", "organization_id", "created_at"] satisfies Array<Coluna<"crm_leads">>,
} as Record<string, string[]>;

/** Supabase de mentira: filtra `id` e `contact_id` com o que o `.in()` recebeu. */
function banco(tabelas: Record<string, Fonte>) {
  const consultas: Array<{ tabela: string; filtros: Record<string, unknown> }> = [];
  const from = (tabela: string) => {
    const filtros: Record<string, unknown> = {};
    const coluna = (chave: string) => {
      if (!(COLUNAS[tabela] ?? []).includes(chave)) throw new Error(`coluna ${tabela}.${chave} não existe`);
      return chave;
    };
    const cadeia = {
      select: () => cadeia,
      eq: (chave: string, valor: unknown) => { filtros[coluna(chave)] = valor; return cadeia; },
      in: (chave: string, valor: unknown) => { filtros[coluna(chave)] = valor; return cadeia; },
      is: (chave: string, valor: unknown) => { filtros[coluna(chave)] = valor; return cadeia; },
      order: (chave: string) => { coluna(chave); return cadeia; },
      then: (resolve: (dado: unknown) => unknown) => {
        consultas.push({ tabela, filtros });
        const fonte = tabelas[tabela];
        if (fonte === "erro") return Promise.resolve({ data: null, error: { message: "indisponivel" } }).then(resolve);
        let linhas = fonte ?? [];
        for (const chave of ["id", "contact_id"] as const) {
          const alvo = filtros[chave];
          if (Array.isArray(alvo)) linhas = linhas.filter((linha) => alvo.includes(linha[chave]));
        }
        return Promise.resolve({ data: linhas, error: null }).then(resolve);
      },
    };
    return cadeia;
  };
  return { client: { from } as unknown as SupabaseClient, consultas };
}

function aviso(ref_kind: string | null, ref_id: string | null) {
  return { id: `aviso-${ref_kind}-${ref_id}`, kind: "other", ref_kind, ref_id };
}

describe("negócio do aviso da Central", () => {
  const tabelas: Record<string, Fonte> = {
    // A tarefa do negócio A; uma tarefa solta; uma cujo negócio a leitura não
    // alcança (outra organização ou a RLS) — ele não está em `crm_leads`.
    crm_tasks: [
      { id: TAREFA_A, lead_id: NEGOCIO_A },
      { id: TAREFA_SOLTA, lead_id: null },
      { id: TAREFA_DE_NEGOCIO_INVISIVEL, lead_id: NEGOCIO_INVISIVEL },
    ],
    conversations: [{ id: CONVERSA_B, contact_id: CONTATO }],
    crm_leads: [
      { id: NEGOCIO_A, contact_id: null },
      { id: NEGOCIO_B, contact_id: CONTATO },
    ],
  };

  it("tarefa e conversa chegam ao negócio; o que não dá para provar fica solto", async () => {
    const { client, consultas } = banco(tabelas);
    const itens = [
      aviso("lead", NEGOCIO_A),
      aviso("task", TAREFA_A),
      aviso("task", TAREFA_SOLTA),
      aviso("conversation", CONVERSA_B),
      aviso("contact", CONTATO),
      aviso("task", TAREFA_DE_NEGOCIO_INVISIVEL),
      aviso("lead", "nao-e-uuid"),
    ];

    const comNegocio = await resolverNegocioDosAvisos(client, ORG, itens);

    // Nada sai da lista: mesma ordem, mesmo tamanho.
    expect(comNegocio).toHaveLength(itens.length);
    expect(comNegocio.map((i) => i.ref_id)).toEqual(itens.map((i) => i.ref_id));
    expect(comNegocio.map((i) => i.negocio_id)).toEqual([
      NEGOCIO_A, // aviso de etapa já nasce no negócio
      NEGOCIO_A, // tarefa → crm_tasks.lead_id
      null, // tarefa sem negócio
      NEGOCIO_B, // conversa → contato → negócio
      NEGOCIO_B, // contato → negócio
      null, // negócio que a leitura não alcança não junta avisos
      null, // referência que não é UUID
    ]);
    // Uma consulta por TIPO, não por aviso.
    expect(consultas.map((c) => c.tabela)).toEqual(["crm_tasks", "crm_leads", "conversations", "crm_leads"]);
    expect(consultas.every((c) => c.filtros.organization_id === ORG)).toBe(true);
  });

  it("consulta indisponível não engole aviso: todos ficam soltos, sem erro", async () => {
    const { client } = banco({ ...tabelas, crm_tasks: "erro" });
    const itens = [aviso("task", TAREFA_A), aviso("lead", NEGOCIO_A)];

    const comNegocio = await resolverNegocioDosAvisos(client, ORG, itens);

    expect(comNegocio).toHaveLength(2);
    expect(comNegocio.map((i) => i.negocio_id)).toEqual([null, NEGOCIO_A]);
  });
});

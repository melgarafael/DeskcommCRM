import { readFileSync } from "node:fs";
import path from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { carregarNotasDoLead } from "@/lib/conversas/carregar-notas-do-lead";
import { idDaNotaDaLigacao } from "@/lib/webhooks/tres-c-nota-da-ligacao";

/**
 * O CARREGADOR DAS NOTAS DO LEAD — isolamento e família da conversa.
 *
 * A RLS (organização + `fn_can_view_conversation` + `fn_can_view_lead`) é
 * provada no banco por `tests/invariants/conversa-do-setor.test.ts` e
 * `notas-internas-respeitam-a-visibilidade-da-conversa.test.ts`. Aqui se prova
 * o lado do código: (1) o cliente recebido é o único usado — nenhum admin no
 * caminho; (2) TODA consulta filtra a organização ativa; (3) o que a RLS não
 * devolve (conversa de outro setor) simplesmente não aparece.
 */

const ORG = "00000000-0000-4000-8000-0000000000aa";
const CONVERSA = "c0000000-0000-4000-8000-000000000001";
const IRMA = "c0000000-0000-4000-8000-000000000002";
const DO_OUTRO_NUMERO = "c0000000-0000-4000-8000-000000000003";
const CONTATO = "a0000000-0000-4000-8000-000000000001";
const CONTATO_2 = "a0000000-0000-4000-8000-000000000002";

interface Consulta {
  tabela: string;
  filtros: Array<[string, string, unknown]>;
  ordem: Array<[string, unknown]>;
}

/** Dublê do supabase-js: registra cada consulta e responde pelo que a "RLS" deixaria ver. */
function dubleDoBanco(dados: Record<string, (c: Consulta) => unknown[]>) {
  const consultas: Consulta[] = [];
  const cliente = {
    from(tabela: string) {
      const c: Consulta = { tabela, filtros: [], ordem: [] };
      consultas.push(c);
      const resolver = () => {
        const linhas = (dados[tabela] ?? (() => []))(c);
        return { data: linhas, error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (col: string, v: unknown) => (c.filtros.push(["eq", col, v]), b),
        in: (col: string, v: unknown) => (c.filtros.push(["in", col, v]), b),
        order: (col: string, opts: unknown) => (c.ordem.push([col, opts]), b),
        limit: () => b,
        maybeSingle: async () => {
          const r = resolver();
          return { data: (r.data as unknown[])[0] ?? null, error: null };
        },
        then: (ok: (r: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(ok, ko),
      };
      return b;
    },
  };
  return { cliente: cliente as unknown as SupabaseClient, consultas };
}

const filtro = (c: Consulta, col: string) => c.filtros.find(([, k]) => k === col)?.[2];

function cenario(opcoes: { conversaVisivel?: boolean; grupo?: boolean } = {}) {
  const { conversaVisivel = true, grupo = false } = opcoes;
  const chamada = "20261209143337abc";
  return dubleDoBanco({
    conversations: (c) => {
      if (filtro(c, "id") === CONVERSA) {
        return conversaVisivel
          ? [{ id: CONVERSA, contact_id: CONTATO, channel: "whatsapp", is_group: grupo, channel_sessions: { display_name: "Loja 1", phone_number: null } }]
          : [];
      }
      // A conversa do OUTRO SETOR existe no banco, mas a RLS não a devolve: nem entra aqui.
      return [
        { id: IRMA, contact_id: CONTATO, channel: "whatsapp", channel_sessions: { display_name: "Loja 2", phone_number: null } },
        { id: DO_OUTRO_NUMERO, contact_id: CONTATO_2, channel: "instagram", channel_sessions: null },
      ];
    },
    crm_leads: (c) =>
      filtro(c, "contact_id") === CONTATO ? [{ id: "lead-1" }] : [{ id: "lead-1", title: "Apto 302", contact_id: CONTATO }],
    crm_lead_links: (c) => (filtro(c, "target_id") === CONTATO ? [] : [{ target_id: CONTATO_2 }]),
    contacts: () => [{ id: CONTATO_2, name: "Maria", display_name: null, phone_number: null }],
    conversation_notes: (c) => {
      const ids = filtro(c, "conversation_id") as string[];
      return [
        { id: "n-atual", conversation_id: CONVERSA, body: "da atual", created_by_user_id: "u1", created_by_name: "Ana", created_at: "2026-12-01T10:00:00Z" },
        { id: idDaNotaDaLigacao(ORG, chamada), conversation_id: IRMA, body: "📞 Resumo", created_by_user_id: null, created_by_name: "Resumo da ligação 3C", created_at: "2026-12-09T14:40:00Z" },
        { id: "n-2", conversation_id: DO_OUTRO_NUMERO, body: "do outro número", created_by_user_id: "u2", created_by_name: "Bia", created_at: "2026-12-10T10:00:00Z" },
      ].filter((n) => ids.includes(n.conversation_id));
    },
    crm_lead_activities: () => [
      {
        id: "a3c", lead_id: "lead-1", source_module: "tres_c_transcricao", type: "note", reason: "Resumo da ligação do 3C",
        payload: { resumo_da_ligacao: "Interesse: visita.", chamada_id: chamada }, performed_at: "2026-12-09T14:39:00Z", performed_by_user_id: null,
      },
      {
        id: "a-int", lead_id: "lead-1", source_module: "webhook", type: "note", reason: "Nota da integração",
        payload: {}, performed_at: "2026-12-11T10:00:00Z", performed_by_user_id: null,
      },
    ],
  });
}

describe("carregarNotasDoLead", () => {
  it("junta as notas de todas as conversas do contato e dos contatos do negócio, mais as do negócio, sem repetir o 3C", async () => {
    const { cliente } = cenario();
    const r = await carregarNotasDoLead(cliente, ORG, CONVERSA);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.notas.map((n) => [n.origem, n.body])).toEqual([
      ["esta_conversa", "da atual"],
      ["outra_conversa", "📞 Resumo"],
      ["outra_conversa", "do outro número"],
      ["negocio", "Nota da integração"],
    ]);
    expect(r.notas[1]!.conversa_rotulo).toBe("whatsapp · Loja 2");
    expect(r.notas[2]!.conversa_rotulo).toBe("instagram");
    // A conversa do OUTRO contato do negócio vem marcada, com o nome dele.
    expect(r.notas[1]!.contato_relacionado).toBe(false);
    expect([r.notas[2]!.contato_relacionado, r.notas[2]!.contato_rotulo]).toEqual([true, "Maria"]);
  });

  it("os tetos cortam o MAIS ANTIGO: notas e atividades vêm da mais nova para a mais antiga", async () => {
    const { cliente, consultas } = cenario();
    await carregarNotasDoLead(cliente, ORG, CONVERSA);
    const notas = consultas.find((c) => c.tabela === "conversation_notes")!;
    const atividades = consultas.find((c) => c.tabela === "crm_lead_activities")!;
    expect(notas.ordem).toEqual([["created_at", { ascending: false }]]);
    expect(atividades.ordem).toEqual([["performed_at", { ascending: false }]]);
  });

  it("INVARIANTE: toda consulta filtra a organização ativa", async () => {
    const { cliente, consultas } = cenario();
    await carregarNotasDoLead(cliente, ORG, CONVERSA);
    expect(consultas.length).toBeGreaterThanOrEqual(8);
    for (const c of consultas) {
      expect(filtro(c, "organization_id"), `consulta em ${c.tabela} sem organization_id`).toBe(ORG);
    }
  });

  it("INVARIANTE: atividades só dos negócios que a RLS de crm_leads devolveu", async () => {
    const { cliente, consultas } = cenario();
    await carregarNotasDoLead(cliente, ORG, CONVERSA);
    const atv = consultas.find((c) => c.tabela === "crm_lead_activities")!;
    expect(filtro(atv, "lead_id")).toEqual(["lead-1"]);
    expect(filtro(atv, "type")).toBe("note");
  });

  it("conversa que a RLS não devolve (outro setor, outra org) = não encontrada, e nada mais é lido", async () => {
    const { cliente, consultas } = cenario({ conversaVisivel: false });
    const r = await carregarNotasDoLead(cliente, ORG, CONVERSA);
    expect(r).toEqual({ ok: false, motivo: "conversa_nao_encontrada" });
    expect(consultas).toHaveLength(1);
  });

  it("conversa de GRUPO não puxa negócio nem conversas de outros contatos", async () => {
    const { cliente, consultas } = cenario({ grupo: true });
    await carregarNotasDoLead(cliente, ORG, CONVERSA);
    expect(consultas.some((c) => c.tabela === "crm_leads" || c.tabela === "crm_lead_activities")).toBe(false);
    const irmas = consultas.filter((c) => c.tabela === "conversations")[1]!;
    expect(filtro(irmas, "contact_id")).toEqual([CONTATO]);
  });
});

describe("cerca: as notas do lead nunca passam pelo admin", () => {
  const raiz = process.cwd();
  for (const arquivo of [
    "lib/conversas/carregar-notas-do-lead.ts",
    "lib/conversas/notas-do-lead.ts",
    "app/api/v1/conversations/[id]/notas-do-lead/route.ts",
  ]) {
    it(arquivo, () => {
      const fonte = readFileSync(path.join(raiz, arquivo), "utf8");
      expect(fonte).not.toMatch(/createAdminClient|supabase\/admin|service_role/);
    });
  }
  it("a rota usa o cliente da sessão", () => {
    const fonte = readFileSync(path.join(raiz, "app/api/v1/conversations/[id]/notas-do-lead/route.ts"), "utf8");
    expect(fonte).toMatch(/from "@\/lib\/supabase\/server"/);
    expect(fonte).toMatch(/requireRole\("agent"/);
  });
});

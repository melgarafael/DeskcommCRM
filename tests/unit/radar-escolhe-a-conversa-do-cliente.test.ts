import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { carregaRadarDeRisco } from "@/lib/leads/radar-de-risco";

/**
 * #7066: o link do negócio e o "Assumir" do Radar levam à conversa do cliente.
 *
 * Antes, a leitura das conversas não tinha ordem e o Radar ficava com a
 * primeira que o banco devolvesse, inclusive a conversa vazia de rede social.
 *
 * O banco falso aplica os filtros e o `.order()` como o Postgres, e devolve as
 * linhas na ordem em que foram escritas quando não há `.order()`. Um dublê que
 * ignorasse a ordem passaria com ou sem o conserto.
 */

vi.mock("@/lib/agenda/protecao-followup", () => ({
  protecaoAgendaSupabase: async () => new Map(),
}));

const ORG = "org-1";
const AGORA = new Date("2026-12-31T12:00:00.000Z");
const HA_MUITO = "2026-11-01T12:00:00.000Z";

type Linha = Record<string, unknown>;

function bancoFalso(tabelas: Record<string, Linha[]>): SupabaseClient {
  const from = (tabela: string) => {
    let linhas = [...(tabelas[tabela] ?? [])];
    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => ((linhas = linhas.filter((l) => l[col] === val)), chain),
      is: (col: string, val: unknown) => ((linhas = linhas.filter((l) => (l[col] ?? null) === val)), chain),
      in: (col: string, vals: unknown[]) => ((linhas = linhas.filter((l) => vals.includes(l[col]))), chain),
      gt: (col: string, val: unknown) =>
        ((linhas = linhas.filter((l) => String(l[col] ?? "") > String(val))), chain),
      not: () => chain,
      order: (col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}) => {
        const asc = opts.ascending ?? true;
        const nullsFirst = opts.nullsFirst ?? !asc;
        linhas = [...linhas].sort((a, b) => {
          const va = a[col] ?? null;
          const vb = b[col] ?? null;
          if (va === vb) return 0;
          if (va === null) return nullsFirst ? -1 : 1;
          if (vb === null) return nullsFirst ? 1 : -1;
          return (String(va) < String(vb) ? -1 : 1) * (asc ? 1 : -1);
        });
        return chain;
      },
      limit: () => chain,
      maybeSingle: async () => ({ data: linhas[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: linhas, error: null }).then(res),
    };
    return chain;
  };
  return { from } as unknown as SupabaseClient;
}

function conversa(id: string, extra: Linha): Linha {
  return {
    id,
    organization_id: ORG,
    contact_id: "c1",
    assignee_kind: null,
    provider_conversation_id: null,
    last_inbound_at: null,
    last_message_at: null,
    channel_sessions: { provider: "waha" },
    ...extra,
  };
}

/** Um negócio parado do contato c1 e as conversas dele, na ordem em que o banco as devolve. */
function banco(conversas: Linha[]) {
  return bancoFalso({
    crm_pipelines: [{ id: "funil", organization_id: ORG, is_archived: false }],
    crm_leads: [
      {
        id: "lead-parado", organization_id: ORG, status: "open", title: "Negócio parado",
        pipeline_id: "funil", contact_id: "c1", owner_user_id: null, owner_kind: null,
        owner_agent_id: null, stage_id: null, last_activity_at: HA_MUITO, created_at: HA_MUITO,
      },
    ],
    contacts: [{ id: "c1", organization_id: ORG, name: "Cliente", display_name: null }],
    conversations: conversas,
  });
}

async function conversaDoNegocio(conversas: Linha[]) {
  const radar = await carregaRadarDeRisco(banco(conversas), { organizationId: ORG, now: AGORA });
  expect(radar.items.map((i) => i.id)).toEqual(["lead-parado"]);
  const [item] = radar.items;
  if (!item) throw new Error("o negócio parado devia estar no Radar");
  return item;
}

const SOCIAL_VAZIA = { channel_sessions: { provider: "zernio_social" }, assignee_kind: "ai" };
const WHATSAPP_COM_MENSAGEM = {
  last_message_at: "2026-11-01T12:00:00.000Z",
  last_inbound_at: "2026-11-01T11:00:00.000Z",
  assignee_kind: "user",
};

describe("o Radar leva à conversa do cliente (#7066)", () => {
  it("pula a conversa vazia de rede social devolvida primeiro e fica com a de WhatsApp", async () => {
    const item = await conversaDoNegocio([
      conversa("social-vazia", SOCIAL_VAZIA),
      conversa("whatsapp", WHATSAPP_COM_MENSAGEM),
    ]);
    expect(item.conversation_id).toBe("whatsapp");
    // O "Assumir" lê o responsável da mesma conversa.
    expect(item.assignee_kind).toBe("user");
  });

  it("pula a conversa vazia de rede social mesmo quando um envio que falhou a deixou como a mais recente", async () => {
    const item = await conversaDoNegocio([
      conversa("whatsapp", WHATSAPP_COM_MENSAGEM),
      conversa("social-vazia", { ...SOCIAL_VAZIA, last_message_at: "2026-12-30T12:00:00.000Z" }),
    ]);
    expect(item.conversation_id).toBe("whatsapp");
  });

  it("entre duas conversas que servem, fica com a de mensagem mais recente, não com a primeira que o banco devolve", async () => {
    const item = await conversaDoNegocio([
      conversa("antiga", { last_message_at: "2026-10-01T12:00:00.000Z" }),
      conversa("sem-data", {}),
      conversa("recente", { last_message_at: "2026-11-20T12:00:00.000Z" }),
    ]);
    expect(item.conversation_id).toBe("recente");
  });

  it("com só a conversa vazia de rede social, o negócio fica sem conversa", async () => {
    const item = await conversaDoNegocio([conversa("social-vazia", SOCIAL_VAZIA)]);
    expect(item.conversation_id).toBeNull();
    expect(item.assignee_kind).toBeNull();
  });

  it("a conversa vazia de WhatsApp continua valendo", async () => {
    const item = await conversaDoNegocio([conversa("whatsapp-vazio", {})]);
    expect(item.conversation_id).toBe("whatsapp-vazio");
  });
});

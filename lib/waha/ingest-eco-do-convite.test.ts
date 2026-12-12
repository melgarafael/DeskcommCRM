import { describe, expect, it, vi } from "vitest";

// Mesma montagem de `ingest-numero-interno-de-aviso.test.ts`: o mock corta a
// cadeia `audit → supabase/server → env` sem tocar no que está sob teste.
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { dispatchWahaEvent, type WahaPayload } from "@/lib/waha/ingest";
import { limparCacheDoNumeroInterno } from "@/lib/escalacao/numero-interno-de-aviso";
import { enviarConvitePeloWhatsapp, type DepsDoConvitePeloWhatsapp } from "@/lib/team/convite-por-whatsapp";
import type { ConviteDeTime } from "@/lib/team/convites";

/**
 * O ECO DO CONVITE DE EQUIPE NÃO VIRA CONTATO, CONVERSA NEM MENSAGEM.
 *
 * O convite sai por transporte direto, sem linha em `messages`, para um número
 * de FORA da equipe. O WAHA NOWEB devolve o envio próprio pelo webhook
 * (`message.any`, `fromMe`), e o dedup de eco só reconhece o que tem linha em
 * `messages`. O teste faz o caminho inteiro: manda o convite pela função real,
 * pega o texto e o id que o transporte devolveu, e entrega o eco desse envio
 * pelo caminho de produção (`dispatchWahaEvent`).
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const ID_DO_ENVIO = "3EB0C0FFEE0123456789";

const CONVITE: ConviteDeTime = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  organization_id: ORG,
  email: "nova@x.test",
  role: "agent",
  interface_settings: { preset: "completa" },
  invited_by: null,
  inviter_name: "Ana",
  email_dispatched: false,
  created_at: "2026-12-06T09:00:00Z",
  last_sent_at: "2026-12-06T09:00:00Z",
  resend_count: 0,
  expires_at: "2026-12-07T09:00:00Z",
  accepted_at: null,
  revoked_at: null,
};

async function enviaConvite(): Promise<{ corpo: string; destino: string; externalId: string | null }> {
  let enviado: { corpo: string; destino: string } | null = null;
  const deps: DepsDoConvitePeloWhatsapp = {
    db: {
      carregaCanal: async () => ({ id: CANAL, status: "WORKING", archived_at: null, aceitaMensagemLivre: true }),
      marcaDaOrganizacao: async () => ({ nome: "Acme", idioma: "pt-BR" as const }),
      destinoEhDaPropriaOrganizacao: async () => false,
    },
    transporte: {
      configurado: async () => true,
      resolveDestino: async (_org, _canal, telefone) => `${telefone.replace(/\D/g, "")}@c.us`,
      envia: async (_org, _canal, destino, corpo) => {
        enviado = { destino, corpo };
        return { externalId: ID_DO_ENVIO };
      },
    },
    pacing: { decide: async () => ({ liberado: true as const }), registraEnvio: async () => undefined },
    clock: () => new Date("2026-12-06T12:00:00Z"),
    urlPublica: "https://crm.exemplo.com",
  };
  const r = await enviarConvitePeloWhatsapp(deps, {
    organizationId: ORG,
    organizationName: "Clínica Sorriso",
    channelSessionId: CANAL,
    telefone: "+5531999998888",
    invite: CONVITE,
  });
  if (!r.enviado || !enviado) throw new Error("o convite do teste não saiu");
  const e = enviado as { corpo: string; destino: string };
  return { ...e, externalId: r.externalId };
}

function bancoDeMentira() {
  const rpcs: string[] = [];
  const inserts: string[] = [];
  const consultaVazia = () => {
    const q: Record<string, unknown> = {
      eq: () => q,
      in: () => q,
      is: () => q,
      neq: () => q,
      gte: () => q,
      order: () => q,
      limit: () => q,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: [], error: null })),
    };
    return q;
  };
  const encadeavel: { error: null; eq: () => typeof encadeavel; in: () => typeof encadeavel } = {
    error: null,
    eq: () => encadeavel,
    in: () => encadeavel,
  };
  const admin = {
    from(tabela: string) {
      return {
        select: () => consultaVazia(),
        insert: () => {
          inserts.push(tabela);
          return { select: () => ({ maybeSingle: async () => ({ data: { id: "x" }, error: null }) }) };
        },
        update: () => encadeavel,
      };
    },
    rpc: async (fn: string) => {
      rpcs.push(fn);
      if (fn === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
      return { data: null, error: null };
    },
  };
  return { admin, rpcs, inserts };
}

/** O eco que o NOWEB entrega para o envio próprio: id composto, chat em `from`, sem `to`. */
function ecoDoEnvio(destino: string, externalId: string, corpo: string): WahaPayload {
  return { id: `true_${destino}_${externalId}`, from: destino, fromMe: true, body: corpo, timestamp: 1_765_022_400 };
}

const sessao = { id: CANAL, organization_id: ORG };

describe("eco do convite de equipe enviado pelo WhatsApp (fromMe)", () => {
  it("⭐ o eco do envio do convite não grava mensagem, contato nem conversa", async () => {
    limparCacheDoNumeroInterno();
    const envio = await enviaConvite();
    expect(envio.corpo).toContain("https://crm.exemplo.com/team/accept-invite/");
    expect(envio.externalId).toBe(ID_DO_ENVIO);
    const { admin, rpcs, inserts } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      sessao as never,
      { event: "message.any", session: "default", payload: ecoDoEnvio(envio.destino, ID_DO_ENVIO, envio.corpo) },
      "req-1",
    );

    expect(inserts.filter((t) => t === "messages"), "o link de aceite foi gravado numa conversa").toHaveLength(0);
    expect(rpcs.filter((f) => f === "fn_upsert_wa_contact")).toHaveLength(0);
    expect(rpcs.filter((f) => f === "fn_upsert_wa_conversation")).toHaveLength(0);
  });

  it("CONTROLE: o mesmo eco sem o link é gravado — o dublê chega ao INSERT", async () => {
    // Sem este caso o de cima passaria por vacuidade.
    limparCacheDoNumeroInterno();
    const envio = await enviaConvite();
    const semLink = envio.corpo.replace(/https:\/\/\S+/g, "https://crm.exemplo.com/");
    const { admin, rpcs, inserts } = bancoDeMentira();

    await dispatchWahaEvent(
      admin as never,
      sessao as never,
      { event: "message.any", session: "default", payload: ecoDoEnvio(envio.destino, ID_DO_ENVIO, semLink) },
      "req-1",
    );

    expect(rpcs.filter((f) => f === "fn_upsert_wa_conversation")).toHaveLength(1);
    expect(inserts.filter((t) => t === "messages")).toHaveLength(1);
  });
});

/**
 * O AVISO DO MODO DE TESTE AO AGENDAR (#6926): a resposta tem de ser a da trava
 * do envio, para o destino que o envio usaria.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { DEFAULT_CHANNEL_PROVIDER } from "@/lib/channels/capabilities";

import { agendadaSeraBarradaPeloModoDeTeste } from "./modo-de-teste";

type Linha = Record<string, unknown>;

const TESTADOR = "+5511999998888";
const CLIENTE = "+5511977776666";
const EM_TESTE = { ai_gate: "allowlist", ai_gate_mode: "pre_go_live", ai_test_phone_numbers: [TESTADOR] };
const ABERTO = { ai_gate: "open" };

/** PostgREST de mentira que APLICA os filtros de igualdade: consulta sem o id certo não acha a linha. */
function banco(tabelas: Record<string, Linha[]>, tabelaComErro?: string) {
  return {
    from(tabela: string) {
      const filtros: Array<[string, unknown]> = [];
      const linhas = () =>
        (tabelas[tabela] ?? []).filter((l) => filtros.every(([c, v]) => !(c in l) || l[c] === v));
      const erro = tabela === tabelaComErro ? { message: "sem banco" } : null;
      const q: Record<string, unknown> = {
        eq: (c: string, v: unknown) => (filtros.push([c, v]), q),
        maybeSingle: async () => ({ data: erro ? null : (linhas()[0] ?? null), error: erro }),
        then: (ok: (r: unknown) => unknown) => ok({ data: erro ? null : linhas(), error: erro }),
      };
      for (const m of ["select", "not", "order", "limit", "is", "in", "like"]) q[m] = () => q;
      return q;
    },
  } as unknown as SupabaseClient;
}

function cenario(o: { telefone?: string | null; social?: string | null; metadata?: unknown; extras?: Linha[]; recebidas?: Linha[] }) {
  const sessao = { id: "s1", organization_id: "org", status: "WORKING", phone_number: "+5511300000000", provider: DEFAULT_CHANNEL_PROVIDER, metadata: o.metadata ?? EM_TESTE };
  const contato = { id: "c1", organization_id: "org", phone_number: o.telefone === undefined ? CLIENTE : o.telefone, wa_lid: null, social_identity: o.social ?? null };
  return {
    channel_sessions: [sessao] as Linha[],
    contacts: [contato] as Linha[],
    conversations: [
      { id: "v1", organization_id: "org", contact_id: "c1", channel_session_id: "s1", is_group: false, last_inbound_at: "2026-12-20T10:00:00Z", created_at: null, channel_sessions: sessao, contacts: contato },
    ] as Linha[],
    contact_phones: o.extras ?? [],
    messages: o.recebidas ?? [],
  };
}

const alvo = { organizationId: "org", conversationId: "v1", contactId: "c1", channelSessionId: "s1" };

describe("agendada barrada pelo modo de teste", () => {
  it("número em modo de teste e contato fora da lista: vai ser barrada", async () => {
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(cenario({})), alvo)).toBe(true);
  });

  it("contato na lista de teste: não avisa", async () => {
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(cenario({ telefone: TESTADOR })), alvo)).toBe(false);
  });

  it("testador por rede social, sem telefone: não avisa", async () => {
    const social = `instagram:${"a".repeat(24)}:fulano`;
    const metadata = { ...EM_TESTE, ai_test_social_identities: [social] };
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(cenario({ telefone: null, social, metadata })), alvo)).toBe(false);
  });

  it("número aberto ao público: não avisa", async () => {
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(cenario({ metadata: ABERTO })), alvo)).toBe(false);
  });

  it("vale o telefone de DESTINO: principal na lista, mas a resposta sai para o extra que não está", async () => {
    const dados = cenario({
      telefone: TESTADOR,
      extras: [{ phone_number: CLIENTE }],
      recebidas: [{ external_id: `false_${CLIENTE.slice(1)}@c.us_ABC123` }],
    });
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(dados), alvo)).toBe(true);
  });

  it("número lido de novo por QR: responde pela conexão por onde o envio sai", async () => {
    const dados = cenario({});
    const nova = { ...dados.channel_sessions[0], id: "s2", metadata: ABERTO };
    const parada = { ...dados.channel_sessions[0], status: "STOPPED" };
    dados.channel_sessions = [parada, nova];
    dados.conversations = [
      { ...dados.conversations[0], channel_sessions: parada },
      { ...dados.conversations[0], id: "v2", channel_session_id: "s2", channel_sessions: nova },
    ];
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(dados), alvo)).toBe(false);
  });

  it("todas as conexões paradas: responde pela conexão da conversa", async () => {
    const dados = cenario({});
    dados.conversations = [{ ...dados.conversations[0], channel_sessions: { ...dados.channel_sessions[0], status: "STOPPED" } }];
    expect(await agendadaSeraBarradaPeloModoDeTeste(banco(dados), alvo)).toBe(true);
  });

  it("leitura que falhou lança: não vira nem aviso nem 'está tudo certo'", async () => {
    await expect(agendadaSeraBarradaPeloModoDeTeste(banco(cenario({}), "conversations"), alvo)).rejects.toThrow();
  });
});

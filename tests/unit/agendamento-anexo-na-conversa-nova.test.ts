// @vitest-environment node
/**
 * O ANEXO AGENDADO SAI NA CONVERSA NOVA DO MESMO NÚMERO (#6065).
 *
 * ─── O defeito, medido ──────────────────────────────────────────────────────
 *
 * O agendamento guarda o anexo sob `{org}/{conversa}/…`, e o envio recusa
 * caminho que não pertença à conversa de destino (`invalid_media_path`). Quando
 * o número cai e é lido de novo por QR, a conversa mais recente do contato é
 * OUTRA: o cron trocava `conversation_id`/`channel_session_id` (regra do #5185)
 * e deixava o caminho na conversa antiga. O PDF falhava, e a série repetia a
 * falha todo dia porque nada no caminho era corrigido.
 *
 * ─── Por que o dublê do envio aplica a MESMA guarda do handler real ─────────
 *
 * Um dublê que sempre devolve sucesso esconderia justamente o defeito: é o
 * `sendMessageHandler` quem recusa o caminho fora da conversa. Aqui o dublê
 * reproduz a guarda (`isMediaPathOwnedBy`) e lança o 422 que o cron traduz em
 * `falhou` — sem o conserto, o teste reprova pelo mesmo motivo da issue.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/types";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { isMediaPathOwnedBy } from "@/lib/messaging/media/upload-validation";

import { GET } from "@/app/api/v1/cron/mensagens-agendadas/route";

type Agendamento = Record<string, unknown> & {
  id: string;
  organization_id: string;
  conversation_id: string;
  channel_session_id: string;
  status: string;
  scheduled_at: string;
};

const banco = vi.hoisted(() => ({
  agendamento: null as Agendamento | null,
  conversas: [] as Array<{
    id: string;
    channel_session_id: string;
    last_inbound_at: string | null;
  }>,
  sessoes: new Map<string, { status: string; phone_number: string | null }>(),
  copias: [] as Array<{ origem: string; destino: string }>,
  copiaFalha: false,
  envios: [] as Array<{ conversation_id: string; input: Record<string, unknown> }>,
  ocorrencias: [] as Array<Record<string, unknown>>,
}));
vi.mock("@/lib/auth/cron-auth", () => ({ autorizaCron: vi.fn(() => true) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => admin() }));
vi.mock("@/lib/atendimento/origem", () => ({
  beginServiceAtOrigin: async (_admin: unknown, _org: string, _contato: string, sessao: string) => {
    const conversa = banco.conversas.find((c) => c.channel_session_id === sessao);
    return { conversation_id: conversa?.id ?? sessao };
  },
}));
vi.mock("@/app/api/v1/messages/_handler", () => ({
  sendMessageHandler: vi.fn(
    async (
      _admin: unknown,
      ctx: { organization_id: string; serviceBoundary: { conversation_id: string } },
      input: Record<string, unknown>,
    ) => {
      // A guarda REAL do handler: `media_storage_path` só vale na conversa de destino.
      const caminho =
        typeof input.media_storage_path === "string" ? input.media_storage_path : null;
      if (
        caminho &&
        !isMediaPathOwnedBy(caminho, ctx.organization_id, ctx.serviceBoundary.conversation_id)
      ) {
        throw new ApiError(
          422,
          "invalid_media_path",
          undefined,
          "test",
          "media_storage_path fora da conversa.",
        );
      }
      banco.envios.push({ conversation_id: ctx.serviceBoundary.conversation_id, input });
      return { id: `message-${banco.envios.length}`, status: "queued" };
    },
  ),
}));

function admin() {
  return {
    from(tabela: string) {
      if (tabela === "user_organizations") {
        const q = {
          select: () => q,
          eq: () => q,
          is: () => q,
          maybeSingle: async () => ({ data: { role: "agent" }, error: null }),
        };
        return q;
      }
      if (tabela === "channel_sessions") {
        const filtros: Record<string, unknown> = {};
        const q = {
          select: () => q,
          eq: (coluna: string, valor: unknown) => {
            filtros[coluna] = valor;
            return q;
          },
          maybeSingle: async () => {
            const sessao = banco.sessoes.get(String(filtros.id));
            return { data: sessao ? { phone_number: sessao.phone_number } : null, error: null };
          },
        };
        return q;
      }
      if (tabela === "conversations") {
        const q = {
          select: () => q,
          eq: () => q,
          then(resolve: (v: unknown) => unknown) {
            const linhas = banco.conversas.map((c) => ({
              id: c.id,
              channel_session_id: c.channel_session_id,
              last_inbound_at: c.last_inbound_at,
              created_at: c.last_inbound_at,
              channel_sessions: banco.sessoes.get(c.channel_session_id) ?? {
                status: null,
                phone_number: null,
              },
            }));
            return Promise.resolve({ data: linhas, error: null }).then(resolve);
          },
        };
        return q;
      }
      if (tabela === "mensagens_agendadas_envios") {
        return {
          insert: async (linha: Record<string, unknown>) => {
            banco.ocorrencias.push(linha);
            return { error: null };
          },
        };
      }
      if (tabela !== "mensagens_agendadas") throw new Error(`tabela inesperada: ${tabela}`);

      let patch: Record<string, unknown> | null = null;
      const filtros: Record<string, unknown> = {};
      const q = {
        select: () => q,
        update: (valores: Record<string, unknown>) => {
          patch = valores;
          return q;
        },
        eq: (coluna: string, valor: unknown) => {
          filtros[coluna] = valor;
          return q;
        },
        lte: () => q,
        order: () => q,
        limit: () => q,
        or: () => q,
        then(resolve: (v: unknown) => unknown) {
          const ag = banco.agendamento;
          if (!ag) return Promise.resolve({ data: [], error: null }).then(resolve);
          if (!patch) {
            // A leitura da fila devolve só id + status da organização embutida.
            return Promise.resolve({
              data: [{ id: ag.id, organizations: { status: "active" } }],
              error: null,
            }).then(resolve);
          }
          const reivindicando = typeof patch.claimed_until === "string";
          if (reivindicando) {
            if (ag.status !== "agendada")
              return Promise.resolve({ data: [], error: null }).then(resolve);
            Object.assign(ag, patch);
            return Promise.resolve({ data: [{ ...ag }], error: null }).then(resolve);
          }
          Object.assign(ag, patch);
          return Promise.resolve({ data: null, error: null }).then(resolve);
        },
      };
      return q;
    },
    storage: {
      from: () => ({
        copy: async (origem: string, destino: string) => {
          if (banco.copiaFalha) return { error: { message: "storage indisponível" } };
          banco.copias.push({ origem, destino });
          return { error: null };
        },
      }),
    },
  };
}

function semear(parcial: Partial<Agendamento> = {}) {
  banco.agendamento = {
    id: "agendamento-1",
    organization_id: "org-1",
    organizations: { status: "active" },
    contact_id: "contato-1",
    conversation_id: "conversa-antiga",
    channel_session_id: "sessao-antiga",
    created_by_user_id: "usuario-1",
    body: "Segue o orçamento.",
    media_storage_path: "org-1/conversa-antiga/out-abc.pdf",
    media_filename: "orcamento.pdf",
    media_mime: "application/pdf",
    media_size_bytes: 1200,
    scheduled_at: "2026-11-16T11:59:00.000Z",
    se_desconectado: "esperar",
    recorrencia: "nenhuma",
    intervalo_dias: null,
    inicio_local: null,
    termino_local: null,
    tz: "America/Cuiaba",
    status: "agendada",
    motivo: null,
    message_id: null,
    claimed_until: null,
    updated_at: "2026-11-16T10:00:00.000Z",
    ...parcial,
  } as Agendamento;
}

const NUMERO = "+5511999999999";

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T12:00:00.000Z"));
  banco.agendamento = null;
  banco.copias.length = 0;
  banco.envios.length = 0;
  banco.ocorrencias.length = 0;
  banco.copiaFalha = false;
  banco.sessoes.clear();
  // O número caiu e foi lido de novo por QR: a sessão antiga está parada, a nova
  // está conectada e tem a conversa MAIS RECENTE do contato.
  banco.sessoes.set("sessao-antiga", { status: "STOPPED", phone_number: NUMERO });
  banco.sessoes.set("sessao-nova", { status: "WORKING", phone_number: NUMERO });
  banco.conversas = [
    {
      id: "conversa-antiga",
      channel_session_id: "sessao-antiga",
      last_inbound_at: "2026-11-15T09:00:00.000Z",
    },
    {
      id: "conversa-nova",
      channel_session_id: "sessao-nova",
      last_inbound_at: "2026-11-16T09:00:00.000Z",
    },
  ];
  vi.mocked(autorizaCron).mockReturnValue(true);
});

afterEach(() => vi.useRealTimers());

function tick() {
  return GET(new NextRequest("http://localhost/api/v1/cron/mensagens-agendadas"));
}

describe("anexo agendado quando a conversa do envio muda (#6065)", () => {
  it("copia o PDF para a conversa nova, envia com a legenda e grava o caminho novo", async () => {
    semear();

    const resposta = await tick();
    expect(resposta.status).toBe(200);
    expect(await resposta.json()).toMatchObject({ data: { encaminhadas: 1, falhas: 0 } });

    // A cópia sai da pasta da conversa antiga para a da conversa nova, com o
    // mesmo nome de objeto (copiar de novo reaproveita o arquivo).
    expect(banco.copias).toEqual([
      { origem: "org-1/conversa-antiga/out-abc.pdf", destino: "org-1/conversa-nova/out-abc.pdf" },
    ]);
    expect(banco.envios).toHaveLength(1);
    expect(banco.envios[0]!.conversation_id).toBe("conversa-nova");
    expect(banco.envios[0]!.input).toMatchObject({
      conversation_id: "conversa-nova",
      type: "document",
      body: "Segue o orçamento.",
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
      media_filename: "orcamento.pdf",
    });
    expect(banco.agendamento).toMatchObject({
      status: "encaminhada",
      conversation_id: "conversa-nova",
      channel_session_id: "sessao-nova",
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
    });
  });

  it("linha que a versão anterior JÁ trocou (conversa nova, anexo na antiga) é curada", async () => {
    // O estado que a #6065 deixou gravado: o cron antigo trocou conversa e sessão
    // e manteve o caminho. Sem curar esta linha, a série seguiria falhando.
    semear({ conversation_id: "conversa-nova", channel_session_id: "sessao-nova", recorrencia: "diaria", inicio_local: "2026-11-10T08:00" });

    expect(await (await tick()).json()).toMatchObject({ data: { encaminhadas: 1, falhas: 0 } });
    expect(banco.copias).toEqual([
      { origem: "org-1/conversa-antiga/out-abc.pdf", destino: "org-1/conversa-nova/out-abc.pdf" },
    ]);
    expect(banco.agendamento).toMatchObject({
      status: "agendada",
      conversation_id: "conversa-nova",
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
    });
  });

  it("a série diária do dia seguinte sai sem copiar de novo e sem falhar", async () => {
    semear({
      recorrencia: "diaria",
      inicio_local: "2026-11-10T08:00",
      body: "Segue o orçamento do dia.",
    });

    expect((await tick()).status).toBe(200);
    expect(banco.agendamento).toMatchObject({
      status: "agendada",
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
    });
    const proxima = String(banco.agendamento!.scheduled_at);
    expect(proxima > "2026-11-16T12:00:00.000Z").toBe(true);

    // A ocorrência seguinte, no dia seguinte: o caminho já está na conversa nova.
    vi.setSystemTime(new Date(Date.parse(proxima) + 30_000));
    expect((await tick()).status).toBe(200);

    expect(banco.envios).toHaveLength(2);
    expect(banco.envios[1]!.conversation_id).toBe("conversa-nova");
    expect(banco.envios[1]!.input).toMatchObject({
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
      body: "Segue o orçamento do dia.",
    });
    expect(banco.copias).toHaveLength(1);
    expect(banco.agendamento).toMatchObject({ status: "agendada", motivo: null });
    expect(banco.ocorrencias).toHaveLength(2);
    expect(banco.ocorrencias.every((o) => o.status === "encaminhada")).toBe(true);
  });

  it("Storage que não copia não vira falha nem envio sem anexo: a linha espera e é retentada", async () => {
    banco.copiaFalha = true;
    semear();

    const primeira = await tick();
    expect(await primeira.json()).toMatchObject({
      data: { esperando: 1, encaminhadas: 0, falhas: 0 },
    });
    expect(banco.envios).toHaveLength(0);
    expect(banco.agendamento).toMatchObject({
      status: "agendada",
      conversation_id: "conversa-antiga",
      media_storage_path: "org-1/conversa-antiga/out-abc.pdf",
    });

    banco.copiaFalha = false;
    vi.setSystemTime(new Date("2026-11-16T12:01:00.000Z"));
    expect(await (await tick()).json()).toMatchObject({ data: { encaminhadas: 1 } });
    expect(banco.envios[0]!.input).toMatchObject({
      media_storage_path: "org-1/conversa-nova/out-abc.pdf",
    });
  });

  it("passada a janela, o anexo que não copiou vira falha registrada da ocorrência", async () => {
    banco.copiaFalha = true;
    // 31 minutos depois do horário previsto: a janela de retentativa fechou.
    semear({ scheduled_at: "2026-11-16T11:29:00.000Z" });

    expect(await (await tick()).json()).toMatchObject({ data: { falhas: 1, esperando: 0 } });
    expect(banco.envios).toHaveLength(0);
    expect(banco.agendamento).toMatchObject({ status: "falhou", motivo: "anexo_indisponivel" });
  });
});

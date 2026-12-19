/**
 * 18/12 — O ECO DA FALA DA IA NÃO MARCA A CONVERSA COMO LIDA.
 *
 * A regra nova: a conversa só vira lida com resposta HUMANA ou com o botão. O
 * envio pelo CRM já respeita isso (`messages/_handler.ts`), mas o eco `fromMe`
 * que o WAHA devolve pode escapar do dedup (a corrida do #3165: o envio ainda
 * não carimbou o id) e chegar ao carimbo de saída, `fn_mark_conversation_message`
 * com `outbound` — que zera `unread_count_for_assignee`. Sem este conserto, a
 * resposta da IA marcava como lida pela porta dos fundos.
 *
 * Mesmo dublê de `ingest-eco-carimbado-no-meio.test.ts`, reduzido ao que importa
 * aqui: a linha do envio NOSSO em voo, e quem chama qual RPC.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));

import { dispatchWahaEvent, type WahaEnvelope, type WahaPayload } from "@/lib/waha/ingest";

type Linha = Record<string, unknown> & { id: string; external_id: string | null };
type Filtro = [string, unknown, "eq" | "in" | "neq" | "is"];

const BARE = "3EB0AAAABBBBCCCCDDDDEE";
const TEXTO = "Oi! Aqui é a assistente. Posso te ajudar com o agendamento?";

function banco(envioPor: { sent_via: string; sent_on_behalf_of_user_id?: string | null }) {
  const messages: Linha[] = [
    {
      id: "envio-nosso",
      organization_id: "org-1",
      conversation_id: "conversa-1",
      external_id: null,
      direction: "outbound",
      status: "queued",
      body: TEXTO,
      type: "chat",
      sent_on_behalf_of_user_id: null,
      ...envioPor,
    },
  ];
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];

  const casa = (m: Linha, filtros: Filtro[]) =>
    filtros.every(([c, v, op]) => {
      if (op === "in") return (v as unknown[]).includes(m[c]);
      if (op === "neq") return m[c] !== v;
      return m[c] === v;
    });

  const consulta = (acao: "select" | "delete") => {
    const filtros: Filtro[] = [];
    const q: Record<string, unknown> = {
      eq(c: string, v: unknown) {
        filtros.push([c, v, "eq"]);
        return q;
      },
      in(c: string, v: unknown[]) {
        filtros.push([c, v, "in"]);
        return q;
      },
      neq(c: string, v: unknown) {
        filtros.push([c, v, "neq"]);
        return q;
      },
      is(c: string, v: unknown) {
        filtros.push([c, v, "is"]);
        return q;
      },
      gte: () => q,
      order: () => q,
      limit: () => q,
      async maybeSingle() {
        const achou = messages.find((m) => casa(m, filtros));
        return { data: achou ? { id: achou.id } : null, error: null };
      },
      then(ok: (v: unknown) => unknown) {
        if (acao === "delete") {
          for (let i = messages.length - 1; i >= 0; i--) {
            const m = messages[i];
            if (m && casa(m, filtros)) messages.splice(i, 1);
          }
          return Promise.resolve(ok({ error: null }));
        }
        return Promise.resolve(ok({ data: messages.filter((m) => casa(m, filtros)).map((m) => ({ ...m })), error: null }));
      },
    };
    return q;
  };

  const tabela = (nome: string) => ({
    select: () =>
      nome === "conversations"
        ? {
            eq() {
              return this;
            },
            async maybeSingle() {
              return { data: { bot_silenced_until: null }, error: null };
            },
          }
        : consulta("select"),
    delete: () => consulta("delete"),
    insert: (linha: Record<string, unknown>) => ({
      select: () => ({
        async maybeSingle() {
          if (nome !== "messages") return { data: { id: "x" }, error: null };
          const nova = { id: `eco-${messages.length + 1}`, ...linha } as Linha;
          messages.push(nova);
          return { data: { id: nova.id }, error: null };
        },
      }),
    }),
    update: () => {
      const enc: Record<string, unknown> = { error: null };
      enc.eq = () => enc;
      enc.in = () => enc;
      return enc;
    },
  });

  const admin = {
    from: (nome: string) => tabela(nome),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      if (fn === "fn_upsert_wa_contact") return { data: "contato-1", error: null };
      if (fn === "fn_upsert_wa_conversation") return { data: "conversa-1", error: null };
      return { data: null, error: null };
    },
  };

  const carimbosDeSaida = () =>
    rpcs.filter((r) => r.fn === "fn_mark_conversation_message" && r.args.p_direction === "outbound");

  return { admin, carimbosDeSaida };
}

const SESSION = { id: "sessao-1", organization_id: "org-1" };
const eco = (body: string): WahaPayload => ({
  id: `true_5547999999999@c.us_${BARE}`,
  from: "5547999999999@c.us",
  fromMe: true,
  body,
  timestamp: 1_760_000_000,
});
const despachar = (b: ReturnType<typeof banco>, p: WahaPayload) =>
  dispatchWahaEvent(
    b.admin as never,
    SESSION as never,
    { event: "message.any", session: "default", payload: p } as WahaEnvelope,
    "req-1",
  );

describe("eco do WhatsApp e a leitura da conversa (18/12)", () => {
  it("⭐ eco de uma fala da IA NÃO chama o carimbo de saída (que zeraria as não lidas)", async () => {
    const b = banco({ sent_via: "ai" });
    await despachar(b, eco(TEXTO));
    expect(b.carimbosDeSaida()).toEqual([]);
  });

  it("⭐ eco de uma automação também não", async () => {
    const b = banco({ sent_via: "automation" });
    await despachar(b, eco(TEXTO));
    expect(b.carimbosDeSaida()).toEqual([]);
  });

  it("CONTROLE: eco de uma resposta HUMANA pelo composer segue carimbando (e marcando lida)", async () => {
    const b = banco({ sent_via: "user" });
    await despachar(b, eco(TEXTO));
    expect(b.carimbosDeSaida()).toHaveLength(1);
  });

  it("CONTROLE: envio 'em nome de' uma pessoa conta como humano", async () => {
    const b = banco({ sent_via: "system", sent_on_behalf_of_user_id: "pessoa-1" });
    await despachar(b, eco(TEXTO));
    expect(b.carimbosDeSaida()).toHaveLength(1);
  });

  it("CONTROLE: digitação no celular (não é eco) segue carimbando — é gente respondendo", async () => {
    const b = banco({ sent_via: "ai" });
    await despachar(b, eco("oi, aqui é o vendedor pelo celular"));
    expect(b.carimbosDeSaida()).toHaveLength(1);
  });
});

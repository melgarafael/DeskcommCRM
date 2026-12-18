import { describe, expect, it } from "vitest";

import { listConversationsHandler } from "@/app/api/v1/conversations/_handler";
import { listConversationsQuerySchema } from "@/lib/schemas";

/**
 * A BUSCA DO INBOX SEPARA CONTATO E MENSAGEM (#6569).
 *
 * Numa lista só, a conversa em que alguém CITOU "Mariana" (um grupo, outro
 * cliente) vinha acima da conversa da própria Mariana: a ordem é a da última
 * mensagem, e as três formas de casar entravam no mesmo `or=`. A Inbox passou a
 * pedir duas respostas — `busca_em=contato` e `busca_em=mensagem` — e a mostrar
 * o contato primeiro.
 *
 * Aqui se prova a FORMA do `WHERE` que cada pedido monta (mesma técnica de
 * `busca-do-inbox-alcanca-mensagens.test.ts`): o banco é dublê.
 */

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const CONTATO = "c0c0c0c0-0000-4000-8000-000000000001";
const CONVERSA_QUE_CITA = "11111111-1111-4111-8111-111111111111";
const MENSAGEM_QUE_CITA = {
  id: "33333333-3333-4333-8333-333333333333",
  conversation_id: CONVERSA_QUE_CITA,
  body: "falei com a mariana ontem",
  sent_at: "2026-12-01T09:00:00Z",
};

type Pedido = { metodo: string; args: unknown[] };

function clienteFalso(base: { contacts?: { id: string }[]; messages?: unknown[] }) {
  const pedidos: Record<string, Pedido[]> = {};
  const client = {
    rpc(funcao: string, args: Record<string, unknown>) {
      pedidos.rpc ??= [];
      pedidos.rpc.push({ metodo: funcao, args: [args] });
      if (funcao === "fn_mensagens_da_busca") {
        return Promise.resolve({
          data: (base.messages ?? []).map((m) => ({ message_id: (m as { id: string }).id })),
          error: null,
        });
      }
      return Promise.resolve({
        data: (base.contacts ?? []).map((c) => ({ contact_id: c.id })),
        error: null,
      });
    },
    from(tabela: string) {
      pedidos[tabela] ??= [];
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_alvo, prop) {
            if (prop === "then") {
              return (ok: (v: unknown) => unknown) =>
                ok({ data: tabela === "messages" ? (base.messages ?? []) : [], error: null });
            }
            return (...args: unknown[]) => {
              pedidos[tabela]!.push({ metodo: String(prop), args });
              return proxy;
            };
          },
        },
      );
      return proxy;
    },
  };
  return { client, pedidos };
}

async function buscar(base: Parameters<typeof clienteFalso>[0], buscaEm?: string) {
  const { client, pedidos } = clienteFalso(base);
  const resultado = await listConversationsHandler(
    client as never,
    {
      organization_id: ORG,
      requestId: "req-6569",
      actor: { type: "user", id: "99999999-9999-4999-8999-999999999999" },
    } as never,
    listConversationsQuerySchema.parse({ search: "mariana", limit: 10, busca_em: buscaEm }),
  );
  return { resultado, pedidos };
}

const chamadas = (pedidos: Record<string, Pedido[]>, metodo: string) =>
  (pedidos.conversations ?? []).filter((p) => p.metodo === metodo);
const orDaBusca = (pedidos: Record<string, Pedido[]>) =>
  chamadas(pedidos, "or").map((p) => String(p.args[0])).join(" | ");
const buscouMensagens = (pedidos: Record<string, Pedido[]>) =>
  (pedidos.rpc ?? []).some((p) => p.metodo === "fn_mensagens_da_busca");

describe("busca_em=contato", () => {
  it("devolve SÓ as conversas do contato que casou, sem ler o texto das mensagens", async () => {
    const { pedidos } = await buscar({ contacts: [{ id: CONTATO }], messages: [MENSAGEM_QUE_CITA] }, "contato");
    expect(chamadas(pedidos, "in")).toContainEqual({ metodo: "in", args: ["contact_id", [CONTATO]] });
    // Nenhum ramo de texto: a conversa que só CITA o nome não entra aqui.
    expect(orDaBusca(pedidos)).not.toContain("last_message_preview");
    expect(orDaBusca(pedidos)).not.toContain(CONVERSA_QUE_CITA);
    // A busca no corpo é a parte cara; o pedido do contato não a faz.
    expect(buscouMensagens(pedidos)).toBe(false);
    // Sabotagem: sem o ramo `contato` no handler, o pedido cai no `or=` antigo
    // com o preview e a conversa que cita, e os dois `not.toContain` ficam vermelhos.
  });

  it("nenhum contato casou: resposta vazia, sem `contact_id.in.()` inválido", async () => {
    const { resultado, pedidos } = await buscar({ contacts: [], messages: [MENSAGEM_QUE_CITA] }, "contato");
    expect(resultado).toEqual({ conversations: [], cursor: null, has_more: false });
    expect(chamadas(pedidos, "in")).toEqual([]);
  });
});

describe("busca_em=mensagem", () => {
  it("devolve o que casou pelo texto e deixa de fora o contato que casou", async () => {
    const { pedidos } = await buscar({ contacts: [{ id: CONTATO }], messages: [MENSAGEM_QUE_CITA] }, "mensagem");
    const or = orDaBusca(pedidos);
    expect(or).toContain("last_message_preview.ilike.*mariana*");
    expect(or).toContain(`id.in.(${CONVERSA_QUE_CITA})`);
    // O contato que casou já está na outra resposta: não se repete aqui.
    expect(or).toContain(`contact_id.not.in.(${CONTATO})`);
    // E a conversa SEM contato (NULL nunca passa num `not in`) continua.
    expect(or).toContain("contact_id.is.null");
    expect(or).not.toContain(`contact_id.in.(${CONTATO})`);
    // Sabotagem: tirar a exclusão faz o contato aparecer nos dois blocos da
    // tela, e o `contact_id.not.in` deste caso fica vermelho.
  });

  it("sem contato casado, é só o texto — sem exclusão vazia", async () => {
    const { pedidos } = await buscar({ contacts: [], messages: [MENSAGEM_QUE_CITA] }, "mensagem");
    const or = orDaBusca(pedidos);
    expect(or).toContain("last_message_preview.ilike.*mariana*");
    expect(or).not.toContain("not.in");
  });
});

describe("sem busca_em, nada muda para quem chama a API", () => {
  it("as três formas de casar continuam numa lista só", async () => {
    const { pedidos } = await buscar({ contacts: [{ id: CONTATO }], messages: [MENSAGEM_QUE_CITA] });
    const or = orDaBusca(pedidos);
    expect(or).toContain("last_message_preview.ilike.*mariana*");
    expect(or).toContain(`contact_id.in.(${CONTATO})`);
    expect(or).toContain(`id.in.(${CONVERSA_QUE_CITA})`);
  });

  it("um valor inventado é recusado pelo schema", () => {
    expect(listConversationsQuerySchema.safeParse({ search: "mariana", busca_em: "tudo" }).success).toBe(false);
  });
});

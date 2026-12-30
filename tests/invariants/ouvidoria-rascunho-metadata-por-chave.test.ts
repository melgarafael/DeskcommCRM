import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CHAVE_DA_IA_COM_DONO, chavesDoModoIaComDono } from "@/lib/ai/elegibilidade/ia-com-dono";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import {
  atenderOuvidoriaNoWhatsApp,
  CHAVE_NO_METADATA,
  type PortasDaOuvidoria,
  type RascunhoDaOuvidoria,
} from "@/lib/ouvidoria/whatsapp";

import { routingPgSupabase } from "../support/routing-pg-supabase";
import { GOV_ORG as organizationId, GOV_SESSION as channelId, seedGov } from "./gov-helpers";

const pool = new Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT),
  user: "postgres",
  password: "postgres",
  database: "postgres",
});
const now = new Date("2026-12-26T14:00:00.000Z");
const draft: RascunhoDaOuvidoria = {
  estado: "coletando",
  partes: ["A test report"],
  resumo: null,
  atualizadoEm: "2026-12-26T13:59:00.000Z",
  ultimaMensagemId: "previous-message",
};

beforeAll(async () => {
  seedGov();
  await pool.query("update organizations set settings = $2 where id = $1", [
    organizationId,
    { ouvidoria: { ativa: true } },
  ]);
});

afterAll(() => pool.end());

async function seedConversation(initialDraft: RascunhoDaOuvidoria) {
  const contactId = randomUUID();
  const conversationId = randomUUID();
  await pool.query(
    "insert into contacts (id, organization_id, display_name, contact_type) values ($1, $2, 'Test contact', 'cliente')",
    [contactId, organizationId],
  );
  await pool.query(
    `insert into conversations (id, organization_id, contact_id, channel_session_id, channel, status, metadata)
     values ($1, $2, $3, $4, 'whatsapp', 'open', $5)`,
    [
      conversationId,
      organizationId,
      contactId,
      channelId,
      { [CHAVE_NO_METADATA]: initialDraft, origem: "site" },
    ],
  );
  return { contactId, conversationId };
}

/** Return the snapshot from before another module updates the row in PostgreSQL. */
function afterConversationRead(
  client: ReturnType<typeof routingPgSupabase>["client"],
  after: () => Promise<void>,
) {
  const adapter = client as unknown as {
    from: (table: string) => { maybeSingle: () => Promise<unknown> };
  };
  const from = adapter.from.bind(adapter);
  adapter.from = (table) => {
    const query = from(table);
    if (table === "conversations") {
      const maybeSingle = query.maybeSingle.bind(query);
      query.maybeSingle = async () => {
        const result = await maybeSingle();
        await after();
        return result;
      };
    }
    return query;
  };
}

describe("Ouvidoria draft writes preserve concurrent conversation metadata", () => {
  it.each([
    {
      text: "A second part",
      reason: "acumular",
      initialDraft: draft,
      expectedDraft: {
        ...draft,
        partes: ["A test report", "A second part"],
        atualizadoEm: now.toISOString(),
        ultimaMensagemId: "current-message",
      },
    },
    {
      text: "CANCELAR",
      reason: "descartar",
      initialDraft: {
        ...draft,
        estado: "confirmando",
        resumo: "A test report",
      } satisfies RascunhoDaOuvidoria,
      expectedDraft: null,
    },
  ])(
    "preserves another module's write when handling $reason",
    async ({ text, reason, initialDraft, expectedDraft }) => {
      const { contactId, conversationId } = await seedConversation(initialDraft);
      const { client, errors } = routingPgSupabase(pool);
      const other = routingPgSupabase(pool);
      const interleave = vi.fn(async () => {
        const result = await patchDaConversa(other.client, {
          organizationId,
          conversationId,
          ...chavesDoModoIaComDono(true),
        });
        expect(result.ok).toBe(true);
      });
      afterConversationRead(client, interleave);
      const ports: PortasDaOuvidoria = {
        agora: now,
        responde: vi.fn(async () => undefined),
        registra: vi.fn(async () => {
          throw new Error("Unexpected registration");
        }),
      };

      const result = await atenderOuvidoriaNoWhatsApp(
        client,
        {
          organizationId,
          conversationId,
          contactId,
          messageId: "current-message",
          texto: text,
        },
        ports,
      );

      expect(interleave).toHaveBeenCalledTimes(1);
      await interleave.mock.results[0]!.value;
      expect(errors).toEqual([]);
      expect(other.errors).toEqual([]);
      expect(result).toMatchObject({ tratado: true, motivo: reason });
      expect(ports.registra).not.toHaveBeenCalled();
      const { rows } = await pool.query<{ metadata: Record<string, unknown> }>(
        "select metadata from conversations where organization_id = $1 and id = $2",
        [organizationId, conversationId],
      );
      expect(rows[0]?.metadata).toEqual({
        [CHAVE_NO_METADATA]: expectedDraft,
        origem: "site",
        [CHAVE_DA_IA_COM_DONO]: true,
      });
    },
  );
});

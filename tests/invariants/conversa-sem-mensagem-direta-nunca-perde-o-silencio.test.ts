/**
 * CONVERSA SEM MENSAGEM DIRETA NUNCA PERDE O SILÊNCIO — NO BANCO (migration 9770).
 *
 * O comentário do YouTube (#5756) nasce com `bot_silenced_until = 'infinity'` e
 * `metadata.origem_da_conversa = 'comentario_do_youtube'`: a IA não tem por onde
 * responder ali. Três caminhos tiravam esse silêncio, cada um por uma escrita
 * diferente, e todos são exercitados aqui pela MESMA chamada que a produção faz:
 *
 *   - Fechar: `fn_service_status(…, 'closed')` (e o gatilho
 *     `trg_service_stamp_status`) limpam quando `last_handoff_at` é null;
 *   - Liberar: `fn_conversation_assign(…, null, 'release')` limpa na RPC;
 *   - "IA com o dono": `patchDaConversa` com `chavesDoModoIaComDono(true)` e
 *     `bot_silenced_until: null`, o que a rota `ia-com-dono` grava.
 *
 * O gatilho `trg_silencio_da_conversa_sem_mensagem_direta` mantém `'infinity'`.
 * Cada caso tem o controle de WhatsApp no MESMO estado, que precisa ser
 * dessilenciado — senão um gatilho que calasse TUDO deixaria este arquivo verde.
 * E a saída deliberada: a linha que perde a marca no mesmo UPDATE pode perder o
 * silêncio junto (uma conversa marcada por engano não fica presa).
 *
 * Comando:
 *     pnpm test:db tests/invariants/conversa-sem-mensagem-direta-nunca-perde-o-silencio.test.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pgComoSupabase } from "../pg-como-supabase";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import { chavesDoModoIaComDono } from "@/lib/ai/elegibilidade/ia-com-dono";

const id = (n: number) => `97700001-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = id(1);
const S_YOUTUBE = id(2);
const S_WHATSAPP = id(3);
const MARCA = '{"origem_da_conversa":"comentario_do_youtube"}';

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});
afterAll(() => pool.end());

let proximo = 10;
/** Uma conversa nova, calada sem prazo e nunca escalada; só a origem muda. */
async function conversa(origem: "youtube" | "whatsapp", status = "open"): Promise<string> {
  const contato = id(proximo++);
  const conv = id(proximo++);
  const youtube = origem === "youtube";
  await pool.query(
    `insert into public.contacts (id, organization_id, name, phone_number, social_identity)
       values ($1, $2, 'Contato', $3, $4)`,
    [contato, ORG, youtube ? null : `+551199997${String(proximo).padStart(4, "0")}`, youtube ? `youtube:UC9770:${contato}` : null],
  );
  await pool.query(
    `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel, bot_silenced_until, metadata)
       values ($1, $2, $3, $4, $5, $6, 'infinity', $7::jsonb)`,
    [conv, ORG, contato, youtube ? S_YOUTUBE : S_WHATSAPP, status, origem, youtube ? MARCA : "{}"],
  );
  return conv;
}

async function silencio(conv: string): Promise<string | null> {
  const { rows } = await pool.query<{ s: string | null }>(
    "select bot_silenced_until::text as s from public.conversations where organization_id = $1 and id = $2",
    [ORG, conv],
  );
  return rows[0]!.s;
}

const fechar = (conv: string) =>
  pool.query("select public.fn_service_status($1, $2, 'closed')", [ORG, conv]);

const liberar = (conv: string) =>
  pool.query("select * from public.fn_conversation_assign($1, $2, null, 'release', null, false)", [ORG, conv]);

async function iaComDono(conv: string) {
  const chaves = chavesDoModoIaComDono(true);
  const r = await patchDaConversa(pgComoSupabase(pool), {
    organizationId: ORG,
    conversationId: conv,
    gravar: chaves.gravar,
    remover: chaves.remover,
    colunas: { bot_silenced_until: null },
  });
  expect(r.ok).toBe(true);
  return r;
}

beforeAll(async () => {
  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name)
       values ($1, 'silencio-9770', 'Silêncio', 'Silêncio') on conflict do nothing`,
    [ORG],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, provider, zernio_account_id, webhook_secret_encrypted, metadata)
       values ($1, $2, 'zernio_social', 'zac-youtube-9770', '\\x00'::bytea,
               '{"social_platform":"youtube","canal_de_comentarios":true}') on conflict do nothing`,
    [S_YOUTUBE, ORG],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
       values ($1, $2, 'silencio-9770-controle', '\\x00'::bytea) on conflict do nothing`,
    [S_WHATSAPP, ORG],
  );
});

describe("conversa sem mensagem direta nunca perde o silêncio", () => {
  it("Fechar: o comentário do YouTube segue calado; o WhatsApp volta ao automático", async () => {
    const yt = await conversa("youtube");
    const wa = await conversa("whatsapp");
    await fechar(yt);
    await fechar(wa);
    expect(await silencio(yt)).toBe("infinity");
    expect(await silencio(wa)).toBeNull();
  });

  it("Liberar: a RPC devolve e grava a conversa calada; o WhatsApp é dessilenciado", async () => {
    const yt = await conversa("youtube", "claimed");
    const wa = await conversa("whatsapp", "claimed");
    const r = await liberar(yt);
    await liberar(wa);
    // A linha que a rota devolve já vem calada (o RETURNING vê o gatilho).
    expect(r.rows[0]?.bot_silenced_until).toBe(Number.POSITIVE_INFINITY);
    expect(await silencio(yt)).toBe("infinity");
    expect(await silencio(wa)).toBeNull();
  });

  it("IA com o dono: o patch que grava null não religa o comentário; no WhatsApp religa", async () => {
    const yt = await conversa("youtube", "claimed");
    const wa = await conversa("whatsapp", "claimed");
    await iaComDono(yt);
    await iaComDono(wa);
    expect(await silencio(yt)).toBe("infinity");
    expect(await silencio(wa)).toBeNull();
  });

  it("a saída deliberada: tirar a marca no mesmo UPDATE deixa o silêncio sair", async () => {
    const yt = await conversa("youtube");
    await pool.query(
      `update public.conversations
          set metadata = metadata - 'origem_da_conversa', bot_silenced_until = null
        where organization_id = $1 and id = $2`,
      [ORG, yt],
    );
    expect(await silencio(yt)).toBeNull();
  });

  it("criar a conversa já com a marca e sem silêncio: ela nasce calada", async () => {
    const contato = id(900);
    const conv = id(901);
    await pool.query(
      `insert into public.contacts (id, organization_id, name, social_identity)
         values ($1, $2, 'Contato', 'youtube:UC9770:nasce')`,
      [contato, ORG],
    );
    await pool.query(
      `insert into public.conversations (id, organization_id, contact_id, channel_session_id, status, channel, bot_silenced_until, metadata)
         values ($1, $2, $3, $4, 'open', 'youtube', null, $5::jsonb)`,
      [conv, ORG, contato, S_YOUTUBE, MARCA],
    );
    expect(await silencio(conv)).toBe("infinity");
  });

  it("reaplicar a 9770 num banco que já perdeu o silêncio cura a linha e devolve o gatilho (2×)", async () => {
    await pool.query("drop trigger trg_silencio_da_conversa_sem_mensagem_direta on public.conversations");
    const yt = await conversa("youtube");
    await pool.query("update public.conversations set bot_silenced_until = null where organization_id = $1 and id = $2", [ORG, yt]);
    expect(await silencio(yt)).toBeNull();

    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20261219122129_9770_conversa_sem_mensagem_direta_nunca_perde_o_silencio.sql"),
      "utf8",
    );
    await pool.query(migration);
    await pool.query(migration);

    expect(await silencio(yt)).toBe("infinity");
    await fechar(yt);
    expect(await silencio(yt)).toBe("infinity");
  });
});

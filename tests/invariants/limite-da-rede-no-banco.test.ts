import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { GOV_ADMIN, GOV_ORG, GOV_SESSION, seedGov, sql } from "./gov-helpers";

/**
 * A21 — o teto de respostas do TikTok é do BANCO, não só do código
 * (`trg_limite_da_rede_na_insercao`, migration 9639). Dois envios no mesmo
 * segundo liam a mesma contagem no código e passavam os dois; o trigger conta
 * sob lock da conversa e barra a 11ª saída com `23514` + hint `limite_da_rede`,
 * que o handler traduz no mesmo 422 da checagem de cima.
 *
 * O que só o Postgres real prova (o teste de texto ao lado não alcança):
 *   - a 11ª saída é recusada, com o código que o handler reconhece;
 *   - o eco da rede (linha que já chega com `external_id`) NÃO é barrado: ele já
 *     saiu, e barrá-lo trocaria o 23505 da deduplicação por um 23514;
 *   - o reenvio do mesmo id não conta a si mesmo (volta 23505, não 23514);
 *   - conversa de WhatsApp não tem teto;
 *   - quem é membro chama a régua `fn_respostas_na_janela` com a RLS valendo.
 */

const CONV_TIKTOK = "d5265000-4444-4000-8000-000000000001";
const CONV_WHATS = "d5265000-4444-4000-8000-000000000002";
const CONTATO_TIKTOK = "d5265000-3333-4000-8000-000000000001";
const CONTATO_WHATS = "d5265000-3333-4000-8000-000000000002";
const DEZ_IDS = Array.from({ length: 10 }, (_, i) => `d5265000-7777-4000-8000-${String(i + 1).padStart(12, "0")}`);

function saida(conv: string, contato: string, id: string, externalId: string | null = null): string {
  const ext = externalId === null ? "null" : `'${externalId}'`;
  return `insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id,
       type, direction, status, sent_via, body, external_id)
    values ('${id}', '${GOV_ORG}', '${conv}', '${GOV_SESSION}', '${contato}',
       'text', 'outbound', 'queued', 'user', 'resposta', ${ext});`;
}

/** Roda e devolve `null` se passou, ou o stderr do psql (com SQLSTATE e HINT) se falhou. */
function tentar(script: string): string | null {
  try {
    sql(`\\set VERBOSITY verbose\n${script}`);
    return null;
  } catch (err) {
    return (err as { stderr?: string }).stderr ?? String(err);
  }
}

function saidasNaConversa(conv: string): number {
  return Number(
    sql(`select count(*) from public.messages where conversation_id = '${conv}' and direction = 'outbound';`),
  );
}

beforeAll(() => {
  seedGov();
  sql(`
    insert into public.contacts (id, organization_id, display_name) values
      ('${CONTATO_TIKTOK}', '${GOV_ORG}', 'Limite da rede TikTok'),
      ('${CONTATO_WHATS}', '${GOV_ORG}', 'Limite da rede WhatsApp')
      on conflict do nothing;
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, channel, status)
      values
        ('${CONV_TIKTOK}', '${GOV_ORG}', '${CONTATO_TIKTOK}', '${GOV_SESSION}', 'tiktok', 'open'),
        ('${CONV_WHATS}', '${GOV_ORG}', '${CONTATO_WHATS}', '${GOV_SESSION}', 'whatsapp', 'open')
      on conflict do nothing;
  `);
});

beforeEach(() => {
  sql(`
    delete from public.messages where conversation_id in ('${CONV_TIKTOK}', '${CONV_WHATS}');
    update public.conversations set last_inbound_at = now() - interval '1 hour'
     where id in ('${CONV_TIKTOK}', '${CONV_WHATS}');
  `);
  sql(DEZ_IDS.map((id) => saida(CONV_TIKTOK, CONTATO_TIKTOK, id)).join("\n"));
});

describe("A21 · o teto do TikTok no banco", () => {
  it("dez saídas entram; a 11ª é recusada com 23514 e hint limite_da_rede", () => {
    expect(saidasNaConversa(CONV_TIKTOK)).toBe(10);
    const erro = tentar(saida(CONV_TIKTOK, CONTATO_TIKTOK, "d5265000-7777-4000-8000-000000000011"));
    expect(erro).toMatch(/23514/);
    expect(erro).toMatch(/HINT:\s+limite_da_rede/);
    expect(saidasNaConversa(CONV_TIKTOK)).toBe(10);
  });

  it("a saída failed não gasta o teto e entra", () => {
    const failed = saida(CONV_TIKTOK, CONTATO_TIKTOK, "d5265000-7777-4000-8000-000000000012").replace(
      "'queued'",
      "'failed'",
    );
    expect(tentar(failed)).toBeNull();
  });

  it("o eco da rede (chega com external_id) entra mesmo com o teto cheio, e o eco repetido é 23505", () => {
    const eco = saida(CONV_TIKTOK, CONTATO_TIKTOK, "d5265000-7777-4000-8000-000000000013", "eco-tiktok-5265");
    expect(tentar(eco)).toBeNull();
    expect(saidasNaConversa(CONV_TIKTOK)).toBe(11);
    const repetido = tentar(saida(CONV_TIKTOK, CONTATO_TIKTOK, "d5265000-7777-4000-8000-000000000014", "eco-tiktok-5265"));
    expect(repetido).toMatch(/23505/);
    expect(repetido).not.toMatch(/limite_da_rede/);
  });

  it("o reenvio do mesmo id não conta a si mesmo: volta 23505 do id, não o 23514 do teto", () => {
    const erro = tentar(saida(CONV_TIKTOK, CONTATO_TIKTOK, DEZ_IDS[9]!));
    expect(erro).toMatch(/23505/);
    expect(erro).not.toMatch(/limite_da_rede/);
  });

  it("conversa de WhatsApp não tem teto: a 11ª entra", () => {
    const onze = Array.from(
      { length: 11 },
      (_, i) => `d5265000-8888-4000-8000-${String(i + 1).padStart(12, "0")}`,
    );
    expect(tentar(onze.map((id) => saida(CONV_WHATS, CONTATO_WHATS, id)).join("\n"))).toBeNull();
    expect(saidasNaConversa(CONV_WHATS)).toBe(11);
  });

  it("o membro chama a régua como authenticated e lê a mesma conta do banco", () => {
    const out = sql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${GOV_ADMIN}"}', false);
      select public.fn_respostas_na_janela('${GOV_ORG}', '${CONV_TIKTOK}', now() - interval '1 hour');
    `);
    expect(out.split("\n").pop()).toBe("10");
  });

  it("anon não executa a régua", () => {
    const erro = tentar(`
      set role anon;
      select public.fn_respostas_na_janela('${GOV_ORG}', '${CONV_TIKTOK}', now() - interval '1 hour');
    `);
    expect(erro).toMatch(/42501/);
  });
});

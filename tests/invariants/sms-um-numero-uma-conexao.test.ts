import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * Canal de SMS (#4415) — um número do fornecedor, uma conexão ativa.
 *
 * O índice parcial `channel_sessions_twilio_phone_number_sid_ativo_unique` é o
 * que impede duas caixas de entrada de receberem o mesmo número: o webhook acha
 * a conexão pelo número, e com duas linhas ativas o SMS cairia numa delas ao
 * acaso. A rota de conexão traduz a recusa dele (23505) num 409 com frase para
 * a pessoa (`app/api/v1/channels/sms/route.ts`); o teste da rota usa dublê, e só
 * aqui o índice é exercitado de verdade.
 *
 * ═══ Os lados ═══
 *
 * - o caso ⭐: o mesmo número ativo em duas organizações → `unique_violation`;
 * - o controle: a conexão arquivada não segura o número, e ele volta noutra
 *   organização. Sem este, um índice sem o `where archived_at is null` passaria
 *   no primeiro e travaria para sempre o número de quem desconectou.
 *
 * Cada caso usa organizações próprias: a organização só tem UMA conexão de SMS
 * ativa (outra regra do banco), e reaproveitar uma organização faria essa outra
 * regra responder no lugar do índice medido aqui.
 */

const ORG_A = "c4415000-0000-4000-8000-0000000000a1";
const ORG_B = "c4415000-0000-4000-8000-0000000000b1";
const ORG_C = "c4415000-0000-4000-8000-0000000000c1";
const ORG_D = "c4415000-0000-4000-8000-0000000000d1";
const NUMERO = "PN" + "4415".repeat(8);
const NUMERO_ARQUIVADO = "PN" + "5144".repeat(8);
const CONTA = "AC" + "0".repeat(32);

/** Insere uma conexão de SMS e diz se o banco aceitou ou recusou pelo índice único. */
function conectar(org: string, numero: string, arquivada = false): string {
  return lastLine(
    sql(`
      create function pg_temp.tentar() returns text language plpgsql as $f$
      begin
        insert into public.channel_sessions
          (organization_id, provider, twilio_phone_number_sid, twilio_account_sid, phone_number, webhook_secret_encrypted, archived_at)
        values ('${org}', 'twilio', '${numero}', '${CONTA}', '+15555550123', '\\x00'::bytea, ${arquivada ? "now()" : "null"});
        return 'aceito';
      exception when unique_violation then
        return 'recusado';
      end $f$;
      select pg_temp.tentar();
    `),
  );
}

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_A}', 'sms-4415-a', 'SMS 4415 A', 'SMS 4415 A'),
             ('${ORG_B}', 'sms-4415-b', 'SMS 4415 B', 'SMS 4415 B'),
             ('${ORG_C}', 'sms-4415-c', 'SMS 4415 C', 'SMS 4415 C'),
             ('${ORG_D}', 'sms-4415-d', 'SMS 4415 D', 'SMS 4415 D')
      on conflict do nothing;
  `);
});

describe("canal de SMS: um número, uma conexão ativa (#4415)", () => {
  it("⭐ o mesmo número ativo em outra organização é recusado pelo índice", () => {
    expect(conectar(ORG_A, NUMERO)).toBe("aceito");
    expect(conectar(ORG_B, NUMERO)).toBe("recusado");
  });

  it("controle: a conexão arquivada não segura o número, que volta numa linha nova", () => {
    expect(conectar(ORG_C, NUMERO_ARQUIVADO, true)).toBe("aceito");
    expect(conectar(ORG_D, NUMERO_ARQUIVADO)).toBe("aceito");
    expect(
      lastLine(
        sql(`select count(*) from public.channel_sessions
             where twilio_phone_number_sid = '${NUMERO_ARQUIVADO}' and archived_at is null;`),
      ),
    ).toBe("1");
  });
});

import { beforeAll, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

/**
 * Canal de SMS (#4415) — um número do fornecedor, uma conexão ativa; e uma
 * conexão de SMS ativa por organização.
 *
 * O índice parcial `channel_sessions_twilio_phone_number_sid_ativo_unique` é o
 * que impede duas caixas de entrada de receberem o mesmo número: o webhook acha
 * a conexão pelo número, e com duas linhas ativas o SMS cairia numa delas ao
 * acaso. A rota de conexão traduz a recusa dele (23505) num 409 com frase para
 * a pessoa (`app/api/v1/channels/sms/route.ts`); o teste da rota usa dublê, e só
 * aqui o índice é exercitado de verdade.
 *
 * O segundo índice, `channel_sessions_twilio_org_ativa_unique`, é o que torna
 * verdade a "uma conexão de SMS por organização" que `acharSessaoDeSms` lê com
 * `limit(1)`. Sem ele, dois POST simultâneos gravavam duas linhas ativas e uma
 * ficava órfã: fora de Conexões, sem como desconectar, e ainda recebendo.
 *
 * ═══ Os lados ═══
 *
 * - o caso ⭐: o mesmo número ativo em duas organizações → recusado pelo índice
 *   do número;
 * - o controle: a conexão arquivada não segura o número, e ele volta noutra
 *   organização. Sem este, um índice sem o `where archived_at is null` passaria
 *   no primeiro e travaria para sempre o número de quem desconectou;
 * - o caso ⭐ da organização: duas conexões de SMS ativas na MESMA organização,
 *   números e telefones diferentes → recusado pelo índice da organização;
 * - o controle dele: a arquivada não conta, e a organização conecta de novo.
 *
 * A função de teste devolve o NOME da restrição que recusou, para que um índice
 * não responda no lugar do outro.
 *
 * Por fim, `fn_upsert_wa_conversation` no banco instalado: a conversa aberta
 * numa conexão de SMS nasce `sms`, e a segunda chamada devolve a mesma linha
 * (o caminho de leitura da migration 9664). O controle é uma conexão de
 * WhatsApp da mesma organização, que continua abrindo `whatsapp`. Este caso
 * existe porque a 9664 reescreveu a função com 'whatsapp' fixo depois da
 * versão do SMS, e só a ordem das migrations e do baseline a separava.
 */

const ORG_A = "c4415000-0000-4000-8000-0000000000a1";
const ORG_B = "c4415000-0000-4000-8000-0000000000b1";
const ORG_C = "c4415000-0000-4000-8000-0000000000c1";
const ORG_D = "c4415000-0000-4000-8000-0000000000d1";
const ORG_E = "c4415000-0000-4000-8000-0000000000e1";
const ORG_F = "c4415000-0000-4000-8000-0000000000f1";
const NUMERO = "PN" + "4415".repeat(8);
const NUMERO_ARQUIVADO = "PN" + "5144".repeat(8);
const CONTA = "AC" + "0".repeat(32);

/**
 * Insere uma conexão de SMS e diz se o banco aceitou ou, se recusou por índice
 * único, o nome da restrição que recusou.
 */
function conectar(org: string, numero: string, arquivada = false, telefone = "+15555550123"): string {
  return lastLine(
    sql(`
      create function pg_temp.tentar() returns text language plpgsql as $f$
      declare restricao text;
      begin
        insert into public.channel_sessions
          (organization_id, provider, twilio_phone_number_sid, twilio_account_sid, phone_number, webhook_secret_encrypted, archived_at)
        values ('${org}', 'twilio', '${numero}', '${CONTA}', '${telefone}', '\\x00'::bytea, ${arquivada ? "now()" : "null"});
        return 'aceito';
      exception when unique_violation then
        get stacked diagnostics restricao = constraint_name;
        return restricao;
      end $f$;
      select pg_temp.tentar();
    `),
  );
}

const PELO_NUMERO = "channel_sessions_twilio_phone_number_sid_ativo_unique";
const PELA_ORGANIZACAO = "channel_sessions_twilio_org_ativa_unique";

beforeAll(() => {
  sql(`
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_A}', 'sms-4415-a', 'SMS 4415 A', 'SMS 4415 A'),
             ('${ORG_B}', 'sms-4415-b', 'SMS 4415 B', 'SMS 4415 B'),
             ('${ORG_C}', 'sms-4415-c', 'SMS 4415 C', 'SMS 4415 C'),
             ('${ORG_D}', 'sms-4415-d', 'SMS 4415 D', 'SMS 4415 D'),
             ('${ORG_E}', 'sms-4415-e', 'SMS 4415 E', 'SMS 4415 E'),
             ('${ORG_F}', 'sms-4415-f', 'SMS 4415 F', 'SMS 4415 F')
      on conflict do nothing;
  `);
});

describe("canal de SMS: um número, uma conexão ativa (#4415)", () => {
  it("⭐ o mesmo número ativo em outra organização é recusado pelo índice", () => {
    expect(conectar(ORG_A, NUMERO)).toBe("aceito");
    expect(conectar(ORG_B, NUMERO)).toBe(PELO_NUMERO);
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

  it("⭐ duas conexões de SMS ativas na mesma organização: a segunda é recusada pelo índice da organização", () => {
    expect(conectar(ORG_E, "PN" + "e1".repeat(16), false, "+15555550001")).toBe("aceito");
    expect(conectar(ORG_E, "PN" + "e2".repeat(16), false, "+15555550002")).toBe(PELA_ORGANIZACAO);
  });

  it("controle: a conexão arquivada não conta, e a organização conecta outro número", () => {
    expect(conectar(ORG_F, "PN" + "f1".repeat(16), true, "+15555550003")).toBe("aceito");
    expect(conectar(ORG_F, "PN" + "f2".repeat(16), false, "+15555550004")).toBe("aceito");
  });
});

describe("conversa aberta numa conexão de SMS nasce sms (#4415)", () => {
  const ORG = "c4415000-0000-4000-8000-0000000000c9";
  const SESSAO_SMS = "c4415000-0000-4000-8000-00000000c5a1";
  const SESSAO_ZAP = "c4415000-0000-4000-8000-00000000c5a2";
  const CONTATO = "c4415000-0000-4000-8000-00000000c0a1";

  beforeAll(() => {
    sql(`
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}', 'sms-4415-conversa', 'SMS 4415 conversa', 'SMS 4415 conversa') on conflict do nothing;
      insert into public.channel_sessions
        (id, organization_id, provider, twilio_phone_number_sid, twilio_account_sid, phone_number, webhook_secret_encrypted)
        values ('${SESSAO_SMS}', '${ORG}', 'twilio', 'PN${"c9".repeat(16)}', '${CONTA}', '+15555550199', '\\x00'::bytea);
      insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
        values ('${SESSAO_ZAP}', '${ORG}', 'sms-4415-zap', '\\x00'::bytea);
      insert into public.contacts (id, organization_id, display_name, phone_number)
        values ('${CONTATO}', '${ORG}', 'Contato 4415', '+15555550100');
    `);
  });

  function abrir(sessao: string): string {
    return lastLine(sql(`select public.fn_upsert_wa_conversation('${ORG}', '${CONTATO}', '${sessao}');`));
  }
  function canal(id: string): string {
    return lastLine(sql(`select channel from public.conversations where id = '${id}';`));
  }

  it("⭐ na conexão de SMS a conversa nasce 'sms', e a segunda chamada devolve a mesma", () => {
    const id = abrir(SESSAO_SMS);
    expect(canal(id)).toBe("sms");
    expect(abrir(SESSAO_SMS)).toBe(id);
  });

  it("controle: na conexão de WhatsApp da mesma organização continua 'whatsapp'", () => {
    expect(canal(abrir(SESSAO_ZAP))).toBe("whatsapp");
  });
});

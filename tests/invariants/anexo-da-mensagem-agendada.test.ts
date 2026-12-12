/**
 * O ANEXO DA MENSAGEM AGENDADA NO BANCO (migration 9694, #5980).
 *
 * Quatro comportamentos, cada um por um modo de falha:
 *   - o check aceita legenda vazia COM anexo e recusa linha sem nada;
 *   - anonimizar o contato enfileira o arquivo e zera os ponteiros;
 *   - a poda de órfãos (passo 2) não apaga o anexo de agendamento vivo, e apaga o do cancelado;
 *   - a retenção por idade (passo 1) não apaga o anexo que uma SÉRIE ainda vai mandar.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const ORG = "96900000-0000-4000-8000-000000000001";
const CONTATO = "96900000-0000-4000-8000-000000000002";
const SESSAO = "96900000-0000-4000-8000-000000000003";
const CONVERSA = "96900000-0000-4000-8000-000000000004";
const MSG = "96900000-0000-4000-8000-000000000010";

const p = (n: string) => `${ORG}/${CONVERSA}/${n}`;
const conta = (q: string) => Number(lastLine(sql(q)));
const naFila = (c: string) =>
  conta(`select count(*) from storage_redaction_queue where bucket = 'whatsapp-media' and object_path = '${c}'`);
const objeto = (nome: string, dias: number) =>
  `insert into storage.objects (bucket_id, name, metadata, created_at)
     values ('whatsapp-media', '${nome}', '{"size": 1000}'::jsonb, now() - interval '${dias} days');`;
const agendamento = (caminho: string | null, body: string, status = "agendada", extra = "") =>
  `insert into mensagens_agendadas (organization_id, conversation_id, contact_id, channel_session_id,
                                    body, media_storage_path, scheduled_at, status${extra ? ", recorrencia, inicio_local, tz" : ""})
     values ('${ORG}', '${CONVERSA}', '${CONTATO}', '${SESSAO}', '${body}', ${caminho ? `'${caminho}'` : "null"},
             now() + interval '7 days', '${status}'${extra});`;

beforeEach(() => {
  sql(`
    insert into storage.buckets (id, name) values ('whatsapp-media', 'whatsapp-media') on conflict (id) do nothing;
    delete from storage_redaction_queue where organization_id = '${ORG}';
    delete from storage.objects where name like '${ORG}/%';
    delete from mensagens_agendadas where organization_id = '${ORG}';
    delete from messages where organization_id = '${ORG}';
    delete from conversations where organization_id = '${ORG}';
    delete from channel_sessions where organization_id = '${ORG}';
    delete from contacts where organization_id = '${ORG}';
    insert into organizations (id, slug, legal_name, display_name, media_retention_days)
      values ('${ORG}', 'org-anexo-9690', 'Org Anexo LTDA', 'Org Anexo', 30)
      on conflict (id) do update set media_retention_days = 30, media_retention_enforced = true;
    insert into contacts (id, organization_id, name, phone_number)
      values ('${CONTATO}', '${ORG}', 'Maria Silva', '+5511900009690');
    insert into channel_sessions (id, organization_id, waha_session_name, status, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'anexo-9690', 'WORKING', '\\x00'::bytea);
    insert into conversations (id, organization_id, contact_id, channel_session_id, status, is_group)
      values ('${CONVERSA}', '${ORG}', '${CONTATO}', '${SESSAO}', 'open', false);
  `);
});

describe("anexo da mensagem agendada (9694)", () => {
  it("check: legenda vazia com anexo entra; linha sem texto e sem anexo não", () => {
    sql(agendamento(p("so-anexo.pdf"), ""));
    expect(conta(`select count(*) from mensagens_agendadas where organization_id = '${ORG}'`)).toBe(1);
    expect(() => sql(agendamento(null, "  "))).toThrow(/mensagens_agendadas_body_check/);
  });

  it("anonimizar o contato enfileira o arquivo e zera os ponteiros", () => {
    sql(agendamento(p("boleto.pdf"), "Oi Maria"));
    sql(`select public.fn_lgpd_cascade_redact_contact('${ORG}', '${CONTATO}', gen_random_uuid());`);
    expect(naFila(p("boleto.pdf"))).toBe(1);
    expect(
      lastLine(sql(`select body || '|' || coalesce(media_storage_path, 'NULL') || '|' || status
                      from mensagens_agendadas where organization_id = '${ORG}'`)),
    ).toBe("[redigido]|NULL|cancelada");
  });

  it("poda de órfãos: o anexo do agendamento vivo fica; o do cancelado sai", () => {
    sql(`${objeto(p("vivo.pdf"), 3)} ${objeto(p("cancelado.pdf"), 3)}
         ${agendamento(p("vivo.pdf"), "")} ${agendamento(p("cancelado.pdf"), "", "cancelada")}`);
    sql(`select public.fn_enfileirar_midia_vencida(500)`);
    expect(naFila(p("vivo.pdf"))).toBe(0);
    expect(naFila(p("cancelado.pdf"))).toBe(1);
  });

  it("retenção por idade: a mensagem velha da SÉRIE não leva o arquivo que a próxima ocorrência ainda manda", () => {
    // Série mensal com retenção de 30 dias: a ocorrência de 31 dias atrás venceu, a próxima ainda não saiu.
    sql(`${objeto(p("serie.pdf"), 31)}
         ${agendamento(p("serie.pdf"), "Lembrete mensal", "agendada", ", 'mensal', '2030-01-01T09:00', 'America/Sao_Paulo'")}
         insert into messages (id, organization_id, conversation_id, channel_session_id, contact_id,
                               type, direction, status, sent_via, sent_at, created_at, media_storage_path)
           values ('${MSG}', '${ORG}', '${CONVERSA}', '${SESSAO}', '${CONTATO}', 'document', 'outbound', 'delivered',
                   'crm', now() - interval '31 days', now() - interval '31 days', '${p("serie.pdf")}');`);
    sql(`select public.fn_enfileirar_midia_vencida(500)`);
    expect(naFila(p("serie.pdf"))).toBe(0);
  });
});

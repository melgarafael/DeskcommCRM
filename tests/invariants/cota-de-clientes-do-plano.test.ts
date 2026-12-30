/**
 * A COTA DE CLIENTES DO PLANO PASSA A VALER.
 *
 * Mede no Postgres o que decide o corte: a ORDEM de chegada (quem já conversava
 * hoje fica com a IA, quem chega depois da cota + 10% não), o aviso que sai uma
 * vez por nível e as conversas que podem voltar para a IA. O motor e o cron só
 * obedecem a estas funções.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { HANDOFF_REASON_COTA } from "@/lib/escalacao/devolucao-automatica";

import { assinar, chaveDeCobranca, comoAnon, comoServidor, criarOrg, criarPlano, erroDe, uuid, valor } from "./cobranca-helpers";
import { sql } from "./gov-helpers";

const P = "99960000-0000-4000-8000";
const ORG = uuid(P, 1);
const ISENTA = uuid(P, 2);
const USUARIO = uuid(P, 11);
const PLANO = uuid(P, 101);
const PLANO_MAIOR = uuid(P, 102);
const SESSAO = "99960000-2222-4000-8000-000000000001";
const C = (n: number) => uuid("99960000-3333-4000-8000", n);
const CV = (n: number) => uuid("99960000-4444-4000-8000", n);

/** Minutos depois do início do mês DA EMPRESA: sempre o mesmo dia civil, em qualquer data do relógio. */
const MES = (minutos: number) => `(select f.inicio from public.fn_mes_de_custo('${ORG}') f) + interval '${minutos} minutes'`;
const entrou = (n: number, minutos: number) =>
  `insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, sent_at)
     values ('${ORG}', '${CV(n)}', '${SESSAO}', '${C(n)}', 'text', 'inbound', 'received', 'crm', 'x', ${MES(minutos)});`;

const cota = (contato: number | null, org = ORG) =>
  valor(comoServidor(`select coalesce(cota::text,'-') || '/' || coalesce(limite::text,'-') || '/' || coalesce(usados::text,'-') || '/' || dentro
                        from public.fn_cota_de_clientes('${org}', ${contato === null ? "null" : `'${C(contato)}'`})`));
const avisar = (nivel: number, daCota = 10) =>
  valor(comoServidor(`select public.fn_cobranca_avisar_cota('${ORG}', ${daCota}, ${nivel}, 'warn', 'titulo ${nivel}', 'corpo')`));
const paradas = () =>
  valor(comoServidor(`select coalesce(string_agg(right(conversation_id::text, 2), ',' order by conversation_id), 'nenhuma')
                        from public.fn_conversas_paradas_pela_cota(100) where organization_id = '${ORG}'`));

beforeAll(() => {
  chaveDeCobranca("ligado");
  criarOrg(ORG, "inv-9836");
  criarOrg(ISENTA, "inv-9836-isenta");
  sql(`update public.organizations set timezone = 'America/Argentina/Buenos_Aires' where id in ('${ORG}', '${ISENTA}');`);
  criarPlano({ id: PLANO, nome: "inv-9836 dez" });
  criarPlano({ id: PLANO_MAIOR, nome: "inv-9836 vinte" });
  sql(`update public.cobranca_planos set cota_clientes_mes = 10 where id = '${PLANO}';
       update public.cobranca_planos set cota_clientes_mes = 20 where id = '${PLANO_MAIOR}';`);
  assinar(ORG, PLANO);
  const treze = Array.from({ length: 14 }, (_, i) => i + 1);
  sql(`insert into auth.users (id, email) values ('${USUARIO}', 'equipe-9836@invariant.test') on conflict do nothing;
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'inv-9836', '\\x00'::bytea);
    insert into public.contacts (id, organization_id, display_name) values ${treze.map((n) => `('${C(n)}', '${ORG}', 'C${n}')`).join(", ")};
    insert into public.conversations (id, organization_id, contact_id, channel_session_id, status) values
      ${treze.map((n) => `('${CV(n)}', '${ORG}', '${C(n)}', '${SESSAO}', 'open')`).join(", ")};
    -- 13 clientes no mesmo dia, um por minuto; o 14 ainda não escreveu neste mês.
    ${treze.slice(0, 13).map((n) => entrou(n, n)).join("\n")}
    -- o cliente 1 segue conversando DEPOIS de a cota acabar.
    ${entrou(1, 60)}`);
});

describe("fn_cota_de_clientes", () => {
  it("⭐ cabe quem chegou até a cota mais 10%; o seguinte não", () => {
    expect(cota(10)).toBe("10/11/13/true");
    expect(cota(11)).toBe("10/11/13/true");
    expect(cota(12)).toBe("10/11/13/false");
  });

  it("⭐ quem já conversava hoje segue dentro, mesmo escrevendo depois de a cota acabar", () => {
    expect(cota(1)).toBe("10/11/13/true");
  });

  it("contato sem mensagem no mês só cabe se há vaga", () => {
    expect(cota(14)).toBe("10/11/13/false");
    expect(cota(null)).toBe("10/11/13/false");
    assinar(ORG, PLANO_MAIOR);
    try {
      expect(cota(14)).toBe("20/22/13/true");
      expect(cota(12), "plano maior: a vaga vale na hora").toBe("20/22/13/true");
    } finally {
      assinar(ORG, PLANO);
    }
  });

  it("⭐ o número é o MESMO que a tela mostra", () => {
    expect(valor(comoServidor(`select public.fn_clientes_atendidos_do_mes('${ORG}')`))).toBe("13");
  });

  it("⭐ sem cobrança ligada, sem assinatura ou plano sem cota: ninguém é cortado", () => {
    expect(cota(12, ISENTA)).toBe("-/-/-/true");
    chaveDeCobranca("desligado");
    try {
      expect(cota(12)).toBe("-/-/-/true");
    } finally {
      chaveDeCobranca("ligado");
    }
    sql(`update public.cobranca_planos set cota_clientes_mes = null where id = '${PLANO}';`);
    try {
      expect(cota(12)).toBe("-/-/-/true");
    } finally {
      sql(`update public.cobranca_planos set cota_clientes_mes = 10 where id = '${PLANO}';`);
    }
  });
});

describe("fn_cobranca_avisar_cota", () => {
  it("⭐ um aviso por nível, por mês e por cota — e não ocupa a vaga do aviso de IA", () => {
    expect([avisar(80), avisar(80), avisar(100), avisar(80), avisar(110), avisar(110)]).toEqual(["t", "f", "t", "f", "t", "f"]);
    // Plano novo: a conta recomeça.
    expect([avisar(80, 20), avisar(80, 20)]).toEqual(["t", "f"]);
    // Mês novo: idem.
    sql(`update public.cobranca_assinaturas set cota_avisada_mes = cota_avisada_mes - 31 where organization_id = '${ORG}';`);
    expect(avisar(80, 20)).toBe("t");
    expect(
      valor(`select count(*) || '/' || count(*) filter (where ref_kind = 'cota' and ref_id = '${ORG}') from public.agent_inbox_items
              where organization_id = '${ORG}' and kind = 'cobranca'`),
    ).toBe("5/5");
    expect(valor(comoServidor(`select public.fn_cobranca_avisar_teto_de_ia('${ORG}', 't', 'c')`))).toBe("t");
  });
});

describe("fn_conversas_paradas_pela_cota", () => {
  it("⭐ só devolve com vaga, e só o que ninguém da equipe pegou", () => {
    const parar = (n: number, extra = "") =>
      `update public.conversations set last_handoff_reason = '${HANDOFF_REASON_COTA}', last_handoff_at = now() - interval '1 hour',
         last_outbound_at = now() - interval '1 hour', bot_silenced_until = 'infinity', status = 'pending' ${extra} where id = '${CV(n)}';`;
    sql(`${parar(4)} ${parar(5)} ${parar(6)} ${parar(7)}
         ${parar(8, `, last_handoff_reason = 'requested_human'`).replace(`last_handoff_reason = '${HANDOFF_REASON_COTA}', `, "")}
         -- 5: alguém da equipe respondeu depois da passagem
         insert into public.messages (organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, body, sent_at)
           values ('${ORG}', '${CV(5)}', '${SESSAO}', '${C(5)}', 'text', 'outbound', 'sent', 'crm', 'oi', now());
         -- 6: alguém assumiu
         insert into public.user_organizations (user_id, organization_id, role, accepted_at) values ('${USUARIO}', '${ORG}', 'agent', now()) on conflict do nothing;
         update public.conversations set assigned_to_user_id = '${USUARIO}', assignee_kind = 'user' where id = '${CV(6)}';
         -- 7: contato marcado como sempre atendimento humano
         update public.contacts set ai_opt_out = true where id = '${C(7)}';`);
    expect(paradas(), "cota cheia: ninguém volta").toBe("nenhuma");
    assinar(ORG, PLANO_MAIOR);
    try {
      expect(paradas()).toBe("04");
      // O corte que a função devolve é aceito pela devolução de verdade.
      expect(
        valor(comoServidor(`select public.fn_conversation_return_to_ai('${ORG}', p.conversation_id, null, p.desde, '{"por":"automatica"}'::jsonb)
                              from public.fn_conversas_paradas_pela_cota(100) p where p.organization_id = '${ORG}'`)),
      ).toBe("t");
      expect(paradas()).toBe("nenhuma");
    } finally {
      assinar(ORG, PLANO);
    }
  });
});

describe("acesso", () => {
  it("a anon key e a sessão do navegador não alcançam nenhuma das quatro", () => {
    for (const f of [
      "fn_cota_de_clientes(uuid, uuid)",
      "fn_cobranca_cotas_do_mes()",
      "fn_cobranca_avisar_cota(uuid, integer, integer, text, text, text)",
      "fn_conversas_paradas_pela_cota(integer)",
    ]) {
      const pode = (papel: string) => valor(`select has_function_privilege('${papel}', 'public.${f}', 'execute')`);
      expect([pode("anon"), pode("authenticated"), pode("service_role")], f).toEqual(["f", "f", "t"]);
    }
    expect(erroDe(comoAnon(`select * from public.fn_cobranca_cotas_do_mes()`))).toContain("permission denied for function");
  });
});

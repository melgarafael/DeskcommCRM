/**
 * A COBRANÇA DO CLIENTE FINAL NA CONVERSA (migration 9837, ADR-0009).
 *
 * Contra o Postgres real do `scripts/test-db.sh`:
 *   1. anonimizar E apagar o contato redigem descrição, link e código, e deixam
 *      de pé o que a conferência precisa (valor, id do gateway, conta);
 *   2. `pago_em` acompanha `a_conferir`, e só estado com dinheiro o tem;
 *   3. a cobrança não aponta para a conta de outra empresa;
 *   4. referência e chave de repetição são únicas por empresa;
 *   5. a sessão não forja `pagamento.pago`;
 *   6. a imagem anterior (que não conhece as colunas novas) continua gravando.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { GOV_ORG, GOV_SESSION, GOV_VIEWER, seedGov, sql } from "./gov-helpers";

const P = "cccccccc-9837-4000-8000-0000000000";
const CONTATO = `${P}01`;
const CONVERSA = `${P}02`;
const COBRANCA = `${P}03`;
const CONTA = `${P}04`;
const OUTRA_ORG = `${P}05`;
const CONTA_ALHEIA = `${P}06`;

beforeAll(() => {
  seedGov();
});

const conta = (id: string, org: string) => `
  insert into public.organization_payment_gateways
    (id, organization_id, webhook_locator, provider, mode, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, is_active)
  values ('${id}', '${org}', 'loc-${id}', 'asaas', 'teste', decode('01','hex'), decode('02','hex'), decode('03','hex'), '1111', false);`;

const cenario = `
  insert into public.contacts (id, organization_id, display_name) values ('${CONTATO}', '${GOV_ORG}', 'Contato 9837');
  insert into public.conversations (id, organization_id, contact_id, channel_session_id, status)
    values ('${CONVERSA}', '${GOV_ORG}', '${CONTATO}', '${GOV_SESSION}', 'open');
  ${conta(CONTA, GOV_ORG)}
  insert into public.pagamento_recebimentos
    (id, organization_id, conversation_id, contact_id, gateway_id, provedor, provedor_ref, referencia, aviso_token_hash,
     valor_cents, descricao, link_url, pix_copia_e_cola, status)
  values ('${COBRANCA}', '${GOV_ORG}', '${CONVERSA}', '${CONTATO}', '${CONTA}', 'asaas', 'pay_9837', 'ref9837',
    encode(sha256('9837'), 'hex'), 15000, 'Consulta da Maria', 'https://exemplo.test/i/1', '000201copia', 'pendente');`;

const estado = `select 'linha=' || concat_ws('|', coalesce(descricao,'-'), coalesce(link_url,'-'), coalesce(pix_copia_e_cola,'-'),
    valor_cents, provedor_ref, gateway_id, status) from public.pagamento_recebimentos where id = '${COBRANCA}';`;

const linha = (saida: string) => saida.split("\n").find((l) => l.startsWith("linha="))?.slice(6);
const REDIGIDA = `-|-|-|15000|pay_9837|${CONTA}|pendente`;

function erroDe(comando: string): string {
  try {
    sql(`begin; ${cenario} ${comando} rollback;`);
    return "";
  } catch (e) {
    const { stderr, message } = e as { stderr?: unknown; message: string };
    return `${String(stderr ?? "")}${message}`;
  }
}

describe("9837 — LGPD", () => {
  it("anonimizar redige descrição, link e código e mantém o que a conferência usa", () => {
    expect(
      linha(sql(`begin; ${cenario} update public.contacts set is_anonymized = true, anonymized_at = now() where id = '${CONTATO}'; ${estado} rollback;`)),
    ).toBe(REDIGIDA);
  });

  it("apagar o contato redige do mesmo jeito, e a cobrança fica", () => {
    expect(
      linha(sql(`begin; ${cenario} select public.fn_apagar_contato_com_historico('${CONTATO}', '${GOV_ORG}'); ${estado} rollback;`)),
    ).toBe(REDIGIDA);
  });
});

describe("9837 — as cercas da tabela", () => {
  it("controle: o cenário entra inteiro", () => {
    expect(erroDe("")).toBe("");
  });

  it("a_conferir exige pago_em, e pendente não o aceita", () => {
    const muda = (campos: string) => `update public.pagamento_recebimentos set ${campos} where id = '${COBRANCA}';`;
    expect(erroDe(muda("status = 'a_conferir', pago_em = now()"))).toBe("");
    expect(erroDe(muda("status = 'a_conferir'"))).toContain("pago_datado_check");
    expect(erroDe(muda("pago_em = now()"))).toContain("pago_datado_check");
  });

  it("a conta de outra empresa é recusada", () => {
    expect(
      erroDe(`
        insert into public.organizations (id, slug, legal_name, display_name) values ('${OUTRA_ORG}', 'org-9837', 'Org 9837', 'Org 9837');
        ${conta(CONTA_ALHEIA, OUTRA_ORG)}
        update public.pagamento_recebimentos set gateway_id = '${CONTA_ALHEIA}' where id = '${COBRANCA}';`),
    ).toContain("pagamento_recebimentos_conta_fk");
  });

  it("a mesma referência e a mesma chave de repetição não entram duas vezes", () => {
    const outra = (coluna: string, valor: string) => `
      update public.pagamento_recebimentos set ${coluna} = '${valor}' where id = '${COBRANCA}';
      insert into public.pagamento_recebimentos (organization_id, provedor, aviso_token_hash, valor_cents, ${coluna})
      values ('${GOV_ORG}', 'asaas', encode(sha256('outra'), 'hex'), 100, '${valor}');`;
    expect(erroDe(outra("referencia", "ref9837"))).toContain("referencia_uniq");
    expect(erroDe(outra("chave_de_idempotencia", "chave-9837"))).toContain("idempotencia_uniq");
  });

  it("a imagem anterior grava sem conhecer as colunas novas", () => {
    expect(
      sql(`begin; ${cenario}
        insert into public.pagamento_recebimentos (organization_id, conversation_id, provedor, aviso_token_hash, valor_cents, status)
        values ('${GOV_ORG}', '${CONVERSA}', 'infinitepay', encode(sha256('antiga'), 'hex'), 100, 'pendente')
        returning 'antiga=' || origem || '|' || ao_pagar; rollback;`),
    ).toContain("antiga=pessoa|ganhar_negocio");
  });
});

describe("9837 — o evento de pagamento é do servidor", () => {
  const emite = `select public.emit_event('pagamento.pago', 'contact', '${CONTATO}', '{}'::jsonb, '{}'::jsonb, '${GOV_ORG}');`;

  it("a sessão é recusada; o servidor emite", () => {
    expect(
      erroDe(`select set_config('request.jwt.claims', '{"sub":"${GOV_VIEWER}"}', true); set local role authenticated; ${emite}`),
    ).toContain("reserved_message_received");
    expect(erroDe(emite)).toBe("");
  });
});

describe("9839 — a cobrança sugerida pela IA", () => {
  const AGENTE = `${P}07`;
  const sugestao = `
    insert into public.ai_agents (id, organization_id, name, system_prompt) values ('${AGENTE}', '${GOV_ORG}', 'Lia 9839', 'x');
    insert into public.pagamento_recebimentos (organization_id, conversation_id, contact_id, provedor, aviso_token_hash, valor_cents, descricao, status, origem, criado_por_agente_id)
    values ('${GOV_ORG}', '${CONVERSA}', '${CONTATO}', 'asaas', encode(sha256('9839'), 'hex'), 100, 'Desconto', 'sugerida', 'ia', '${AGENTE}');`;

  it("entra sem conta nem dinheiro, e sobrevive ao agente apagado", () => {
    expect(erroDe(sugestao)).toBe("");
    expect(erroDe(`${sugestao} update public.pagamento_recebimentos set pago_em = now() where status = 'sugerida';`)).toContain("pago_datado_check");
    expect(
      sql(`begin; ${cenario} ${sugestao} delete from public.ai_agents where id = '${AGENTE}';
        select 'orfa=' || coalesce(criado_por_agente_id::text, 'nulo') from public.pagamento_recebimentos where status = 'sugerida'; rollback;`),
    ).toContain("orfa=nulo");
  });

  it("a mesma proposta não fica com duas cobranças abertas", () => {
    const P2 = `${P}08`;
    const abrir = (n: string) => `insert into public.pagamento_recebimentos (organization_id, provedor, aviso_token_hash, valor_cents, status, proposta_id)
      select '${GOV_ORG}', 'asaas', encode(sha256('${n}'), 'hex'), 100, 'pendente', id from public.crm_proposals where id = '${P2}';`;
    const proposta = `
      insert into public.crm_proposals (id, organization_id, lead_id, contact_id, titulo, status)
      select '${P2}', l.organization_id, l.id, '${CONTATO}', 'Proposta 9839', 'rascunho' from public.crm_leads l where l.organization_id = '${GOV_ORG}' limit 1;`;
    expect(sql(`begin; ${cenario} ${proposta} ${abrir("a")} select 'abertas=' || count(*) from public.pagamento_recebimentos where proposta_id = '${P2}'; rollback;`)).toContain("abertas=1");
    expect(erroDe(`${proposta} ${abrir("a")} ${abrir("b")}`)).toContain("proposta_aberta_uniq");
  });
});

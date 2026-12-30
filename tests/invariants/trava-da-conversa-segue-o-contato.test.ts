/**
 * A TRAVA DE ATENDIMENTO HUMANO DA CONVERSA SEGUE SEMPRE O CONTATO (migration 9848).
 *
 * `conversations.contato_trava_humano` é derivado de `contacts.force_human or
 * contacts.is_blocked`, e é dele que `comando_da_conversa` tira `aguardando`.
 * Os escritores legítimos são os dois gatilhos: o da conversa (ao nascer ou
 * trocar de contato) e o do contato (ao mudar `force_human`/`is_blocked`).
 *
 * O que este arquivo mede, em banco de verdade e com a sessão de um `agent`:
 *
 * - **A** uma edição da conversa que cita a coluna não a desliga: com recusa
 *   viva (ou pedido de saída) no contato e agente publicado no número, a
 *   conversa segue `t`/`aguardando`, e segue na Fila humana.
 * - **B** o lado oposto: numa ficha livre, a mesma edição não a liga.
 * - **C** o controle positivo: o gatilho do contato continua ligando e
 *   desligando o bit (o recálculo lê o mesmo valor que ele grava).
 */
import { describe, expect, it } from "vitest";

import { comandosDaFila } from "@/lib/inbox/comando-da-conversa";

import { lastLine, sql, writeCountAs } from "./gov-helpers";

const id = (n: string) => `bbbbbbbb-9848-4000-8000-0000000000${n}`;
const I = {
  org: id("01"),
  sessao: id("02"),
  agente: id("03"),
  versao: id("04"),
  vendedor: id("05"),
  contatoRecusou: id("10"),
  contatoSaiu: id("11"),
  contatoLivre: id("12"),
  conversaRecusou: id("20"),
  conversaSaiu: id("21"),
  conversaLivre: id("22"),
};

const RECUSA = { granted: false, declined_at: "2026-12-17T12:00:00.000Z", source: "formulario:x" };

function semear(): void {
  sql(`
    delete from conversations where organization_id = '${I.org}';
    delete from ai_agent_versions where organization_id = '${I.org}';
    delete from ai_agents where organization_id = '${I.org}';
    delete from channel_sessions where organization_id = '${I.org}';
    delete from user_organizations where organization_id = '${I.org}';
    delete from organizations where id = '${I.org}';

    insert into auth.users (id, email) values ('${I.vendedor}', 'vendedor-9848@invariant.test')
      on conflict (id) do nothing;
    insert into organizations (id, slug, legal_name, display_name)
      values ('${I.org}', 'trava-segue-contato-9848', 'Trava LTDA', 'Trava');
    insert into user_organizations (user_id, organization_id, role, accepted_at)
      values ('${I.vendedor}', '${I.org}', 'agent', now());
    insert into channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name)
      values ('${I.sessao}', '${I.org}', '\\x00', 'trava-9848');

    insert into contacts (id, organization_id, name, source, force_human, is_blocked, consent) values
      ('${I.contatoRecusou}', '${I.org}', 'Recusou', 'manual', true,  false,
        jsonb_build_object('automated_service', '${JSON.stringify(RECUSA)}'::jsonb)),
      ('${I.contatoSaiu}',    '${I.org}', 'Saiu',    'manual', false, true,  '{}'::jsonb),
      ('${I.contatoLivre}',   '${I.org}', 'Livre',   'manual', false, false, '{}'::jsonb);

    insert into conversations (id, organization_id, contact_id, channel_session_id, status) values
      ('${I.conversaRecusou}', '${I.org}', '${I.contatoRecusou}', '${I.sessao}', 'open'),
      ('${I.conversaSaiu}',    '${I.org}', '${I.contatoSaiu}',    '${I.sessao}', 'open'),
      ('${I.conversaLivre}',   '${I.org}', '${I.contatoLivre}',   '${I.sessao}', 'open');

    insert into ai_agents (id, organization_id, name, system_prompt)
      values ('${I.agente}', '${I.org}', 'Agente 9848', 'prompt');
    insert into ai_agent_versions (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status, published_at)
      values ('${I.versao}', '${I.org}', '${I.agente}', 1, 'prompt', 'anthropic', 'claude-sonnet-4-6', '${I.sessao}', 'published', now());
    update ai_agents set published_version_id = '${I.versao}' where id = '${I.agente}';
  `);
}

/** O bit e o comando da conversa, lidos fora da sessão (a verdade do banco). */
function estado(conversa: string): string {
  return lastLine(
    sql(`select c.contato_trava_humano::text || '/' || public.comando_da_conversa(c)
           from conversations c where c.id = '${conversa}'`),
  );
}

function naFilaHumana(conversa: string): boolean {
  const lista = comandosDaFila(true).map((v) => `'${v}'`).join(",");
  return (
    lastLine(
      sql(`select count(*) from conversations c
            where c.id = '${conversa}' and public.comando_da_conversa(c) in (${lista})`),
    ) === "1"
  );
}

/** A sessão do vendedor (`agent`) grava o bit; devolve quantas linhas a edição alcançou. */
function vendedorGrava(conversa: string, valor: boolean): number {
  return writeCountAs(
    I.vendedor,
    `update conversations set contato_trava_humano = ${valor} where id = '${conversa}'`,
  );
}

describe("a trava da conversa segue sempre o contato (9848)", () => {
  semear();

  it("pré-condição: com agente publicado, a livre é automática e as travadas aguardam", () => {
    expect(estado(I.conversaLivre)).toBe("false/automatico");
    expect(estado(I.conversaRecusou)).toBe("true/aguardando");
    expect(estado(I.conversaSaiu)).toBe("true/aguardando");
  });

  for (const [rotulo, conversa] of [
    ["recusa da IA (force_human)", I.conversaRecusou],
    ["pedido de saída (is_blocked)", I.conversaSaiu],
  ] as const) {
    it(`A — ${rotulo}: a edição da conversa não desliga a trava`, () => {
      semear();
      // A edição ALCANÇA a linha (a RLS deixa o agent editar a conversa): sem
      // isto o teste passaria por bloqueio de acesso, não pelo recálculo.
      expect(vendedorGrava(conversa, false), "a edição tem de alcançar a linha").toBe(1);
      expect(estado(conversa), "o bit volta do contato, e o comando segue aguardando").toBe("true/aguardando");
      expect(naFilaHumana(conversa), "a conversa segue na Fila humana").toBe(true);

      // E a trava não fica falsa depois de outras edições da conversa.
      sql(`update conversations set updated_at = now(), status = 'open' where id = '${conversa}'`);
      expect(estado(conversa)).toBe("true/aguardando");
    });
  }

  it("B — lado oposto: numa ficha livre, a edição da conversa não liga a trava", () => {
    semear();
    expect(vendedorGrava(I.conversaLivre, true)).toBe(1);
    expect(estado(I.conversaLivre)).toBe("false/automatico");
  });

  it("C — controle positivo: o gatilho do contato continua ligando e desligando o bit", () => {
    semear();
    sql(`update contacts set force_human = true where id = '${I.contatoLivre}'`);
    expect(estado(I.conversaLivre), "force_human liga").toBe("true/aguardando");
    sql(`update contacts set force_human = false where id = '${I.contatoLivre}'`);
    expect(estado(I.conversaLivre), "force_human desliga").toBe("false/automatico");

    sql(`update contacts set is_blocked = true where id = '${I.contatoLivre}'`);
    expect(estado(I.conversaLivre), "is_blocked liga").toBe("true/aguardando");
    sql(`update contacts set is_blocked = false where id = '${I.contatoLivre}'`);
    expect(estado(I.conversaLivre), "is_blocked desliga").toBe("false/automatico");

    // Quem pediu para sair e volta: o bit segue o contato também ao desligar.
    sql(`update contacts set is_blocked = false where id = '${I.contatoSaiu}'`);
    expect(estado(I.conversaSaiu)).toBe("false/automatico");
  });
});

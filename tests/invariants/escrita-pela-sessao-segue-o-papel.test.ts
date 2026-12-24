/**
 * 9788 — A ESCRITA PELA SESSÃO SEGUE O PAPEL, como nas rotas.
 *
 * `viewer` só lê; `agent`, `manager`, `admin` e o administrador da instalação
 * escrevem. Em `messages`, a sessão cria só mensagem de saída, de quem está logado e
 * sem mídia; e só muda o que as rotas mudam (o próprio texto; a situação do envio;
 * os metadados). O servidor (service role) não passa por essas réguas.
 *
 * Cada recusa tem o par que passa: um piso que barrasse todo mundo deixaria os casos
 * de recusa verdes. Cada comando roda numa transação desfeita, então a ordem dos
 * casos não importa.
 */
import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_ADMIN,
  GOV_AGENT_A,
  GOV_AGENT_B,
  GOV_CONTACT_1,
  GOV_CONV_UNASSIGNED,
  GOV_LEAD,
  GOV_MANAGER,
  GOV_ORG,
  GOV_SESSION,
  GOV_VIEWER,
  countAs,
  seedGov,
  sql,
} from "./gov-helpers";

const PLATAFORMA = "97880000-1111-4000-8000-000000000001";
const DEMANDA = "97880000-2222-4000-8000-000000000001";
const RECEBIDA = "97880000-3333-4000-8000-000000000001";
const DO_AGENTE = "97880000-3333-4000-8000-000000000002";
const DA_IA = "97880000-3333-4000-8000-000000000003";
const DO_COLEGA = "97880000-3333-4000-8000-000000000004";

const TABELAS = [
  "contacts",
  "contact_field_proposals",
  "crm_lead_reactivations",
  "demandas",
  "demanda_conversas",
  "crm_lead_scores",
  "crm_lead_risk_states",
  // `meta_templates` pede `admin`: provado em config-do-agente-escrita-so-do-servidor.test.ts (9790).
  "messages",
] as const;

const QUEM_ESCREVE = [
  ["agent", GOV_AGENT_A],
  ["manager", GOV_MANAGER],
  ["admin", GOV_ADMIN],
  ["administrador da instalação", PLATAFORMA],
] as const;

/** Roda o DML e desfaz. Devolve as linhas afetadas, ou o texto do erro. */
function tentar(papel: "authenticated" | "service_role", usuario: string | null, dml: string): string {
  try {
    const saida = execFileSync(
      "docker",
      ["exec", "-i", process.env.TEST_DB_CONTAINER!, "psql", "-U", "postgres", "-d", "postgres",
        "-v", "ON_ERROR_STOP=1", "-tA", "-f", "-"],
      {
        input: `begin;
          set local role ${papel};
          select set_config('request.jwt.claims', '${usuario ? JSON.stringify({ sub: usuario, role: papel }) : "{}"}', true);
          with w as (${dml} returning 1) select 'L:' || count(*) from w;
          rollback;`,
        encoding: "utf8",
        stdio: "pipe",
      },
    );
    return /L:(\d+)/.exec(saida)?.[1] ?? saida;
  } catch (erro) {
    return (erro as { stderr?: string }).stderr ?? String(erro);
  }
}
const como = (usuario: string, dml: string) => tentar("authenticated", usuario, dml);

const nova = (campos: Record<string, string>) => {
  const linha: Record<string, string> = {
    organization_id: `'${GOV_ORG}'`,
    conversation_id: `'${GOV_CONV_UNASSIGNED}'`,
    channel_session_id: `'${GOV_SESSION}'`,
    contact_id: `'${GOV_CONTACT_1}'`,
    type: "'text'",
    direction: "'outbound'",
    status: "'queued'",
    sent_via: "'user'",
    sent_by_user_id: "auth.uid()",
    body: "'oi'",
    ...campos,
  };
  return `insert into public.messages (${Object.keys(linha).join(", ")}) values (${Object.values(linha).join(", ")})`;
};
const mudar = (id: string, set: string) => `update public.messages set ${set} where id = '${id}'`;

beforeAll(() => {
  seedGov();
  sql(`
    insert into auth.users (id, email) values ('${PLATAFORMA}', 'plataforma-9788@invariant.test') on conflict do nothing;
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9788') on conflict do nothing;
    insert into public.contact_field_proposals (organization_id, contact_id, campo, valor_proposto, expires_at)
      values ('${GOV_ORG}', '${GOV_CONTACT_1}', 'email', 'a@exemplo.test', now() + interval '7 days');
    insert into public.crm_lead_reactivations (organization_id, lead_id, expires_at)
      values ('${GOV_ORG}', '${GOV_LEAD}', now() + interval '7 days');
    insert into public.demandas (id, organization_id, contact_id, origem, proximo_passo)
      values ('${DEMANDA}', '${GOV_ORG}', '${GOV_CONTACT_1}', 'manual', 'ligar');
    insert into public.demanda_conversas (organization_id, demanda_id, conversation_id)
      values ('${GOV_ORG}', '${DEMANDA}', '${GOV_CONV_UNASSIGNED}');
    insert into public.crm_lead_scores (organization_id, lead_id) values ('${GOV_ORG}', '${GOV_LEAD}')
      on conflict do nothing;
    insert into public.crm_lead_risk_states (organization_id, lead_id, bucket, since, cold_hours)
      values ('${GOV_ORG}', '${GOV_LEAD}', 'em_risco', now(), 24) on conflict do nothing;
    insert into public.messages
      (id, organization_id, conversation_id, channel_session_id, contact_id, type, direction, status, sent_via, sent_by_user_id, body)
    values
      ('${RECEBIDA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}', '${GOV_CONTACT_1}', 'text', 'inbound', 'delivered', 'external_device', null, 'do cliente'),
      ('${DO_AGENTE}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}', '${GOV_CONTACT_1}', 'text', 'outbound', 'failed', 'user', '${GOV_AGENT_A}', 'do agente'),
      ('${DO_COLEGA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}', '${GOV_CONTACT_1}', 'text', 'outbound', 'failed', 'user', '${GOV_AGENT_B}', 'do colega'),
      ('${DA_IA}', '${GOV_ORG}', '${GOV_CONV_UNASSIGNED}', '${GOV_SESSION}', '${GOV_CONTACT_1}', 'text', 'outbound', 'sent', 'ai', null, 'da IA');
  `);
});

describe.each(TABELAS)("%s — piso de papel na escrita", (tabela) => {
  const atualizar = `update public.${tabela} set organization_id = organization_id where organization_id = '${GOV_ORG}'`;
  // Só a ficha sem conversa: as outras esbarrariam na chave estrangeira, que não é o assunto.
  const apagar =
    tabela === "contacts"
      ? `delete from public.contacts where organization_id = '${GOV_ORG}' and display_name = 'Gov Invariant Contact Probe'`
      : `delete from public.${tabela} where organization_id = '${GOV_ORG}'`;
  // O WITH CHECK é avaliado antes de NOT NULL: quem passa do piso esbarra na coluna que falta.
  const criar =
    tabela === "messages"
      ? nova({})
      : `insert into public.${tabela} (organization_id) values ('${GOV_ORG}')`;

  it("viewer lê e não escreve", () => {
    expect(countAs(GOV_VIEWER, `select count(*) from public.${tabela} where organization_id = '${GOV_ORG}';`)).toBeGreaterThan(0);
    expect(como(GOV_VIEWER, atualizar)).toBe("0");
    expect(como(GOV_VIEWER, apagar)).toBe("0");
    expect(como(GOV_VIEWER, criar)).toContain("row-level security");
  });

  // O administrador da instalação que não é membro tem o ramo próprio só em contacts e messages.
  const quemEscreve = QUEM_ESCREVE.filter(
    ([papel]) => papel !== "administrador da instalação" || ["contacts", "messages"].includes(tabela),
  );
  it.each(quemEscreve)("%s escreve", (_papel, usuario) => {
    expect(Number(como(usuario, atualizar))).toBeGreaterThan(0);
    // Mensagem é apagada só pelo servidor (9792): mensagem-na-propria-conversa.test.ts.
    if (tabela === "messages") expect(como(usuario, apagar)).toBe("0");
    else expect(Number(como(usuario, apagar))).toBeGreaterThan(0);
    expect(como(usuario, criar)).not.toContain("row-level security");
  });
});

describe("messages — o que a sessão cria", () => {
  it.each(QUEM_ESCREVE)("%s cria a própria mensagem de saída", (papel, usuario) => {
    // Sem ser membro nem estar em atendimento de suporte, o administrador da instalação passa
    // da RLS e para no evento (`emit_event` pede vínculo) — a reação, que não emite, nasce.
    expect(como(usuario, nova({}))).toContain(
      papel === "administrador da instalação" ? "caller_not_authorized_for_org" : "1",
    );
    expect(como(usuario, nova({ type: "'reaction'", status: "'sent'", body: "null" }))).toBe("1");
  });

  it.each([
    ["recebida", { direction: "'inbound'" }],
    ["recebida, do histórico", { direction: "'inbound'", metadata: `'{"historico_importado":"true"}'` }],
    ["de IA", { sent_via: "'ai'" }],
    ["de automação", { sent_via: "'automation'" }],
    ["do sistema", { sent_via: "'system'" }],
    ["de outra pessoa", { sent_by_user_id: `'${GOV_AGENT_B}'` }],
    ["sem autor", { sent_by_user_id: "null" }],
    ["em nome de outra pessoa", { sent_on_behalf_of_user_id: `'${GOV_AGENT_B}'` }],
    ["com endereço de mídia", { type: "'image'", media_url: "'https://exemplo.test/a.png'" }],
    ["com caminho de mídia", { type: "'image'", media_storage_path: `'${GOV_ORG}/x/a.png'` }],
  ])("mensagem %s nasce no servidor, não na sessão", (_caso, campos) => {
    for (const usuario of [GOV_AGENT_A, GOV_ADMIN, PLATAFORMA]) {
      expect(como(usuario, nova(campos))).toContain("row-level security");
    }
    expect(tentar("service_role", null, nova({ sent_by_user_id: "null", ...campos }))).toBe("1");
  });
});

/** As colunas que as rotas gravam pela sessão. Toda outra é do servidor. */
const COLUNAS_DA_SESSAO = [
  "body", "edited_at", "revoked_at",
  "status", "external_id", "sent_at", "ack", "error_code", "error_message",
  "template_name", "template_language",
  "metadata", "updated_at",
];

describe("messages — o que a sessão muda", () => {
  it("coluna nova nasce fechada: a sessão não a muda, o servidor muda", () => {
    const comColunaNova = (papel: string) =>
      sql(`begin;
        alter table public.messages add column coluna_futura text;
        set local role ${papel};
        select set_config('request.jwt.claims', '${JSON.stringify({ sub: GOV_AGENT_A })}', true);
        update public.messages set coluna_futura = 'x' where id = '${DO_AGENTE}';
        select 'V:' || coalesce(coluna_futura, 'nula') from public.messages where id = '${DO_AGENTE}';
        rollback;`);
    expect(() => comColunaNova("authenticated")).toThrow(/messages_coluna_so_do_servidor/);
    expect(comColunaNova("service_role")).toContain("V:x");
  });

  it("o gatilho libera exatamente as colunas que as rotas gravam", () => {
    const lista = sql(`select substring(prosrc from 'v_editaveis constant text\\[\\] := array\\[([^\\]]*)\\]')
      from pg_proc where proname = 'fn_messages_sessao_so_altera_o_que_e_seu'`);
    expect([...lista.matchAll(/'(\w+)'/g)].map((m) => m[1]).sort()).toEqual([...COLUNAS_DA_SESSAO].sort());
  });

  it.each([
    ["media_url", "'https://exemplo.test/a.png'"],
    ["media_storage_path", `'${GOV_ORG}/x/a.png'`],
    ["sent_via", "'ai'"],
    ["direction", "'inbound'"],
    ["sent_by_user_id", `'${GOV_AGENT_B}'`],
    ["sent_on_behalf_of_user_id", `'${GOV_AGENT_B}'`],
    ["type", "'image'"],
    ["media_mime", "'image/png'"],
    ["media_size_bytes", "9"],
    ["media_derived_text", "'outra transcrição'"],
    ["media_derived_status", "'failed'"],
    ["delivered_at", "now()"],
    ["read_at", "now()"],
    ["abre_conversa", "not abre_conversa"],
  ])("%s é do servidor, até na própria mensagem", (coluna, valor) => {
    for (const usuario of [GOV_AGENT_A, GOV_ADMIN, PLATAFORMA]) {
      expect(como(usuario, mudar(DO_AGENTE, `${coluna} = ${valor}`))).toContain("messages_coluna_so_do_servidor");
    }
    expect(tentar("service_role", null, mudar(DO_AGENTE, `${coluna} = ${valor}`))).toBe("1");
  });

  it("quem escreveu edita, apaga, reenvia e registra o recibo da própria mensagem", () => {
    expect(como(GOV_AGENT_A, mudar(DO_AGENTE, "body = 'corrigido', edited_at = now()"))).toBe("1");
    expect(como(GOV_AGENT_A, mudar(DO_AGENTE, "revoked_at = now()"))).toBe("1");
    expect(como(GOV_AGENT_A, mudar(DO_AGENTE, `status = 'queued', external_id = null, error_code = null, metadata = '{"a":1}'`))).toBe("1");
    expect(como(GOV_AGENT_A, mudar(DO_AGENTE, "status = 'sent', external_id = 'x9788', ack = 0, sent_at = now()"))).toBe("1");
  });

  it("o texto alheio não muda pela sessão", () => {
    for (const id of [RECEBIDA, DA_IA, DO_COLEGA]) {
      for (const usuario of [GOV_AGENT_A, GOV_MANAGER, GOV_ADMIN]) {
        expect(como(usuario, mudar(id, "body = 'outro texto'"))).toContain("messages_texto_so_de_quem_escreveu");
      }
    }
  });

  it("o reenvio da mensagem do colega é do manager para cima, e o da IA é do motor", () => {
    expect(como(GOV_AGENT_A, mudar(DO_COLEGA, "status = 'queued'"))).toContain("messages_envio_so_de_quem_escreveu");
    expect(como(GOV_MANAGER, mudar(DO_COLEGA, "status = 'queued', external_id = null"))).toBe("1");
    for (const set of ["status = 'queued'", "ack = 3", "error_message = 'x'", "template_name = 'x'"]) {
      expect(como(GOV_MANAGER, mudar(DA_IA, set))).toContain("messages_envio_so_de_quem_escreveu");
      expect(como(GOV_AGENT_A, mudar(DO_COLEGA, set.replace("queued", "sent")))).toContain("messages_envio_so_de_quem_escreveu");
    }
  });

  it("ocultar no CRM (metadados) é do manager para cima", () => {
    const ocultar = mudar(RECEBIDA, `metadata = '{"crm_hidden_at":"2026-12-22"}'`);
    expect(como(GOV_AGENT_A, ocultar)).toContain("messages_metadados_so_de_quem_escreveu");
    expect(como(GOV_MANAGER, ocultar)).toBe("1");
  });

  it("no que não foi uma pessoa que escreveu, o manager só muda a marca de ocultar", () => {
    const marcar = (id: string) => mudar(id, `metadata = metadata || '{"provider_attachments":[]}'`);
    for (const id of [RECEBIDA, DA_IA]) {
      expect(como(GOV_MANAGER, marcar(id))).toContain("messages_metadados_so_de_quem_escreveu");
    }
    expect(como(GOV_MANAGER, marcar(DO_COLEGA))).toBe("1");
  });
});

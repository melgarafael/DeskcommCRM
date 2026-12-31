/**
 * 9834 — destinatário de campanha é lido de manager para cima, só nas colunas das telas; o registro
 * de envio segue quem atende o contato. Tudo lido com os claims da pessoa, no modo `own`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql } from "./gov-helpers";

const id = (n: number) => `98340000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [ORG, OUTRA, SESSAO, CAMPANHA] = [id(1), id(2), id(21), id(51)];
const [ANA, BRUNO, VIEWER, GESTORA, ADMIN, PLATAFORMA, DE_FORA] = [11, 12, 13, 14, 15, 16, 17].map(id) as [
  string, string, string, string, string, string, string,
];
const CONTATO = { bruno: id(31), ana: id(32), pessoal: id(33) };

const COLUNAS_DAS_TELAS =
  "id, organization_id, campaign_id, contact_id, conversation_id, channel_session_id, status, eligibility_status, " +
  "exclusion_reason, last_error_code, last_error_detail, sent_at, delivered_at, read_at, replied_at, opted_out_at, created_at";

beforeAll(() => {
  const cada = (f: (contato: string, i: number) => string) => Object.values(CONTATO).map(f).join(", ");
  const pessoas = [ANA, BRUNO, VIEWER, GESTORA, ADMIN, PLATAFORMA, DE_FORA];
  sql(`
    insert into auth.users (id, email) values ${pessoas.map((p, i) => `('${p}', 'p${i}-9834@invariant.test')`).join(", ")};
    insert into public.organizations (id, slug, legal_name, display_name, settings) values
      ('${ORG}', 'campanha-9834', 'Campanha', 'Campanha', '{"visibility_mode":"own"}'),
      ('${OUTRA}', 'outra-9834', 'Outra', 'Outra', '{}');
    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${ANA}', '${ORG}', 'agent', now()), ('${BRUNO}', '${ORG}', 'agent', now()), ('${VIEWER}', '${ORG}', 'viewer', now()),
      ('${GESTORA}', '${ORG}', 'manager', now()), ('${ADMIN}', '${ORG}', 'admin', now()), ('${DE_FORA}', '${OUTRA}', 'manager', now());
    insert into public.platform_admins (user_id, granted_by, scope, mfa_required, reason)
      values ('${PLATAFORMA}', '${PLATAFORMA}', 'full', false, 'invariante 9834');
    insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted)
      values ('${SESSAO}', '${ORG}', 'campanha-9834', '\\x00'::bytea);
    insert into public.contacts (id, organization_id, display_name) values ${cada((c) => `('${c}', '${ORG}', 'Contato')`)};
    insert into public.conversations (organization_id, contact_id, channel_session_id, status, assigned_to_user_id, assigned_at)
      values ${cada((c) => `('${ORG}', '${c}', '${SESSAO}', 'claimed', '${c === CONTATO.ana ? ANA : BRUNO}', now())`)};
    insert into public.campaigns (id, organization_id, name, channel_session_id, base_legal, lia_ref)
      values ('${CAMPANHA}', '${ORG}', 'Campanha 9834', '${SESSAO}', 'legitimate_interest', 'LIA-9834');
    insert into public.campaign_recipients (organization_id, campaign_id, contact_id, recipient_address, rendered_body)
      values ${cada((c, i) => `('${ORG}', '${CAMPANHA}', '${c}', '+550000000000${i}', 'texto')`)};
    insert into public.job_queue (id, organization_id, contact_id, kind)
      values ${cada((c, i) => `('${id(61 + i)}', '${ORG}', '${c}', 'followup_turn')`)};
    insert into public.before_send_traces (organization_id, job_id, contact_id, channel_session_id, trace)
      values ${cada((c, i) => `('${ORG}', '${id(61 + i)}', '${c}', '${SESSAO}', '[]')`)};
    update public.contacts set is_personal = true, personal_owner_user_id = '${BRUNO}' where id = '${CONTATO.pessoal}';
  `);
});

describe("campaign_recipients", () => {
  it("é de manager para cima, na própria organização", () => {
    const contar = `select count(*) from (select ${COLUNAS_DAS_TELAS} from public.campaign_recipients where campaign_id = '${CAMPANHA}') x;`;
    expect([VIEWER, ANA, BRUNO, GESTORA, ADMIN, PLATAFORMA, DE_FORA].map((q) => countAs(q, contar))).toEqual([0, 0, 0, 3, 3, 3, 0]);
  });

  it.each(["recipient_address", "rendered_body", "variables"])("%s fica com o servidor", (coluna) => {
    expect(() => countAs(ADMIN, `select count(${coluna}) from public.campaign_recipients;`)).toThrow(/permission denied/);
  });
});

it("before_send_traces segue a conversa, e contato pessoal é só de quem o marcou", () => {
  const ve = (contato: string) =>
    [ANA, BRUNO, VIEWER, GESTORA, DE_FORA].map((q) =>
      countAs(q, `select count(*) from public.before_send_traces where contact_id = '${contato}';`),
    );
  expect(ve(CONTATO.ana)).toEqual([1, 0, 1, 1, 0]);
  expect(ve(CONTATO.bruno)).toEqual([0, 1, 1, 1, 0]);
  expect(ve(CONTATO.pessoal)).toEqual([0, 1, 0, 0, 0]);
});

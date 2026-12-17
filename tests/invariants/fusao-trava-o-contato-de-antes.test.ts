// @vitest-environment node
/**
 * QUEM LÊ O CONTATO ANTES DA TRAVA RECONFERE DEPOIS DELA.
 *
 * `fn_service_lock(org, contato)` é o mutex do atendimento, e a ordem única do
 * serviço é: mutex do contato, depois as linhas (#2884). Várias funções leem o
 * `contact_id` de uma linha SEM trava e só então pegam o mutex com ele. Se uma
 * fusão de fichas commita nesse meio, a leitura devolveu o contato ABSORVIDO
 * (em READ COMMITTED a fusão aberta não é visível) e o mutex que a função
 * pega é o da lápide. As linhas, que a fusão já repontou, são do contato que
 * FICA. Quando a função escreve o compromisso, o gatilho
 * `trg_meet_delivery_enqueue` pede o mutex do contato atual: linha antes do
 * mutex, a ordem inversa. Quem já segura o mutex do contato que fica e quer a
 * mesma linha fecha o ciclo, e o Postgres derruba um dos dois com 40P01.
 *
 * Três sessões de verdade, no Postgres efêmero do `pnpm test:db`:
 *   M: `fn_mesclar_contatos`, segurando as travas até o commit;
 *   F: `fn_meet_delivery_settle`, o fechamento da entrega pelo worker, que lê
 *      o contato do job sem trava enquanto M está aberta;
 *   H: `fn_appointment_change_core`, a edição do compromisso, que pega o
 *      mutex do contato que fica e depois trava o compromisso.
 */
import { spawn } from "node:child_process";
import { describe, expect, it } from "vitest";

import { lastLine, sql } from "./gov-helpers";

const CONTAINER = process.env.TEST_DB_CONTAINER;
if (!CONTAINER) {
  throw new Error(
    "TEST_DB_CONTAINER not set — run this suite via `pnpm test:db` (scripts/test-db.sh)",
  );
}

const ORG = "f05a0000-0000-4000-8000-000000000001";
const SESS = "f05a0000-0000-4000-8000-000000000002";
const FICA = "f05a0000-2222-4000-8000-000000000001";
const SAI = "f05a0000-2222-4000-8000-000000000002";
const COMPROMISSO = "f05a0000-4444-4000-8000-000000000001";
const JOB = "f05a0000-6666-4000-8000-000000000001";
const WORKER = "worker-fusao";
const CLAIM = "2026-01-01T00:00:00Z";
const USUARIO = "f05a0000-8888-4000-8000-000000000001";

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Rodada = { saida: string; erro: string; codigo: number | null };

function psql(script: string): Promise<Rodada> {
  return new Promise((resolve) => {
    const p = spawn(
      "docker",
      ["exec", "-i", CONTAINER as string, "psql", "-U", "postgres", "-d", "postgres", "-tA", "-v", "ON_ERROR_STOP=1", "-f", "-"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    let saida = "";
    let erro = "";
    p.stdout.on("data", (d: Buffer) => (saida += d.toString()));
    p.stderr.on("data", (d: Buffer) => (erro += d.toString()));
    p.on("close", (codigo) => resolve({ saida, erro, codigo }));
    p.stdin.end(script);
  });
}

const contar40p01 = (...erros: string[]) =>
  (erros.join("\n").match(/deadlock detected/g) ?? []).length;

/** O job de entrega e o compromisso nascem no contato `dono`. */
function semear(dono: string) {
  sql(`
    delete from job_queue where organization_id = '${ORG}';
    delete from calendar_appointments where organization_id = '${ORG}';
    delete from contacts where organization_id = '${ORG}';
    delete from channel_sessions where organization_id = '${ORG}';
    delete from organizations where id = '${ORG}';
    insert into organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'fusao-contato-de-antes', 'Fusão LTDA', 'Fusão');
    insert into channel_sessions (id, organization_id, webhook_secret_encrypted, waha_session_name)
      values ('${SESS}', '${ORG}', '\\x00', 'fusao-contato-de-antes');
    insert into contacts (id, organization_id, name)
      values ('${FICA}', '${ORG}', 'Ficha que fica'), ('${SAI}', '${ORG}', 'Ficha absorvida');
    insert into calendar_appointments (id, organization_id, contact_id, title, starts_at, ends_at)
      values ('${COMPROMISSO}', '${ORG}', '${dono}', 'Reunião',
              now() + interval '1 day', now() + interval '1 day 1 hour');
    insert into job_queue (id, organization_id, contact_id, kind, payload, status, locked_by, locked_at)
      values ('${JOB}', '${ORG}', '${dono}', 'transactional_delivery',
              '{"appointment_id":"${COMPROMISSO}","delivery_generation":"g1"}',
              'running', '${WORKER}', '${CLAIM}');
    update calendar_appointments
       set meeting_delivery = '{"state":"queued","generation":"g1"}', meeting_delivery_job_id = '${JOB}'
     where id = '${COMPROMISSO}';
  `);
}

/**
 * As duas fichas têm um job `running` na hora da fusão: o índice de um running
 * por contato deixa o job de entrega na absorvida, e o compromisso vai para a que fica.
 */
function semearJobPreso() {
  semear(SAI);
  sql(`
    insert into job_queue (organization_id, contact_id, kind, status, locked_by, locked_at)
      values ('${ORG}', '${FICA}', 'inbound_turn', 'running', 'outro-worker', now());
    select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]);
  `);
  expect(lastLine(sql(`select contact_id::text from job_queue where id = '${JOB}'`))).toBe(SAI);
  expect(
    lastLine(sql(`select contact_id::text from calendar_appointments where id = '${COMPROMISSO}'`)),
  ).toBe(FICA);
}

/** O fechamento do worker; `VERBOSITY verbose` põe o SQLSTATE na mensagem de erro. */
const fechamento = () =>
  `\\set VERBOSITY verbose\n` +
  `select public.fn_meet_delivery_settle('${ORG}', '${JOB}', '${WORKER}', '${CLAIM}', 'failed', null);`;

/**
 * H é a edição de compromisso de verdade (`fn_appointment_change_core`). A
 * transação só ANTECIPA as duas travas que ela pega primeiro, na ordem dela
 * (a da agenda, depois o mutex do contato que fica), e espera: a função pega as
 * duas de novo (advisory de transação é reentrante), relê o contato e trava o compromisso.
 */
const edicao = () =>
  `begin;\n` +
  `select public.fn_calendar_service_lock('${ORG}');\n` +
  `select public.fn_service_lock('${ORG}', '${FICA}');\n` +
  `select pg_sleep(1);\n` +
  `select public.fn_appointment_change_core('${ORG}', '${COMPROMISSO}',\n` +
  `  (select revision from public.calendar_appointments where id = '${COMPROMISSO}'),\n` +
  `  '{"title":"Reunião remarcada"}'::jsonb, false, null) is not null;\n` +
  `commit;`;

/** M abre (fusão ou só o mutex de quem fica), F lê no meio, H espera o mutex de quem fica. */
async function corrida(m: string) {
  const fundindo = psql(`begin;\n${m}\nselect pg_sleep(2);\ncommit;`);
  await dormir(500);
  const fechando = psql(fechamento());
  await dormir(500);
  const editando = psql(edicao());
  const [rm, rf, rh] = await Promise.all([fundindo, fechando, editando]);
  return { rm, rf, rh };
}

describe("quem lê o contato antes da trava reconfere depois dela (fusão de fichas)", () => {
  it("controle: sem fusão, o fechamento e a edição se enfileiram no mesmo mutex", async () => {
    semear(FICA);
    const { rm, rf, rh } = await corrida(`select public.fn_service_lock('${ORG}', '${FICA}');`);

    expect(contar40p01(rm.erro, rf.erro, rh.erro)).toBe(0);
    expect(rf.codigo, `o fechamento não concluiu: ${rf.erro}`).toBe(0);
    expect(rh.codigo, `a edição não concluiu: ${rh.erro}`).toBe(0);
    // O fechamento chegou a escrever o compromisso: é essa escrita que pede o mutex no gatilho.
    expect(
      lastLine(sql(`select meeting_delivery->>'state' from calendar_appointments where id = '${COMPROMISSO}'`)),
    ).toBe("failed");
  });

  it("⭐ a fusão no meio não fecha ciclo: o fechamento com o contato absorvido recusa antes de escrever no compromisso", async () => {
    semear(SAI);
    const { rm, rf, rh } = await corrida(
      `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]);`,
    );

    expect(rm.codigo, `a fusão não concluiu: ${rm.erro}`).toBe(0);
    expect(
      contar40p01(rm.erro, rf.erro, rh.erro),
      "40P01: o fechamento pegou o mutex do contato absorvido, travou o compromisso e só depois " +
        `pediu o mutex de quem fica.\nF: ${rf.erro}\nH: ${rh.erro}`,
    ).toBe(0);
    expect(rh.codigo, `a edição não concluiu: ${rh.erro}`).toBe(0);
    expect(rf.erro).toMatch(/40001: service_contact_changed/);
    // A fusão de fato repontou o job e o compromisso para quem fica.
    expect(lastLine(sql(`select contact_id::text from job_queue where id = '${JOB}'`))).toBe(FICA);
    expect(
      lastLine(sql(`select contact_id::text from calendar_appointments where id = '${COMPROMISSO}'`)),
    ).toBe(FICA);
  });

  it("⭐ o job que a fusão deixou na ficha absorvida fecha sem inverter a ordem com quem edita o compromisso", async () => {
    // As duas fichas têm um job `running` na hora da fusão: o índice de um
    // running por contato deixa o job de entrega na absorvida, e o compromisso
    // vai para a que fica. Não há corrida de leitura: o contato do job confere,
    // o do compromisso é outro, e é o dele que o gatilho de entrega pede.
    semearJobPreso();

    const editando = psql(edicao());
    await dormir(400); // a edição já segura o mutex de quem fica
    const fechando = psql(fechamento());
    const [rh, rf] = await Promise.all([editando, fechando]);

    expect(
      contar40p01(rf.erro, rh.erro),
      "40P01: o fechamento travou o compromisso com o mutex da ficha absorvida e só depois " +
        `pediu o da que fica.\nF: ${rf.erro}\nH: ${rh.erro}`,
    ).toBe(0);
    expect(rh.codigo, `a edição não concluiu: ${rh.erro}`).toBe(0);
    expect(rf.codigo, `o fechamento não concluiu: ${rf.erro}`).toBe(0);
    expect(rf.saida.trim()).toBe("t");
    expect(
      lastLine(sql(`select meeting_delivery->>'state' from calendar_appointments where id = '${COMPROMISSO}'`)),
    ).toBe("failed");
  });

  it("⭐ a fusão no meio com o job ficando na ficha absorvida: o compromisso mudou de ficha e o fechamento recusa", async () => {
    // O fechamento lê os dois contatos com a fusão aberta (os dois ainda na
    // absorvida) e trava só o mutex dela. A fusão deixa o job na absorvida
    // (a que fica também tem um running) e leva o compromisso. O job confere;
    // é a reconferência do COMPROMISSO que impede travar a linha com o mutex errado.
    semear(SAI);
    sql(`
      insert into job_queue (organization_id, contact_id, kind, status, locked_by, locked_at)
        values ('${ORG}', '${FICA}', 'inbound_turn', 'running', 'outro-worker', now());
    `);
    const { rm, rf, rh } = await corrida(
      `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]);`,
    );

    expect(rm.codigo, `a fusão não concluiu: ${rm.erro}`).toBe(0);
    expect(lastLine(sql(`select contact_id::text from job_queue where id = '${JOB}'`))).toBe(SAI);
    expect(
      contar40p01(rm.erro, rf.erro, rh.erro),
      `40P01 com o job preso na ficha absorvida.\nF: ${rf.erro}\nH: ${rh.erro}`,
    ).toBe(0);
    expect(rh.codigo, `a edição não concluiu: ${rh.erro}`).toBe(0);
    expect(rf.erro).toMatch(/40001: service_contact_changed/);
  });

  it("os dois mutexes vêm na ordem da fusão: o fechamento e uma fusão repetida das mesmas fichas não fecham ciclo", async () => {
    // A fusão trava os mutexes em ordem de id (FICA < SAI aqui). O fechamento do
    // job preso trava os mesmos dois; em ordem inversa, ele seguraria SAI esperando
    // FICA enquanto a fusão repetida (a mesma junção enviada de novo) segura FICA
    // esperando SAI. Alguém segura SAI no começo para os dois chegarem à fila juntos.
    semearJobPreso();
    const segurando = psql(
      `begin;\nselect public.fn_service_lock('${ORG}', '${SAI}');\nselect pg_sleep(1);\ncommit;`,
    );
    await dormir(200);
    const fechando = psql(fechamento());
    await dormir(200);
    const fundindoDeNovo = psql(
      `select public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]);`,
    );
    const [rs, rf, rm] = await Promise.all([segurando, fechando, fundindoDeNovo]);

    expect(rs.codigo, rs.erro).toBe(0);
    expect(
      contar40p01(rf.erro, rm.erro),
      `40P01 entre o fechamento e a fusão repetida.\nF: ${rf.erro}\nM: ${rm.erro}`,
    ).toBe(0);
    expect(rf.codigo, `o fechamento não concluiu: ${rf.erro}`).toBe(0);
    // A fusão repetida trava os mesmos mutexes e só então vê que a ficha já foi absorvida.
    expect(rm.erro).toMatch(/contato_secundario_indisponivel/);
  });

  // Quem CANCELA o compromisso trava o compromisso e depois o job: o gatilho de
  // entrega falha o job da entrega ao ver o compromisso cancelado. Por isso a
  // conferência do contato vem antes de o fechamento travar qualquer linha; se
  // viesse depois do `for update`, o fechamento já estaria com o job na mão
  // esperando o compromisso.
  for (const preso of [false, true]) {
    it(`a fusão no meio e quem cancela o compromisso não fecham ciclo (job ${preso ? "fica na ficha absorvida" : "vai junto"})`, async () => {
      semear(SAI);
      if (preso)
        sql(`
          insert into job_queue (organization_id, contact_id, kind, status, locked_by, locked_at)
            values ('${ORG}', '${FICA}', 'inbound_turn', 'running', 'outro-worker', now());
        `);
      const fundindo = psql(
        `begin;\nselect public.fn_mesclar_contatos('${ORG}', '${FICA}', array['${SAI}']::uuid[]);\nselect pg_sleep(2);\ncommit;`,
      );
      await dormir(300);
      // Alguém entra na fila do mutex da absorvida antes do fechamento e o
      // segura um pouco depois da fusão: assim quem cancela trava o compromisso
      // antes de o fechamento chegar às linhas.
      const segurando = psql(
        `begin;\nselect public.fn_service_lock('${ORG}', '${SAI}');\nselect pg_sleep(0.7);\ncommit;`,
      );
      await dormir(200);
      const fechando = psql(fechamento());
      await dormir(200);
      // `fn_appointment_change_core` cancelando; a transação antecipa as três
      // travas que ela pega primeiro (agenda, mutex de quem fica, o compromisso).
      const cancelando = psql(
        `begin;\n` +
          `select public.fn_calendar_service_lock('${ORG}');\n` +
          `select public.fn_service_lock('${ORG}', '${FICA}');\n` +
          `select 1 from public.calendar_appointments where id = '${COMPROMISSO}' for update;\n` +
          `select pg_sleep(1);\n` +
          `select public.fn_appointment_change_core('${ORG}', '${COMPROMISSO}',\n` +
          `  (select revision from public.calendar_appointments where id = '${COMPROMISSO}'),\n` +
          `  '{"status":"cancelled"}'::jsonb, false, null)->>'status';\n` +
          `commit;`,
      );
      const [rm, rs, rf, rc] = await Promise.all([fundindo, segurando, fechando, cancelando]);

      expect(rm.codigo, `a fusão não concluiu: ${rm.erro}`).toBe(0);
      expect(rs.codigo, rs.erro).toBe(0);
      expect(
        contar40p01(rf.erro, rc.erro),
        `40P01 entre o fechamento e o cancelamento.\nF: ${rf.erro}\nC: ${rc.erro}`,
      ).toBe(0);
      expect(rc.codigo, `o cancelamento não concluiu: ${rc.erro}`).toBe(0);
      expect(rc.saida).toMatch(/cancelled/);
      expect(rf.erro).toMatch(/40001: service_contact_changed/);
    });
  }

  it("quem troca o contato do compromisso direto pela API não fecha ciclo com o fechamento", async () => {
    // Um usuário logado pode trocar o `contact_id` de um compromisso comum pela
    // API (a política de UPDATE deixa), sem o mutex do contato antigo. O
    // fechamento passa na conferência de antes, trava o job e espera essa linha;
    // ela chega com outro contato, e é a conferência depois do `for update` que
    // impede o gatilho de entrega de pedir esse mutex com a linha na mão.
    semear(SAI);
    sql(`
      insert into auth.users (id, email) values ('${USUARIO}', 'fusao-contato@invariant.test') on conflict do nothing;
      insert into user_organizations (user_id, organization_id, role, accepted_at)
        values ('${USUARIO}', '${ORG}', 'admin', now()) on conflict do nothing;
    `);
    const trocando = psql(
      `begin;\n` +
        `set local role authenticated;\n` +
        `select set_config('request.jwt.claims', '{"sub":"${USUARIO}","role":"authenticated","aal":"aal2"}', true);\n` +
        `update public.calendar_appointments set contact_id = '${FICA}' where id = '${COMPROMISSO}';\n` +
        `select pg_sleep(1);\n` +
        `commit;`,
    );
    await dormir(300);
    const fechando = psql(fechamento());
    await dormir(300);
    const editando = psql(
      `begin;\n` +
        `select public.fn_calendar_service_lock('${ORG}');\n` +
        `select public.fn_service_lock('${ORG}', '${FICA}');\n` +
        `select 1 from public.calendar_appointments where id = '${COMPROMISSO}' for update;\n` +
        `select pg_sleep(0.5);\n` +
        `select public.fn_appointment_change_core('${ORG}', '${COMPROMISSO}',\n` +
        `  (select revision from public.calendar_appointments where id = '${COMPROMISSO}'),\n` +
        `  '{"title":"Reunião remarcada"}'::jsonb, false, null) is not null;\n` +
        `commit;`,
    );
    const [ru, rf, rh] = await Promise.all([trocando, fechando, editando]);

    expect(ru.codigo, `a troca direta não concluiu: ${ru.erro}`).toBe(0);
    expect(
      contar40p01(ru.erro, rf.erro, rh.erro),
      `40P01 com a troca direta de contato.\nF: ${rf.erro}\nH: ${rh.erro}`,
    ).toBe(0);
    expect(rh.codigo, `a edição não concluiu: ${rh.erro}`).toBe(0);
    expect(rf.erro).toMatch(/40001: service_contact_changed/);
  });

  it("o job que some enquanto o fechamento espera a trava devolve false, sem erro", async () => {
    semear(SAI);
    // Quem segura o mutex apaga o job; o fechamento ainda o viu sem trava e espera.
    const apagando = psql(
      `begin;\n` +
        `select public.fn_service_lock('${ORG}', '${SAI}');\n` +
        `update public.calendar_appointments set meeting_delivery_job_id = null where id = '${COMPROMISSO}';\n` +
        `delete from public.job_queue where id = '${JOB}';\n` +
        `select pg_sleep(1);\n` +
        `commit;`,
    );
    await dormir(300);
    const fechando = psql(fechamento());
    const [ra, rf] = await Promise.all([apagando, fechando]);

    expect(ra.codigo, `quem apaga o job não concluiu: ${ra.erro}`).toBe(0);
    expect(rf.codigo, `o fechamento falhou em vez de devolver false: ${rf.erro}`).toBe(0);
    expect(rf.saida.trim()).toBe("f");
  });
});

// @vitest-environment node
/**
 * UPDATE DIRETO NO COMPROMISSO NÃO FECHA CICLO COM A EDIÇÃO (#6302, parte 1).
 *
 * A ordem do serviço é: mutex do contato (`fn_service_lock`), depois as linhas.
 * `fn_appointment_change_core` segue essa ordem. O gatilho `trg_meet_delivery_enqueue`
 * (AFTER INSERT OR UPDATE, sem filtro de coluna) roda com a linha do compromisso já
 * travada pelo UPDATE e pedia o mutex do contato em TODO update. Um update direto na
 * tabela (o carimbo do cron de lembrete, um título trocado pela API) contra a edição do
 * mesmo compromisso fechava o ciclo, e o Postgres derrubava uma das duas com 40P01.
 *
 * A 9724 tira o mutex do update que não cai em ramo nenhum do gatilho e o mantém, logo
 * antes da escrita, nos ramos que escrevem fora da linha (job, aviso, a própria linha).
 *
 * Sessões `psql` de verdade no Postgres do `pnpm test:db`. A intercalação é forçada
 * com `pg_sleep`, no molde de `fusao-trava-o-contato-de-antes.test.ts`:
 *   H: a edição de verdade (`fn_appointment_change_core`). A transação só antecipa as
 *      duas travas que a função pega primeiro, na ordem dela, e espera; as advisory de
 *      transação são reentrantes, então a função as pega de novo e segue até o
 *      `for update` na linha.
 *   U: o update direto, 0,4 s depois.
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

const ORG = "f05b0000-0000-4000-8000-000000000001";
const CONTATO = "f05b0000-2222-4000-8000-000000000001";
const COMPROMISSO = "f05b0000-4444-4000-8000-000000000001";
const JOB = "f05b0000-6666-4000-8000-000000000001";
const GERENTE = "f05b0000-8888-4000-8000-000000000001";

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
    p.stdin.end(`\\set VERBOSITY verbose\n${script}`);
  });
}

const contar40p01 = (...erros: string[]) =>
  (erros.join("\n").match(/deadlock detected/g) ?? []).length;

/** Compromisso comum (sem ocorrência de serviço) de um contato; o gerente da org pode editá-lo. */
function semear() {
  sql(`
    delete from calendar_appointments where organization_id = '${ORG}';
    delete from job_queue where organization_id = '${ORG}';
    delete from agent_inbox_items where organization_id = '${ORG}';
    delete from user_organizations where organization_id = '${ORG}';
    delete from contacts where organization_id = '${ORG}';
    delete from organizations where id = '${ORG}';
    insert into organizations (id, slug, legal_name, display_name)
      values ('${ORG}', 'update-direto-no-compromisso', 'Agenda LTDA', 'Agenda');
    insert into contacts (id, organization_id, name) values ('${CONTATO}', '${ORG}', 'Cliente');
    insert into auth.users (id, email) values ('${GERENTE}', 'gerente-6302@invariant.test')
      on conflict do nothing;
    insert into user_organizations (user_id, organization_id, role, accepted_at)
      values ('${GERENTE}', '${ORG}', 'manager', now());
    insert into calendar_appointments (id, organization_id, contact_id, title, starts_at, ends_at)
      values ('${COMPROMISSO}', '${ORG}', '${CONTATO}', 'Reunião',
              now() + interval '1 day', now() + interval '1 day 1 hour');
  `);
}

/** H: a edição do compromisso, segurando as duas travas dela por 1 s antes de travar a linha. */
const edicao = () =>
  `begin;\n` +
  `select public.fn_calendar_service_lock('${ORG}');\n` +
  `select public.fn_service_lock('${ORG}', '${CONTATO}');\n` +
  `select pg_sleep(1);\n` +
  `select public.fn_appointment_change_core('${ORG}', '${COMPROMISSO}',\n` +
  `  (select revision from public.calendar_appointments where id = '${COMPROMISSO}'),\n` +
  `  '{"title":"Reunião remarcada"}'::jsonb, false, null) is not null;\n` +
  `commit;`;

/** O carimbo do cron de lembrete (`app/api/v1/cron/agenda-reminder/route.ts`), com o papel de serviço. */
const carimboDoLembrete = () =>
  `begin;\nset local role service_role;\n` +
  `update public.calendar_appointments set reminder_sent_at = now(), reminder_sent_offsets_minutes = array[60]\n` +
  ` where id = '${COMPROMISSO}' and organization_id = '${ORG}';\ncommit;`;

/** O gerente da org troca o título direto na tabela, pela API, com a sessão dele. */
const tituloPelaApi = () =>
  `begin;\nset local role authenticated;\n` +
  `select set_config('request.jwt.claims', '{"sub":"${GERENTE}","role":"authenticated","aal":"aal2"}', true);\n` +
  `update public.calendar_appointments set title = 'Pela API' where id = '${COMPROMISSO}' returning 1;\ncommit;`;

async function corrida(direto: string) {
  const editando = psql(edicao());
  await dormir(400);
  const atualizando = psql(direto);
  const [h, u] = await Promise.all([editando, atualizando]);
  return { h, u };
}

describe("update direto no compromisso × edição do mesmo compromisso", () => {
  for (const [nome, direto] of [
    ["carimbo do lembrete", carimboDoLembrete],
    ["título pela API", tituloPelaApi],
  ] as const) {
    it(`controle: ${nome} sozinho conclui`, async () => {
      semear();
      const u = await psql(direto());
      expect(u.codigo, u.erro).toBe(0);
    });

    it(`${nome} e a edição concluem os dois, sem 40P01`, async () => {
      semear();
      const { h, u } = await corrida(direto());
      expect(contar40p01(h.erro, u.erro), `${h.erro}\n${u.erro}`).toBe(0);
      expect(h.codigo, h.erro).toBe(0);
      expect(u.codigo, u.erro).toBe(0);
      // U não espera mais o mutex: conclui antes, e a edição, que chega à linha depois, fica por último.
      expect(
        lastLine(sql(`select title from calendar_appointments where id = '${COMPROMISSO}'`)),
      ).toBe("Reunião remarcada");
    });
  }
});

/**
 * Os ramos que escrevem continuam pegando o mutex do contato antes da escrita (0226/0229).
 * X segura o mutex por 1,5 s e anota a hora logo antes do commit; U, 0,3 s depois, faz um
 * update que cai no ramo e anota a hora depois dele. Quem pede o mutex termina depois de X;
 * quem não pede termina antes.
 */
async function terminaDepoisDoMutex(updateDoU: string) {
  const segurando = psql(
    `begin;\nselect public.fn_service_lock('${ORG}', '${CONTATO}');\nselect pg_sleep(1.5);\n` +
      `select 'x:' || extract(epoch from clock_timestamp());\ncommit;`,
  );
  await dormir(300);
  const atualizando = psql(
    `begin;\n${updateDoU}\nselect 'u:' || extract(epoch from clock_timestamp());\ncommit;`,
  );
  const [x, u] = await Promise.all([segurando, atualizando]);
  expect(x.codigo, x.erro).toBe(0);
  expect(u.codigo, u.erro).toBe(0);
  const hora = (r: Rodada, p: string) =>
    Number(r.saida.split("\n").find((l) => l.startsWith(p))?.slice(p.length));
  return hora(u, "u:") > hora(x, "x:");
}

describe("o gatilho pede o mutex só quando escreve fora da linha", () => {
  it("update que não cai em ramo nenhum não espera o mutex", async () => {
    semear();
    expect(
      await terminaDepoisDoMutex(
        `update public.calendar_appointments set title = 'x' where id = '${COMPROMISSO}';`,
      ),
    ).toBe(false);
  });

  it("entrega bloqueada com job apontado: espera o mutex e derruba o job", async () => {
    semear();
    sql(`
      insert into job_queue (id, organization_id, contact_id, kind, payload, status)
        values ('${JOB}', '${ORG}', '${CONTATO}', 'transactional_delivery', '{}', 'pending');
      update calendar_appointments set meeting_delivery_job_id = '${JOB}' where id = '${COMPROMISSO}';
    `);
    expect(
      await terminaDepoisDoMutex(
        `update public.calendar_appointments set meeting_delivery = '{"state":"blocked"}' where id = '${COMPROMISSO}';`,
      ),
    ).toBe(true);
    expect(lastLine(sql(`select status from job_queue where id = '${JOB}'`))).toBe("failed");
  });

  it("entrega bloqueada sem job apontado: não espera o mutex", async () => {
    semear();
    expect(
      await terminaDepoisDoMutex(
        `update public.calendar_appointments set meeting_delivery = '{"state":"blocked"}' where id = '${COMPROMISSO}';`,
      ),
    ).toBe(false);
  });

  it("link que falhou: espera o mutex e abre o aviso", async () => {
    semear();
    // Só reunião no Meet tem link para falhar: fora dele, `fn_meet_stamp` derruba o estado do link.
    sql(`update calendar_appointments set location_kind = 'google_meet' where id = '${COMPROMISSO}'`);
    expect(
      await terminaDepoisDoMutex(
        `update public.calendar_appointments set meeting_state = 'failed' where id = '${COMPROMISSO}';`,
      ),
    ).toBe(true);
    expect(
      lastLine(
        sql(`select count(*) from agent_inbox_items where organization_id = '${ORG}' and ref_id = '${COMPROMISSO}'`),
      ),
    ).not.toBe("0");
  });

  it("entrega esperando o link: espera o mutex antes de conferir a fronteira", async () => {
    semear();
    expect(
      await terminaDepoisDoMutex(
        `update public.calendar_appointments set meeting_delivery = '{"state":"waiting_for_link"}' where id = '${COMPROMISSO}';`,
      ),
    ).toBe(true);
    // Sem fronteira de atendimento no pedido, a conferência o marca como vencido.
    expect(
      lastLine(sql(`select meeting_delivery->>'state' from calendar_appointments where id = '${COMPROMISSO}'`)),
    ).toBe("stale");
  });
});

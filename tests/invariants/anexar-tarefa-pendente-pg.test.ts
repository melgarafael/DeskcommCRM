import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

/**
 * #5357 — anexar à tarefa pendente, contra Postgres de verdade.
 *
 * O teste unitário (`lib/automation/actions/anexar-tarefa-pendente.test.ts`)
 * usa um banco falso que aceita qualquer SQL: com ele verde, o UPDATE do anexo
 * falhava em TODA chamada real ("could not determine data type of parameter
 * $3" — `concat_ws` é variádico e não tipa o parâmetro). Aqui o SQL roda no
 * banco, e a trava por `lead_id` é posta à prova com pedidos simultâneos:
 * sem ela, 8 pedidos criaram 4 e 5 tarefas em duas rodadas medidas.
 */
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/web_push", () => ({
  enviarPushAoUsuario: vi.fn(async () => undefined),
}));

if (!process.env.TEST_DB_PORT) throw new Error("TEST_DB_PORT ausente — execute pnpm test:db");
const URL_DO_BANCO = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
// O caminho do anexo abre a transação no pool do processo (`getRequestPool`).
process.env.SUPABASE_DB_URL = URL_DO_BANCO;

import { criarPorta } from "@/lib/db";
import { criarTarefaInterna, type AtribuicaoDaTarefa } from "@/lib/tarefas/criar-tarefa";

const pool = new Pool({ connectionString: URL_DO_BANCO, max: 4 });
const db = criarPorta(pool);

afterAll(async () => {
  await pool.end();
});

const ORG_A = "e5357000-0000-4000-8000-00000000000a";
const ORG_B = "e5357000-0000-4000-8000-00000000000b";
const DONO_A = "e5357000-0000-4000-8000-000000000101";
const DONO_B = "e5357000-0000-4000-8000-000000000102";
const FUNIL_A = "e5357000-0000-4000-8000-000000000301";
const ETAPA_A = "e5357000-0000-4000-8000-000000000302";
const FUNIL_B = "e5357000-0000-4000-8000-000000000311";
const ETAPA_B = "e5357000-0000-4000-8000-000000000312";
const CONTATO_A = "e5357000-0000-4000-8000-000000000401";
const LEAD_CORRIDA = "e5357000-0000-4000-8000-000000000501";
const LEAD_COM_PLANO = "e5357000-0000-4000-8000-000000000502";
const LEAD_B = "e5357000-0000-4000-8000-000000000503";

beforeAll(async () => {
  await pool.query(
    `insert into organizations (id, slug, legal_name, display_name) values
       ($1, 'anexar-5357-a', 'Org A', 'Org A'), ($2, 'anexar-5357-b', 'Org B', 'Org B')`,
    [ORG_A, ORG_B],
  );
  await pool.query(
    `insert into auth.users (id, email) values
       ($1, 'anexar-5357-a@invariant.test'), ($2, 'anexar-5357-b@invariant.test')`,
    [DONO_A, DONO_B],
  );
  await pool.query(
    `insert into user_organizations (user_id, organization_id, role, accepted_at) values
       ($1, $2, 'manager', now()), ($3, $4, 'manager', now())`,
    [DONO_A, ORG_A, DONO_B, ORG_B],
  );
  await pool.query(
    `insert into crm_pipelines (id, organization_id, name, slug) values
       ($1, $2, 'Funil A', 'anexar-5357-a'), ($3, $4, 'Funil B', 'anexar-5357-b')`,
    [FUNIL_A, ORG_A, FUNIL_B, ORG_B],
  );
  await pool.query(
    `insert into crm_stages (id, organization_id, pipeline_id, name, slug, position) values
       ($1, $2, $3, 'Entrada', 'entrada-5357-a', 1000), ($4, $5, $6, 'Entrada', 'entrada-5357-b', 1000)`,
    [ETAPA_A, ORG_A, FUNIL_A, ETAPA_B, ORG_B, FUNIL_B],
  );
  await pool.query(`insert into contacts (id, organization_id, name) values ($1, $2, 'Ana')`, [
    CONTATO_A,
    ORG_A,
  ]);
  await pool.query(
    `insert into crm_leads (id, organization_id, pipeline_id, stage_id, contact_id, title, owner_user_id) values
       ($1, $2, $3, $4, $5, 'Corrida', $6),
       ($7, $2, $3, $4, $5, 'Com plano', $6),
       ($8, $9, $10, $11, null, 'Da B', $12)`,
    [LEAD_CORRIDA, ORG_A, FUNIL_A, ETAPA_A, CONTATO_A, DONO_A, LEAD_COM_PLANO, LEAD_B, ORG_B, FUNIL_B, ETAPA_B, DONO_B],
  );
});

function pedir(
  organizationId: string,
  leadId: string | null,
  n: number,
  opcoes: { contactId?: string; atribuirA?: AtribuicaoDaTarefa } = {},
) {
  return criarTarefaInterna(db, {
    organizationId,
    titulo: `Origem ${n}`,
    venceEmDias: n,
    atribuirA: opcoes.atribuirA ?? "dono_do_lead",
    prioridade: "medium",
    leadId,
    contactId: opcoes.contactId ?? null,
    descricao: "Regra: anexar",
    origem: `automation:regra-${n}`,
    anexarAoTarefaPendente: true,
  });
}

async function tarefasDoNegocio(leadId: string) {
  const { rows } = await pool.query<{ description: string | null }>(
    `select description from crm_tasks where lead_id = $1`,
    [leadId],
  );
  return rows;
}

describe("#5357 — anexar à tarefa pendente (Postgres real)", () => {
  it("⭐ 8 pedidos simultâneos no mesmo negócio viram 1 tarefa e 7 anexos", async () => {
    const resultados = await Promise.all(
      Array.from({ length: 8 }, (_, i) => pedir(ORG_A, LEAD_CORRIDA, i + 1)),
    );

    expect(resultados.filter((r) => !r.ok)).toEqual([]);
    expect(resultados.filter((r) => r.ok && r.anexada)).toHaveLength(7);
    const linhas = await tarefasDoNegocio(LEAD_CORRIDA);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.description!.split("automation:regra-").length - 1).toBe(7);
  });

  it("item de plano pendente não recebe anexo: nasce a tarefa avulsa", async () => {
    await pool.query(
      `insert into crm_tasks (organization_id, title, status, lead_id, plan_id, plan_step)
       values ($1, 'Passo do plano', 'pending', $2, 'plano-x', 1)`,
      [ORG_A, LEAD_COM_PLANO],
    );

    const resultado = await pedir(ORG_A, LEAD_COM_PLANO, 1);

    expect(resultado).toMatchObject({ ok: true });
    expect(resultado.ok && resultado.anexada).toBeFalsy();
    expect(await tarefasDoNegocio(LEAD_COM_PLANO)).toHaveLength(2);
  });

  it("sem negócio (só contato) a opção não anexa: cada pedido cria a sua", async () => {
    const atribuirA = { usuario_id: DONO_A };
    const primeiro = await pedir(ORG_A, null, 1, { contactId: CONTATO_A, atribuirA });
    const segundo = await pedir(ORG_A, null, 2, { contactId: CONTATO_A, atribuirA });

    expect(primeiro.ok && !primeiro.anexada).toBe(true);
    expect(segundo.ok && !segundo.anexada).toBe(true);
    expect(primeiro.ok && segundo.ok && primeiro.tarefa_id !== segundo.tarefa_id).toBe(true);
  });

  it("negócio de outra organização: nem anexa nem cria na pendente dela", async () => {
    await pool.query(
      `insert into crm_tasks (organization_id, title, status, lead_id) values ($1, 'Pendente da B', 'pending', $2)`,
      [ORG_B, LEAD_B],
    );

    const resultado = await pedir(ORG_A, LEAD_B, 1);

    expect(resultado).toEqual({ ok: false, codigo: "sem_alvo" });
    expect(await tarefasDoNegocio(LEAD_B)).toEqual([{ description: null }]);
  });
});

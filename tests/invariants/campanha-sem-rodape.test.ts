/**
 * A CAMPANHA PODE SAIR SEM A FRASE DE SAÍDA (#5819) — e só quando o dono pede.
 *
 * O que só o Postgres real prova: a coluna nova nasce `false` para toda campanha
 * que já existia, a migration 9778 reaplica sem erro, a opção viaja do schema
 * até a coluna no salvar, e os controles do envio (contagem de mensagens,
 * reserva da saída, detecção de PARAR/SAIR) continuam valendo. A montagem da
 * mensagem é a mesma que o worker usa (`saida-da-abordagem.ts` + `context.ts`),
 * lida da linha que o banco devolveu.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ehPedidoDeOptOut } from "@/lib/opt-out/deteccao";
import { prospectingConversationContext } from "@/lib/prospecting/context";
import { entradasDaAbordagem } from "@/lib/prospecting/estrategia-site";
import { campaignConfigSchema, semRodape, type Prospect } from "@/lib/prospecting/schema";
import { contarEnvioAutomatico } from "@/lib/prospecting/saida-configuravel";
import { activateCampaign } from "@/lib/prospecting/store";
import {
  criarFixtureDeOfertas,
  limparFixtureDeOfertas,
  type FixtureDeOfertas,
} from "../support/prospeccao-ofertas-fixture";

if (!process.env.TEST_DB_CONTAINER) throw new Error("Esta prova exige o Postgres efêmero de test:db.");

const RAIZ = path.resolve(__dirname, "../..");
const pool = new pg.Pool({
  host: "127.0.0.1",
  port: Number(process.env.TEST_DB_PORT ?? 54329),
  user: "postgres",
  password: "postgres",
  database: "postgres",
  max: 2,
  statement_timeout: 5000,
});

const orgs: string[] = [];
let desligada: FixtureDeOfertas;
let ligada: FixtureDeOfertas;
let existente: FixtureDeOfertas;

const FONTE: Prospect = {
  key: "5819-empresa",
  name: "Padaria do Zé",
  phone: "+5511999990000",
  website: null,
  category: "Padaria",
  address: "Rua A, 10",
  maps_url: null,
  rating: 4.8,
  reviews: 120,
  emails: [],
  socials: [],
};

async function novaOrg(slug: string): Promise<string> {
  const id = randomUUID();
  await pool.query(
    "insert into organizations(id,slug,legal_name,display_name) values($1,$2,'Prova 5819','Prova 5819')",
    [id, `${slug}-${id}`],
  );
  orgs.push(id);
  return id;
}

async function ajustarConfig(f: FixtureDeOfertas, patch: Record<string, unknown>): Promise<void> {
  await pool.query(
    "update prospecting_campaigns set config = coalesce(config, '{}'::jsonb) || $3::jsonb where organization_id=$1 and id=$2",
    [f.org, f.campaign, JSON.stringify(patch)],
  );
}

async function zerarSaida(f: FixtureDeOfertas): Promise<void> {
  await pool.query(
    "update prospecting_candidates set exit_offered_at=null, automatic_sends=1, status='sent' where organization_id=$1 and id=$2",
    [f.org, f.candidate],
  );
}

async function lerCampanha(f: FixtureDeOfertas) {
  const { rows } = await pool.query<{ config: unknown; sem_rodape: boolean }>(
    "select config, sem_rodape from prospecting_campaigns where organization_id=$1 and id=$2",
    [f.org, f.campaign],
  );
  return rows[0]!;
}

async function marcarSemRodape(f: FixtureDeOfertas): Promise<void> {
  await pool.query(
    "update prospecting_campaigns set sem_rodape=true where organization_id=$1 and id=$2",
    [f.org, f.campaign],
  );
}

async function helpers() {
  return import("@/lib/prospecting/saida-da-abordagem");
}

beforeAll(async () => {
  desligada = await criarFixtureDeOfertas(pool, await novaOrg("sem-rodape-off"));
  ligada = await criarFixtureDeOfertas(pool, await novaOrg("sem-rodape-on"));
  existente = await criarFixtureDeOfertas(pool, await novaOrg("sem-rodape-existente"));
  // OFF: a opção desligada (o padrão) com a saída atrasada para a 2ª mensagem.
  await ajustarConfig(desligada, { exit_offer: "second_message", sem_rodape: false });
  // ON: a opção ligada; a coluna é marcada no teste para o cenário antigo não
  // esconder a ausência dela no head.
  await ajustarConfig(ligada, { exit_offer: "second_message", sem_rodape: true });
  // EXISTENTE: configuração de antes da chave existir (sem `sem_rodape`).
  await zerarSaida(desligada);
  await zerarSaida(ligada);
  await zerarSaida(existente);
});

afterAll(async () => {
  try {
    for (const f of [desligada, ligada, existente]) if (f) await limparFixtureDeOfertas(pool, f);
    for (const org of orgs.reverse()) await pool.query("delete from organizations where id=$1", [org]);
  } finally {
    await pool.end();
  }
});

describe("migration 9778: coluna sem_rodape na tabela da campanha", () => {
  it("existe uma migration 9778 com cabeçalho manifest e o bloco reaplica sem erro", async () => {
    const dir = path.join(RAIZ, "supabase/migrations");
    const arquivos = readdirSync(dir).filter((f) => /_9778_/.test(f) && f.endsWith(".sql"));
    expect(arquivos).toHaveLength(1);
    const sql = readFileSync(path.join(dir, arquivos[0]!), "utf8");
    expect(sql).toMatch(/^-- manifest: .+/m);
    await expect(pool.query(sql)).resolves.toBeDefined();
    await expect(pool.query(sql)).resolves.toBeDefined();
  });

  it("nasce boolean, not null, com default false (preserva o comportamento atual)", async () => {
    const { rows } = await pool.query<{
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `select data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema='public' and table_name='prospecting_campaigns' and column_name='sem_rodape'`,
    );
    expect(rows[0]).toEqual({
      data_type: "boolean",
      is_nullable: "NO",
      column_default: "false",
    });
  });
});

describe("opção desligada (default, inclusive campanha existente): saída exigida como hoje", () => {
  it("campanha existente nasce com sem_rodape=false e a 1ª mensagem leva a frase", async () => {
    const linha = await lerCampanha(existente);
    expect(linha.sem_rodape).toBe(false);
    const config = campaignConfigSchema.parse(linha.config);
    expect(config.sem_rodape).toBeUndefined();
    expect(semRodape(config)).toBe(false);
    const { corpoDaPrimeiraMensagem } = await helpers();
    const corpo = corpoDaPrimeiraMensagem("Oi, tudo bem?", config, "pt-BR");
    expect(corpo).toContain("Oi, tudo bem?");
    expect(corpo).toContain("PARAR");
  });

  it("com exit_offer=second_message a abertura continua só cumprimentando", async () => {
    const linha = await lerCampanha(desligada);
    expect(linha.sem_rodape).toBe(false);
    const config = campaignConfigSchema.parse(linha.config);
    const { aberturaSoCumprimenta, corpoDaPrimeiraMensagem } = await helpers();
    expect(aberturaSoCumprimenta(config)).toBe(true);
    expect(corpoDaPrimeiraMensagem("Oi, tudo bem?", config, "pt-BR")).toBe("Oi, tudo bem?");
    const { instrucao } = entradasDaAbordagem({ config, data: FONTE, site: null, estrategia: null });
    expect(instrucao).toContain("só cumprimenta");
    const contexto = await prospectingConversationContext(pool, desligada.org, desligada.conversation);
    expect(contexto).toContain("Antes da mensagem que leva a instrução de saída");
  });
});

describe("opção ligada e salva sem rodapé: a montagem não recebe a frase", () => {
  it("a mensagem, a abertura e o contexto não entregam PARAR", async () => {
    await marcarSemRodape(ligada);
    const linha = await lerCampanha(ligada);
    expect(linha.sem_rodape).toBe(true);
    const config = campaignConfigSchema.parse(linha.config);
    expect(config.sem_rodape).toBe(true);
    expect(semRodape(config)).toBe(true);
    const { aberturaSoCumprimenta, corpoDaPrimeiraMensagem, saidaVaiNaPrimeiraMensagem } = await helpers();
    expect(saidaVaiNaPrimeiraMensagem(config)).toBe(false);
    expect(aberturaSoCumprimenta(config)).toBe(false);
    expect(corpoDaPrimeiraMensagem("Oi, tudo bem?", config, "pt-BR")).toBe("Oi, tudo bem?");
    const { instrucao } = entradasDaAbordagem({ config, data: FONTE, site: null, estrategia: null });
    expect(instrucao).not.toContain("só cumprimenta");
    const contexto = await prospectingConversationContext(pool, ligada.org, ligada.conversation);
    expect(contexto).not.toContain("Antes da mensagem que leva a instrução de saída");
  });

  it("o salvar (activateCampaign) grava sem_rodape=true na coluna e no config", async () => {
    const { rows } = await pool.query<{ config: Record<string, unknown>; pipeline_id?: string }>(
      "select config from prospecting_campaigns where organization_id=$1 and id=$2",
      [ligada.org, ligada.campaign],
    );
    const base = rows[0]!.config;
    // Agente publicado próprio desta prova, já com a ferramenta que `validateConfig`
    // exige (a versão publicada é imutável de propósito; não se altera fixture alheia).
    const agente = randomUUID();
    const versao = randomUUID();
    await pool.query(
      "insert into ai_agents(id,organization_id,name,system_prompt,operation_mode,priority) values($1,$2,'Agente 5819','Responda com fatos confirmados.','automatic',100)",
      [agente, ligada.org],
    );
    await pool.query(
      "insert into ai_agent_versions(id,organization_id,agent_id,version_number,system_prompt,provider,model,channel_session_id,status,tool_ids,pipeline_ids) values($1,$2,$3,1,'Responda com fatos confirmados.','anthropic','test-model',$4,'published',array['crm_move_lead_stage'],array[$5::uuid])",
      [versao, ligada.org, agente, ligada.channel, ligada.pipeline],
    );
    await pool.query("update ai_agents set published_version_id=$1 where organization_id=$2 and id=$3", [
      versao,
      ligada.org,
      agente,
    ]);
    const draft = randomUUID();
    await pool.query(
      "insert into prospecting_campaigns(id,organization_id,request_id,name,search,config,status,search_status) values($1,$2,$3,$4,$5::jsonb,$6::jsonb,'draft','succeeded')",
      [
        draft,
        ligada.org,
        randomUUID(),
        "Rascunho sem rodapé",
        JSON.stringify({ niche: "Padarias", location: "Sorocaba, SP" }),
        JSON.stringify({ ...base, agent_id: agente, sem_rodape: true }),
      ],
    );
    try {
      await activateCampaign(pool, {} as never, ligada.org, draft, {
        ...campaignConfigSchema.parse({ ...base, agent_id: agente, sem_rodape: true }),
      });
      const { rows: salva } = await pool.query<{ sem_rodape: boolean; config: Record<string, unknown> }>(
        "select sem_rodape, config from prospecting_campaigns where organization_id=$1 and id=$2",
        [ligada.org, draft],
      );
      expect(salva[0]!.sem_rodape).toBe(true);
      expect(salva[0]!.config.sem_rodape).toBe(true);
    } finally {
      await pool.query("delete from prospecting_candidates where organization_id=$1 and campaign_id=$2", [ligada.org, draft]);
      await pool.query("delete from prospecting_campaigns where organization_id=$1 and id=$2", [ligada.org, draft]);
      await pool.query("update ai_agents set published_version_id=null where organization_id=$1 and id=$2", [
        ligada.org,
        agente,
      ]);
      await pool.query("delete from ai_agents where organization_id=$1 and id=$2", [ligada.org, agente]);
    }
  });
});

describe("controles: o resto do envio continua igual", () => {
  it("desligada reserva a saída na 2ª mensagem e conta automatic_sends", async () => {
    await zerarSaida(desligada);
    const r = await contarEnvioAutomatico(pool, desligada.org, desligada.conversation);
    expect(r?.levaASaida).toBe(true);
    const { rows } = await pool.query<{ automatic_sends: number; exit_offered_at: Date | null }>(
      "select automatic_sends, exit_offered_at from prospecting_candidates where organization_id=$1 and id=$2",
      [desligada.org, desligada.candidate],
    );
    expect(rows[0]!.automatic_sends).toBe(2);
    expect(rows[0]!.exit_offered_at).not.toBeNull();
  });

  it("ligada não reserva a saída, mas continua contando a mensagem (teto/intervalo/anti-repetição)", async () => {
    await marcarSemRodape(ligada);
    await zerarSaida(ligada);
    const r = await contarEnvioAutomatico(pool, ligada.org, ligada.conversation);
    expect(r?.levaASaida).toBe(false);
    const { rows } = await pool.query<{ automatic_sends: number; exit_offered_at: Date | null }>(
      "select automatic_sends, exit_offered_at from prospecting_candidates where organization_id=$1 and id=$2",
      [ligada.org, ligada.candidate],
    );
    expect(rows[0]!.automatic_sends).toBe(2);
    expect(rows[0]!.exit_offered_at).toBeNull();
  });

  it("a detecção de parar/sair continua bloqueando e não conhece a opção", () => {
    for (const pedido of ["PARAR", "parar.", "sair", "SAIR", "BAJA", "STOP"]) {
      expect(ehPedidoDeOptOut(pedido), `"${pedido}" deixou de ser opt-out`).toBe(true);
    }
    for (const arquivo of ["lib/opt-out/deteccao.ts", "lib/channels/pos-entrada.ts"]) {
      expect(readFileSync(path.join(RAIZ, arquivo), "utf8")).not.toContain("sem_rodape");
    }
  });

  it("teto diário e intervalo seguem os mesmos defaults com a opção ligada", () => {
    const config = campaignConfigSchema.parse({
      agent_id: "00000000-0000-4000-8000-000000000001",
      channel_session_id: "00000000-0000-4000-8000-000000000002",
      pipeline_id: "00000000-0000-4000-8000-000000000003",
      stage_id: "00000000-0000-4000-8000-000000000004",
      qualified_stage_id: "00000000-0000-4000-8000-000000000005",
      instruction: "Aborde a empresa citando o segmento.",
      qualification: "Confirme se é a pessoa certa.",
      legal_basis_ref: "legitimo_interesse",
      sem_rodape: true,
    });
    expect(config.daily_limit).toBe(10);
    expect(config.interval_minutes).toBe(15);
    expect(config.exit_offer).toBe("first_message");
  });
});

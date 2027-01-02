import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  carregaLeiturasComerciais,
  montarLeituraComercial,
  type EntradaDaLeitura,
  type LeituraComercial,
} from "@/lib/leads/leitura-comercial";

const AGORA = new Date("2026-12-17T12:00:00.000Z");
const ORG = "11111111-1111-4111-8111-111111111111";
const LEAD = "22222222-2222-4222-8222-222222222222";
const CONTATO = "33333333-3333-4333-8333-333333333333";
const ESTAGIO = "44444444-4444-4444-8444-444444444444";
const CHECKPOINT = "55555555-5555-4555-8555-555555555555";
const APP_AGENDA = "66666666-6666-4666-8666-666666666666";

function entrada(over: Partial<EntradaDaLeitura> = {}): EntradaDaLeitura {
  return {
    lead: {
      id: LEAD,
      title: "Negócio de teste",
      contact_id: CONTATO,
      conversation_id: "77777777-7777-4777-8777-777777777777",
      status: "open",
      last_activity_at: "2026-12-17T09:00:00.000Z",
      created_at: "2026-12-01T12:00:00.000Z",
    },
    estagio: { id: ESTAGIO, expected_duration_hours: 24 },
    checkpoint: {
      id: CHECKPOINT,
      commitments: ["enviar o orçamento", "ligar amanhã"],
      objections: [],
    },
    qualificacao: { budget: "10k", need: "urgente" },
    bandAnterior: null,
    retorno: null,
    agenda: undefined,
    proximoPasso: null,
    idioma: "pt-BR",
    agora: AGORA,
    ...over,
  };
}

describe("leitura comercial — oportunidade explicável", () => {
  it("lista a nota, a faixa e cada parcela com o campo de origem", () => {
    const leitura = montarLeituraComercial(
      entrada({ proximoPasso: "Confirmar reunião na quinta" }),
    );

    expect(leitura.indicador).toBe("oportunidade");
    expect(leitura.risco).toBe("em_dia");
    expect(leitura.modo).toBe("somente_leitura");
    expect(leitura.faltas).toEqual([]);
    // 30 base + 24 (2 compromissos) + 10 (2 campos BANT) + 10 (em dia) = 74
    expect(leitura.score).toMatchObject({
      valor: 74,
      faixa: "quente",
      sem_sinal: null,
      formula_v: 1,
      avaliado_em: AGORA.toISOString(),
    });

    const compromissos = leitura.motivos.find(
      (motivo) =>
        motivo.tipo === "pontuacao" &&
        motivo.origem.tabela === "lead_checkpoints" &&
        motivo.origem.campo === "commitments",
    );
    expect(compromissos).toMatchObject({
      pontos: 24,
      ancora: { kind: "checkpoint", id: CHECKPOINT },
      origem: {
        tabela: "lead_checkpoints",
        campo: "commitments",
        registro_id: CHECKPOINT,
      },
    });

    const qualificacao = leitura.motivos.find(
      (motivo) => motivo.origem.tabela === "lead_state" && motivo.origem.campo === "qualification",
    );
    expect(qualificacao).toMatchObject({
      pontos: 10,
      origem: {
        tabela: "lead_state",
        campo: "qualification",
        registro_id: CONTATO,
      },
    });
    expect(qualificacao?.ancora).toBeUndefined();

    const recencia = leitura.motivos.find(
      (motivo) => motivo.origem.tabela === "crm_leads" && motivo.origem.campo === "last_activity_at",
    );
    expect(recencia).toMatchObject({
      pontos: 10,
      origem: {
        tabela: "crm_leads",
        campo: "last_activity_at",
        registro_id: LEAD,
      },
    });

    const proximoPasso = leitura.motivos.find((motivo) => motivo.tipo === "proximo_passo");
    expect(proximoPasso).toMatchObject({
      frase: "Próxima ação: Confirmar reunião na quinta",
      pontos: null,
      origem: { tabela: "lead_state", campo: "next_action", registro_id: CONTATO },
    });
  });
});

describe("leitura comercial — risco e insuficiência", () => {
  it("risco crítico aponta a atividade, a janela do estágio e não inventa nota", () => {
    const leitura = montarLeituraComercial(
      entrada({
        lead: {
          ...entrada().lead,
          last_activity_at: "2026-12-14T12:00:00.000Z", // 72h
        },
        checkpoint: null,
        qualificacao: {},
      }),
    );

    expect(leitura.indicador).toBe("risco");
    expect(leitura.risco).toBe("critico");
    expect(leitura.horas_sem_atividade).toBe(72);
    expect(leitura.janela).toEqual({ fria_horas: 24, critica_horas: 72 });
    expect(leitura.score.valor).toBeNull();
    expect(leitura.score.valor).not.toBe(0);
    expect(leitura.score.sem_sinal).toBe("sem_conteudo");

    expect(leitura.motivos).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: "risco",
          frase: "sem resposta há muito tempo",
          pontos: null,
          origem: { tabela: "crm_leads", campo: "last_activity_at", registro_id: LEAD },
        }),
        expect.objectContaining({
          tipo: "risco",
          frase: "janela do estágio: 24h / 72h",
          origem: {
            tabela: "crm_stages",
            campo: "expected_duration_hours",
            registro_id: ESTAGIO,
          },
        }),
      ]),
    );
    expect(leitura.faltas).toEqual([
      {
        codigo: "sem_conteudo",
        frase:
          "Falta conteúdo da conversa para calcular a nota (compromisso, objeção ou qualificação).",
        origem: {
          tabela: "lead_checkpoints",
          campo: "commitments,objections",
          registro_id: null,
        },
      },
    ]);
  });

  it("sem sinais e em dia diz 'insuficiente' em vez de fingir zero", () => {
    const leitura = montarLeituraComercial(
      entrada({
        checkpoint: null,
        qualificacao: {},
        lead: { ...entrada().lead, last_activity_at: "2026-12-17T06:00:00.000Z" },
      }),
    );

    expect(leitura.indicador).toBe("insuficiente");
    expect(leitura.risco).toBe("em_dia");
    expect(leitura.score).toMatchObject({
      valor: null,
      faixa: null,
      sem_sinal: "sem_conteudo",
    });
    expect(leitura.motivos).toEqual([]);
    expect(leitura.faltas[0]?.codigo).toBe("sem_conteudo");
  });

  it("retorno agendado é em voo, não abandono", () => {
    const leitura = montarLeituraComercial(
      entrada({
        lead: { ...entrada().lead, last_activity_at: "2026-12-13T08:00:00.000Z" },
        checkpoint: null,
        qualificacao: {},
        retorno: {
          em: "2026-12-18T15:00:00.000Z",
          tabela: "cron_jobs",
          campo: "next_run_at",
          registro_id: "job-1",
        },
      }),
    );

    expect(leitura.risco).toBe("em_voo");
    expect(leitura.indicador).toBe("acompanhar");
    expect(leitura.retorno_agendado_em).toBe("2026-12-18T15:00:00.000Z");
    expect(leitura.motivos).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: "retorno",
          frase: "Retorno agendado",
          origem: { tabela: "cron_jobs", campo: "next_run_at", registro_id: "job-1" },
        }),
      ]),
    );
    expect(leitura.motivos.some((motivo) => motivo.tipo === "risco")).toBe(false);
  });

  it("compromisso futuro na agenda segura o negócio como em voo", () => {
    const leitura = montarLeituraComercial(
      entrada({
        lead: { ...entrada().lead, last_activity_at: "2026-12-13T08:00:00.000Z" },
        checkpoint: null,
        qualificacao: {},
        agenda: {
          adiar: true,
          motivo: "agendado",
          appointment_id: APP_AGENDA,
          reavaliar_em: "2026-12-17T13:00:00.000Z",
        },
      }),
    );

    expect(leitura.risco).toBe("em_voo");
    expect(leitura.indicador).toBe("acompanhar");
    expect(leitura.motivos).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: "agenda",
          origem: {
            tabela: "calendar_appointments",
            campo: "status",
            registro_id: APP_AGENDA,
          },
        }),
      ]),
    );
  });

  it("agenda indisponível não vira risco nem nota: fica explícito como falta", () => {
    const leitura = montarLeituraComercial(
      entrada({
        agenda: {
          adiar: true,
          motivo: "leitura_indisponivel",
          appointment_id: null,
          reavaliar_em: "2026-12-17T12:01:00.000Z",
        },
      }),
    );

    expect(leitura.score.valor).toBeNull();
    expect(leitura.score.sem_sinal).toBe("agenda_indisponivel");
    expect(leitura.faltas[0]?.codigo).toBe("agenda_indisponivel");
  });
});

describe("carregaLeiturasComerciais — somente leitura e escopo de organização", () => {
  type Porta = Parameters<typeof carregaLeiturasComerciais>[0];

  function linha(over: Record<string, unknown> = {}) {
    return {
      id: LEAD,
      title: "Negócio de teste",
      contact_id: CONTATO,
      stage_id: ESTAGIO,
      status: "open",
      last_activity_at: "2026-12-17T09:00:00.000Z",
      created_at: "2026-12-01T12:00:00.000Z",
      estagio_id: ESTAGIO,
      expected_duration_hours: 24,
      checkpoint_id: CHECKPOINT,
      commitments: ["enviar o orçamento", "ligar amanhã"],
      objections: [],
      qualification: { budget: "10k", need: "urgente" },
      next_action: null,
      band_anterior: null,
      retorno_em: null,
      retorno_tabela: null,
      retorno_campo: null,
      retorno_registro_id: null,
      conversa_id: null,
      ...over,
    };
  }

  function bancoFalso(
    respostas: {
      leads: Array<Record<string, unknown>>;
      compromissos?: Array<Record<string, unknown>>;
      organizacao?: { settings: { agenda?: unknown } | null; locale: string | null } | null;
    },
  ) {
    const sqls: string[] = [];
    const parametros: unknown[][] = [];
    const db = {
      async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
        sqls.push(sql);
        parametros.push([...params]);
        if (sql.includes("from organizations")) {
          const linhaOrganizacao =
            "organizacao" in respostas
              ? respostas.organizacao
              : { settings: {}, locale: "pt-BR" };
          return (linhaOrganizacao === null ? [] : [linhaOrganizacao]) as T[];
        }
        if (sql.includes("from calendar_appointments")) {
          return (respostas.compromissos ?? []) as T[];
        }
        if (sql.includes("from crm_leads l")) return respostas.leads as T[];
        return [] as T[];
      },
      async queryOne<T>(sql: string, params: readonly unknown[] = []): Promise<T | null> {
        const linhas = await db.query<T>(sql, params);
        return linhas[0] ?? null;
      },
    };
    return { db: db as unknown as Porta, sqls, parametros };
  }

  it("ordena risco antes de oportunidade e só executa SELECT", async () => {
    const { db, sqls, parametros } = bancoFalso({
      leads: [
        linha({ id: "lead-oportunidade" }),
        linha({
          id: "lead-risco",
          last_activity_at: "2026-12-14T12:00:00.000Z",
          checkpoint_id: null,
          commitments: [],
          objections: [],
          qualification: {},
        }),
      ],
    });

    const leituras = await carregaLeiturasComerciais(db, {
      organizationId: ORG,
      limite: 25,
      agora: AGORA,
      idioma: "pt-BR",
    });

    expect(leituras.map((leitura: LeituraComercial) => leitura.lead_id)).toEqual([
      "lead-risco",
      "lead-oportunidade",
    ]);
    expect(leituras[0]?.indicador).toBe("risco");
    expect(leituras[1]?.indicador).toBe("oportunidade");

    const sqlDosLeads = sqls.find((sql) => sql.includes("from crm_leads l"));
    expect(sqlDosLeads).toBeDefined();
    expect(sqlDosLeads).toMatch(/^\s*with\b/i);
    expect(sqlDosLeads).not.toMatch(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i);
    expect(sqlDosLeads).toContain("l.organization_id = $1");
    const parametrosDosLeads = parametros[sqls.indexOf(sqlDosLeads!)];
    expect(parametrosDosLeads?.[0]).toBe(ORG);
    expect(parametrosDosLeads?.[1]).toBe(25);
    expect(Array.isArray(parametrosDosLeads?.[3])).toBe(true);
  });

  it("com `leadId` o SQL filtra o negócio antes do teto; sem ele, o filtro fica nulo", async () => {
    const { db, sqls, parametros } = bancoFalso({ leads: [linha()] });

    await carregaLeiturasComerciais(db, { organizationId: ORG, agora: AGORA, leadId: LEAD });
    await carregaLeiturasComerciais(db, { organizationId: ORG, agora: AGORA });

    const chamadas = sqls.flatMap((sql, i) =>
      sql.includes("from crm_leads l") ? [{ sql, params: parametros[i]! }] : [],
    );
    expect(chamadas.map((c) => c.params[4])).toEqual([LEAD, null]);
    // A organização continua valendo junto com o negócio pedido.
    expect(chamadas[0]!.params[0]).toBe(ORG);
    const { sql } = chamadas[0]!;
    expect(sql).toContain("($5::uuid is null or l.id = $5::uuid)");
    expect(sql.indexOf("l.id = $5::uuid")).toBeLessThan(sql.lastIndexOf("limit $2"));
  });

  it("falha da agenda vira falta explícita em vez de risco inventado", async () => {
    const { db } = bancoFalso({
      leads: [
        linha({
          last_activity_at: "2026-12-14T12:00:00.000Z",
          checkpoint_id: null,
          commitments: [],
          objections: [],
          qualification: {},
        }),
      ],
      organizacao: null,
    });

    const leituras = await carregaLeiturasComerciais(db, {
      organizationId: ORG,
      agora: AGORA,
    });

    expect(leituras[0]?.faltas[0]?.codigo).toBe("agenda_indisponivel");
    expect(leituras[0]?.score.valor).toBeNull();
  });
});

describe("leitura comercial — nenhum caminho envia mensagem ao cliente", () => {
  const RAIZ = process.cwd();

  it("nem o módulo nem a rota importam canal/envio ou escrevem no banco", () => {
    const arquivos = [
      "lib/leads/leitura-comercial.ts",
      "app/api/v1/leads/leitura-comercial/route.ts",
    ];
    for (const relativo of arquivos) {
      const fonte = readFileSync(join(RAIZ, relativo), "utf8");
      expect(fonte, relativo).not.toMatch(/from\s+["']@\/lib\/channels/);
      expect(fonte, relativo).not.toMatch(/\b(sendMessage|enviarMensagem|beforeSend|before-send)\b/);
    }
    const modulo = readFileSync(join(RAIZ, "lib/leads/leitura-comercial.ts"), "utf8");
    expect(modulo).not.toMatch(/\b(insert\s+into|update\s+\w+\s+set|delete\s+from)\b/i);
    expect(modulo).not.toContain(".insert(");
    expect(modulo).not.toContain(".update(");
    expect(modulo).not.toContain(".delete(");
  });
});

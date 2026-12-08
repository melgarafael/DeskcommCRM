import { describe, expect, it, vi } from "vitest";

import type { Db } from "@/lib/db";

import { adicionarItemAvulsoAoChecklist, marcarItemDoChecklist } from "./checklist";
import type { CriarTarefaDoItem } from "./checklist";

/**
 * #4717 item 6 — o item AVULSO no checklist de um card.
 *
 * O que se prova: a etapa criada à mão entra na MESMA lista (depois das etapas
 * do plano), com `origem: "avulso"`; a marca `task_checklist_item_added` é o que
 * a faz voltar na leitura; e ela é marcável como qualquer item — porque ela É a
 * tarefa, não uma cópia.
 */

const ORG = "66660000-0000-4000-8000-000000000001";
const LEAD = "66660000-0000-4000-8000-000000000002";
const OUTRA_ORG = "99990000-0000-4000-8000-000000000001";
const PLANO_T1 = "66660000-0000-4000-8000-000000000011";
const PLANO_T2 = "66660000-0000-4000-8000-000000000012";
const AVULSO = "66660000-0000-4000-8000-000000000021";
const USUARIO = "66660000-0000-4000-8000-000000000031";

class BancoDoChecklist implements Db {
  aplicacoes = [
    {
      lead_id: LEAD,
      payload: { plano_id: "plano-1", tarefa_ids: [PLANO_T1, PLANO_T2] },
      created_at: "2026-12-01T10:00:00Z",
    },
  ];
  avulsos: Array<{ source_id: string | null }> = [];
  tarefas = [
    {
      id: PLANO_T1,
      lead_id: LEAD,
      title: "Documentos",
      status: "done",
      due_date: null,
      priority: "medium",
      contact_id: null,
    },
    {
      id: PLANO_T2,
      lead_id: LEAD,
      title: "Vouchers",
      status: "pending",
      due_date: null,
      priority: "medium",
      contact_id: null,
    },
  ];
  inseridas: unknown[][] = [];
  leadExiste = true;

  async query<T>(sql: string, parametros?: unknown[]): Promise<T[]> {
    const p = (parametros ?? []) as unknown[];

    if (sql.includes("insert into crm_lead_activities")) {
      this.inseridas.push(p);
      if (p[3] === "task_checklist_item_added") this.avulsos.push({ source_id: p[5] as string });
      return [];
    }
    if (sql.includes("from crm_lead_activities") && sql.includes("performed_by_user_id")) return [];
    if (sql.includes("from crm_lead_activities") && sql.includes("payload")) return this.aplicacoes as T[];
    if (sql.includes("from crm_lead_activities")) return this.avulsos as T[];
    if (sql.includes("from crm_tasks")) {
      const ids = (p[2] as string[]) ?? [];
      return this.tarefas.filter((t) => ids.includes(t.id)) as T[];
    }
    if (sql.includes("fn_nomes_dos_membros")) return [];
    throw new Error(`SQL não esperado: ${sql.slice(0, 60)}`);
  }

  async queryOne<T>(sql: string, parametros?: unknown[]): Promise<T | null> {
    const p = (parametros ?? []) as unknown[];
    if (sql.includes("from crm_leads")) {
      return (this.leadExiste && p[1] === ORG ? { id: LEAD } : null) as T | null;
    }
    if (sql.includes("from crm_tasks")) {
      const tarefa = this.tarefas.find((t) => t.id === p[0] && t.lead_id === p[2]);
      return (tarefa ?? null) as T | null;
    }
    throw new Error(`SQL não esperado: ${sql.slice(0, 60)}`);
  }

  numeroDeItensDoPlano(): number {
    return this.aplicacoes[0]!.payload.tarefa_ids.length;
  }
}

function criador(fake: BancoDoChecklist) {
  return vi.fn<CriarTarefaDoItem>(async (pedido) => {
    fake.tarefas.push({
      id: AVULSO,
      lead_id: LEAD,
      title: pedido.titulo,
      status: "pending",
      due_date: null,
      priority: "medium",
      contact_id: null,
    } as never);
    return { ok: true as const, tarefa_id: AVULSO, assigned_to: USUARIO };
  });
}

describe("adicionarItemAvulsoAoChecklist", () => {
  it("acrescenta o item DEPOIS do plano e o devolve na leitura", async () => {
    const banco = new BancoDoChecklist();
    const criar = criador(banco);

    const resultado = await adicionarItemAvulsoAoChecklist(
      banco,
      {
        organizationId: ORG,
        leadId: LEAD,
        titulo: "Conferir o DS-160",
        usuarioId: USUARIO,
        prazo: null,
      },
      criar,
    );

    expect(resultado.ok).toBe(true);
    if (!resultado.ok) return;

    expect(resultado.checklist.total).toBe(3);
    expect(resultado.checklist.itens.map((item) => item.tarefa_id)).toEqual([
      PLANO_T1,
      PLANO_T2,
      AVULSO,
    ]);
    const avulso = resultado.checklist.itens[2]!;
    expect(avulso.origem).toBe("avulso");
    expect(avulso.ordem).toBe(3);
    expect(avulso.titulo).toBe("Conferir o DS-160");
    expect(avulso.concluido).toBe(false);

    // A tarefa nasce com QUEM acrescentou como responsável.
    expect(criar).toHaveBeenCalledTimes(1);
    expect(criar.mock.calls[0]![0]).toMatchObject({
      organizationId: ORG,
      leadId: LEAD,
      titulo: "Conferir o DS-160",
      atribuirA: { exato: USUARIO },
    });

    // A marca que faz o item voltar na leitura, com `source_id` = a tarefa.
    const linha = banco.inseridas.find((p) => p[3] === "task_checklist_item_added");
    expect(linha).toBeTruthy();
    expect(linha![5]).toBe(AVULSO);
    expect(linha![8]).toBe(USUARIO);
  });

  it("card sem checklist é recusado — item avulso não inventa cadência", async () => {
    const banco = new BancoDoChecklist();
    banco.aplicacoes = [];
    const criar = criador(banco);

    const resultado = await adicionarItemAvulsoAoChecklist(
      banco,
      { organizationId: ORG, leadId: LEAD, titulo: "Etapa solta", usuarioId: USUARIO },
      criar,
    );

    expect(resultado).toEqual({ ok: false, codigo: "sem_checklist" });
    expect(criar).not.toHaveBeenCalled();
    expect(banco.inseridas).toHaveLength(0);
  });

  it("negócio de outra organização nem é lido", async () => {
    const banco = new BancoDoChecklist();
    const criar = criador(banco);

    const resultado = await adicionarItemAvulsoAoChecklist(
      banco,
      { organizationId: OUTRA_ORG, leadId: LEAD, titulo: "Etapa", usuarioId: USUARIO },
      criar,
    );

    expect(resultado).toEqual({ ok: false, codigo: "negocio_fora_do_escopo" });
    expect(criar).not.toHaveBeenCalled();
  });

  it("título em branco não cria tarefa nenhuma", async () => {
    const banco = new BancoDoChecklist();
    const criar = criador(banco);

    const resultado = await adicionarItemAvulsoAoChecklist(
      banco,
      { organizationId: ORG, leadId: LEAD, titulo: "   ", usuarioId: USUARIO },
      criar,
    );

    expect(resultado).toEqual({ ok: false, codigo: "titulo_vazio" });
    expect(criar).not.toHaveBeenCalled();
  });

  it("o item avulso é MARCADO pela mesma porta dos itens do plano", async () => {
    const banco = new BancoDoChecklist();
    const resultado = await adicionarItemAvulsoAoChecklist(
      banco,
      { organizationId: ORG, leadId: LEAD, titulo: "Taxa do consulado", usuarioId: USUARIO },
      criador(banco),
    );
    expect(resultado.ok).toBe(true);

    const gravar = vi.fn(async () => true);
    const marcacao = await marcarItemDoChecklist(
      banco,
      {
        organizationId: ORG,
        leadId: LEAD,
        tarefaId: AVULSO,
        usuarioId: USUARIO,
        concluido: true,
        origem: "tela:inbox",
      },
      gravar,
    );

    expect(marcacao.ok).toBe(true);
    expect(gravar).toHaveBeenCalledWith(AVULSO, "done");
  });
});
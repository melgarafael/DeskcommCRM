// @vitest-environment node
/**
 * Cerca do desfazer importação (A24): a lista de "teve uso" cobre TODA chave estrangeira para
 * `contacts` escrita no `baseline.sql`.
 *
 * O desfazer só apaga o contato que não tem linha em nenhuma tabela que aponta para ele. Uma FK
 * que fica de fora da lista é um contato com pedido, pontos ou memória do agente sendo apagado
 * (com o CASCADE ou o SET NULL levando o registro junto). Por isso a cerca é de COMPLETUDE: toda
 * FK `→ contacts` do baseline está em `TABELAS_COM_ATIVIDADE_DO_CONTATO` (coluna `contact_id`) ou
 * em `FKS_DO_CONTATO_TRATADAS_A_PARTE`, com motivo; e nenhum nome da lista é fantasma.
 *
 * O baseline escreve a FK em quatro formatos, e o leitor reconhece os quatro (controle abaixo):
 * dump (`ADD CONSTRAINT … FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id")`),
 * coluna inline com e sem `public.`, `add column … references` e FK composta
 * (`foreign key (organization_id, contact_id) references public.contacts (organization_id, id)`).
 * O catálogo real do Postgres, com e sem módulos, é conferido em
 * `tests/invariants/desfazer-importacao-delete-real.test.ts`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  FKS_DO_CONTATO_TRATADAS_A_PARTE,
  TABELAS_COM_ATIVIDADE_DO_CONTATO,
} from "@/lib/crm-b2b/import-undo";

const REFERENCIA = /references\s+(?:public\.)?contacts\s*\(/gi;
const TABELA_DO_COMANDO = /(?:create table|alter table)(?:\s+if not exists|\s+if exists|\s+only)*\s+(?:public\.)?(\w+)/gi;

/** `tabela.coluna` de toda FK para `contacts` no texto SQL. Coluna que não se lê vira `?`. */
function fksParaContatos(sqlBruto: string): Set<string> {
  const sql = sqlBruto.replace(/"/g, "").replace(/--[^\n]*/g, "");
  const pares = new Set<string>();
  for (const comando of sql.split(";")) {
    for (const ref of comando.matchAll(REFERENCIA)) {
      const antes = comando.slice(0, ref.index);
      const tabela = [...antes.matchAll(TABELA_DO_COMANDO)].at(-1)?.[1] ?? "?";
      const fk = /foreign key\s*\(([^)]*)\)\s*$/i.exec(antes);
      const colunas = fk
        ? (fk[1] ?? "").split(",").map((c) => c.trim()).filter((c) => c !== "" && c !== "organization_id")
        : [/(?:^|[,(]|add column(?:\s+if not exists)?)\s*(\w+)\s+uuid\b[^,(]*$/i.exec(antes)?.[1] ?? "?"];
      for (const coluna of colunas) pares.add(`${tabela}.${coluna}`);
    }
  }
  return pares;
}

const baseline = readFileSync(join(process.cwd(), "supabase", "baseline.sql"), "utf8");
const FKS = fksParaContatos(baseline);
const LISTA = new Set<string>(TABELAS_COM_ATIVIDADE_DO_CONTATO);

describe("tabelas de atividade do contato (desfazer importação)", () => {
  it("o leitor reconhece os quatro formatos de FK do baseline (controle positivo)", () => {
    const amostra = `
      ALTER TABLE ONLY "public"."orders"
          ADD CONSTRAINT "orders_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE SET NULL;
      create table if not exists public.lead_notes (
        id uuid primary key,
        contact_id uuid not null references contacts(id) on delete cascade,
        body text
      );
      create table public.voice_calls (
        id uuid primary key,
        contact_id uuid references public.contacts(id) on delete set null
      );
      alter table public.automation_rule_runs add column if not exists contact_id uuid references public.contacts(id) on delete set null;
      create table if not exists public.feegow_recibos (
        organization_id uuid not null,
        contact_id uuid not null,
        foreign key (organization_id, contact_id) references public.contacts(organization_id, id) on delete cascade
      );
      -- comentário que cita references contacts(id) não conta
    `;
    expect([...fksParaContatos(amostra)].sort()).toEqual([
      "automation_rule_runs.contact_id",
      "feegow_recibos.contact_id",
      "lead_notes.contact_id",
      "orders.contact_id",
      "voice_calls.contact_id",
    ]);
  });

  it("o leitor acha as FKs do baseline (controle de vacuidade)", () => {
    expect(FKS.size).toBeGreaterThanOrEqual(50);
    expect(FKS).toContain("orders.contact_id");
    expect(FKS).toContain("lead_notes.contact_id");
  });

  it("toda FK para contacts está na lista ou tratada à parte, com motivo", () => {
    const fora = [...FKS].filter((par) => {
      if (par in FKS_DO_CONTATO_TRATADAS_A_PARTE) return false;
      const [tabela, coluna] = par.split(".");
      return !(coluna === "contact_id" && LISTA.has(tabela ?? ""));
    });
    expect(
      fora,
      "FK para contacts sem dono: acrescente a tabela em TABELAS_COM_ATIVIDADE_DO_CONTATO ou o par em FKS_DO_CONTATO_TRATADAS_A_PARTE com o motivo",
    ).toEqual([]);
  });

  it("nenhum nome da lista é fantasma: cada tabela tem FK de contact_id para contacts", () => {
    const fantasmas = TABELAS_COM_ATIVIDADE_DO_CONTATO.filter((t) => !FKS.has(`${t}.contact_id`));
    expect(fantasmas).toEqual([]);
  });

  it("toda exceção ainda existe e tem motivo escrito", () => {
    for (const [par, motivo] of Object.entries(FKS_DO_CONTATO_TRATADAS_A_PARTE)) {
      expect(FKS, `${par} não é mais FK para contacts: tire da lista de exceções`).toContain(par);
      expect(motivo.trim().length, par).toBeGreaterThan(10);
    }
  });

  it("a lista não repete tabela", () => {
    expect(LISTA.size).toBe(TABELAS_COM_ATIVIDADE_DO_CONTATO.length);
  });
});

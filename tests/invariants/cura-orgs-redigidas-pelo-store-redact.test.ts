import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { sql } from "./psql-transporte";

/**
 * 9774 — a organização que o `store/redact` da Nuvemshop deixou `redacted` volta
 * ao estado de antes; a que pediu a exclusão inteira continua apagada (doc 564).
 *
 * Roda o TEXTO do apêndice do baseline e o da migration, não uma cópia: um
 * critério reimplementado aqui continuaria verde com o baseline sabotado. Cada
 * rodada é uma transação desfeita no fim, então os casos não vazam para a suíte.
 *
 *   a  redacted só pelo store_redact (completed)            → active, fila descartada
 *   b  redacted por pedido de exclusão da organização inteira → fica redacted
 *   c  redacted com os dois pedidos                          → fica redacted
 *   d  active, com um store_redact do código novo            → intacta, fila intacta
 *   e  suspensa antes do store_redact                        → volta a suspended
 *   f  store_redact em revisão (contato falhou, worker antigo) → active
 *   g  parada à mão depois de o store_redact terminar        → fica redacted
 */

const RAIZ = process.cwd();
const MARCA = "-- ---- a organização parada pelo store/redact da Nuvemshop volta a operar (migration 9774) ----";

function blocoDoBaseline(): string | null {
  const texto = readFileSync(join(RAIZ, "supabase", "baseline.sql"), "utf8");
  const inicio = texto.indexOf(MARCA);
  if (inicio === -1) return null;
  const resto = texto.slice(inicio + MARCA.length);
  const fim = resto.indexOf("\n-- ---- ");
  return resto.slice(0, fim === -1 ? undefined : fim);
}

function migration(): string {
  const dir = join(RAIZ, "supabase", "migrations");
  const nome = readdirSync(dir).find((f) => /_9774_cura_orgs_redigidas_pelo_store_redact\.sql$/.test(f));
  if (!nome) throw new Error("a migration 9774 sumiu de supabase/migrations — o instrumento perdeu o alvo");
  return readFileSync(join(dir, nome), "utf8");
}

const ORG = (n: number) => `97740000-0000-4000-8000-00000000000${n}`;
const A = ORG(1), B = ORG(2), C = ORG(3), D = ORG(4), E = ORG(5), F = ORG(6), G = ORG(7);

/** Pedido de LGPD de escopo tenant, terminado: recebido há 2 dias, concluído há 1. */
const pedido = (org: string, tipo: string, status = "completed") => `
  insert into public.lgpd_requests (organization_id, request_type, source, scope, status, emergency,
                                    received_at, due_at, completed_at)
  values ('${org}', '${tipo}', '${tipo === "store_redact" ? "nuvemshop" : "support"}', 'tenant', '${status}', true,
          now() - interval '2 days', now() + interval '13 days', now() - interval '1 day');`;

const org = (id: string, status: string, extra = "") => `
  insert into public.organizations (id, slug, legal_name, display_name, status, redacted_at, suspended_at, suspended_kind)
  values ('${id}', 'inv-9774-${id.slice(-1)}', 'Cura 9774 ${id.slice(-1)}', 'Cura 9774', '${status}', ${extra});`;

const REDIGIDA_PELO_WORKER = "now() - interval '1 day 1 minute', null, null";

/**
 * Semeia os sete casos, aplica `bloco` `vezes` vezes e devolve, por organização,
 * `status:redacted_at nulo?:linhas de auditoria:fila pendente`.
 */
function aplicar(bloco: string, vezes: number): Record<string, string> {
  const saida = sql(`
    begin;
    ${org(A, "redacted", REDIGIDA_PELO_WORKER)}
    ${pedido(A, "store_redact")}
    ${org(B, "redacted", REDIGIDA_PELO_WORKER)}
    ${pedido(B, "redact")}
    ${org(C, "redacted", REDIGIDA_PELO_WORKER)}
    ${pedido(C, "store_redact")}
    ${pedido(C, "redact")}
    ${org(D, "active", "null, null, null")}
    ${pedido(D, "store_redact")}
    ${org(E, "redacted", "now() - interval '1 day 1 minute', now() - interval '10 days', 'cobranca'")}
    ${pedido(E, "store_redact")}
    ${org(F, "redacted", REDIGIDA_PELO_WORKER)}
    ${pedido(F, "store_redact", "pending_review")}
    ${org(G, "redacted", "now() - interval '1 hour', null, null")}
    ${pedido(G, "store_redact")}
    insert into public.job_queue (organization_id, kind, status)
    select id, 'watchdog', 'pending' from public.organizations where slug like 'inv-9774-%';
    ${Array.from({ length: vezes }, () => bloco).join("\n")}
    select 'CASO=' || right(o.id::text, 1) || '=' || o.status || ':' || (o.redacted_at is null)::text || ':'
           || (select count(*) from public.api_audit_log l
                where l.organization_id = o.id and l.action = 'lgpd.store_redact_org_restored') || ':'
           || (select count(*) from public.job_queue j where j.organization_id = o.id and j.status = 'pending')
      from public.organizations o where o.slug like 'inv-9774-%';
    rollback;`);
  const casos: Record<string, string> = {};
  for (const linha of saida.split("\n")) {
    if (!linha.startsWith("CASO=")) continue;
    const [, n = "", valor = ""] = linha.split("=");
    casos[n] = valor;
  }
  if (Object.keys(casos).length !== 7) throw new Error(`esperava 7 casos na saída do psql:\n${saida}`);
  return casos;
}

const CURADO = {
  "1": "active:true:1:0",
  "2": "redacted:false:0:1",
  "3": "redacted:false:0:1",
  "4": "active:true:0:1",
  "5": "suspended:true:1:1",
  "6": "active:true:1:0",
  "7": "redacted:false:0:1",
};

describe("9774 — a organização parada só pelo store/redact volta, a apagada de verdade fica", () => {
  it("CONTROLE: sem o bloco, as redigidas estão redigidas e a fila está pendente", () => {
    expect(aplicar("", 0)).toEqual({
      "1": "redacted:false:0:1",
      "2": "redacted:false:0:1",
      "3": "redacted:false:0:1",
      "4": "active:true:0:1",
      "5": "redacted:false:0:1",
      "6": "redacted:false:0:1",
      "7": "redacted:false:0:1",
    });
  });

  it("o apêndice do baseline cura só as paradas pelo store/redact", () => {
    const bloco = blocoDoBaseline();
    expect(bloco, "não achei o bloco da 9774 no baseline.sql — o instrumento perdeu o alvo").not.toBeNull();
    expect(aplicar(bloco ?? "", 1)).toEqual(CURADO);
  });

  it("re-aplicar o apêndice (dois update.sh) não cura de novo nem audita em dobro", () => {
    expect(aplicar(blocoDoBaseline() ?? "", 2)).toEqual(CURADO);
  });

  it("a migration faz o mesmo que o apêndice, e também é idempotente", () => {
    expect(aplicar(migration(), 2)).toEqual(CURADO);
  });
});

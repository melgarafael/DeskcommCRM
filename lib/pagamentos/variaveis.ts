/**
 * `{{pagamento.valor|vencimento|descricao}}` nas automações e no follow-up. Sem
 * variável de link nem de código, de propósito: mensagem com link de cobrança é
 * sempre a do sistema, com o ponteiro que a tira do ar quando ela é paga.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { formatCents } from "@/lib/money";

import { TABELA_DE_COBRANCAS, type Cobranca } from "./cobranca";

interface Linha {
  valor_cents: number | string;
  moeda: string;
  vence_em: string | null;
  descricao: string | null;
}

/** `vencimento` sai em `AAAA-MM-DD`; `{{pagamento.vencimento|data}}` escreve no idioma da empresa. */
export const variaveisDoPagamento = (c: Linha) => ({ valor: formatCents(Number(c.valor_cents), c.moeda), vencimento: c.vence_em ?? "", descricao: c.descricao ?? "" });

/** O que a automação e o webhook de saída enxergam da linha atual: link, código e ids do meio de pagamento ficam de fora. */
export const cobrancaNoContexto = (c: Cobranca) => ({
  id: c.id,
  status: c.status,
  valor_cents: c.valor_cents,
  valor_pago_cents: c.valor_pago_cents,
  valor_devolvido_cents: c.valor_devolvido_cents,
  moeda: c.moeda,
  vence_em: c.vence_em,
  enviado_em: c.enviado_em,
  pago_em: c.pago_em,
  prova: c.prova,
  origem: c.origem,
  ...variaveisDoPagamento(c),
});

/** A cobrança que abriu o fluxo vivo do contato; sem fluxo de cobrança, a última enviada. */
export async function pagamentoDoContatoPg(pool: Pick<pg.Pool, "query">, organizationId: string, contactId: string) {
  const { rows } = await pool.query<Linha>(
    `select r.valor_cents, r.moeda, r.vence_em::text as vence_em, r.descricao
       from pagamento_recebimentos r
       left join followup_enrollments e
         on e.recebimento_id = r.id and e.organization_id = r.organization_id
        and e.status not in ('completed', 'cancelled', 'dead')
      where r.organization_id = $1 and r.contact_id = $2 and r.enviado_em is not null
      order by (e.id is not null) desc, r.enviado_em desc
      limit 1`,
    [organizationId, contactId],
  );
  return rows[0] ? variaveisDoPagamento(rows[0]) : null;
}

export async function pagamentoDoContato(db: SupabaseClient, organizationId: string, contactId: string) {
  const { data: viva } = await db
    .from("followup_enrollments")
    .select("recebimento_id")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId)
    .not("recebimento_id", "is", null)
    .not("status", "in", "(completed,cancelled,dead)")
    .limit(1)
    .maybeSingle();
  const id = (viva as { recebimento_id: string } | null)?.recebimento_id;
  const base = db.from(TABELA_DE_COBRANCAS).select("valor_cents, moeda, vence_em, descricao").eq("organization_id", organizationId).eq("contact_id", contactId);
  const { data } = await (id ? base.eq("id", id) : base.not("enviado_em", "is", null).order("enviado_em", { ascending: false })).limit(1).maybeSingle();
  return data ? variaveisDoPagamento(data as Linha) : null;
}

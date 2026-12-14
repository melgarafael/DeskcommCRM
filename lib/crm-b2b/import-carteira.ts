/**
 * O DONO DA CARTEIRA NA IMPORTAÇÃO (A23 parte 2, #4888).
 *
 * Depois que o lote grava, os contatos que ELE criou entram na carteira do dono
 * escolhido, com a origem `importacao`. A coluna `contacts.carteira_user_id` é
 * fora do que `authenticated` grava: a única porta é `fn_definir_carteira_do_cliente`
 * (service role, com o ator passado de fora). É por ela que isto passa — nunca um
 * UPDATE direto —, e é ela que decide a posse: o Atendente só é dono dele mesmo,
 * e só do contato que criou nesta importação (migration 9635); gerente e admin
 * escolhem qualquer membro ativo.
 *
 * Só entram os contatos CRIADOS pelo lote (`source_metadata.import_batch_id`). Um
 * contato que já existia e foi reencontrado numa corrida não muda de dono por causa
 * de uma planilha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { lerPaginado } from "@/lib/supabase/pagina";

type SB = SupabaseClient;

export interface ResultadoDaCarteiraDoLote {
  definidos: number;
  falhas: number;
}

/** Quantas chamadas à função em paralelo: o lote vai até 2.000 contatos. */
const PARALELO = 10;

export async function definirCarteiraDoLote(
  admin: SB,
  opts: { organizationId: string; batchId: string; atorId: string; donoId: string },
): Promise<ResultadoDaCarteiraDoLote> {
  // O PostgREST corta toda resposta em `max_rows` (1000) SEM erro, e o lote vai até
  // 2.000 linhas: sem paginar, o excedente ficava sem dono e o resultado dizia
  // `falhas: 0`. A leitura inteira vem ANTES de qualquer escrita, ordenada por `id`,
  // para que definir a carteira não desloque as páginas seguintes.
  const lidos = await lerPaginado<{ id: string }>((inicio, fim, contar) =>
    admin
      .from("contacts")
      .select("id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", opts.organizationId)
      .eq("source", "import_csv")
      .eq("created_by_user_id", opts.atorId)
      .eq("source_metadata->>import_batch_id", opts.batchId)
      .is("carteira_user_id", null)
      .order("id", { ascending: true })
      .range(inicio, fim),
  );
  if (lidos.erro || lidos.truncado) {
    logger.warn("importacao_b2b.carteira_leitura_falhou", {
      organization_id: opts.organizationId,
      batch_id: opts.batchId,
      detail: lidos.erro ? lidos.erro.slice(0, 160) : "leitura truncada: o fim da lista não foi provado",
    });
    return { definidos: 0, falhas: -1 };
  }

  const ids = lidos.linhas.map((c) => c.id);
  let definidos = 0;
  let falhas = 0;
  for (let i = 0; i < ids.length; i += PARALELO) {
    const lote = ids.slice(i, i + PARALELO);
    const respostas = await Promise.all(
      lote.map((contactId) =>
        admin.rpc("fn_definir_carteira_do_cliente", {
          p_org: opts.organizationId,
          p_actor: opts.atorId,
          p_contact: contactId,
          p_dono: opts.donoId,
          p_origem: "importacao",
        }),
      ),
    );
    for (const r of respostas) {
      if (r.error) {
        falhas += 1;
        logger.warn("importacao_b2b.carteira_recusada", {
          organization_id: opts.organizationId,
          batch_id: opts.batchId,
          detail: r.error.message.slice(0, 160),
        });
      } else {
        definidos += 1;
      }
    }
  }
  return { definidos, falhas };
}

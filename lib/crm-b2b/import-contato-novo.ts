/**
 * O CONTATO NOVO DA IMPORTAÇÃO AVISA AS AUTOMAÇÕES (A31).
 *
 * A importação de empresas e pessoas grava o contato direto na tabela, sem passar
 * por `fn_upsert_wa_contact`. Quando a empresa ligou a etiqueta de contato novo
 * (Configurações › Tags), o INSERT já a leva (`import-process.ts`); aqui o sistema
 * anuncia `contact.tag_added` para cada contato que o lote criou — o gatilho "Quando
 * um contato ganhar uma tag", o mesmo que a prospecção usa (`marcarEtiquetasDaCampanha`).
 * Uma regra "tag adicionada contém novo → criar tarefa" passa a valer para a importação.
 *
 * Isto NÃO cria tarefa, card nem conversa: o que fazer com o contato novo é decisão
 * da automação de cada empresa. Roda DEPOIS de `definirCarteiraDoLote`: quem consome
 * o evento lê o contato quando o dreno o pega, e uma tarefa "para o dono da carteira"
 * precisa encontrar a carteira já gravada.
 *
 * Falha aqui nunca desfaz o lote: o contato já foi gravado. Fica no log, sem dado do
 * contato. Desligada a opção, não lê contato nenhum nem emite nada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { tagDeContatoNovoDaOrg } from "@/lib/schemas/settings";
import { lerPaginado } from "@/lib/supabase/pagina";

type SB = SupabaseClient;

export interface ResultadoDoAviso {
  anunciados: number;
  falhas: number;
}

/** O lote vai até 2.000 contatos: poucas chamadas em paralelo, como `definirCarteiraDoLote`. */
const PARALELO = 10;

export async function anunciarContatosNovosDoLote(
  admin: SB,
  opts: { organizationId: string; batchId: string; requestId?: string },
): Promise<ResultadoDoAviso> {
  const vazio = { anunciados: 0, falhas: 0 };
  try {
    const { data: org } = await admin
      .from("organizations")
      .select("settings")
      .eq("id", opts.organizationId)
      .maybeSingle();
    const tag = tagDeContatoNovoDaOrg((org as { settings?: unknown } | null)?.settings);
    if (!tag) return vazio;

    // Só os contatos CRIADOS pelo lote (`import_batch_id` é gravado só no INSERT) e que
    // ainda levam a etiqueta; paginado porque o PostgREST corta em `max_rows` sem erro.
    const lidos = await lerPaginado<{ id: string }>((inicio, fim, contar) =>
      admin
        .from("contacts")
        .select("id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", opts.organizationId)
        .eq("source", "import_csv")
        .eq("source_metadata->>import_batch_id", opts.batchId)
        .contains("tags", [tag])
        .order("id", { ascending: true })
        .range(inicio, fim),
    );
    if (lidos.erro || lidos.truncado) {
      logger.warn("importacao_b2b.contato_novo_leitura_falhou", {
        organization_id: opts.organizationId,
        batch_id: opts.batchId,
        detail: lidos.erro ? lidos.erro.slice(0, 160) : "leitura truncada: o fim da lista não foi provado",
      });
      return { anunciados: 0, falhas: -1 };
    }

    const ids = lidos.linhas.map((c) => c.id);
    let anunciados = 0;
    let falhas = 0;
    for (let i = 0; i < ids.length; i += PARALELO) {
      const respostas = await Promise.all(
        ids.slice(i, i + PARALELO).map((contactId) =>
          admin.rpc("emit_event", {
            p_event_type: "contact.tag_added",
            p_entity_kind: "contact",
            p_entity_id: contactId,
            // Mesma forma do `marcarEtiquetasDaCampanha`; `service_origin: null` de
            // propósito: a importação não roda dentro de automação e não tem evento raiz.
            p_payload: { added_tags: [tag], tags: [tag], service_origin: null },
            p_metadata: {
              caused_by_rule: null,
              import_batch_id: opts.batchId,
              ...(opts.requestId ? { request_id: opts.requestId } : {}),
            },
            p_organization_id: opts.organizationId,
          }),
        ),
      );
      for (const r of respostas) {
        if (r.error) {
          falhas += 1;
          logger.warn("importacao_b2b.contato_novo_recusado", {
            organization_id: opts.organizationId,
            batch_id: opts.batchId,
            detail: r.error.message.slice(0, 160),
          });
        } else {
          anunciados += 1;
        }
      }
    }
    return { anunciados, falhas };
  } catch (e) {
    logger.warn("importacao_b2b.contato_novo_falhou", {
      organization_id: opts.organizationId,
      batch_id: opts.batchId,
      detail: (e instanceof Error ? e.message : String(e)).slice(0, 160),
    });
    return { anunciados: 0, falhas: -1 };
  }
}

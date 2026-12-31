import type { createAdminClient } from "@/lib/supabase/admin";

const COLUNAS =
  "id, display_name, cobranca_assinaturas!inner(plano_id, plano_agendado_id, estado, trial_ate, prazo_extra_ate, proximo_vencimento, relida_em, ultimo_erro, provedor, vencida_desde, link_de_pagamento)";

/**
 * Lê a página pedida dos clientes da cobrança, NO BANCO: sem `range`, o
 * PostgREST corta a resposta em `max_rows` (1000) e a tela perderia empresas
 * sem avisar.
 *
 * Página além do fim não é falha de leitura: com contagem exata o PostgREST
 * responde 416 (`PGRST103`), e isso acontece com uma URL antiga ou quando a
 * lista encolhe. Nesse caso conta e relê a ÚLTIMA página, para a tela abrir em
 * vez de derrubar as abas todas. Qualquer outro erro segue para quem chamou.
 */
export async function lerClientesDaPagina(
  admin: ReturnType<typeof createAdminClient>,
  paginaPedida: number,
  tamanho: number,
) {
  const ler = (pagina: number) =>
    admin
      .from("organizations")
      .select(COLUNAS, { count: "exact" })
      .order("display_name")
      // `id` desempata: duas empresas com o mesmo nome não trocam de página.
      .order("id")
      .range((pagina - 1) * tamanho, pagina * tamanho - 1);

  const pedida = await ler(paginaPedida);
  if (pedida.error?.code !== "PGRST103") return { ...pedida, pagina: paginaPedida };

  const contagem = await admin
    .from("organizations")
    .select("id, cobranca_assinaturas!inner(plano_id)", { count: "exact", head: true });
  if (contagem.error || contagem.count === null) {
    return { ...pedida, error: contagem.error ?? pedida.error, pagina: paginaPedida };
  }
  const ultima = Math.max(1, Math.ceil(contagem.count / tamanho));
  return { ...(await ler(ultima)), pagina: ultima };
}

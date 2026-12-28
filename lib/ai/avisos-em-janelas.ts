import type { SupabaseClient } from "@supabase/supabase-js";

import { avisoVisivelPara } from "@/lib/ai/inbox-destino";

/**
 * Quantos avisos cada consulta da Central examina, no máximo.
 *
 * A sessão decide aviso por aviso se ele está ao alcance de quem lê
 * (`fn_aviso_ao_alcance`), e essa conta é paga também pelos que não aparecem. Sem teto,
 * quem enxerga poucos avisos pagaria pelo histórico inteiro a cada leitura.
 */
export const AVISOS_POR_JANELA = 300;

interface Recorte {
  orgId: string;
  /** `null` = leitura sem pessoa: só os avisos sem destinatário. */
  userId: string | null;
  /** `null` = qualquer estado. */
  status: string | null;
  severity?: string;
  kinds?: readonly string[];
}

/**
 * Lê os avisos ao alcance da SESSÃO, do mais recente para o mais antigo, em janelas de
 * `AVISOS_POR_JANELA`. O servidor (service role) diz só em que data a janela termina;
 * nenhuma linha dele sai daqui. Para ao juntar `parar` avisos, ao chegar ao fim
 * (`completo`) ou depois de `janelas` janelas.
 *
 * ponytail: avisos com a mesma data exata ficam na mesma janela, que então passa do teto;
 * cursor por (created_at, id) se um dia um lote grande nascer num instante só.
 */
export async function lerAvisosEmJanelas<T>(
  clientes: { sessao: SupabaseClient; admin: SupabaseClient },
  { orgId, userId, status, severity, kinds }: Recorte,
  { colunas, janelas, parar }: { colunas: string; janelas: number; parar?: number },
): Promise<{ linhas: T[]; completo: boolean; erro: string | null }> {
  const linhas: T[] = [];
  let antesDe: string | null = null;

  const consulta = (cliente: SupabaseClient, cols: string) => {
    let q = cliente
      .from("agent_inbox_items")
      .select(cols)
      .eq("organization_id", orgId)
      .or(avisoVisivelPara(userId))
      .order("created_at", { ascending: false });
    if (status) q = q.eq("status", status);
    if (severity) q = q.eq("severity", severity);
    if (kinds) q = q.in("kind", [...kinds]);
    if (antesDe) q = q.lt("created_at", antesDe);
    return q;
  };

  for (let i = 0; i < janelas; i++) {
    const marco = await consulta(clientes.admin, "created_at").range(AVISOS_POR_JANELA - 1, AVISOS_POR_JANELA - 1);
    if (marco.error) return { linhas, completo: false, erro: marco.error.message };
    const fim = (marco.data as unknown as { created_at: string }[])[0]?.created_at ?? null;

    let pagina = consulta(clientes.sessao, colunas);
    if (fim) pagina = pagina.gte("created_at", fim);
    if (parar !== undefined) pagina = pagina.limit(parar - linhas.length);
    const { data, error } = await pagina;
    if (error) return { linhas, completo: false, erro: error.message };
    linhas.push(...(data as unknown as T[]));

    if (!fim) return { linhas, completo: true, erro: null };
    if (parar !== undefined && linhas.length >= parar) break;
    antesDe = fim;
  }
  return { linhas, completo: false, erro: null };
}

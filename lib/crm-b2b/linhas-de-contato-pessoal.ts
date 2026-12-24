/**
 * As linhas de importação que o token de integração não lê: as de contato pessoal, que é lido só pela
 * pessoa que o marcou (`lib/inbox/pessoal.ts`). O vínculo é a ficha da linha ou a pessoa (`people`) dela.
 */
import { createAdminClient } from "@/lib/supabase/admin";

export interface LinhaForaDoToken {
  id: string;
  batch_id: string;
  row_number: number;
  status: string;
}

/** Quantos ids de ficha ou de pessoa vão em cada consulta: ela já leva até 100 lotes no endereço. */
const IDS_POR_CONSULTA = 50;
const LINHAS_POR_PAGINA = 1000;

/** Lê todas as páginas: a API do banco corta a resposta em 1000 linhas. Lança se a leitura falha. */
async function todas<T>(
  pagina: (de: number, ate: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const linhas: T[] = [];
  for (;;) {
    const { data, error } = await pagina(linhas.length, linhas.length + LINHAS_POR_PAGINA - 1);
    if (error) throw new Error(error.message);
    linhas.push(...(data ?? []));
    if ((data ?? []).length < LINHAS_POR_PAGINA) return linhas;
  }
}

/** As linhas dos `lotes` ligadas a contato pessoal. */
export async function linhasDeContatoPessoal(organizationId: string, lotes: string[]): Promise<LinhaForaDoToken[]> {
  if (lotes.length === 0) return [];
  const admin = createAdminClient();
  const contatos = await todas<{ id: string; person_id: string | null }>((de, ate) =>
    admin
      .from("contacts")
      .select("id, person_id")
      .eq("organization_id", organizationId)
      .eq("is_personal", true)
      .order("id")
      .range(de, ate),
  );
  const vinculos = {
    contact_id: contatos.map((c) => c.id),
    person_id: [...new Set(contatos.flatMap((c) => c.person_id ?? []))],
  };
  const achadas = new Map<string, LinhaForaDoToken>();
  for (const [coluna, ids] of Object.entries(vinculos)) {
    for (let i = 0; i < ids.length; i += IDS_POR_CONSULTA) {
      const linhas = await todas<LinhaForaDoToken>((de, ate) =>
        admin
          .from("import_rows")
          .select("id, batch_id, row_number, status")
          .eq("organization_id", organizationId)
          .in("batch_id", lotes)
          .in(coluna, ids.slice(i, i + IDS_POR_CONSULTA))
          .order("id")
          .range(de, ate),
      );
      for (const linha of linhas) achadas.set(linha.id, linha);
    }
  }
  return [...achadas.values()];
}

/** O lote com as contagens sem as linhas `fora`. */
export function loteSemAsLinhas<T extends object>(lote: T, fora: readonly LinhaForaDoToken[]): T {
  const campos = lote as Record<string, unknown>;
  const dele = fora.filter((linha) => linha.batch_id === campos.id);
  if (dele.length === 0) return lote;
  const com = (status: string) => dele.filter((linha) => linha.status === status).length;
  const menos = {
    total_rows: dele.length,
    processed_rows: dele.length,
    successful_rows: com("success"),
    failed_rows: com("failed"),
    conflict_rows: com("conflict"),
  };
  return {
    ...lote,
    ...Object.fromEntries(
      Object.entries(menos).map(([coluna, n]) => [coluna, Math.max(0, Number(campos[coluna] ?? 0) - n)]),
    ),
  };
}

/**
 * O recorte de leitura do token de integração: contato pessoal é lido só pela pessoa que o marcou
 * (`lib/inbox/pessoal.ts`), e token não é pessoa. O cliente de serviço entregue ao token
 * (`createAdminClient({ semPessoal: true })`) acrescenta o filtro a toda leitura destas tabelas.
 *
 * A lista é fechada, e `calendar_appointments` fica fora dela: o cálculo de horário livre precisa
 * enxergar todo horário ocupado. Só GET e HEAD são recortados; escrita e RPC seguem intactas.
 *
 * `contato_pessoal` é campo calculado do PostgREST (migrations 9765, 9798 e 9804). Tabela nova aqui
 * precisa da função dela no banco.
 */
export const COLUNA_DA_MARCA_POR_TABELA: ReadonlyMap<string, "is_personal" | "contato_pessoal"> = new Map([
  ["contacts", "is_personal"],
  ["crm_leads", "contato_pessoal"],
  ["conversations", "contato_pessoal"],
  ["crm_proposals", "contato_pessoal"],
  ["crm_tasks", "contato_pessoal"],
  ["demandas", "contato_pessoal"],
  ["followup_enrollments", "contato_pessoal"],
  ["cron_jobs", "contato_pessoal"],
  ["crm_lead_activities", "contato_pessoal"],
  ["people", "contato_pessoal"],
]);

const TABELA_DO_ENDERECO = /^[^?#]*\/rest\/v1\/([^/?#]+)(?=[?#]|$)/;

function comRecorte(endereco: string): string {
  const coluna = COLUNA_DA_MARCA_POR_TABELA.get(TABELA_DO_ENDERECO.exec(endereco)?.[1] ?? "");
  if (!coluna) return endereco;
  return `${endereco}${endereco.includes("?") ? "&" : "?"}${coluna}=eq.false`;
}

/** Envolve o `fetch` de um cliente do Supabase com o recorte de leitura. */
export function fetchSemPessoal(fetchBase: typeof globalThis.fetch): typeof globalThis.fetch {
  return (input, init) => {
    const pedido = typeof input === "string" || input instanceof URL ? null : input;
    const metodo = (init?.method ?? pedido?.method ?? "GET").toUpperCase();
    if (metodo !== "GET" && metodo !== "HEAD") return fetchBase(input, init);
    // O SDK sempre passa string; o Request está aqui para nenhuma forma de entrada escapar.
    if (pedido) return fetchBase(new Request(comRecorte(pedido.url), pedido), init);
    return fetchBase(comRecorte(String(input)), init);
  };
}

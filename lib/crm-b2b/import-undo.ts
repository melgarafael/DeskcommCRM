/**
 * Desfazer uma importação (A24).
 *
 * O lote diz, linha a linha, qual empresa, pessoa e contato a linha tocou — mas NÃO diz se a
 * linha CRIOU ou só REAPROVEITOU (empresa com o mesmo CNPJ, contato que já existia). Por isso
 * o desfazer só apaga o que se PROVA criado por este lote:
 *
 *  - contato: `source = 'import_csv'` e `source_metadata.import_batch_id` é o lote;
 *  - pessoa e empresa: nasceram dentro da janela do lote (`created_at` entre o começo do lote
 *    e o fim, com folga) e pelo mesmo autor (`created_by`). Uma empresa mais antiga que o lote
 *    foi reaproveitada e nunca é apagada.
 *
 * E mesmo o que o lote criou só sai se NÃO teve atividade depois: nenhuma linha em tabela que
 * aponta para o contato (`TABELAS_COM_ATIVIDADE_DO_CONTATO`), sem edição
 * posterior, sem contato de outro lote na pessoa ou na empresa, sem vínculo novo. O que fica é
 * devolvido em `mantidos`, com o motivo, para a tela mostrar.
 *
 * Roda com o cliente de serviço porque apaga em várias tabelas na ordem certa; quem chama
 * (a rota) já exigiu administrador da organização. Toda consulta filtra por `organization_id`,
 * e as consultas de atividade partem de ids que saíram dessas consultas, nunca de entrada crua.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type SB = SupabaseClient;

/** Folga entre o fim do lote e "edição posterior": o enriquecimento e os gatilhos gravam logo depois. */
export const FOLGA_DO_LOTE_MS = 60_000;

const TAMANHO_DO_LOTE = 200;

/**
 * Toda tabela com chave estrangeira para `contacts` na coluna `contact_id`. Existir uma linha em
 * qualquer uma delas = o contato teve vida depois da importação e NÃO é apagado. O critério não
 * abre exceção: registro técnico (`llm_calls`, `job_queue`) também segura o contato.
 *
 * Tabela de módulo (`sales`, `loyalty_ledger`, `hotelaria_reservas`…) só existe quando o módulo é
 * instalado; numa instalação sem ele, a consulta conta como "nenhuma linha" (`idsComLinha`).
 *
 * A lista é cercada nos dois sentidos: `tests/unit/import-undo-tabelas.test.ts` compara com toda
 * FK para `contacts` escrita no `baseline.sql`, e `tests/invariants/desfazer-importacao-delete-real.test.ts`
 * compara com o catálogo do Postgres, com e sem os módulos instalados. FK nova para `contacts`
 * entra aqui ou em `FKS_DO_CONTATO_TRATADAS_A_PARTE`, com o motivo.
 */
export const TABELAS_COM_ATIVIDADE_DO_CONTATO = [
  "conversations",
  "messages",
  "crm_leads",
  "crm_tasks",
  "crm_proposals",
  "calendar_appointments",
  "calendar_waitlist",
  "sales",
  "mensagens_agendadas",
  "campaign_recipients",
  "demandas",
  "passagens_de_atendimento",
  "voice_calls",
  "ai_reply_drafts",
  "email_cadence_enrollments",
  "ouvidoria_manifestacoes",
  "satisfacao_do_atendimento",
  "contact_field_proposals",
  "contact_phones",
  "prospecting_candidates",
  "agent_case_chat_messages",
  "ai_agent_runs",
  "amigo_patient_links",
  "automation_rule_contact_claims",
  "automation_rule_runs",
  "before_send_traces",
  "campaign_suppressions",
  "channel_comments",
  "channel_session_groups",
  "contact_identities",
  "contato_mcp_credenciais",
  "crm_lead_activities",
  "cron_jobs",
  "email_cadence_recipients",
  "email_cadence_suppressions",
  "feegow_cadastros",
  "feegow_recibos",
  "followup_enrollments",
  "google_ads_click_refs",
  "hotelaria_reservas",
  "job_queue",
  "lead_checkpoints",
  "lead_notes",
  "lead_state",
  "lead_state_transitions",
  "lgpd_requests",
  "llm_calls",
  "loyalty_ledger",
  "mcp_oauth_pedidos",
  "meta_ads_click_refs",
  "meta_ctwa_click_dispatches",
  "orders",
  "send_ledger",
  "vendas_registradas",
  "webhook_lead_captures",
] as const;

/**
 * As FKs para `contacts` que NÃO entram em `TABELAS_COM_ATIVIDADE_DO_CONTATO`, cada uma com o
 * motivo. Chave = `tabela.coluna`.
 */
export const FKS_DO_CONTATO_TRATADAS_A_PARTE: Readonly<Record<string, string>> = {
  "import_rows.contact_id": "é o próprio lote: toda linha dele aponta para o contato que criou",
  "contacts.is_merged_into": "consultada à parte em planejarDesfazer (outra ficha juntada a esta)",
};

export type TipoDoItem = "contato" | "pessoa" | "empresa";

export type MotivoDeManter =
  | "ja_existia"
  | "tem_atividade"
  | "editado_depois"
  | "tem_contato"
  | "tem_pessoa"
  | "vinculo_novo"
  | "fundido";

export interface ItemMantido {
  tipo: TipoDoItem;
  id: string;
  motivo: MotivoDeManter;
}

export interface PlanoDeDesfazer {
  contatos: string[];
  pessoas: string[];
  empresas: string[];
  mantidos: ItemMantido[];
}

export interface ContagemApagada {
  contatos: number;
  pessoas: number;
  empresas: number;
}

export class DesfazerImportacaoErro extends Error {
  constructor(
    readonly codigo: "nao_encontrado" | "em_andamento" | "ja_desfeito" | "falha",
    mensagem: string,
    /** Só na falha no meio do DELETE: o que já tinha saído quando a etapa falhou. */
    readonly apagados?: ContagemApagada,
  ) {
    super(mensagem);
  }
}

interface Lote {
  id: string;
  created_by: string | null;
  created_at: string;
  completed_at: string | null;
  status: string;
  undone_at: string | null;
}

function emPedacos<T>(itens: readonly T[], tamanho = TAMANHO_DO_LOTE): T[][] {
  const saida: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) saida.push(itens.slice(i, i + tamanho));
  return saida;
}

function unicos(itens: Array<string | null | undefined>): string[] {
  return [...new Set(itens.filter((x): x is string => typeof x === "string" && x.length > 0))];
}

/**
 * Quais dos `ids` têm ao menos uma linha em `tabela.coluna`. Uma consulta devolve no máximo
 * `LIMITE` linhas; os ids já achados saem da lista e a consulta repete até não achar mais —
 * assim um contato com milhares de mensagens não esconde a atividade dos outros.
 *
 * Tabela que não existe (módulo não instalado: `42P01` no Postgres, `PGRST205` no PostgREST) não
 * tem linha nenhuma. Qualquer outro erro continua sendo falha: o desfazer fecha em vez de apagar.
 */
async function idsComLinha(
  admin: SB,
  tabela: string,
  coluna: string,
  ids: readonly string[],
  organizationId?: string,
): Promise<Set<string>> {
  const achados = new Set<string>();
  let pendentes = [...ids];
  while (pendentes.length > 0) {
    let consulta = admin.from(tabela).select(coluna).in(coluna, pendentes).limit(1000);
    if (organizationId) consulta = consulta.eq("organization_id", organizationId);
    const { data, error } = await consulta;
    if (error?.code === "42P01" || error?.code === "PGRST205") return achados;
    if (error) throw new DesfazerImportacaoErro("falha", `${tabela}: ${error.message}`);
    const linhas = (data ?? []) as unknown as Array<Record<string, string | null>>;
    const novos = unicos(linhas.map((l) => l[coluna])).filter((id) => !achados.has(id));
    if (novos.length === 0) break;
    for (const id of novos) achados.add(id);
    pendentes = pendentes.filter((id) => !achados.has(id));
  }
  return achados;
}

async function lerLote(admin: SB, organizationId: string, batchId: string): Promise<Lote> {
  const { data, error } = await admin
    .from("import_batches")
    .select("id, created_by, created_at, completed_at, status, undone_at")
    .eq("organization_id", organizationId)
    .eq("id", batchId)
    .maybeSingle();
  if (error) throw new DesfazerImportacaoErro("falha", error.message);
  if (!data) throw new DesfazerImportacaoErro("nao_encontrado", "Importação não encontrada.");
  const lote = data as Lote;
  if (lote.undone_at) throw new DesfazerImportacaoErro("ja_desfeito", "Esta importação já foi desfeita.");
  if (lote.status !== "completed" || !lote.completed_at) {
    throw new DesfazerImportacaoErro("em_andamento", "A importação ainda não terminou.");
  }
  return lote;
}

/** O registro nasceu na janela do lote e pelo autor do lote (prova de que o lote o criou). */
function nasceuNoLote(
  registro: { created_at: string; created_by?: string | null },
  lote: Lote,
): boolean {
  const nascimento = Date.parse(registro.created_at);
  const inicio = Date.parse(lote.created_at) - FOLGA_DO_LOTE_MS;
  const fim = Date.parse(lote.completed_at as string) + FOLGA_DO_LOTE_MS;
  if (!(nascimento >= inicio && nascimento <= fim)) return false;
  return (registro.created_by ?? null) === (lote.created_by ?? null);
}

function editadoDepois(registro: { updated_at: string | null }, lote: Lote): boolean {
  if (!registro.updated_at) return false;
  return Date.parse(registro.updated_at) > Date.parse(lote.completed_at as string) + FOLGA_DO_LOTE_MS;
}

/** O que o desfazer apagaria e o que manteria, SEM apagar nada. */
export async function planejarDesfazer(
  admin: SB,
  opts: { organizationId: string; batchId: string },
): Promise<PlanoDeDesfazer> {
  const { organizationId, batchId } = opts;
  const lote = await lerLote(admin, organizationId, batchId);

  // As linhas do lote: só as que deram certo têm algo gravado.
  const contatosDoLote: string[] = [];
  const pessoasDoLote: string[] = [];
  const empresasDoLote: string[] = [];
  for (let pagina = 0; ; pagina += 1) {
    const { data, error } = await admin
      .from("import_rows")
      .select("company_id, person_id, contact_id")
      .eq("organization_id", organizationId)
      .eq("batch_id", batchId)
      .order("row_number", { ascending: true })
      .range(pagina * 1000, pagina * 1000 + 999);
    if (error) throw new DesfazerImportacaoErro("falha", error.message);
    const linhas = (data ?? []) as Array<{
      company_id: string | null;
      person_id: string | null;
      contact_id: string | null;
    }>;
    for (const l of linhas) {
      if (l.contact_id) contatosDoLote.push(l.contact_id);
      if (l.person_id) pessoasDoLote.push(l.person_id);
      if (l.company_id) empresasDoLote.push(l.company_id);
    }
    if (linhas.length < 1000) break;
  }
  const idsContatos = unicos(contatosDoLote);
  const idsPessoas = unicos(pessoasDoLote);
  const idsEmpresas = unicos(empresasDoLote);

  const plano: PlanoDeDesfazer = { contatos: [], pessoas: [], empresas: [], mantidos: [] };
  const manter = (tipo: TipoDoItem, id: string, motivo: MotivoDeManter) =>
    plano.mantidos.push({ tipo, id, motivo });

  // ── Contatos ────────────────────────────────────────────────────────────────
  type ContatoLido = {
    id: string;
    source: string | null;
    source_metadata: Record<string, unknown> | null;
    updated_at: string | null;
  };
  const contatos: ContatoLido[] = [];
  for (const pedaco of emPedacos(idsContatos)) {
    const { data, error } = await admin
      .from("contacts")
      .select("id, source, source_metadata, updated_at")
      .eq("organization_id", organizationId)
      .in("id", pedaco);
    if (error) throw new DesfazerImportacaoErro("falha", error.message);
    contatos.push(...((data ?? []) as ContatoLido[]));
  }
  const criadosPeloLote = contatos.filter(
    (c) => c.source === "import_csv" && c.source_metadata?.import_batch_id === batchId,
  );
  const criadosIds = new Set(criadosPeloLote.map((c) => c.id));
  for (const id of idsContatos) {
    if (!criadosIds.has(id)) manter("contato", id, "ja_existia");
  }

  const comAtividade = new Set<string>();
  for (const pedaco of emPedacos([...criadosIds])) {
    for (const tabela of TABELAS_COM_ATIVIDADE_DO_CONTATO) {
      for (const id of await idsComLinha(admin, tabela, "contact_id", pedaco)) comAtividade.add(id);
    }
    // Outra ficha juntada a esta: apagar levaria o histórico dela junto.
    for (const id of await idsComLinha(admin, "contacts", "is_merged_into", pedaco, organizationId)) comAtividade.add(id);
  }
  for (const c of criadosPeloLote) {
    if (comAtividade.has(c.id)) manter("contato", c.id, "tem_atividade");
    else if (editadoDepois(c, lote)) manter("contato", c.id, "editado_depois");
    else plano.contatos.push(c.id);
  }
  const contatosQueSaem = new Set(plano.contatos);

  // ── Pessoas ─────────────────────────────────────────────────────────────────
  type PessoaLida = { id: string; created_at: string; created_by: string | null; updated_at: string | null };
  const pessoas: PessoaLida[] = [];
  for (const pedaco of emPedacos(idsPessoas)) {
    const { data, error } = await admin
      .from("people")
      .select("id, created_at, created_by, updated_at")
      .eq("organization_id", organizationId)
      .in("id", pedaco);
    if (error) throw new DesfazerImportacaoErro("falha", error.message);
    pessoas.push(...((data ?? []) as PessoaLida[]));
  }
  const pessoasQueSaem = new Set<string>();
  for (const pedaco of emPedacos(pessoas)) {
    const ids = pedaco.map((p) => p.id);
    // Contatos que continuam apontando para a pessoa (os que o desfazer apaga não contam).
    const restantes = new Set<string>();
    const { data: ligados, error: erroLigados } = await admin
      .from("contacts")
      .select("id, person_id")
      .eq("organization_id", organizationId)
      .in("person_id", ids);
    if (erroLigados) throw new DesfazerImportacaoErro("falha", erroLigados.message);
    for (const l of (ligados ?? []) as Array<{ id: string; person_id: string }>) {
      if (!contatosQueSaem.has(l.id)) restantes.add(l.person_id);
    }
    // Vínculo com empresa feito depois do lote.
    const { data: vinculos, error: erroVinculos } = await admin
      .from("company_people")
      .select("person_id, created_at")
      .eq("organization_id", organizationId)
      .in("person_id", ids);
    if (erroVinculos) throw new DesfazerImportacaoErro("falha", erroVinculos.message);
    const comVinculoNovo = new Set<string>();
    for (const v of (vinculos ?? []) as Array<{ person_id: string; created_at: string }>) {
      if (Date.parse(v.created_at) > Date.parse(lote.completed_at as string) + FOLGA_DO_LOTE_MS) {
        comVinculoNovo.add(v.person_id);
      }
    }
    for (const p of pedaco) {
      if (!nasceuNoLote(p, lote)) manter("pessoa", p.id, "ja_existia");
      else if (restantes.has(p.id)) manter("pessoa", p.id, "tem_contato");
      else if (comVinculoNovo.has(p.id)) manter("pessoa", p.id, "vinculo_novo");
      else if (editadoDepois(p, lote)) manter("pessoa", p.id, "editado_depois");
      else {
        plano.pessoas.push(p.id);
        pessoasQueSaem.add(p.id);
      }
    }
  }

  // ── Empresas ────────────────────────────────────────────────────────────────
  type EmpresaLida = { id: string; created_at: string; created_by: string | null };
  const empresas: EmpresaLida[] = [];
  for (const pedaco of emPedacos(idsEmpresas)) {
    const { data, error } = await admin
      .from("companies")
      .select("id, created_at, created_by")
      .eq("organization_id", organizationId)
      .in("id", pedaco);
    if (error) throw new DesfazerImportacaoErro("falha", error.message);
    empresas.push(...((data ?? []) as EmpresaLida[]));
  }
  for (const pedaco of emPedacos(empresas)) {
    const ids = pedaco.map((e) => e.id);
    const comPessoa = new Set<string>();
    const { data: vinculos, error: erroVinculos } = await admin
      .from("company_people")
      .select("company_id, person_id")
      .eq("organization_id", organizationId)
      .in("company_id", ids);
    if (erroVinculos) throw new DesfazerImportacaoErro("falha", erroVinculos.message);
    for (const v of (vinculos ?? []) as Array<{ company_id: string; person_id: string }>) {
      if (!pessoasQueSaem.has(v.person_id)) comPessoa.add(v.company_id);
    }
    const comContato = new Set<string>();
    const { data: ligados, error: erroLigados } = await admin
      .from("contacts")
      .select("id, company_id")
      .eq("organization_id", organizationId)
      .in("company_id", ids);
    if (erroLigados) throw new DesfazerImportacaoErro("falha", erroLigados.message);
    for (const l of (ligados ?? []) as Array<{ id: string; company_id: string }>) {
      if (!contatosQueSaem.has(l.id)) comContato.add(l.company_id);
    }
    for (const e of pedaco) {
      if (!nasceuNoLote(e, lote)) manter("empresa", e.id, "ja_existia");
      else if (comPessoa.has(e.id)) manter("empresa", e.id, "tem_pessoa");
      else if (comContato.has(e.id)) manter("empresa", e.id, "tem_contato");
      else plano.empresas.push(e.id);
    }
  }

  return plano;
}

export interface ResultadoDoDesfazer {
  apagados: ContagemApagada;
  mantidos: ItemMantido[];
}

/**
 * Apaga o que `planejarDesfazer` aprovou, na ordem contatos, pessoas, empresas, e marca o lote.
 * Cada DELETE repete `organization_id`. Se uma etapa falha, o que já saiu continua fora e o lote
 * NÃO é marcado: refazer recalcula o plano, que agora é só o que sobrou. O erro leva em
 * `apagados` o que já saiu, para a rota auditar o desfazer parcial.
 */
export async function desfazerImportacao(
  admin: SB,
  opts: { organizationId: string; batchId: string; userId: string },
): Promise<ResultadoDoDesfazer> {
  const { organizationId, batchId, userId } = opts;
  const plano = await planejarDesfazer(admin, { organizationId, batchId });

  const apagados: ContagemApagada = { contatos: 0, pessoas: 0, empresas: 0 };
  const apagar = async (
    tabela: "contacts" | "people" | "companies",
    tipo: keyof ContagemApagada,
    ids: string[],
  ) => {
    for (const pedaco of emPedacos(ids)) {
      const { error } = await admin
        .from(tabela)
        .delete()
        .eq("organization_id", organizationId)
        .in("id", pedaco);
      if (error) throw new DesfazerImportacaoErro("falha", `${tabela}: ${error.message}`, { ...apagados });
      apagados[tipo] += pedaco.length;
    }
  };
  await apagar("contacts", "contatos", plano.contatos);
  await apagar("people", "pessoas", plano.pessoas);
  await apagar("companies", "empresas", plano.empresas);

  const { error } = await admin
    .from("import_batches")
    .update({ undone_at: new Date().toISOString(), undone_by: userId })
    .eq("organization_id", organizationId)
    .eq("id", batchId);
  if (error) throw new DesfazerImportacaoErro("falha", error.message, { ...apagados });

  return { apagados, mantidos: plano.mantidos };
}

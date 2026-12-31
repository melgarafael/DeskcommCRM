/**
 * Desfazer uma importação (A24).
 *
 * O lote diz, linha a linha, qual empresa, pessoa e contato a linha tocou — mas NÃO diz se a
 * linha CRIOU ou só REAPROVEITOU (empresa com o mesmo CNPJ, contato que já existia). Por isso
 * o desfazer só apaga o que se PROVA criado por este lote:
 *
 *  - contato: `source = 'import_csv'` e `source_metadata.import_batch_id` é o lote;
 *  - pessoa e empresa: nasceram dentro da janela do lote (com 60 s de folga) e pelo mesmo autor.
 *
 * E mesmo o que o lote criou só sai se NÃO teve uso depois: nenhuma linha em tabela com chave
 * estrangeira para ele (lida do catálogo, então FK nova e tabela de módulo entram sozinhas), nenhum
 * `crm_lead_links` apontando para o contato, nenhuma linha de OUTRO lote, sem edição posterior.
 *
 * Quem decide e apaga é `public.fn_importacao_desfazer`, numa transação só: trava o lote (dois
 * pedidos ao mesmo tempo, só um apaga), trava as fichas e confere o uso na mesma instrução do
 * DELETE — uma linha gravada no meio não é levada em cascata. A prévia é a mesma função com
 * `p_apagar = false`. A prova contra o Postgres está em
 * `tests/invariants/desfazer-importacao-delete-real.test.ts`.
 *
 * Roda com o cliente de serviço; quem chama (a rota) já exigiu administrador e passa a org da
 * sessão.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type TipoDoItem = "contato" | "pessoa" | "empresa";

export type MotivoDeManter =
  | "ja_existia"
  | "tem_atividade"
  | "editado_depois"
  | "tem_contato"
  | "tem_pessoa"
  | "vinculo_novo";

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

type CodigoDoErro = "nao_encontrado" | "em_andamento" | "ja_desfeito" | "falha";

export class DesfazerImportacaoErro extends Error {
  constructor(
    readonly codigo: CodigoDoErro,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

const MENSAGEM: Record<Exclude<CodigoDoErro, "falha">, string> = {
  nao_encontrado: "Importação não encontrada.",
  em_andamento: "A importação ainda não terminou.",
  ja_desfeito: "Esta importação já foi desfeita.",
};

type RespostaDaFuncao = PlanoDeDesfazer | { erro: Exclude<CodigoDoErro, "falha"> };

async function chamar(
  admin: SupabaseClient,
  opts: { organizationId: string; batchId: string; userId: string | null; apagar: boolean },
): Promise<PlanoDeDesfazer> {
  const { data, error } = await admin.rpc("fn_importacao_desfazer", {
    p_org: opts.organizationId,
    p_lote: opts.batchId,
    p_ator: opts.userId,
    p_apagar: opts.apagar,
  });
  if (error) throw new DesfazerImportacaoErro("falha", error.message);
  const resposta = data as RespostaDaFuncao | null;
  if (!resposta) throw new DesfazerImportacaoErro("falha", "fn_importacao_desfazer não respondeu.");
  if ("erro" in resposta) throw new DesfazerImportacaoErro(resposta.erro, MENSAGEM[resposta.erro]);
  return resposta;
}

/** O que o desfazer apagaria e o que manteria, SEM apagar nada. */
export function planejarDesfazer(
  admin: SupabaseClient,
  opts: { organizationId: string; batchId: string },
): Promise<PlanoDeDesfazer> {
  return chamar(admin, { ...opts, userId: null, apagar: false });
}

export interface ResultadoDoDesfazer {
  apagados: { contatos: number; pessoas: number; empresas: number };
  mantidos: ItemMantido[];
}

/**
 * Apaga o que o lote criou e não teve uso, e marca o lote. Tudo ou nada: se falhar, nada sai e
 * o lote não fica marcado. `apagados` conta as linhas que o DELETE realmente apagou.
 */
export async function desfazerImportacao(
  admin: SupabaseClient,
  opts: { organizationId: string; batchId: string; userId: string },
): Promise<ResultadoDoDesfazer> {
  const r = await chamar(admin, { ...opts, apagar: true });
  return {
    apagados: { contatos: r.contatos.length, pessoas: r.pessoas.length, empresas: r.empresas.length },
    mantidos: r.mantidos,
  };
}

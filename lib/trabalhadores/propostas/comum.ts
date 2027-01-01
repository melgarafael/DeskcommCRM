import type { SupabaseClient } from "@supabase/supabase-js";
import type pg from "pg";

import { FRASE_DO_MODELO_FORA_DO_PLANO, MODELO_FORA_DO_PLANO } from "@/lib/ai/modelos-do-plano/vocabulario";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { audit } from "@/lib/audit";
import type { Role } from "@/lib/auth/types";

import type { SituacaoDaProposta } from "../contratos";
import type { EfeitoPrevisto, ItemDaProposta, PropostaGravada } from "../operacoes/tipos";

/** Cada recusa: situação HTTP e a frase de quem usa. O código da API é `trabalhadores_<chave>`. */
const RECUSAS = {
  agente_a_escolher: [422, "Escolha um agente só para receber esta melhoria."],
  aprovador_sem_acesso: [409, "Quem aprovou não tem mais acesso para isto. A proposta voltou para revisão."],
  autonomia_insuficiente: [403, "Este trabalhador só observa. Aumente a autonomia dele para receber propostas."],
  autor_sem_acesso: [403, "Só gerentes e administradores decidem propostas."],
  conta_de_outra_pessoa: [403, "Este trabalhador usa a conta de outra pessoa, e só quem conectou a conta pode fazer isso. Escolha outro trabalhador."],
  conteudo_invalido: [422, "A mudança proposta está incompleta ou fora do formato."],
  decisao_indisponivel: [422, "Esta sugestão só pode ser aprovada ou descartada."],
  efeito_desconhecido: [422, "O sistema não consegue dizer o que esta mudança provocaria, então ela não pode ser aplicada."],
  empresa_desligada: [409, "Os trabalhadores estão desligados nesta empresa."],
  ensaio_caso_protegido_em_teste: [409, "Há um teste em andamento com uma pergunta que não pode piorar. Espere ele terminar para aprovar. Se ele parar no meio, em até uma hora você pode pedir outro."],
  ensaio_caso_protegido_sem_resposta: [409, "Uma pergunta que não pode piorar ficou sem comparação em um teste deste agente. Teste esta proposta de novo ou libere a pergunta antes de aprovar."],
  ensaio_caso_sem_liberacao: [409, "Esta pergunta não precisa de liberação. Atualize a página."],
  ensaio_casos_demais: [422, "Cabem até 6 perguntas escritas em um teste, contando as que seguram a aprovação desta mudança."],
  ensaio_conversa_indisponivel: [422, "Esta conversa não pode ser testada: os dados foram apagados, o contato virou pessoal, ela não faz parte desta tarefa ou não tem uma pergunta em texto."],
  ensaio_em_andamento: [409, "Já há um teste em andamento para este agente."],
  ensaio_piorou_caso_protegido: [409, "Uma pergunta que não pode piorar piorou em um teste deste agente. Peça um ajuste, teste esta proposta de novo ou libere a pergunta antes de aprovar."],
  ensaio_sem_casos: [422, "Este agente ainda não tem conversas que sirvam de teste. Na proposta, abra “Escrever perguntas para o teste” e adicione uma pergunta."],
  ensaios_demais: [429, "O limite de testes de hoje foi atingido. Tente de novo amanhã."],
  impedida: [422, "A mudança não pode ser feita como está."],
  item_inexistente: [422, "Um dos itens não existe mais nesta proposta."],
  limite_do_mes: [409, "O limite de gasto do mês foi atingido."],
  [MODELO_FORA_DO_PLANO]: [422, FRASE_DO_MODELO_FORA_DO_PLANO],
  modelo_sem_preco: [422, "Não sabemos o preço do modelo de IA deste teste, e sem ele o limite de gasto não funciona. Escolha outro."],
  mudou_desde_a_aplicacao: [409, "Alguém mudou isto depois. Desfazer agora apagaria a mudança mais nova."],
  mudou_desde_a_previa: [409, "Algo mudou depois da aprovação. Nada mais foi aplicado: confira a proposta atual."],
  nada_a_aplicar: [422, "Não sobrou nada para aplicar nesta proposta."],
  nao_encontrado: [404, "Não encontrado."],
  operacao_fora_da_funcao: [403, "Este trabalhador não prepara este tipo de mudança."],
  papel_insuficiente: [403, "Só um administrador pode decidir esta proposta."],
  proposta_inexistente: [404, "Proposta não encontrada."],
  proposta_ja_decidida: [409, "Esta proposta já foi decidida."],
  proposta_mudou: [409, "A proposta mudou depois que você abriu. Confira a versão atual antes de decidir."],
  proposta_nao_aprovada: [409, "Esta proposta não está aprovada."],
  proposta_vencida: [409, "O prazo desta proposta terminou."],
  sem_ensaio_para_isto: [422, "Este tipo de mudança não tem teste."],
  sem_volta: [422, "Esta mudança não pode ser desfeita por aqui."],
  sugestao_nao_aplicada: [409, "A sugestão não pôde ser aplicada. Confira se o agente está no ar e com o número conectado."],
  tarefa_encerrada: [409, "A tarefa já foi encerrada."],
  tarefa_inexistente: [404, "Tarefa não encontrada."],
  texto_vazio: [422, "Escreva o que precisa mudar."],
  verba_esgotada: [409, "O valor reservado para esta tarefa já foi usado."],
} as const satisfies Record<string, readonly [number, string]>;
export type CodigoDeRecusa = keyof typeof RECUSAS;

/** Recusa de regra: vira 4xx na rota e resultado de ferramenta para o trabalhador. */
export class RecusaDeProposta extends Error {
  readonly status: number;
  readonly frase: string;
  constructor(readonly codigo: CodigoDeRecusa, readonly detalhes?: Record<string, unknown>, frase?: string) {
    super(`trabalhadores_${codigo}`);
    this.name = "RecusaDeProposta";
    this.status = RECUSAS[codigo][0];
    this.frase = frase ?? RECUSAS[codigo][1];
  }
}

/** Endereço sem um id de verdade é o mesmo que um id que não existe. */
export function exigirId(id: string | null): string {
  if (!id) throw new RecusaDeProposta("nao_encontrado");
  return id;
}

interface ErroDoBanco {
  message: string;
  code?: string;
}
export function erroDoBanco(erro: ErroDoBanco, onde: string): Error {
  const codigo = /^trabalhadores_([a-z_]+)$/.exec(erro.message)?.[1];
  if (codigo && codigo in RECUSAS) return new RecusaDeProposta(codigo as CodigoDeRecusa);
  return new Error(`${onde}: ${erro.message}`);
}

/** O resultado de uma consulta, já sem o erro: falha de leitura nunca vira lista vazia. */
export async function ler<T>(consulta: PromiseLike<{ data: unknown; error: ErroDoBanco | null }>, onde: string): Promise<T> {
  const { data, error } = await consulta;
  if (error) throw erroDoBanco(error, onde);
  return data as T;
}
export const chamar = <T>(admin: SupabaseClient, funcao: string, args: Record<string, unknown>): Promise<T> =>
  ler<T>(admin.rpc(funcao, args), funcao);

export async function emTransacao<T>(pool: pg.Pool, fazer: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("begin");
    const r = await fazer(db);
    await db.query("commit");
    return r;
  } catch (erro) {
    await db.query("rollback");
    if (erro instanceof RecusaDeProposta || !(erro instanceof Error) || !erro.message.startsWith("trabalhadores_")) throw erro;
    throw erroDoBanco(erro, "propostas");
  } finally {
    db.release();
  }
}

export interface LinhaDaProposta extends PropostaGravada {
  execucao_id: string | null;
  operacao: string;
  titulo: string;
  justificativa: string | null;
  impressao: string;
  situacao: SituacaoDaProposta;
  reversivel: boolean;
  valida_ate: string;
  versao_da_operacao: number;
  substitui_id: string | null;
  achado_id: string | null;
  redigido_em: string | null;
  itens: Array<ItemDaProposta & { motivo: string | null; aplicado_em: string | null }>;
}

export async function lerProposta(admin: SupabaseClient, orgId: string, id: string): Promise<LinhaDaProposta | null> {
  const [linha, itens] = await Promise.all([
    ler<Omit<LinhaDaProposta, "itens"> | null>(
      admin
        .from("trabalhadores_propostas")
        .select(
          "id, tarefa_id, execucao_id, operacao, titulo, justificativa, conteudo, base, efeitos, impressao, situacao, reversivel, valida_ate, versao_da_operacao, substitui_id, achado_id, redigido_em, created_at",
        )
        .eq("organization_id", orgId)
        .eq("id", id)
        .maybeSingle(),
      "trabalhadores_propostas",
    ),
    ler<LinhaDaProposta["itens"]>(
      admin
        .from("trabalhadores_itens")
        .select("id, ordem, chave, alvo_tipo, alvo_id, acao, antes, depois, efeitos, situacao, motivo, recibo, aplicado_em")
        .eq("organization_id", orgId)
        .eq("proposta_id", id)
        .order("ordem", { ascending: true }),
      "trabalhadores_itens",
    ),
  ]);
  return linha && { ...linha, itens };
}

/** Resumo do que o banco guardaria: a ida pelo JSON tira o que ele não guarda. */
export const resumo = (valor: unknown): string => hashDoCorpo(JSON.parse(JSON.stringify(valor ?? null)));

/** O que a pessoa aprova: operação, conteúdo, versões de origem, alvos e consequências. */
export const impressaoDaProposta = (p: {
  operacao: string;
  versao: number;
  conteudo: unknown;
  base: unknown;
  efeitos: unknown;
  itens: ReadonlyArray<{ alvo_tipo: string; alvo_id: string | null; acao: string; depois: unknown }>;
}): string =>
  resumo({
    operacao: p.operacao,
    versao: p.versao,
    conteudo: p.conteudo,
    base: p.base,
    itens: p.itens.map(({ alvo_tipo, alvo_id, acao, depois }) => ({ alvo_tipo, alvo_id, acao, depois })),
    efeitos: p.efeitos,
  });

export const impressaoAtual = (p: LinhaDaProposta): string => impressaoDaProposta({ ...p, versao: p.versao_da_operacao });

export const temEfeitoDesconhecido = (p: { efeitos: EfeitoPrevisto[]; itens: ReadonlyArray<{ efeitos: EfeitoPrevisto[] }> }) =>
  [...p.efeitos, ...p.itens.flatMap((i) => i.efeitos)].some((e) => e.classe === "desconhecido");

/** O papel de hoje, direto do vínculo. Quem saiu da empresa não tem nenhum. */
export async function papelDeHoje(admin: SupabaseClient, orgId: string, userId: string | null): Promise<Role | null> {
  if (!userId) return null;
  const vinculo = await ler<{ role: Role; accepted_at: string | null; revoked_at: string | null } | null>(
    admin
      .from("user_organizations")
      .select("role, accepted_at, revoked_at")
      .eq("organization_id", orgId)
      .eq("user_id", userId)
      .maybeSingle(),
    "user_organizations",
  );
  return vinculo?.accepted_at && !vinculo.revoked_at ? vinculo.role : null;
}

/** Uma entrada por mudança, só com códigos e ids: o texto da proposta pode citar cliente. */
export function auditar(
  quem: { orgId: string; userId: string | null; requestId: string },
  acao: "proposal_decided" | "proposal_applied" | "proposal_reverted" | "trial_created" | "trial_case_released",
  id: string,
  metadata: Record<string, unknown>,
): void {
  void audit({
    action: `trabalhadores.${acao}`,
    actorUserId: quem.userId,
    organizationId: quem.orgId,
    resourceType: acao.startsWith("trial_") ? "trabalhadores_ensaio" : "trabalhadores_proposta",
    resourceId: id,
    requestId: quem.requestId,
    metadata,
  });
}

type Fim = { situacao: string; motivo: string | null };
/** Ninguém sabe se está no ar: ainda se procura, ou a procura terminou sem resposta. */
export const semConfirmacao = (i: Fim): boolean => i.situacao === "incerto" || i.motivo === "nao_da_para_saber";
/** Mudou alguma coisa que ainda vale, ou pode ter mudado. */
export const comEfeito = (i: Fim): boolean => i.situacao === "aplicado" || i.motivo === "ficou_pela_metade" || semConfirmacao(i);

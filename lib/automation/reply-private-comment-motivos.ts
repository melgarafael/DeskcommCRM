/**
 * Os motivos da ação `reply_private_comment` (#5932) — vocabulário fechado,
 * compartilhado pelo executor, pelo módulo do provedor e pela aba Atividade.
 *
 * ─── Por que este arquivo é PURO, e por que ele existe ─────────────────────
 *
 * O recibo de uma automação só preserva o motivo que estiver na lista fechada
 * de `resultado-para-recibo.ts`; o resto vira `internal_error`, e quem opera lê
 * "erro interno" no lugar do fato. A tela da Atividade, por sua vez, só mostra
 * uma frase para o motivo que estiver no mapa dela. Duas listas escritas à mão
 * em arquivos diferentes divergem no primeiro motivo novo — é o defeito que a
 * guarda `motivo-de-parada-tem-frase` existe para matar.
 *
 * A fonte única aqui é um módulo sem banco, sem rede e sem React: o executor
 * (servidor), o módulo do provedor (`lib/channels/social/`) e a tela importam
 * os MESMOS códigos. Nada aqui decide se enviou; decide só como chamar o
 * desfecho.
 */

export const MOTIVO_DA_RESPOSTA_PRIVADA = {
  /** O evento não é do gatilho de comentário, ou veio sem os ids que o ligam à linha. */
  evento_sem_comentario: "evento_sem_comentario",
  /** Não há `channel_comments` desta organização para o `comment_id` do evento. */
  comentario_nao_encontrado: "comentario_nao_encontrado",
  /** A linha do comentário não confere com o evento (sessão, post ou contato). */
  comentario_divergente: "comentario_divergente",
  /** O autor do comentário foi apagado pela anonimização (`author_id = removido`). */
  comentario_autor_removido: "comentario_autor_removido",
  /** A sessão do comentário não existe nesta organização (ou não é social). */
  canal_nao_encontrado: "canal_nao_encontrado",
  /** A sessão foi arquivada. */
  conta_arquivada: "conta_arquivada",
  /** O operador desligou o canal (`metadata.disabled`). */
  canal_desativado: "canal_desativado",
  /** A sessão não está `WORKING` (desconectada, aguardando, com falha). */
  canal_inativo: "canal_inativo",
  /** A conta social não tem credencial utilizável. */
  conta_social_sem_chave: "conta_social_sem_chave",
  /** A leitura da sessão/credencial falhou (rede ou banco). */
  canal_indisponivel: "canal_indisponivel",
  /** A releitura da ficha do contato falhou: falha fechada. */
  contato_indisponivel: "contato_indisponivel",
  /** A organização foi suspensa/arquivada antes deste envio. */
  org_parada: "org_parada",
  /** Não foi possível reler o estado da organização: falha fechada. */
  org_indisponivel: "org_indisponivel",
  /** O canal está em modo de teste e este contato não está na lista. */
  fora_da_lista_de_teste: "fora_da_lista_de_teste",
  /** A ficha do contato foi anonimizada depois que o comentário entrou na fila. */
  contato_anonimizado: "contato_anonimizado",
  /** A ficha virou contato pessoal: fora da operação da empresa. */
  contato_pessoal: "contato_pessoal",
  /** O comentário tem mais de 7 dias: o Instagram não aceita mais a resposta. */
  janela_de_7_dias_expirada: "janela_de_7_dias_expirada",
  /** O subcódigo 2534023: este comentário já recebeu a resposta privada. */
  comentario_ja_respondido: "comentario_ja_respondido",
  /** `privateReplyConsumed`: a chance foi gasta, sem como confirmar a entrega. */
  oportunidade_de_resposta_esgotada: "oportunidade_de_resposta_esgotada",
  /** 429 com `not_sent`: o limite do provedor recusou o envio, nada saiu. */
  limite_do_provedor: "limite_do_provedor",
  /** 502/`unknown`, timeout ou rede: o pedido pode ter chegado; não reenviar. */
  resultado_incerto: "resultado_incerto",
  /** Recusa do provedor que não é um dos casos acima. */
  falha_do_provedor: "falha_do_provedor",
  /** Subcódigo 2534014: o autor do comentário não é mais encontrado. */
  comentador_nao_encontrado: "comentador_nao_encontrado",
  /** Subcódigo 2534025: o comentário não é elegível para resposta privada. */
  comentario_nao_elegivel: "comentario_nao_elegivel",
  /** Subcódigo 2534066: o autor recusou a mensagem privada. */
  comentario_recusado: "comentario_recusado",
  /** O modelo renderizou vazio — não se manda DM em branco. */
  texto_da_resposta_vazio: "texto_da_resposta_vazio",
  /** A regra está sem o texto obrigatório. */
  missing_config: "missing_config",
  /** Falha de leitura/gravação inesperada. */
  internal_error: "internal_error",
} as const;

export type MotivoDaRespostaPrivada =
  (typeof MOTIVO_DA_RESPOSTA_PRIVADA)[keyof typeof MOTIVO_DA_RESPOSTA_PRIVADA];

/**
 * Os motivos em que a ação NÃO tentou falar com o cliente e isso é o desfecho
 * esperado da regra — não um defeito a corrigir.
 *
 * É o conjunto que a aba Atividade usa para trocar o selo "Falhou" por
 * "Ignorado": o agregador do motor continua gravando `failed` (a doutrina dele
 * é que `skipped` não saiu e a fila não resolve sozinha), mas para esta ação a
 * leitura honesta é "a regra viu o comentário e decidiu não mandar".
 *
 * Fora da lista ficam os estados que pedem conserto: comentário que sumiu,
 * evento que não confere, conta sem credencial, falha de leitura e texto vazio.
 */
const ESPERADOS: ReadonlySet<string> = new Set([
  MOTIVO_DA_RESPOSTA_PRIVADA.comentario_ja_respondido,
  MOTIVO_DA_RESPOSTA_PRIVADA.janela_de_7_dias_expirada,
  MOTIVO_DA_RESPOSTA_PRIVADA.oportunidade_de_resposta_esgotada,
  MOTIVO_DA_RESPOSTA_PRIVADA.limite_do_provedor,
  MOTIVO_DA_RESPOSTA_PRIVADA.conta_arquivada,
  MOTIVO_DA_RESPOSTA_PRIVADA.canal_desativado,
  MOTIVO_DA_RESPOSTA_PRIVADA.canal_inativo,
  MOTIVO_DA_RESPOSTA_PRIVADA.comentador_nao_encontrado,
  MOTIVO_DA_RESPOSTA_PRIVADA.comentario_nao_elegivel,
  MOTIVO_DA_RESPOSTA_PRIVADA.comentario_recusado,
  // Recusas de conformidade: o contato pediu para não receber, ou não existe
  // mais ficha para ele. São o motivo de a ação existir com guarda. A ficha
  // anonimizada e o autor removido entram pelo mesmo princípio: o direito ao
  // apagamento vence a automação que já estava na fila.
  "contact_blocked",
  "consent_declined",
  MOTIVO_DA_RESPOSTA_PRIVADA.contato_anonimizado,
  MOTIVO_DA_RESPOSTA_PRIVADA.comentario_autor_removido,
  MOTIVO_DA_RESPOSTA_PRIVADA.fora_da_lista_de_teste,
  MOTIVO_DA_RESPOSTA_PRIVADA.contato_pessoal,
  MOTIVO_DA_RESPOSTA_PRIVADA.org_parada,
]);

/** O motivo é um "não enviei de propósito" desta ação? */
export function motivoEsperadoDaRespostaPrivada(motivo: string): boolean {
  return ESPERADOS.has(motivo);
}

/** Os motivos que o recibo guarda como falha (tentou ou não conseguiu ler). */
const DE_FALHA: ReadonlySet<string> = new Set([
  MOTIVO_DA_RESPOSTA_PRIVADA.conta_social_sem_chave,
  MOTIVO_DA_RESPOSTA_PRIVADA.canal_indisponivel,
  MOTIVO_DA_RESPOSTA_PRIVADA.resultado_incerto,
  MOTIVO_DA_RESPOSTA_PRIVADA.falha_do_provedor,
  MOTIVO_DA_RESPOSTA_PRIVADA.missing_config,
  MOTIVO_DA_RESPOSTA_PRIVADA.internal_error,
  MOTIVO_DA_RESPOSTA_PRIVADA.contato_indisponivel,
  MOTIVO_DA_RESPOSTA_PRIVADA.org_indisponivel,
]);

export interface AcaoDeRunDaRespostaPrivada {
  type?: unknown;
  status?: unknown;
  error?: unknown;
  detail?: { reason?: unknown; acao_alvo?: unknown } | null;
}

/**
 * A ação que de fato executou a resposta privada. `ai_decide` devolve o
 * resultado da ação-alvo com `type: "ai_decide"` e o alvo em
 * `detail.acao_alvo`; olhar só o `type` faria a decisão escapar das duas
 * réguas (página e MCP) e aparecer como falha.
 */
function alvoDaRespostaPrivada(acao: AcaoDeRunDaRespostaPrivada): string | null {
  if (acao.type === "reply_private_comment") return "reply_private_comment";
  if (acao.type === "ai_decide" && typeof acao.detail?.acao_alvo === "string") {
    return acao.detail.acao_alvo;
  }
  return null;
}

function motivoDaAcao(acao: AcaoDeRunDaRespostaPrivada): string {
  return String(acao.detail?.reason ?? acao.error ?? "");
}

/**
 * O run só tem a resposta privada e TODOS os pulos são esperados. É a mesma
 * régua que a aba Atividade usa para trocar "Falhou" por "Ignorado" e que o
 * MCP usa para não devolver um falso positivo em `only_failures`.
 */
export function runSoTemRespostaPrivadaIgnorada(
  acoes: readonly AcaoDeRunDaRespostaPrivada[],
): boolean {
  return (
    acoes.length > 0 &&
    acoes.every(
      (acao) =>
        alvoDaRespostaPrivada(acao) === "reply_private_comment" &&
        acao.status === "skipped" &&
        motivoEsperadoDaRespostaPrivada(motivoDaAcao(acao)),
    )
  );
}

/** Os motivos esperados de um run, na ordem em que as ações aparecem. */
export function motivosEsperadosDaRespostaPrivada(
  acoes: readonly AcaoDeRunDaRespostaPrivada[],
): string[] {
  return acoes
    .filter(
      (acao) =>
        alvoDaRespostaPrivada(acao) === "reply_private_comment" &&
        acao.status === "skipped" &&
        motivoEsperadoDaRespostaPrivada(motivoDaAcao(acao)),
    )
    .map(motivoDaAcao);
}

/**
 * A execução não tem NENHUM desfecho que precise de conserto: todas as ações
 * são sucesso ou pulo esperado da resposta privada (direta ou escolhida por
 * `ai_decide`). É a régua do `only_failures`; um run vazio não conta como limpo.
 */
export function runSemFalhaReal(acoes: readonly AcaoDeRunDaRespostaPrivada[]): boolean {
  return (
    acoes.length > 0 &&
    acoes.every(
      (acao) =>
        acao.status === "success" ||
        (alvoDaRespostaPrivada(acao) === "reply_private_comment" &&
          acao.status === "skipped" &&
          motivoEsperadoDaRespostaPrivada(motivoDaAcao(acao))),
    )
  );
}

/** O status do recibo para um motivo devolvido pelo executor/provedor. */
export function statusDoMotivoDaRespostaPrivada(motivo: string): "skipped" | "failed" {
  return DE_FALHA.has(motivo) ? "failed" : "skipped";
}
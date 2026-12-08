/**
 * A CITAÇÃO no `send_message` do agente (#4880, ponto 2).
 *
 * O adaptador do canal oficial já sabe citar desde o ponto 1 (`contextPayload`,
 * `adapters/meta-cloud.ts:121`), e a rota de mensagens já traduz o NOSSO id para
 * o id do provider (`app/api/v1/messages/_handler.ts:1192`). O que faltava era a
 * ferramenta: o modelo não tinha como dizer "responda citando ESTA mensagem".
 *
 * ─── O rótulo, e por que ele não é o id ──────────────────────────────────────
 *
 * O modelo não deve carregar um UUID (36 caracteres por mensagem no prompt, e um
 * endereço interno na boca dele). O histórico entrega um rótulo curto e estável
 * por mensagem — os 8 primeiros caracteres do id, que o modelo copia e devolve.
 * Aqui o rótulo volta a ser a LINHA, e a linha é quem sabe o `external_id`.
 *
 * Estável de propósito: prefixo do id não muda quando a janela do histórico
 * desliza, então uma mensagem citada depois de um `get_lead_context` novo aponta
 * para a mesma linha. Índice posicional ("a 3ª de baixo") mudaria.
 *
 * ─── O desenho do desfecho ──────────────────────────────────────────────────
 *
 * Citação é enfeite da conversa, nunca condição de envio (`OutboundEnvelope`).
 * Por isso o rótulo que não resolve NÃO derruba a mensagem: ela sai solta e o
 * motivo vai para o log. A única recusa é a do canal que SABEMOS que não cita —
 * ali o silêncio ensinaria o modelo a repetir o pedido para sempre.
 */
import type { Queryable } from "../queue/queue";

/** Quantos caracteres do id formam o rótulo (`ref`) que o modelo vê. */
export const TAMANHO_DO_REF = 8;

/**
 * Janela da busca da citada, em dias.
 *
 * A Cloud API só desenha a citação de mensagens com até 30 dias; o teto daqui é
 * um pouco maior para não recusar antes do provider, e existe sobretudo para
 * limitar a varredura (o casamento é por prefixo do id, sem índice).
 */
const JANELA_DA_CITACAO_DIAS = 45;

/** O rótulo curto de uma mensagem — o MESMO que o histórico mostra. */
export function refDaMensagem(id: string | null | undefined): string | null {
  const limpo = (id ?? "").replace(/-/g, "").toLowerCase();
  return /^[0-9a-f]+$/.test(limpo) && limpo.length >= TAMANHO_DO_REF
    ? limpo.slice(0, TAMANHO_DO_REF)
    : null;
}

/** Por que a citação não foi usada (a mensagem sai solta). */
export type MotivoDeCitacaoSolta =
  /** nenhuma linha desta conversa casa com o rótulo */
  | "nao_encontrada"
  /** o rótulo casa com mais de uma linha — citar a errada é pior que não citar */
  | "ambigua"
  /** a linha citada foi apagada e não pode ser citada (#4787) */
  | "apagada"
  /** a linha existe mas o provider nunca viu um id dela (envio que não saiu) */
  | "sem_id_externo"
  /** a leitura falhou — banco fora, coluna ausente */
  | "erro";

export type ResolucaoDaCitacao =
  { ok: true; id: string } | { ok: false; motivo: MotivoDeCitacaoSolta };

export type DecisaoDeCitacao =
  /** o modelo não pediu citação */
  | { acao: "sem_citacao" }
  /** rótulo resolvido: o envio leva a citação */
  | { acao: "citar"; id: string }
  /** rótulo não resolveu: o envio sai solto e o motivo vai para o log */
  | { acao: "solta"; motivo: MotivoDeCitacaoSolta }
  /** o canal não sabe citar: recusa clara, o modelo reenvia sem o campo */
  | { acao: "recusar"; code: "citacao_nao_suportada"; message: string };

/**
 * Resolve o rótulo do modelo para a LINHA desta conversa.
 *
 * Escopo duro: `organization_id` + `conversation_id` da própria leitura — citar
 * mensagem de outra conversa vazaria um atendimento para dentro de outro.
 * Nunca lança: falha de leitura é `motivo: 'erro'` e o envio segue.
 */
export async function resolverCitacaoDoEnvio(
  db: Queryable,
  input: { tenantId: string; conversationId: string; ref: string },
): Promise<ResolucaoDaCitacao> {
  const ref = input.ref.trim().toLowerCase();
  if (!/^[0-9a-f]{4,32}$/.test(ref)) return { ok: false, motivo: "nao_encontrada" };
  try {
    const { rows } = await db.query<{
      id: string;
      external_id: string | null;
      revoked_at: string | null;
    }>(
      `select id::text as id, external_id, revoked_at
         from messages
        where organization_id = $1 and conversation_id = $2
          and left(replace(id::text, '-', ''), $3) = $4
          and sent_at >= now() - ($5 || ' days')::interval
        order by sent_at desc
        limit 2`,
      [input.tenantId, input.conversationId, ref.length, ref, String(JANELA_DA_CITACAO_DIAS)],
    );
    if (rows.length === 0) return { ok: false, motivo: "nao_encontrada" };
    if (rows.length > 1) return { ok: false, motivo: "ambigua" };
    const linha = rows[0]!;
    if (linha.revoked_at !== null) return { ok: false, motivo: "apagada" };
    if (!linha.external_id) return { ok: false, motivo: "sem_id_externo" };
    return { ok: true, id: linha.id };
  } catch {
    return { ok: false, motivo: "erro" };
  }
}

/**
 * O desfecho da citação, sem banco no meio — é o que os testes medem.
 *
 * `alvo` é `null` quando a resolução nem foi tentada (canal conhecido que não
 * cita): recusar ali é decisão de canal, e ela vem ANTES de qualquer consulta.
 */
export function decidirCitacaoDoEnvio(input: {
  ref?: string | null;
  canalConhecido: boolean;
  canalCita: boolean;
  alvo: ResolucaoDaCitacao | null;
}): DecisaoDeCitacao {
  const ref = (input.ref ?? "").trim();
  if (ref === "") return { acao: "sem_citacao" };
  if (input.canalConhecido && !input.canalCita) {
    return {
      acao: "recusar",
      code: "citacao_nao_suportada",
      message:
        "O canal desta conversa não sabe citar mensagens, então NADA foi enviado. " +
        "Reenvie a mesma resposta SEM o campo `citando`.",
    };
  }
  if (input.alvo === null) return { acao: "solta", motivo: "nao_encontrada" };
  return input.alvo.ok
    ? { acao: "citar", id: input.alvo.id }
    : { acao: "solta", motivo: input.alvo.motivo };
}

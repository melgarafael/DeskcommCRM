/**
 * A16 — O CLIENTE QUE VOLTA: quando um negócio nasce por retomada, a conversa
 * do contato pode estar calada desde a passagem para humano e continuar calada
 * para sempre. O card novo em Retorno não limpa o silêncio (ele é da CONVERSA,
 * não do card), e a IA só volta a falar se alguém lembrar de "Devolver ao
 * automático".
 *
 * Esta função decide, sem tocar no banco, se a retomada deve devolver a conversa
 * ao automático. Quem a chama lê o estado e, quando a decisão é `devolver`, usa
 * a MESMA porta de toda devolução (`devolverAtendimentoAoAgente`), que ainda
 * confere de novo o contato "sempre humano" e se alguém assumiu no meio.
 *
 * É opt-in por funil (`opcaoLigada`): quem não liga nada fica como hoje. E a
 * assimetria é de propósito: na dúvida, NÃO devolve — devolver a conversa errada
 * faz a IA falar onde uma pessoa decidiu calar.
 */
import { instanteDoBanco } from "@/lib/tempo/agora";

export interface ConversaDoCliente {
  status: string | null;
  assignee_kind: string | null;
  assigned_to_user_id: string | null;
  /** `infinity`, um instante ou null. */
  bot_silenced_until: unknown;
}

export interface EntradaDaDecisao {
  opcaoLigada: boolean;
  negocio: { source: string | null; status: string | null };
  /** null = não foi possível ler (falha fechada). */
  contato: { ai_opt_out: boolean | null } | null;
  /** null = o contato não tem conversa aberta. */
  conversa: ConversaDoCliente | null;
  agora: number;
}

export type MotivoDeNaoDevolver =
  | "opcao_desligada"
  | "nao_e_retomada"
  | "negocio_encerrado"
  | "contato_ilegivel"
  | "contato_sempre_humano"
  | "sem_conversa_aberta"
  | "pessoa_no_comando"
  | "ia_ja_ativa";

export type DecisaoDaLiberacao =
  | { acao: "devolver" }
  | { acao: "pular"; motivo: MotivoDeNaoDevolver };

const STATUS_ABERTOS = ["open", "pending", "claimed", "ai_handling"];

const pular = (motivo: MotivoDeNaoDevolver): DecisaoDaLiberacao => ({ acao: "pular", motivo });

/** `infinity` e o que não é instante são silêncio sem prazo; null e instante passado, não. */
function silenciada(ate: unknown, agora: number): boolean {
  if (ate === null || ate === undefined) return false;
  const instante = instanteDoBanco(ate);
  return instante === null ? true : new Date(instante).getTime() > agora;
}

export function decidirLiberacaoDaConversa(e: EntradaDaDecisao): DecisaoDaLiberacao {
  if (!e.opcaoLigada) return pular("opcao_desligada");
  if (e.negocio.source !== "retomada") return pular("nao_e_retomada");
  if (e.negocio.status !== "open") return pular("negocio_encerrado");
  if (e.contato === null) return pular("contato_ilegivel");
  // Só `ai_opt_out` (a marca MANUAL "sempre atendimento humano"). `force_human` NÃO entra: ele é a
  // marca que a passagem do agente de IA liga no contato, e a conversa que a IA passou a uma pessoa
  // e ficou parada é justamente a do cliente que volta. A devolução solta essa marca por conta
  // própria, e conversa com pessoa no comando é pulada mais abaixo.
  if (e.contato.ai_opt_out !== false) {
    return pular("contato_sempre_humano");
  }
  if (e.conversa === null || !STATUS_ABERTOS.includes(e.conversa.status ?? "")) {
    return pular("sem_conversa_aberta");
  }
  if (e.conversa.assignee_kind === "user" || e.conversa.assigned_to_user_id !== null) {
    return pular("pessoa_no_comando");
  }
  if (!silenciada(e.conversa.bot_silenced_until, e.agora)) return pular("ia_ja_ativa");
  return { acao: "devolver" };
}

/**
 * A opção POR FUNIL, relida de `crm_pipelines.settings.retomada.devolver_conversa`.
 * Só o `true` explícito liga: chave ausente (todo funil de hoje), `false`, bloco
 * que não é objeto ou valor de outro tipo são DESLIGADO — a mesma régua das outras
 * opções por funil, para a tela nunca mostrar ligado o que o motor ignora.
 */
export function devolverConversaNaRetomada(
  settings: Record<string, unknown> | null | undefined,
): boolean {
  const bloco = settings?.retomada;
  if (typeof bloco !== "object" || bloco === null || Array.isArray(bloco)) return false;
  return (bloco as Record<string, unknown>).devolver_conversa === true;
}

/**
 * Encaminha uma ligação RECEBIDA pelo WaCalls ao agente de voz ativo da
 * organização — a fatia mínima do pedido "Agente de voz atender ligações
 * recebidas pelo WhatsApp (WaCalls), só entrada" (#4290).
 *
 * ─── O que esta fatia faz (e o que ainda NÃO faz) ───────────────────────────
 *
 * Faz o aceite automático da chamada: quando a opção da organização está
 * ligada, existe um agente de voz ativo e o contato pode falar com a IA, a
 * chamada é aceita no upstream com a identidade do agente e marcada em
 * `voice_calls` como atendida pela IA (`handled_by = 'ai'`, `ai_agent_id`,
 * `status = 'connected'`, `answered_at`). Com a opção desligada (padrão), nada
 * muda: a chamada segue tocando no painel para um humano atender.
 *
 * A PONTE DE ÁUDIO (WaCalls ↔ OpenAI Realtime), a transcrição e as ferramentas
 * na chamada ficam para a fatia seguinte. Por isso o aceite aqui é deliberadamente
 * separado em dependências injetadas: o teste prova a decisão e o efeito sem
 * abrir WebSocket nem tocar no WaCalls de verdade.
 *
 * ─── Regras que já valem nas outras portas de entrada ──────────────────────
 *
 * - opção desligada / ausente → não atende (caminho atual intacto);
 * - organização não operante → não atende;
 * - contato bloqueado, pessoal ou anonimizado → a IA não atende (mesmas
 *   recusas do agent de voz SIP / ingestão do WhatsApp);
 * - sem agente de voz ativo (`ai_agents.channel = 'voice'` e `is_active`) →
 *   não atende; a chamada volta a tocar para um humano;
 * - só ligação de ENTRADA, ainda tocando e sem dono humano → saída nunca é
 *   aceita automaticamente;
 * - falha ao aceitar no upstream → cai no comportamento atual (continua
 *   tocando para humano), sem marcar a linha como atendida pela IA.
 */

import { agenteAtendeChamadasLigado } from "@/lib/organizacao/agente-atende-chamadas";

/** Só o que o diário precisa; evita amarrar este módulo ao logger do worker. */
export interface DiarioDeAtendimento {
  info(mensagem: string, campos?: Record<string, unknown>): void;
  warn(mensagem: string, campos?: Record<string, unknown>): void;
  error(mensagem: string, campos?: Record<string, unknown>): void;
}

export interface OrganizacaoParaAtendimento {
  settings: unknown;
  /** `ehOperante(organizations.status)` — resolvido pelo repositório. */
  operante: boolean;
}

export interface ChamadaRecebidaParaAtendimento {
  id: string;
  direction: string;
  status: string;
  contactId: string | null;
  handledBy: string | null;
  ownerUserId: string | null;
}

export interface ContatoParaAtendimento {
  bloqueado: boolean;
  pessoal: boolean;
  anonimizado: boolean;
}

export interface RepositorioDeAtendimento {
  lerOrganizacao(organizationId: string): Promise<OrganizacaoParaAtendimento | null>;
  lerChamada(organizationId: string, wacallsCallId: string): Promise<ChamadaRecebidaParaAtendimento | null>;
  lerContato(organizationId: string, contactId: string): Promise<ContatoParaAtendimento | null>;
  buscarAgenteDeVozAtivo(organizationId: string): Promise<string | null>;
  marcarAtendidaPeloAgente(
    organizationId: string,
    wacallsCallId: string,
    agentId: string,
  ): Promise<boolean>;
}

export type MotivoDeNaoAtender =
  | "organizacao_nao_encontrada"
  | "opcao_desligada"
  | "organizacao_nao_operante"
  | "sem_linha"
  | "chamada_nao_elegivel"
  | "contato_recusado"
  | "sem_agente_de_voz";

export type DecisaoDeAtendimento =
  | { atender: true; agenteId: string }
  | { atender: false; motivo: MotivoDeNaoAtender };

export interface EntradaDaDecisao {
  opcaoLigada: boolean;
  organizacaoOperante: boolean;
  chamada: ChamadaRecebidaParaAtendimento | null;
  contato: ContatoParaAtendimento | null;
  agenteId: string | null;
}

/** A decisão inteira em função pura — testável sem banco, sem HTTP e sem env. */
export function decidirAtendimentoPeloAgente(entrada: EntradaDaDecisao): DecisaoDeAtendimento {
  if (!entrada.opcaoLigada) return { atender: false, motivo: "opcao_desligada" };
  if (!entrada.organizacaoOperante) return { atender: false, motivo: "organizacao_nao_operante" };

  const chamada = entrada.chamada;
  if (!chamada) return { atender: false, motivo: "sem_linha" };
  if (chamada.direction !== "inbound") return { atender: false, motivo: "chamada_nao_elegivel" };
  if (chamada.status !== "starting" && chamada.status !== "ringing") {
    return { atender: false, motivo: "chamada_nao_elegivel" };
  }
  // Já tem um humano na linha (ou a linha já foi assumida): a IA não atropela.
  if (chamada.ownerUserId || chamada.handledBy === "human" || chamada.handledBy === "ai_then_human") {
    return { atender: false, motivo: "chamada_nao_elegivel" };
  }
  if (chamada.handledBy !== null && chamada.handledBy !== "ai") {
    return { atender: false, motivo: "chamada_nao_elegivel" };
  }

  const contato = entrada.contato;
  if (contato && (contato.bloqueado || contato.pessoal || contato.anonimizado)) {
    return { atender: false, motivo: "contato_recusado" };
  }

  const agenteId = entrada.agenteId?.trim() ?? "";
  if (!agenteId) return { atender: false, motivo: "sem_agente_de_voz" };

  return { atender: true, agenteId };
}

/**
 * O `X-Client-Id` do aceite quando quem atende é a IA. O prefixo `ia:` faz o
 * valor NÃO ter forma de UUID: o `owner` que o WaCalls devolve no `call-status`
 * é gravado em `voice_calls.owner_user_id`, que é FK para `auth.users`, e o id
 * de um ai_agent não é usuário. Sem prefixo, a ponte tentaria gravar o agente
 * como dono e derrubaria o evento inteiro na constraint.
 */
export function clienteDoAgente(agentId: string): string {
  return `ia:${agentId}`;
}

export interface ResultadoDoAtendimento {
  atendeu: boolean;
  motivo?: MotivoDeNaoAtender | "falha_ao_aceitar";
  agenteId?: string;
  marcada?: boolean;
}

export interface ArgumentosDoAtendimento {
  repositorio: RepositorioDeAtendimento;
  acceptCall: (sessionId: string, callId: string, clientId: string) => Promise<void>;
  organizationId: string;
  wacallsSessionId: string;
  wacallsCallId: string;
  log: DiarioDeAtendimento;
}

/**
 * Lê o estado, decide e — só quando a decisão é atender — aceita no upstream e
 * marca a linha. Nunca lança: qualquer falha cai no caminho atual (humano).
 */
export async function atenderChamadaRecebidaPeloAgente(
  args: ArgumentosDoAtendimento,
): Promise<ResultadoDoAtendimento> {
  const { repositorio, organizationId, wacallsSessionId, wacallsCallId, log } = args;
  try {
    const organizacao = await repositorio.lerOrganizacao(organizationId);
    if (!organizacao) {
      return { atendeu: false, motivo: "organizacao_nao_encontrada" };
    }
    const opcaoLigada = agenteAtendeChamadasLigado(organizacao.settings);
    if (!opcaoLigada) {
      // Caminho de hoje: NÃO lê agente, NÃO lê contato, NÃO fala com o upstream.
      return { atendeu: false, motivo: "opcao_desligada" };
    }
    if (!organizacao.operante) {
      log.info("wacalls: agente não atende ligação de organização não operante", {
        organization_id: organizationId,
        wacalls_call_id: wacallsCallId,
      });
      return { atendeu: false, motivo: "organizacao_nao_operante" };
    }

    const chamada = await repositorio.lerChamada(organizationId, wacallsCallId);
    const agenteId = chamada ? await repositorio.buscarAgenteDeVozAtivo(organizationId) : null;
    const contato = chamada?.contactId
      ? await repositorio.lerContato(organizationId, chamada.contactId)
      : null;

    const decisao = decidirAtendimentoPeloAgente({
      opcaoLigada,
      organizacaoOperante: organizacao.operante,
      chamada,
      contato,
      agenteId,
    });
    if (!decisao.atender) {
      log.info("wacalls: ligação recebida segue para o humano", {
        organization_id: organizationId,
        wacalls_call_id: wacallsCallId,
        motivo: decisao.motivo,
      });
      return { atendeu: false, motivo: decisao.motivo };
    }

    try {
      await args.acceptCall(wacallsSessionId, wacallsCallId, clienteDoAgente(decisao.agenteId));
    } catch (err) {
      log.warn("wacalls: aceite automático pelo agente falhou — chamada segue tocando", {
        organization_id: organizationId,
        wacalls_call_id: wacallsCallId,
        agente_id: decisao.agenteId,
        error: err instanceof Error ? err.message : String(err),
      });
      return { atendeu: false, motivo: "falha_ao_aceitar", agenteId: decisao.agenteId };
    }

    const marcada = await repositorio.marcarAtendidaPeloAgente(
      organizationId,
      wacallsCallId,
      decisao.agenteId,
    );
    log.info("wacalls: ligação recebida aceita pelo agente de voz", {
      organization_id: organizationId,
      wacalls_call_id: wacallsCallId,
      agente_id: decisao.agenteId,
      marcada,
    });
    return { atendeu: true, agenteId: decisao.agenteId, marcada };
  } catch (err) {
    // Fail-open para o comportamento atual: a chamada continua tocando para
    // um humano; nunca derruba o SSE por causa do encaminhamento.
    log.error("wacalls: falha ao encaminhar chamada recebida ao agente", {
      organization_id: organizationId,
      wacalls_call_id: wacallsCallId,
      error: err instanceof Error ? err.message : String(err),
    });
    return { atendeu: false, motivo: "falha_ao_aceitar" };
  }
}

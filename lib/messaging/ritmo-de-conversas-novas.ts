/**
 * O SINAL DE RITMO PARA CONVERSAS NOVAS — avisa, nunca bloqueia (#5893).
 *
 * ## O que faltava, e por que aqui
 *
 * `ritmo-do-envio-por-token.ts` explica, com razão, que frear a DIGITAÇÃO do
 * atendente não faz sentido: ninguém escreve rápido o bastante para queimar um
 * número. O que queima é VOLUME DE CONTATOS NOVOS, e isso a tela não media em
 * lugar nenhum. Numa instalação real com 13 atendentes no mesmo número saíram 81
 * conversas novas num dia e 29 numa hora — 94% iniciadas pela equipe —, o número
 * foi restringido, e ninguém foi avisado em momento algum.
 *
 * Por isso este módulo NÃO tem caminho de recusa. Ele conta e devolve um nível;
 * quem decide o que fazer com ele é a tela, e a tela só mostra uma faixa. Um 409
 * aqui seria o CRM recusando o atendimento de um cliente para proteger um número
 * que ninguém pediu para proteger.
 *
 * ## A régua: `messages.abre_conversa`
 *
 * O motor do agente já tem a noção de "abordagem" (`pacing_ledger.abordagem`,
 * #3851), mas ela é escrita SÓ por quem passa pelo `before_send` — a tela não
 * passa, e é justamente o envio da tela que estourou o número. Por isso a marca
 * é da GRAVAÇÃO (`messages.abre_conversa`, primeira mensagem de saída numa
 * conversa sem mensagem anterior), e vale para qualquer origem: tela, token, MCP
 * ou IA. Contar por uma régua só é o que deixa o total explicável.
 *
 * A definição é "conversa sem NENHUMA mensagem anterior" — e não "primeira
 * mensagem para aquele contato naquele número". A diferença aparece em dois
 * casos (o contato teve outra conversa no mesmo número, ou foi abordado por
 * outro número), e o total continua sendo o que o WhatsApp vê: um contato novo
 * para aquele número começou a falar. Resposta nunca conta, porque a conversa
 * já tem a mensagem recebida antes de qualquer saída.
 *
 * ## Janelas MÓVEIS, e por quê
 *
 * "Última hora" e "últimas 24h" a partir de `agora`, não hora de calendário nem
 * dia do fuso: o risco é de rajada, e uma rajada das 10h50 às 11h10 atravessa a
 * fronteira do relógio sem aliviar em nada. Janela móvel também dispensa decidir
 * de quem é o fuso (organização? número?) para uma conta que é só um aviso.
 *
 * ## Só canal com risco de ban
 *
 * Provider sem `banRisk` (Meta Cloud e afins) não é restringido por volume, e
 * avisar ali seria ruído que ensina a ignorar a faixa. A pergunta vai para a
 * CAPACIDADE (`canalTemRiscoDeBanimento`), nunca para o nome do provider.
 *
 * ## Concorrência (conhecida e aceita)
 *
 * Dois atendentes no mesmo segundo leem a mesma contagem, e a contagem é feita
 * antes do insert da mensagem que acabou de sair: o número que o aviso mostra
 * pode ficar um atrás do real até a próxima leitura. Para um alerta isso é o
 * erro barato — o mesmo motivo já está escrito no freio por token. O que NÃO se
 * perde é a marca: `abre_conversa` é calculada por quem grava, e no pior caso
 * duas saídas simultâneas numa conversa virgem marcam as duas (contagem a mais,
 * nunca a menos).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CONVERSAS_NOVAS,
  type LimitesDeConversasNovas,
} from "@/lib/agent-engine/pacing/defaults";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";
import { numeroJaAquecido } from "@/lib/ai/pacing-knobs";

/** Janela da hora: 60 min MÓVEIS. */
export const JANELA_DA_HORA_MS = 60 * 60 * 1000;
/** Janela do dia: 24h MÓVEIS. */
export const JANELA_DO_DIA_MS = 24 * 60 * 60 * 1000;

/** Quantas conversas novas esta conexão abriu em cada janela. */
export interface ContagemDeConversasNovas {
  hora: number;
  dia: number;
}

/** O que a tela desenha — e o que o teste de tela lê. */
export interface AvaliacaoDoRitmo {
  /** `atencao` = passou do limiar (80% do limite) em alguma janela. */
  nivel: "ok" | "atencao";
  /** O número já saiu do aquecimento? Decide QUAL par de limites vale. */
  aquecido: boolean;
  limites: LimitesDeConversasNovas;
  contagem: ContagemDeConversasNovas;
  /** A janela que acendeu a faixa; `null` quando `nivel === "ok"`. */
  janela: "hora" | "dia" | null;
}

/** Os knobs da conexão que esta conta lê. Ausente = default do motor. */
export interface KnobsDoNumero {
  conversas_novas_por_hora: number | null;
  conversas_novas_por_dia: number | null;
  number_activated_at: string | null;
  warmup_daily_caps: unknown;
}

export interface CanalDaConversa {
  channelSessionId: string;
  provider: string | null;
}

export interface DepsDoRitmoDeConversasNovas {
  lerCanalDaConversa(organizationId: string, conversationId: string): Promise<CanalDaConversa | null>;
  lerKnobsDaConexao(organizationId: string, channelSessionId: string): Promise<KnobsDoNumero | null>;
  /** Quantas conversas novas a conexão abriu desde `desde` (inclusive). */
  contar(organizationId: string, channelSessionId: string, desde: Date): Promise<number>;
  agora(): Date;
}

/** Um override só vale se for inteiro positivo: lixo no banco cai no default. */
function limiteValido(valor: number | null | undefined): valor is number {
  return typeof valor === "number" && Number.isInteger(valor) && valor > 0;
}

/**
 * Os limites que valem para este número: o override da conexão quando ele é
 * válido, senão o default do degrau. Nunca lança — um número estragado em
 * `channel_knobs` não pode derrubar a tela de atendimento.
 */
export function limitesDeConversasNovas(
  aquecido: boolean,
  overrides?: Partial<Pick<KnobsDoNumero, "conversas_novas_por_hora" | "conversas_novas_por_dia">> | null,
): LimitesDeConversasNovas {
  const padrao = aquecido ? CONVERSAS_NOVAS.aquecido : CONVERSAS_NOVAS.emAquecimento;
  const porHora = overrides?.conversas_novas_por_hora;
  const porDia = overrides?.conversas_novas_por_dia;
  return {
    porHora: limiteValido(porHora) ? porHora : padrao.porHora,
    porDia: limiteValido(porDia) ? porDia : padrao.porDia,
  };
}

/**
 * A conta do aviso, pura: contagem + limites → nível.
 *
 * A janela da HORA vem primeiro de propósito — 5 conversas em 60 minutos é o
 * sinal mais precoce de rajada, e é ele que se quer na faixa quando as duas
 * acendem.
 */
export function avaliarRitmo(p: {
  contagem: ContagemDeConversasNovas;
  limites: LimitesDeConversasNovas;
  aquecido: boolean;
  limiarDeAtencao?: number;
}): AvaliacaoDoRitmo {
  const limiar = p.limiarDeAtencao ?? CONVERSAS_NOVAS.limiarDeAtencao;
  const passouDaHora = p.contagem.hora >= p.limites.porHora * limiar;
  const passouDoDia = p.contagem.dia >= p.limites.porDia * limiar;
  const janela = passouDaHora ? "hora" : passouDoDia ? "dia" : null;
  return {
    nivel: janela === null ? "ok" : "atencao",
    aquecido: p.aquecido,
    limites: p.limites,
    contagem: p.contagem,
    janela,
  };
}

/**
 * O retrato do ritmo desta conversa, ou `null` quando não há o que avisar.
 *
 * `null` em três casos, todos intencionais: a conversa não é desta organização
 * (quem responde é a rota, com o 404 dela), a conversa não tem sessão de canal
 * (nada a contar) e o provider não corre risco de ban por volume.
 */
export async function avaliarRitmoDaConversa(
  deps: DepsDoRitmoDeConversasNovas,
  entrada: { organizationId: string; conversationId: string },
): Promise<AvaliacaoDoRitmo | null> {
  const canal = await deps.lerCanalDaConversa(entrada.organizationId, entrada.conversationId);
  if (!canal) return null;
  if (!canalTemRiscoDeBanimento(canal.provider)) return null;

  const agora = deps.agora();
  const knobs = await deps.lerKnobsDaConexao(entrada.organizationId, canal.channelSessionId);
  // Sem idade declarada a resposta é `false` (o motor é conservador): a faixa
  // aparece mais cedo, nunca mais tarde. É a MESMA régua do teto de warm-up —
  // ver `numeroJaAquecido`.
  const aquecido = numeroJaAquecido(knobs, agora);
  const limites = limitesDeConversasNovas(aquecido, knobs);

  const [hora, dia] = await Promise.all([
    deps.contar(entrada.organizationId, canal.channelSessionId, new Date(agora.getTime() - JANELA_DA_HORA_MS)),
    deps.contar(entrada.organizationId, canal.channelSessionId, new Date(agora.getTime() - JANELA_DO_DIA_MS)),
  ]);

  return avaliarRitmo({ contagem: { hora, dia }, limites, aquecido });
}

/**
 * As dependências reais. `admin` é service role porque a contagem é da CONEXÃO
 * (não da conversa que a RLS libera) — toda consulta filtra `organization_id`,
 * como `depsDoRitmo`.
 */
export function depsDoRitmoDeConversasNovas(admin: SupabaseClient): DepsDoRitmoDeConversasNovas {
  return {
    async lerCanalDaConversa(organizationId, conversationId) {
      const { data } = await admin
        .from("conversations")
        .select("channel_session_id, channel_sessions:channel_session_id(provider)")
        .eq("organization_id", organizationId)
        .eq("id", conversationId)
        .maybeSingle();
      const linha = data as {
        channel_session_id: string | null;
        channel_sessions: { provider: string | null } | null;
      } | null;
      if (!linha?.channel_session_id) return null;
      return {
        channelSessionId: linha.channel_session_id,
        provider: linha.channel_sessions?.provider ?? null,
      };
    },
    async lerKnobsDaConexao(organizationId, channelSessionId) {
      const { data } = await admin
        .from("channel_knobs")
        .select("conversas_novas_por_hora, conversas_novas_por_dia, number_activated_at, warmup_daily_caps")
        .eq("organization_id", organizationId)
        .eq("channel_session_id", channelSessionId)
        .maybeSingle();
      return (data as KnobsDoNumero | null) ?? null;
    },
    async contar(organizationId, channelSessionId, desde) {
      const { count, error } = await admin
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("channel_session_id", channelSessionId)
        .eq("abre_conversa", true)
        .gte("sent_at", desde.toISOString());
      // Falha de leitura é "não sei", e a faixa é o produto: devolver 0 cala o
      // aviso em vez de mentir um número alto. Quem chama nunca bloqueia.
      if (error) return 0;
      return count ?? 0;
    },
    agora: () => new Date(),
  };
}

/**
 * ESCOLHA DA CONVERSA (E DA SESSÃO) PELO QUAL O AGENDAMENTO SAI.
 *
 * O agendamento nasce numa conversa, e a conversa nasce numa conexão. Se a
 * conexão cai e o número é lido de novo por QR, a conexão nova tem outro id, e a
 * conversa antiga fica apontando para uma sessão parada: o envio nunca sai.
 *
 * A regra (decidida pelo mantenedor na #4431, 24/11): o envio sai pela conversa
 * MAIS RECENTE do contato cuja sessão está CONECTADA e tem o MESMO número de
 * telefone da conexão original. Outro número da empresa no ar não serve: o
 * cliente não deve receber de um número que talvez não conheça. Sem nenhuma,
 * não há envio nesta rodada; quem decide o que acontece depois é a escolha de
 * quem agendou (ver o cron).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { tagDeIdioma } from "@/lib/i18n/datas";
import { idiomaDoAviso } from "@/lib/i18n/idioma-do-aviso";
import { IDIOMA_PADRAO, type Idioma } from "@/lib/i18n/idiomas";

export interface ConversaDoContato {
  id: string;
  channel_session_id: string;
  /** Último contato recebido, ou a criação da conversa, quando ainda não houve. */
  ultimo_contato_em: string | null;
  status_da_sessao: string | null;
  /** Número de telefone da conexão desta conversa. */
  telefone_da_sessao: string | null;
}

export interface ConversaEscolhida {
  conversation_id: string;
  channel_session_id: string;
}

/**
 * Função pura: a conversa de envio entre as do contato. `null` = nenhuma conectada
 * na conexão original (`sessaoOriginalId`) nem em outra com o mesmo número
 * (`telefoneDaConexao`).
 */
export function escolherConversaConectada(
  conversas: readonly ConversaDoContato[],
  telefoneDaConexao: string | null,
  sessaoOriginalId?: string,
): ConversaEscolhida | null {
  // A própria conexão original é o mesmo número por definição, mesmo sem o número
  // gravado (a coluna só é preenchida quando alguém abre Conexões). Outra conexão
  // só vale com o número provado igual: sem número de referência, nenhuma outra.
  const mesmoNumero = (c: ConversaDoContato) =>
    c.channel_session_id === sessaoOriginalId ||
    (Boolean(telefoneDaConexao) && c.telefone_da_sessao === telefoneDaConexao);
  const conectadas = conversas.filter((c) => c.status_da_sessao === "WORKING" && mesmoNumero(c));
  if (conectadas.length === 0) return null;
  // Mais recente primeiro. Empate (ou sem data) mantém a ordem recebida: determinístico.
  const ordenadas = [...conectadas].sort((a, b) => {
    const ta = a.ultimo_contato_em ? Date.parse(a.ultimo_contato_em) : 0;
    const tb = b.ultimo_contato_em ? Date.parse(b.ultimo_contato_em) : 0;
    return tb - ta;
  });
  const escolhida = ordenadas[0];
  if (!escolhida) return null;
  return { conversation_id: escolhida.id, channel_session_id: escolhida.channel_session_id };
}

/* ────────────────────────────────────────────────────────────────────────────
 * NÚMERO MUDO (#5358)
 *
 * `WORKING` não quer dizer "entregando". No caso real de 27/11 a sessão ficou
 * em `WORKING` por quase sete horas, 21 follow-ups foram aceitos pelo WAHA e
 * ficaram com `ack 0` — gravados como `sent` e nunca entregues — e nada avisou
 * ninguém: o `/api/v1/health` respondia `waha: ok` e o circuito de saúde mede
 * block rate e response rate, que não enxergam envio preso.
 *
 * O sinal que já existe é o `ack` da mensagem: `0` (e nulo) é "o WhatsApp não
 * confirmou"; `1` é "chegou ao servidor do WhatsApp" e é NORMAL durar horas com
 * o aparelho do cliente desligado — por isso `ack 1` não conta como preso, e
 * contar "sent sem delivered" daria falso alarme em todo número.
 *
 * A regra daqui é só isso: sessão `WORKING` + N envios com ack 0/nulo mais
 * velhos que a janela = número mudo. Quem avisa uma única vez é
 * `avaliarSaudeDoNumero`; quem decide o que fazer com o envio é quem chamou.
 * NADA aqui reinicia sessão sozinho: reinício é ato explícito na tela de
 * Conexões, e um timer que reinicia sem limite transforma um número mudo num
 * número em loop de restart.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Janela e limite conservadores: o caso real tinha 21 envios presos em ~6 h. */
export const NUMERO_MUDO = { janelaMinutos: 20, enviosPresos: 5 } as const;

/** `ref_kind` próprio do aviso — separado de `number_health` de propósito. */
export const NUMERO_MUDO_REF_KIND = "numero_mudo";

export interface SessaoParaSaude {
  status: string | null;
  phone_number?: string | null;
}

/** O que a linha de `messages` traz para a conta. */
export interface EnvioDaSessao {
  status: string;
  ack: number | null;
  criado_em: string | null;
}

export interface DiagnosticoDoNumero {
  /** Sessão WORKING com envios presos acima do limite. */
  mudo: boolean;
  /** Quantos envios estão sem confirmação e mais velhos que a janela. */
  presos: number;
  /** Criação do envio preso mais antigo — o "desde HH:MM" do aviso. */
  desde: string | null;
}

/**
 * O envio está sem confirmação? `ack` nulo e `0` são o mesmo silêncio; `1` em
 * diante é confirmação do WhatsApp (1 = no servidor, 2 = entregue, 3 = lido).
 */
export function semConfirmacao(envio: EnvioDaSessao): boolean {
  return envio.status === "sent" && (envio.ack === null || envio.ack === 0);
}

/** Função pura: o número está mudo? Sessão fora de `WORKING` não é mudo (é queda, e o watchdog cobre). */
export function diagnosticarNumeroMudo(
  sessao: SessaoParaSaude,
  envios: readonly EnvioDaSessao[],
  agora: Date = new Date(),
  knobs: { janelaMinutos: number; enviosPresos: number } = NUMERO_MUDO,
): DiagnosticoDoNumero {
  if (sessao.status !== "WORKING") return { mudo: false, presos: 0, desde: null };
  const limiteDeIdade = agora.getTime() - knobs.janelaMinutos * 60_000;
  const presos = envios.filter((e) => {
    if (!semConfirmacao(e) || !e.criado_em) return false;
    const criado = Date.parse(e.criado_em);
    return Number.isFinite(criado) && criado <= limiteDeIdade;
  });
  const maisAntigo = presos.reduce<string | null>((maisVelho, e) => {
    if (!maisVelho) return e.criado_em as string;
    return Date.parse(e.criado_em as string) < Date.parse(maisVelho) ? (e.criado_em as string) : maisVelho;
  }, null);
  return {
    mudo: presos.length >= knobs.enviosPresos,
    presos: presos.length,
    desde: presos.length > 0 ? maisAntigo : null,
  };
}

export type AcaoDoAviso = "abrir" | "manter" | "fechar" | "nada";

/**
 * Função pura: um aviso por EPISÓDIO. Mudo e sem item aberto = abre; mudo com
 * item aberto = mantém (o operador já foi avisado, não se repete a cada rodada);
 * deixou de estar mudo com item aberto = fecha.
 */
export function decidirAvisoDoNumero(entrada: {
  diagnostico: DiagnosticoDoNumero;
  avisoAberto: boolean;
}): AcaoDoAviso {
  if (entrada.diagnostico.mudo) return entrada.avisoAberto ? "manter" : "abrir";
  return entrada.avisoAberto ? "fechar" : "nada";
}

/** Texto do aviso: o número, o "desde" e o que fazer. Nunca promete restart automático. */
export function textoDoNumeroMudo(
  diagnostico: DiagnosticoDoNumero,
  telefone: string | null,
  agora: Date = new Date(),
  idioma: Idioma = IDIOMA_PADRAO,
): { title: string; body: string } {
  const numero = telefone?.trim() ? telefone : "um dos números";
  // O aviso é gravado já no idioma de quem vai lê-lo (`organizations.locale`);
  // a hora segue esse idioma, e não um "pt-BR" escrito à mão.
  const etiqueta = tagDeIdioma(idioma);
  const hora = diagnostico.desde
    ? new Intl.DateTimeFormat(etiqueta, { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(diagnostico.desde))
    : null;
  const title = `O número ${numero} parece conectado, mas as mensagens não estão saindo`;
  const body = [
    hora
      ? `A sessão está WORKING desde antes das ${hora}, mas ${diagnostico.presos} envios seguem sem confirmação do WhatsApp (ack 0).`
      : `A sessão está WORKING, mas ${diagnostico.presos} envios seguem sem confirmação do WhatsApp (ack 0).`,
    "Os agendamentos deste número ficam retidos até ele voltar a entregar — nada foi perdido nem cancelado.",
    "Reconecte uma vez em Conexões. Se voltar a ficar mudo depois disso, o aparelho provavelmente foi desvinculado: reconecte pelo QR.",
    `Verificado em ${new Intl.DateTimeFormat(etiqueta, { hour: "2-digit", minute: "2-digit", hour12: false }).format(agora)}.`,
  ].join("\n");
  return { title, body };
}

/**
 * Lê o sinal, decide e grava: o aviso (um por episódio) e nada além dele.
 *
 * Leitura que falhou NÃO vira "mudo" — devolve o diagnóstico vazio e segue. Um
 * alarme nascido de erro de banco ensinaria o operador a ignorar o alarme.
 */
export async function avaliarSaudeDoNumero(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  deps: { agora?: Date; knobs?: { janelaMinutos: number; enviosPresos: number } } = {},
): Promise<{ diagnostico: DiagnosticoDoNumero; aviso: AcaoDoAviso }> {
  const agora = deps.agora ?? new Date();
  const knobs = deps.knobs ?? NUMERO_MUDO;
  const vazio: DiagnosticoDoNumero = { mudo: false, presos: 0, desde: null };

  const { data: sessao, error: erroSessao } = await admin
    .from("channel_sessions")
    .select("status, phone_number")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .maybeSingle();
  if (erroSessao || !sessao) return { diagnostico: vazio, aviso: "nada" };

  // Só o que JÁ passou da janela: envio mais novo que isso ainda pode ser
  // confirmado (ack 1 atrasado é normal). O item aberto é quem carrega o
  // "desde" do episódio, então não é preciso olhar mais para trás.
  const corte = new Date(agora.getTime() - knobs.janelaMinutos * 60_000).toISOString();
  const { data: mensagens, error: erroMensagens } = await admin
    .from("messages")
    .select("status, ack, created_at")
    .eq("organization_id", organizationId)
    .eq("channel_session_id", channelSessionId)
    .eq("direction", "outbound")
    .eq("status", "sent")
    .lte("created_at", corte)
    .order("created_at", { ascending: false })
    .limit(200);
  if (erroMensagens) return { diagnostico: vazio, aviso: "nada" };

  const diagnostico = diagnosticarNumeroMudo(
    sessao as SessaoParaSaude,
    ((mensagens ?? []) as Array<{ status: string; ack: number | null; created_at: string | null }>).map((m) => ({
      status: m.status,
      ack: m.ack,
      criado_em: m.created_at,
    })),
    agora,
    knobs,
  );

  const { data: aberto } = await admin
    .from("agent_inbox_items")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("ref_kind", NUMERO_MUDO_REF_KIND)
    .eq("ref_id", channelSessionId)
    .eq("status", "open")
    .maybeSingle();
  const acao = decidirAvisoDoNumero({ diagnostico, avisoAberto: Boolean(aberto) });

  if (acao === "abrir") {
    const texto = textoDoNumeroMudo(
      diagnostico,
      (sessao as SessaoParaSaude).phone_number ?? null,
      agora,
      await idiomaDoAviso(admin, organizationId),
    );
    await admin.from("agent_inbox_items").insert({
      organization_id: organizationId,
      kind: "other",
      severity: "warn",
      title: texto.title,
      body: texto.body,
      ref_kind: NUMERO_MUDO_REF_KIND,
      ref_id: channelSessionId,
    });
  } else if (acao === "fechar") {
    await admin
      .from("agent_inbox_items")
      .update({ status: "resolved" })
      .eq("organization_id", organizationId)
      .eq("ref_kind", NUMERO_MUDO_REF_KIND)
      .eq("ref_id", channelSessionId)
      .eq("status", "open");
  }

  return { diagnostico, aviso: acao };
}

/**
 * Lê as conversas do contato na organização e escolhe a de envio, entre as que
 * estão em conexões com o mesmo número da conexão original do agendamento.
 */
export async function resolverConversaConectada(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
  sessaoOriginalId: string,
): Promise<ConversaEscolhida | null> {
  const { data: original, error: erroOriginal } = await admin
    .from("channel_sessions")
    .select("phone_number")
    .eq("id", sessaoOriginalId)
    .eq("organization_id", organizationId)
    .maybeSingle();
  // Leitura que falhou não pode cancelar nem trocar a conversa: erro sobe e a rodada espera.
  if (erroOriginal) throw new Error(`sessao_original_falhou: ${erroOriginal.message}`);

  const { data, error } = await admin
    .from("conversations")
    .select("id, channel_session_id, last_inbound_at, created_at, channel_sessions:channel_session_id(status, phone_number)")
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId);
  if (error) throw new Error(`conversas_do_contato_falhou: ${error.message}`);

  const linhas = (data ?? []) as unknown as Array<{
    id: string;
    channel_session_id: string;
    last_inbound_at: string | null;
    created_at: string | null;
    channel_sessions: { status: string | null; phone_number: string | null } | { status: string | null; phone_number: string | null }[] | null;
  }>;

  return escolherConversaConectada(
    linhas.map((l) => {
      const sessao = Array.isArray(l.channel_sessions) ? l.channel_sessions[0] : l.channel_sessions;
      return {
        id: l.id,
        channel_session_id: l.channel_session_id,
        ultimo_contato_em: l.last_inbound_at ?? l.created_at,
        status_da_sessao: sessao?.status ?? null,
        telefone_da_sessao: sessao?.phone_number ?? null,
      };
    }),
    original?.phone_number ?? null,
    sessaoOriginalId,
  );
}


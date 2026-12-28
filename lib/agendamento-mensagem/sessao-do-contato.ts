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
 *
 * GRUPO (#7226): o agendamento feito num grupo só sai pelo MESMO grupo, e o feito
 * numa conversa individual só sai por individual (`conversasDoMesmoDestino`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { canalConfirmaAckPorMensagem } from "@/lib/channels/capabilities";
import { medirEnvioSemAck, type EnvioNoSinal } from "@/lib/channels/sinal-do-envio-sem-ack";
import { chatIdDoContato } from "@/lib/contacts/chat-id-do-contato";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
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

/** A conversa escolhida e se ela é de grupo: o envio em grupo não abre atendimento. */
export interface ConversaDoAgendamento extends ConversaEscolhida {
  is_group: boolean;
}

/**
 * Função pura (#7226): só as conversas que falam com o MESMO destino do agendamento.
 *
 * Quem diz que é grupo é a conversa em que se agendou ou, na falta dela, o contato:
 * o defeito já levou agendamentos de grupo para uma conversa individual sem
 * telefone, e a linha deles aponta para ela. Grupo sem endereço conhecido não casa
 * com nenhuma: melhor esperar do que sair no grupo errado.
 *
 * `absorveuOutraFicha`: a ficha do grupo já juntou outra (`mesclado_de`), e a conversa
 * individual pode ser de uma PESSOA que veio na fusão. Com mensagem recebida ela é:
 * fica na individual. Sem nenhuma, não dá para saber: não casa com nenhuma.
 */
export function conversasDoMesmoDestino<
  T extends { id: string; is_group?: boolean | null; group_chat_id?: string | null; last_inbound_at?: string | null },
>(
  conversas: readonly T[],
  conversaOriginalId: string,
  grupoDoContato: string | null,
  absorveuOutraFicha: boolean,
): T[] {
  const original = conversas.find((c) => c.id === conversaOriginalId);
  const grupo = original?.is_group ? (original.group_chat_id ?? grupoDoContato) : grupoDoContato;
  if (!original?.is_group && !grupo) return conversas.filter((c) => !c.is_group);
  if (!original?.is_group && absorveuOutraFicha)
    return original?.last_inbound_at ? conversas.filter((c) => !c.is_group) : [];
  return conversas.filter((c) => c.is_group && Boolean(grupo) && c.group_chat_id === grupo);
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
 * em `WORKING` por quase sete horas, 21 follow-ups foram aceitos pelo transporte
 * e ficaram com `ack 0` — gravados como `sent` e nunca entregues — e nada avisou
 * ninguém: o health do canal respondia ok e o circuito de saúde mede block rate
 * e response rate, que não enxergam envio preso.
 *
 * ─── A RÉGUA NÃO MORA AQUI ──────────────────────────────────────────────────
 *
 * Quem responde "há envio sem confirmação?" é
 * `lib/channels/sinal-do-envio-sem-ack.ts` — o MESMO sinal que o reinício da
 * sessão travada usa (#5660). Os dois detectores olham a mesma condição da
 * #5358, e duas cópias da conta divergiriam na primeira mudança: uma diria
 * "mudo" e a outra "saudável" sobre a mesma conexão. Aqui fica só a DECISÃO
 * deste consumidor (o limite de envios presos e reter ou não o agendamento); a
 * MEDIÇÃO fica lá, pura e sem banco. Lá também mora a capability que decide se
 * o canal tem o sinal: `ack` só existe onde o transporte confirma entrega por
 * mensagem (`canalConfirmaAckPorMensagem`), e num canal oficial o `ack` fica
 * nulo para sempre — perguntar continuaria acusando todo envio.
 *
 * ─── O episódio tem fim ─────────────────────────────────────────────────────
 *
 * A versão anterior contava TODO envio `sent` com ack 0 mais velho que a janela:
 * 21 presos de 24 h antes mantinham `{mudo:true, presos:21}` para sempre, mesmo
 * depois de o número voltar a entregar. A regra agora é a do sinal
 * compartilhado: o episódio começa na evidência mais recente de que o número
 * podia estar funcionando — a última CONFIRMAÇÃO (`ack >= 1`), a última MUDANÇA
 * DE STATUS da conexão (reconexão abre episódio novo) ou o começo da janela — e
 * só o que veio DEPOIS disso conta. Uma confirmação nova zera os presos
 * antigos e fecha o aviso; uma reconexão faz o mesmo.
 *
 * A janela é o TETO do episódio, e existe por um motivo medido: enquanto o
 * número está retido não há envio novo para observar, então sem ela o "mudo"
 * viraria estado permanente por falta de evidência, não por defeito. Seis horas
 * é o tamanho do caso real (21 envios em ~6 h): uma janela de uma hora não
 * acumularia os 5 envios que viram aviso num número de fila lenta e o aviso
 * ficaria fechando e reabrindo a cada rodada.
 *
 * NADA aqui reinicia sessão sozinho: reinício é ato explícito na tela de
 * Conexões (ou do vigia, #5660), e um timer que reinicia sem limite transforma
 * um número mudo num número em loop de restart.
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * O que ESTE consumidor escolhe, sobre a régua compartilhada:
 *
 *  - `prazoDoAckMinutos` — carência por envio: até aqui o ack ainda pode chegar
 *    atrasado, e um envio recente não é evidência de nada;
 *  - `janelaMinutos` — teto do episódio (ver o cabeçalho: seis horas é o tamanho
 *    do caso real);
 *  - `enviosPresos` — quantos presos viram aviso. Cinco é conservador de
 *    propósito: um envio isolado sem ack é lentidão, não número mudo.
 */
export const NUMERO_MUDO = {
  janelaMinutos: 360,
  prazoDoAckMinutos: 20,
  enviosPresos: 5,
} as const;

export type AjustesDoNumeroMudo = typeof NUMERO_MUDO;

/** `ref_kind` próprio do aviso — separado de `number_health` de propósito. */
export const NUMERO_MUDO_REF_KIND = "numero_mudo";

export interface SessaoParaSaude {
  status: string | null;
  phone_number?: string | null;
  /**
   * `channel_sessions.provider`. Não é usado para decidir "é WhatsApp?": é a
   * chave da matriz de capabilities, que responde se o canal tem este sinal.
   */
  provider?: string | null;
  /** `channel_sessions.last_status_change_at`: reconexão abre episódio novo. */
  last_status_change_at?: string | null;
}

export interface DiagnosticoDoNumero {
  /** Sessão WORKING com envios presos acima do limite. */
  mudo: boolean;
  /** Quantos envios estão sem confirmação DENTRO do episódio atual. */
  presos: number;
  /** Criação do envio preso mais antigo — o "desde HH:MM" do aviso. */
  desde: string | null;
}

const SEM_DIAGNOSTICO: DiagnosticoDoNumero = { mudo: false, presos: 0, desde: null };

/** Carimbo do banco em epoch ms; carimbo inválido/ausente vira `null` (não abre episódio). */
function msDoCarimbo(carimbo: string | null | undefined): number | null {
  if (!carimbo) return null;
  const ms = Date.parse(carimbo);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Função pura: o número está mudo? Sessão fora de `WORKING` não é mudo (é queda,
 * e o watchdog cobre).
 *
 * A conta é a do sinal compartilhado; o que é desta casa é só o limiar e a
 * tradução do resultado para o aviso (`presos`, `desde`).
 */
export function diagnosticarNumeroMudo(
  sessao: SessaoParaSaude,
  envios: readonly EnvioNoSinal[],
  agora: Date = new Date(),
  knobs: AjustesDoNumeroMudo = NUMERO_MUDO,
): DiagnosticoDoNumero {
  if (sessao.status !== "WORKING") return SEM_DIAGNOSTICO;
  const sinal = medirEnvioSemAck(envios, {
    agoraMs: agora.getTime(),
    janelaMs: knobs.janelaMinutos * 60_000,
    prazoMs: knobs.prazoDoAckMinutos * 60_000,
    mudancaDeStatusEm: msDoCarimbo(sessao.last_status_change_at),
  });
  return {
    mudo: sinal.enviosSemAck >= knobs.enviosPresos,
    presos: sinal.enviosSemAck,
    desde: sinal.desdeEm === null ? null : new Date(sinal.desdeEm).toISOString(),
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
  const numero = telefone?.trim() ? telefone : traduzir("um dos números", idioma);
  // O aviso é gravado já no idioma de quem vai lê-lo (`organizations.locale`):
  // a Central mostra o texto como foi gravado. A hora segue esse idioma.
  const etiqueta = tagDeIdioma(idioma);
  const formatarHora = (data: Date) =>
    new Intl.DateTimeFormat(etiqueta, { hour: "2-digit", minute: "2-digit", hour12: false }).format(data);
  const hora = diagnostico.desde ? formatarHora(new Date(diagnostico.desde)) : null;
  const title = preencher(
    traduzir("O número {numero} parece conectado, mas as mensagens não estão saindo", idioma),
    { numero },
  );
  const body = [
    hora
      ? preencher(
          traduzir(
            "Desde antes das {hora}, {presos} envios deste número não chegaram ao servidor de mensagens, embora a conexão apareça como ativa.",
            idioma,
          ),
          { hora, presos: diagnostico.presos },
        )
      : preencher(
          traduzir(
            "{presos} envios deste número não chegaram ao servidor de mensagens, embora a conexão apareça como ativa.",
            idioma,
          ),
          { presos: diagnostico.presos },
        ),
    traduzir(
      "Os agendamentos deste número ficam retidos até ele voltar a entregar — nada foi perdido nem cancelado.",
      idioma,
    ),
    traduzir(
      "Reconecte uma vez em Conexões. Se voltar a ficar mudo depois disso, o aparelho provavelmente foi desvinculado: reconecte pelo QR.",
      idioma,
    ),
    preencher(traduzir("Verificado em {hora}.", idioma), { hora: formatarHora(agora) }),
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
  deps: { agora?: Date; knobs?: AjustesDoNumeroMudo } = {},
): Promise<{ diagnostico: DiagnosticoDoNumero; aviso: AcaoDoAviso }> {
  const agora = deps.agora ?? new Date();
  const knobs = deps.knobs ?? NUMERO_MUDO;
  const vazio: DiagnosticoDoNumero = SEM_DIAGNOSTICO;

  const { data: sessao, error: erroSessao } = await admin
    .from("channel_sessions")
    .select("status, phone_number, provider, last_status_change_at")
    .eq("organization_id", organizationId)
    .eq("id", channelSessionId)
    .maybeSingle();
  if (erroSessao || !sessao) return { diagnostico: vazio, aviso: "nada" };
  const linha = sessao as SessaoParaSaude;

  // Capability (#5358): o `ack` por mensagem só existe onde o transporte
  // confirma entrega por mensagem. Onde ele não confirma, o `ack` NUNCA é
  // atualizado — o envio genérico grava `ack: 0`, o canal oficial preenche só o
  // `delivered_at`, e apenas o ingestor do transporte com aparelho pareado move
  // o `ack`. Sem esta guarda, uma conexão dessas em uso normal ficaria "muda"
  // para sempre. Nenhum nome de canal aqui: quem responde é a matriz.
  //
  // Sem o sinal, o diagnóstico é vazio — e o item aberto, se houver, é FECHADO
  // mais abaixo: o aviso deixou de ter evidência que o sustente (a conexão pode
  // ter sido trocada por uma oficial), e aviso que só some no clique vira lista
  // que ninguém lê.
  let diagnostico = vazio;
  if (canalConfirmaAckPorMensagem(linha.provider)) {
    // A leitura é limitada ao EPISÓDIO: mais velho que o teto da janela é
    // arqueologia, e o passado não pode sustentar o aviso (ver o cabeçalho).
    // O prazo por envio (o ack ainda pode chegar) é aplicado na régua.
    const corte = new Date(agora.getTime() - knobs.janelaMinutos * 60_000).toISOString();
    // A leitura precisa trazer as CONFIRMAÇÕES, não só o que continua `sent`.
    // O ingestor move a linha para `delivered`/`read` (`ackToStatus`), e são
    // justamente essas linhas as provas de que o número entregou — filtrar só
    // `sent` escondia a última confirmação e acusava de mudo um número que
    // entregava normalmente. `sent` continua entrando porque o ack 1 do
    // servidor é gravado sem mexer no status (ver o tratamento do aviso de
    // entrega no ingestor).
    const { data: mensagens, error: erroMensagens } = await admin
      .from("messages")
      .select("status, ack, created_at, error_code")
      .eq("organization_id", organizationId)
      .eq("channel_session_id", channelSessionId)
      .eq("direction", "outbound")
      .in("status", ["sent", "delivered", "read"])
      .gte("created_at", corte)
      .order("created_at", { ascending: false })
      .limit(200);
    // Leitura que falhou NÃO vira "mudo" nem fecha o item aberto: um alarme
    // nascido de erro de banco ensinaria o operador a ignorar o alarme.
    if (erroMensagens) return { diagnostico: vazio, aviso: "nada" };

    diagnostico = diagnosticarNumeroMudo(
      linha,
      (mensagens ?? []) as EnvioNoSinal[],
      agora,
      knobs,
    );
  }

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
 * estão em conexões com o mesmo número da conexão original do agendamento e falam
 * com o mesmo destino da conversa em que se agendou (`conversaOriginalId`).
 */
export async function resolverConversaConectada(
  admin: SupabaseClient,
  organizationId: string,
  contactId: string,
  sessaoOriginalId: string,
  conversaOriginalId: string,
): Promise<ConversaDoAgendamento | null> {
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
    .select(
      "id, channel_session_id, is_group, group_chat_id, last_inbound_at, created_at, contacts:contact_id(kind, source_metadata), channel_sessions:channel_session_id(status, phone_number)",
    )
    .eq("organization_id", organizationId)
    .eq("contact_id", contactId);
  if (error) throw new Error(`conversas_do_contato_falhou: ${error.message}`);

  const linhas = (data ?? []) as unknown as Array<{
    id: string;
    channel_session_id: string;
    is_group: boolean | null;
    group_chat_id: string | null;
    last_inbound_at: string | null;
    created_at: string | null;
    contacts: { kind: string | null; source_metadata: { group_chat_id?: unknown; mesclado_de?: unknown } | null } | null;
    channel_sessions: { status: string | null; phone_number: string | null } | { status: string | null; phone_number: string | null }[] | null;
  }>;

  const contato = linhas[0]?.contacts;
  const grupoDoContato =
    contato?.kind === "whatsapp_group"
      ? chatIdDoContato({ ...contato, wa_identity: null, wa_lid: null, phone_number: null })
      : null;
  // Gravado por `fn_mesclar_contatos` na ficha que fica.
  const mescladoDe = contato?.source_metadata?.mesclado_de;
  const absorveuOutraFicha = Array.isArray(mescladoDe) && mescladoDe.length > 0;

  const escolhida = escolherConversaConectada(
    conversasDoMesmoDestino(linhas, conversaOriginalId, grupoDoContato, absorveuOutraFicha).map((l) => {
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
  if (!escolhida) return null;
  return { ...escolhida, is_group: linhas.some((l) => l.id === escolhida.conversation_id && l.is_group === true) };
}

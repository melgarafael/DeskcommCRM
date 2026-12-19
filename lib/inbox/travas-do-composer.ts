/**
 * AS TRAVAS DO COMPOSITOR — uma conta só, para toda tela que responde.
 *
 * O compositor (`components/inbox/Composer.tsx`) não decide sozinho quando pode
 * enviar: quem o monta entrega o motivo do bloqueio do contato, a janela de 24h,
 * a trava "assumir antes de responder" (#3012), o microfone do canal que recusa
 * nota de voz e a menção em grupo. Até o chat flutuante do funil essa conta
 * morava inteira dentro do `InboxLayout`, e uma segunda tela que respondesse
 * teria de copiá-la — e a cópia é exatamente o que diverge: a correção entra
 * numa e não na outra, e o funil passaria a deixar sair o texto livre que o
 * Inbox barra.
 *
 * Por isso a regra mora aqui, pura, e as duas telas chamam a MESMA função. O
 * que cada tela acrescenta por conta própria (rascunho guardado, citação,
 * recuperação de acesso) continua com ela: isto é só o que a CONVERSA decide.
 */
import { estadoDaJanela } from "@/lib/channels/janela";
import { recusaNotaDeVoz } from "@/lib/channels/capabilities";
import { canalMencionaEmGrupo } from "@/lib/channels/mencao-em-grupo";
import { composerBloqueadoAteAssumir } from "@/lib/inbox/bloqueio-ate-assumir";
import { motivoDaJanelaFechada, motivoDoContato } from "@/lib/inbox/motivo-do-envio-bloqueado";

type Traduzir = (texto: string) => string;

/** O recorte da conversa que as travas leem — o `ConversationWithContact` cabe aqui. */
export interface ConversaDasTravas {
  status?: string | null;
  is_group?: boolean | null;
  contact_id?: string | null;
  channel_session_id?: string | null;
  assigned_to_user_id?: string | null;
  last_inbound_at?: string | null;
  metadata?: Record<string, unknown> | null;
  contacts?: {
    id?: string | null;
    name?: string | null;
    display_name?: string | null;
    is_blocked?: boolean | null;
    is_anonymized?: boolean | null;
  } | null;
  channel_sessions?: { provider?: string | null } | null;
}

export interface ContextoDasTravas {
  /** O relógio da janela de 24h. Quem monta o atualiza (a janela vence com a aba aberta). */
  agora: Date;
  t: Traduzir;
  /** Quem está na tela (`user.id`). */
  usuarioId: string | null;
  /** Acesso de suporte só de leitura (`user.support.access_mode`). */
  suporteSomenteLeitura: boolean;
  /** `interface_settings.bloquearAteAssumir` da organização ativa. */
  bloquearAteAssumir: boolean | undefined;
  /** Vínculo ativo na rota de participantes (#2542). */
  participaDoAtendimento: boolean;
}

export interface TravasDoComposer {
  mencaoNoGrupo: boolean;
  agendamentoLigado: boolean;
  blockedReason: string | null;
  janelaFechada: string | null;
  disabled: boolean;
  aguardandoAssumir: boolean;
  recusaNotaDeVoz: boolean;
}

/**
 * Conversa sem mensagem direta: o comentário público do YouTube (#5756). Nada
 * sai por ela — nem do atendente (o composer trava) nem do automático (o
 * cabeçalho não oferece devolvê-la a ele: o turno gastaria o modelo e o envio
 * seria recusado no adapter, deixando um balão vermelho).
 */
export function conversaSemMensagemDireta(
  conversa: Pick<ConversaDasTravas, "metadata"> | null | undefined,
): boolean {
  return conversa?.metadata?.origem_da_conversa === "comentario_do_youtube";
}

export function travasDoComposer(
  conversa: ConversaDasTravas | null | undefined,
  ctx: ContextoDasTravas,
): TravasDoComposer {
  const provider = conversa?.channel_sessions?.provider ?? null;
  // O comentário do YouTube não tem mensagem direta: o texto livre fica
  // bloqueado com o motivo, em vez de sair pelo envio e falhar depois.
  const comentarioDoYoutube = conversaSemMensagemDireta(conversa);
  // A janela de 24h fecha o composer, e o motivo DIZ há quanto tempo fechou.
  const janela = estadoDaJanela(provider, conversa?.last_inbound_at ?? null, ctx.agora);
  return {
    // #5879: o `@` da resposta menciona participantes só em grupo de canal que
    // sabe mencionar — pergunta à capacidade, nunca ao nome.
    mencaoNoGrupo: conversa?.is_group === true && canalMencionaEmGrupo(provider),
    agendamentoLigado:
      Boolean(conversa?.contacts?.id && conversa?.channel_session_id) &&
      !ctx.suporteSomenteLeitura &&
      !comentarioDoYoutube,
    // O texto do suporte é o que o Inbox sempre mostrou, literal: mudar a frase
    // aqui não é o assunto desta extração.
    blockedReason: ctx.suporteSomenteLeitura
      ? "Acompanhamento somente leitura"
      : comentarioDoYoutube
        ? ctx.t(
            "Comentário público do YouTube não recebe mensagem direta. A resposta pública fica com gerente ou administrador.",
          )
        : motivoDoContato(conversa?.contacts, ctx.t),
    janelaFechada: motivoDaJanelaFechada(janela, provider, ctx.t),
    disabled: conversa?.status === "closed",
    aguardandoAssumir: composerBloqueadoAteAssumir({
      ligada: ctx.bloquearAteAssumir === true,
      donoDaConversa: conversa?.assigned_to_user_id ?? null,
      atendenteId: ctx.usuarioId,
      participanteAtivo: ctx.participaDoAtendimento,
    }),
    // O microfone some no canal que recusa a nota de voz que ele grava: a
    // pergunta é à capability, nunca ao provider.
    recusaNotaDeVoz: recusaNotaDeVoz(provider),
  };
}

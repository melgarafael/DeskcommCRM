/**
 * As guardas COMPARTILHADAS por toda ação que manda mensagem para um contato:
 * existe, não está bloqueado, tem telefone, tem consentimento.
 *
 * Nasceu porque a mesma sequência de 3 `if`s vivia em `send-whatsapp.ts` e em
 * `send-ai-message.ts` — irmãs de propósito (mesmo comentário de cabeçalho:
 * "MESMAS guardas... reescrevê-las aqui faria a ação nova nascer sem o
 * conserto que a antiga acabou de receber"). O gate de consentimento nasceu
 * SÓ na primeira (achado 2026-08-25) e ficaria esquecido na segunda até
 * alguém notar — exatamente o "conserto por instância" que este repo já
 * pagou (ver `desfecho-do-envio.ts`, mesmo raciocínio para o desfecho do
 * envio). Um módulo só, as duas ações chamam.
 *
 * ═══ Por que a recusa é um gate FIXO, não uma `condition` declarável ═══
 *
 * Porque não pode ter exceção por regra mal configurada. Uma condição
 * declarável (`lib/automation/conditions.ts`) depende de quem a configura —
 * até o #2727, campo ausente + `neq` era verdadeiro —, e um admin pode
 * escrevê-la errado ou apagá-la, deixando passar exatamente o caso mais
 * perigoso. Invariante de conformidade fica em código, não em configuração
 * que um admin desliga sem querer.
 *
 * ═══ Por que ele lê `declined_at`, e NÃO a ausência de `granted_at` ═══
 *
 * Esta é a parte contra-intuitiva, e ela é medida, não opinada. O DEFAULT da
 * coluna `contacts.consent` (ver `supabase/baseline.sql`) já é
 *
 *     {"marketing": {"granted_at": null, "source": null, "version": null}, …}
 *
 * — ou seja, TODO contato do produto nasce com a mesma forma que uma recusa
 * deixaria. Bloquear por `granted_at` ausente bloqueia dois estados de uma vez:
 * "a pessoa disse não" e "**ninguém nunca perguntou**".
 *
 * E o segundo é a instalação inteira. Medido na `main` de 2026-08-26: o único
 * escritor de `consent.marketing.granted_at` em código de produção é o mapeador
 * do Respondi (`buildContactConsentGrant`, um call site), e não existe **nenhum**
 * controle de consentimento em `components/` ou `app/app/`. Um gate por ausência
 * faria toda automação de WhatsApp parar de enviar para lead de webhook
 * genérico, de importação, de criação manual e de inbound — sem tela para
 * consertar, e sem migração. Num produto self-host, isso é o cliente concluindo
 * que o produto quebrou.
 *
 * `declined_at` é a chave que só existe quando alguém respondeu NÃO
 * (`buildContactConsentDenial`, escrita pela ingestão). É sobre ela que a
 * guarda decide, e é o que torna verdadeira a promessa que a própria rota de
 * webhook já escrevia na `main`: a recusa registrada "pra quem olha o dossiê
 * saber POR QUE nenhuma automação de 1º toque disparou pra este lead".
 *
 * Coerente, além disso, com o gate de LGPD que este repositório já tem
 * (`lib/agent-engine/guardrails/lgpd/legal-basis.ts`): lá está escrito que
 * responder a quem te procurou NÃO é prospecção e não exige base legal de
 * prospecção — "do contrário todo 1º reply de inbound seria vetado". Quem
 * preencheu o seu formulário te procurou. Quem disse "não me mande mensagem",
 * não.
 *
 * ═══ Os dois formatos da recusa ═══
 *
 * `declined_at` não é mais a ÚNICA chave da recusa: a ficha do contato (o PATCH, e a fila de confirmação de dado)
 * grava a revogação como `{ granted: false }`, o formato que o export de LGPD lê, e esta guarda não a via — quem a
 * empresa registrou que disse não seguia recebendo. A régua dos dois formatos é `lib/lgpd/recusa-registrada.ts`, a
 * mesma da ação de e-mail, da elegibilidade das campanhas e da guarda da prospecção. A ausência continua não sendo
 * recusa, pelo motivo acima.
 */
import type { ActionCtx } from "@/lib/automation/types";
import { CHANNEL_PROVIDER_SOCIAL } from "@/lib/channels/capabilities";
import {
  RECUSA_DO_ATENDIMENTO_AUTOMATIZADO,
  recusaRegistrada,
  recusouAtendimentoAutomatizado,
} from "@/lib/lgpd/recusa-registrada";

export type MotivoDeBloqueio = "no_contact" | "contact_blocked" | "no_phone" | "consent_declined";

export interface ContatoLiberadoParaEnvio {
  id: string;
  phone_number: string;
}

interface ContatoDoContexto {
  id: string;
  is_anonymized?: boolean;
  is_personal?: boolean;
  is_blocked?: boolean;
  phone_number?: string | null;
  social_identity?: string | null;
  consent?: unknown;
  force_human?: boolean;
}

export type ResultadoDaGuarda =
  | { ok: true; contact: ContatoLiberadoParaEnvio }
  | { ok: false; reason: MotivoDeBloqueio };

/**
 * Corre as 4 guardas, na ordem que mais barato falha primeiro (nenhum dado
 * lido antes de saber que há contato). Devolve o contato tipado e estreito
 * (só o que o chamador precisa) quando passa; a razão do bloqueio quando não.
 */
export function checarGuardasDeContato(
  ctx: Pick<ActionCtx, "context"> & Partial<ActionCtx>,
): ResultadoDaGuarda {
  const contact = ctx.context.contact as ContatoDoContexto | undefined;
  if (!contact) return { ok: false, reason: "no_contact" };
  if (contact.is_blocked) return { ok: false, reason: "contact_blocked" };
  if (!contact.phone_number) return { ok: false, reason: "no_phone" };
  // Recusa registrada — não "grant ausente". Ver o cabeçalho. Nos DOIS formatos, `declined_at` da captação e
  // `granted: false` da ficha: `lib/lgpd/recusa-registrada.ts`.
  if (recusaRegistrada(contact.consent)) return { ok: false, reason: "consent_declined" };
  return { ok: true, contact: { id: contact.id, phone_number: contact.phone_number } };
}

/**
 * A guarda da mensagem ESCRITA PELA IA (`send_ai_message`): as 4 de cima, mais as duas que valem só quando quem fala
 * é o agente.
 *
 * - O titular recusou o atendimento automatizado (`consent.automated_service`): a mensagem de IA não é enviada. A
 *   régua e o motivo são os MESMOS da devolução ao agente (`recusouAtendimentoAutomatizado` e a constante, em
 *   `lib/lgpd/recusa-registrada.ts`): com a finalidade presente, só a concessão explícita libera.
 * - O contato está marcado para atendimento sempre humano (`force_human`): idem, com o motivo que a devolução já usa.
 *
 * Fica FORA de `checarGuardasDeContato` de propósito: o texto fixo que a empresa escreveu (`send_whatsapp_message`), o
 * pedido de nota e o encaixe da agenda não são atendimento por IA, e a recusa de receber mensagens tem finalidade
 * própria (`marketing`, o gate de cima). A ausência continua não sendo recusa.
 */
export type MotivoDeBloqueioDaIA =
  | MotivoDeBloqueio
  | typeof RECUSA_DO_ATENDIMENTO_AUTOMATIZADO
  | "contato_sempre_humano";

export type ResultadoDaGuardaDaIA =
  | { ok: true; contact: ContatoLiberadoParaEnvio }
  | { ok: false; reason: MotivoDeBloqueioDaIA };

function motivoDeBloqueioDaIA(
  contact: ContatoDoContexto,
): typeof RECUSA_DO_ATENDIMENTO_AUTOMATIZADO | "contato_sempre_humano" | null {
  // A recusa vem antes da marca: quem registra a recusa também liga a marca, e o motivo que explica é o do titular.
  if (recusouAtendimentoAutomatizado(contact.consent)) return RECUSA_DO_ATENDIMENTO_AUTOMATIZADO;
  if (contact.force_human === true) return "contato_sempre_humano";
  return null;
}

export function checarGuardasDeContatoParaIA(
  ctx: Pick<ActionCtx, "context"> & Partial<ActionCtx>,
): ResultadoDaGuardaDaIA {
  const guarda = checarGuardasDeContato(ctx);
  if (!guarda.ok) return guarda;
  const contact = ctx.context.contact as ContatoDoContexto;
  const motivo = motivoDeBloqueioDaIA(contact);
  if (motivo) return { ok: false, reason: motivo };
  return guarda;
}

/**
 * A MESMA guarda, SEM exigir telefone (#5932).
 *
 * A resposta privada do Instagram alcança quem comentou pelo id da conta social,
 * não por um número — e o comentário nasce sem telefone. Reusar
 * `checarGuardasDeContato` faria a ação nunca disparar (`no_phone` em 100% dos
 * casos), que é o oposto do que ela existe para fazer.
 *
 * O que NÃO muda: contato inexistente, bloqueado e recusa registrada continuam
 * barrando. É a régua de conformidade compartilhada, não uma lista nova.
 */
export type MotivoDeBloqueioSemTelefone =
  | "no_contact"
  | "contato_anonimizado"
  | "contato_pessoal"
  | "contact_blocked"
  | "consent_declined";

export type ResultadoDaGuardaSemTelefone =
  | {
      ok: true;
      contact: { id: string; phone_number: string | null; social_identity: string | null };
    }
  | { ok: false; reason: MotivoDeBloqueioSemTelefone };

export function checarGuardasDoContatoSemTelefone(
  contact: ContatoDoContexto | undefined,
): ResultadoDaGuardaSemTelefone {
  if (!contact) return { ok: false, reason: "no_contact" };
  // LGPD: a ficha anonimizada não é mais a pessoa que comentou. O comentário
  // continua na tabela (a chave de reentrega precisa dele), mas o direito ao
  // apagamento vence a automação que estava na fila.
  if (contact.is_anonymized) return { ok: false, reason: "contato_anonimizado" };
  if (contact.is_personal) return { ok: false, reason: "contato_pessoal" };
  if (contact.is_blocked) return { ok: false, reason: "contact_blocked" };
  if (recusaRegistrada(contact.consent)) return { ok: false, reason: "consent_declined" };
  return {
    ok: true,
    contact: {
      id: contact.id,
      phone_number: contact.phone_number ?? null,
      social_identity: contact.social_identity ?? null,
    },
  };
}

/** A mesma guarda, a partir do contexto do motor (compatibilidade das chamadas antigas). */
export function checarGuardasDeContatoSemTelefone(
  ctx: Pick<ActionCtx, "context">,
): ResultadoDaGuardaSemTelefone {
  return checarGuardasDoContatoSemTelefone(ctx.context.contact as ContatoDoContexto | undefined);
}

/**
 * A guarda escolhida PELA SESSÃO do envio (#6508).
 *
 * O contato que entra pela DM de rede social nasce só com `social_identity`,
 * sem telefone. Quando a sessão configurada é a sessão social (provider igual
 * a `CHANNEL_PROVIDER_SOCIAL`), o envio é alcançável pela própria conversa e
 * usa a guarda sem telefone do #5932 — que mantém intactos os bloqueios de
 * contato inexistente, anonimizado, pessoal, bloqueado e recusa registrada.
 *
 * Em qualquer outra sessão (WhatsApp e demais providers) vale a guarda
 * ESTRITA de sempre: contato sem telefone sai `no_phone`. Faltar sessão na
 * config, não ter `social_identity` ou não conseguir ler o provider também
 * caem na guarda estrita — o lado fechado.
 */
export type MotivoDeBloqueioDaSessao = MotivoDeBloqueio | "contato_anonimizado" | "contato_pessoal";

export type ResultadoDaGuardaDaSessao =
  | {
      ok: true;
      contact: { id: string; phone_number: string | null; social_identity: string | null };
    }
  | { ok: false; reason: MotivoDeBloqueioDaSessao };

function temIdentidadeSocial(contact: ContatoDoContexto | undefined): boolean {
  return typeof contact?.social_identity === "string" && contact.social_identity.trim() !== "";
}

async function providerDaSessao(
  ctx: Partial<ActionCtx>,
  channelSessionId: string | null | undefined,
): Promise<string | null> {
  if (!channelSessionId || !ctx.admin || !ctx.organizationId) return null;
  try {
    const { data, error } = await ctx.admin
      .from("channel_sessions")
      .select("provider")
      .eq("organization_id", ctx.organizationId)
      .eq("id", channelSessionId)
      .maybeSingle();
    if (error || !data) return null;
    const provider = (data as { provider?: unknown }).provider;
    return typeof provider === "string" ? provider : null;
  } catch {
    return null;
  }
}

export async function checarGuardasDeContatoNaSessao(
  ctx: Pick<ActionCtx, "context"> & Partial<ActionCtx>,
  channelSessionId: string | null | undefined,
): Promise<ResultadoDaGuardaDaSessao> {
  const contact = ctx.context.contact as ContatoDoContexto | undefined;
  if (temIdentidadeSocial(contact)) {
    const provider = await providerDaSessao(ctx, channelSessionId);
    if (provider === CHANNEL_PROVIDER_SOCIAL) {
      return checarGuardasDoContatoSemTelefone(contact);
    }
  }
  const guarda = checarGuardasDeContato(ctx);
  if (!guarda.ok) return guarda;
  return {
    ok: true,
    contact: {
      id: guarda.contact.id,
      phone_number: guarda.contact.phone_number,
      social_identity: contact?.social_identity ?? null,
    },
  };
}

export type MotivoDeBloqueioDaSessaoDaIA =
  | MotivoDeBloqueioDaSessao
  | typeof RECUSA_DO_ATENDIMENTO_AUTOMATIZADO
  | "contato_sempre_humano";

export type ResultadoDaGuardaDaSessaoDaIA =
  | {
      ok: true;
      contact: { id: string; phone_number: string | null; social_identity: string | null };
    }
  | { ok: false; reason: MotivoDeBloqueioDaSessaoDaIA };

/** A guarda por sessão + as duas guardas próprias da mensagem escrita pela IA. */
export async function checarGuardasDeContatoParaIANaSessao(
  ctx: Pick<ActionCtx, "context"> & Partial<ActionCtx>,
  channelSessionId: string | null | undefined,
): Promise<ResultadoDaGuardaDaSessaoDaIA> {
  const guarda = await checarGuardasDeContatoNaSessao(ctx, channelSessionId);
  if (!guarda.ok) return guarda;
  const contact = ctx.context.contact as ContatoDoContexto;
  const motivo = motivoDeBloqueioDaIA(contact);
  if (motivo) return { ok: false, reason: motivo };
  return guarda;
}

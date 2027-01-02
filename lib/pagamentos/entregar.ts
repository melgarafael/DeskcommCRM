/**
 * ENTREGAR A COBRANÇA na conversa (desenho §10): uma frase com o link e, em outra
 * mensagem, só o código Pix. Sai pela porta de saída de sempre, em nome de quem
 * clicou, e por isso cala a IA naquela conversa como toda resposta de pessoa.
 *
 * O pré-voo roda ANTES de criar no gateway: cobrança não fica em fila esperando
 * canal, e a pessoa escolhe "criar sem enviar" sabendo por quê.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { idDaOcorrencia } from "@/lib/agendamento-mensagem/envio";
import type { Actor } from "@/lib/api/handlers/types";
import { ApiError } from "@/lib/api/types";
import { CHANNEL_SESSION_REF_COLUMNS, getAdapter } from "@/lib/channels";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { PROVIDERS_DE_TELEFONE } from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { mensagemIncerta } from "@/lib/channels/falha-de-envio";
import { estadoDaJanela } from "@/lib/channels/janela";
import { quadroDoNumero, vereditoDoNumero } from "@/lib/channels/numero-do-atendente";
import { traduzir } from "@/lib/i18n/dicionario";
import { idiomaDoAviso, preencher } from "@/lib/i18n/idioma-do-aviso";
import type { Idioma } from "@/lib/i18n/idiomas";
import { assumirConversaAposEnvio } from "@/lib/inbox/assumir-conversa-apos-envio";
import { logger } from "@/lib/logger";
import { ehCodigoPix } from "@/lib/messaging/codigo-pix";
import { formatCents } from "@/lib/money";

import { TEXTO_PADRAO_DO_LEMBRETE } from "./ajustes";
import { TABELA_DE_COBRANCAS, FalhaDaCobranca, pelaChaveDaEmpresa, type Cobranca } from "./cobranca";
import { emitirEvento } from "./efeitos";

export type MotivoDeNaoEnviar =
  | "contato_bloqueado"
  | "contato_pessoal"
  | "conversa_de_grupo"
  | "janela_fechada"
  | "canal_desconectado"
  | "numero_de_outro_atendente";

export const FRASE_DO_IMPEDIMENTO: Record<MotivoDeNaoEnviar, string> = {
  contato_bloqueado: "Este contato pediu para não receber mensagens.",
  contato_pessoal: "Contato marcado como pessoal.",
  conversa_de_grupo: "Não dá para cobrar em conversa de grupo.",
  janela_fechada: "O cliente não escreve há mais de 24 horas, e este canal só aceita modelo aprovado.",
  canal_desconectado: "O canal desta conversa está desconectado.",
  numero_de_outro_atendente: "Esta conversa está no número de outra pessoa da equipe.",
};

export interface ConversaDaCobranca {
  contactId: string | null;
  /** `null` = pode enviar. */
  impedimento: MotivoDeNaoEnviar | null;
  channelSessionId: string | null;
  /** O canal identifica a pessoa pelo número. */
  porTelefone: boolean;
  /** O provider da conexão da conversa; `null` = conversa sem canal. */
  provider: string | null;
}

interface LinhaDaConversa {
  contact_id: string | null;
  channel_session_id: string | null;
  is_group: boolean;
  last_inbound_at: string | null;
  contacts: { is_blocked: boolean; is_personal: boolean | null; personal_owner_user_id: string | null } | null;
  channel_sessions: { provider: string; status: string; metadata: Record<string, unknown> | null; archived_at?: string | null } | null;
}

/** `null` = a conversa não existe nesta empresa. Quem chama já conferiu o alcance de quem pede; `userId` nulo = é o sistema ou a IA. */
export async function prepararEntrega(
  admin: SupabaseClient,
  p: { organizationId: string; conversationId: string; userId: string | null },
): Promise<ConversaDaCobranca | null> {
  const ler = (comArchived: boolean) =>
    admin
      .from("conversations")
      .select(
        `contact_id, channel_session_id, is_group, last_inbound_at, contacts:contact_id(is_blocked, is_personal, personal_owner_user_id), channel_sessions:channel_session_id(${CHANNEL_SESSION_REF_COLUMNS}, status, metadata${comArchived ? `, ${ARCHIVED_AT}` : ""})`,
      )
      .eq("organization_id", p.organizationId)
      .eq("id", p.conversationId)
      .maybeSingle();
  const { data, error } = await queryTolerantToMissingArchived(
    () => ler(true),
    () => ler(false),
  );
  if (error) throw new FalhaDaCobranca("conversa ilegível", (error as { code?: string }).code);
  const c = data as unknown as LinhaDaConversa | null;
  if (!c) return null;
  return {
    contactId: c.contact_id,
    impedimento: await impedimentoDaConversa(admin, p, c),
    channelSessionId: c.channel_session_id,
    porTelefone: (PROVIDERS_DE_TELEFONE as readonly string[]).includes(c.channel_sessions?.provider ?? ""),
    provider: c.channel_sessions?.provider ?? null,
  };
}

async function impedimentoDaConversa(
  admin: SupabaseClient,
  p: { organizationId: string; userId: string | null },
  c: LinhaDaConversa,
): Promise<MotivoDeNaoEnviar | null> {
  if (c.is_group) return "conversa_de_grupo";
  if (c.contacts?.is_blocked) return "contato_bloqueado";
  if (c.contacts?.is_personal && (p.userId === null || c.contacts.personal_owner_user_id !== p.userId)) return "contato_pessoal";
  const canal = c.channel_sessions;
  if (!canal || canal.status !== "WORKING" || canal.archived_at || canalDesativado(canal.metadata)) return "canal_desconectado";
  if (!getAdapter(canal.provider as Parameters<typeof getAdapter>[0]).isConfigured()) return "canal_desconectado";
  if (estadoDaJanela(canal.provider, c.last_inbound_at, new Date()).tipo === "fechada") return "janela_fechada";
  // O número reservado a um atendente é regra entre pessoas: o agente já passou pela dele.
  if (p.userId === null) return null;
  const numero = await quadroDoNumero(admin, {
    organizationId: p.organizationId,
    channelSessionId: c.channel_session_id,
    provider: canal.provider,
    userId: p.userId,
  });
  if (numero.leitura === "indisponivel" || !vereditoDoNumero(numero.quadro).ok) return "numero_de_outro_atendente";
  return null;
}

const DIA_CIVIL = (dia: string, idioma: Idioma) =>
  new Intl.DateTimeFormat(idioma, { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" }).format(new Date(`${dia}T00:00:00Z`));

/**
 * As mensagens da cobrança, na ordem. Puro: o código que não confere não entra.
 * `comprovanteAqui: false` = o canal não guarda arquivo do cliente (chat do site, Telegram).
 */
export const mensagensDaCobranca = (c: Cobranca, idioma: Idioma, comprovanteAqui = true): string[] =>
  montar(c, idioma, traduzir(c.vence_em ? "{descricao}: {valor}, para pagar até {dia}." : "{descricao}: {valor}.", idioma), comprovanteAqui);

/** O lembrete leva o mesmo link e o mesmo código; só a primeira frase é da empresa. */
export const mensagensDoLembrete = (c: Cobranca, idioma: Idioma, texto: string): string[] =>
  montar(c, idioma, texto || traduzir(TEXTO_PADRAO_DO_LEMBRETE, idioma));

function montar(c: Cobranca, idioma: Idioma, abertura: string, comprovanteAqui = true): string[] {
  const codigo = c.pix_copia_e_cola && ehCodigoPix(c.pix_copia_e_cola) ? c.pix_copia_e_cola.trim() : null;
  if (!c.link_url && !codigo) return [];
  const valores = {
    descricao: c.descricao ?? traduzir("Pagamento", idioma),
    valor: formatCents(c.valor_cents, c.moeda),
    dia: c.vence_em ? DIA_CIVIL(c.vence_em, idioma) : "",
  };
  const linhas = [
    ...(c.conta?.mode === "teste" ? [traduzir("Cobrança de teste, não pague.", idioma)] : []),
    preencher(abertura, valores),
    ...(c.link_url ? [preencher(traduzir("Pague por aqui: {link}", idioma), { link: c.link_url })] : []),
    ...(codigo ? [traduzir(c.link_url ? "Se preferir, copie o código Pix da próxima mensagem e cole no aplicativo do seu banco." : "Copie o código Pix da próxima mensagem e cole no aplicativo do seu banco.", idioma)] : []),
    ...(comprovanteAqui && pelaChaveDaEmpresa(c) ? [traduzir("Depois de pagar, mande o comprovante por aqui.", idioma)] : []),
  ];
  return codigo ? [linhas.join("\n"), codigo] : [linhas.join("\n")];
}

/** O canal aceitou a primeira mensagem. O carimbo é o da primeira vez, e só ele conta que a cobrança foi enviada. */
export async function carimbarEnvio(admin: SupabaseClient, c: Cobranca): Promise<string> {
  const enviadoEm = new Date().toISOString();
  const { data, error } = await admin
    .from(TABELA_DE_COBRANCAS)
    .update({ enviado_em: enviadoEm })
    .eq("organization_id", c.organization_id)
    .eq("id", c.id)
    .is("enviado_em", null)
    .select("id")
    .maybeSingle();
  if (error) logger.warn("pagamentos.envio_nao_carimbado", { cobranca_id: c.id, codigo: error.code ?? null });
  if (data) await emitirEvento(admin, "pagamento.link_enviado", c);
  return enviadoEm;
}

export type ResultadoDaEntrega = { enviada: true; enviadoEm: string } | { enviada: false; motivo: string | null; /** Pode ter chegado: não diga que não saiu. */ incerta?: true };

/**
 * `sessao` é o cliente de quem clicou: a porta de saída aplica as regras dessa
 * pessoa. Repetir com a mesma cobrança não envia de novo (id por mensagem).
 */
export async function entregarCobranca(
  admin: SupabaseClient,
  sessao: SupabaseClient,
  c: Cobranca,
  quem: { ator: Actor; requestId: string; idioma: Idioma; /** "Enviar de novo" é outra entrega: sem isto as mensagens já existiriam. */ reenvio?: string },
): Promise<ResultadoDaEntrega> {
  if (!c.conversation_id) return { enviada: false, motivo: null };
  const textos = mensagensDaCobranca(c, await idiomaDoAviso(admin, c.organization_id));
  if (textos.length === 0) return { enviada: false, motivo: null };
  let enviadoEm: string | null = null;
  for (const [i, body] of textos.entries()) {
    try {
      const m = await sendMessageHandler(
        sessao,
        {
          organization_id: c.organization_id,
          actor: quem.ator,
          requestId: quem.requestId,
          idioma: quem.idioma,
          internalMessageId: idDaOcorrencia(c.id, quem.reenvio ? `reenvio-${quem.reenvio}-${i}` : `cobranca-${i}`),
          envioAgendadoIdempotente: true,
          cobrancaId: c.id,
        },
        { conversation_id: c.conversation_id, type: "text", body },
      );
      if (m.status === "failed") {
        if (i > 0) return { enviada: true, enviadoEm: enviadoEm! };
        return { enviada: false, motivo: m.error_message ?? null, ...(mensagemIncerta(m) ? { incerta: true as const } : {}) };
      }
      if (i === 0) {
        enviadoEm = await carimbarEnvio(admin, c);
        await assumirConversaAposEnvio({
          supabase: sessao,
          organizationId: c.organization_id,
          actor: quem.ator,
          requestId: quem.requestId,
          via: "session",
          conversationId: c.conversation_id,
          status: m.status,
        });
      }
    } catch (e) {
      // A cobrança existe: a falha do envio é contada, não derruba a resposta.
      logger.warn("pagamentos.entrega_falhou", { cobranca_id: c.id, mensagem: i, codigo: e instanceof ApiError ? e.code : "inesperado" });
      if (i > 0) return { enviada: true, enviadoEm: enviadoEm! };
      return { enviada: false, motivo: e instanceof ApiError ? e.message : null };
    }
  }
  return { enviada: true, enviadoEm: enviadoEm! };
}

/** Resposta do número interno ao caso da IA, sem criar contato/conversa. */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import {
  destinoDoAvisoEhDeMembroDaEquipe,
  ehNumeroInternoDeAviso,
  lerNumeroInternoDeAviso,
  registrarMensagemIgnorada,
  type ChatIdentidade,
} from "./numero-interno-de-aviso";
import { logger } from "@/lib/logger";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { audit } from "@/lib/audit";
import { fraseDaConfirmacao, lerContextoDoCaso } from "./confirmacao-do-comando";

const RESPOSTA = /^(RESPONDER|PERGUNTAR)\s+([0-9a-f-]{36})\s+([\s\S]+)$/i;
const CasoId = z.string().uuid();

export type ResultadoDeRespostaWhatsApp = "accepted" | "duplicate" | "unavailable" | "malformed" | null;

export type ComandoDeRespostaDoSuporte = {
  caseId: string;
  action: "resolved" | "need_lead_info";
  body: string;
  updateEventId?: string;
};

/** O formato é explícito para que uma mensagem não resolva o caso errado. */
export function parseComandoDeRespostaDoSuporte(
  texto: string | null | undefined,
): ComandoDeRespostaDoSuporte | null {
  if (!texto) return null;
  const m = RESPOSTA.exec(texto.trim());
  if (!m) return null;
  const caseId = CasoId.safeParse(m[2]);
  const action = m[1]?.toUpperCase();
  const restante = m[3]?.trim() ?? "";
  const ciclo = /^ATUALIZACAO\s+([0-9a-f-]{36})\s+([\s\S]+)$/i.exec(restante);
  if (/^ATUALIZACAO(?:\s|$)/i.test(restante) && (!ciclo || !CasoId.safeParse(ciclo[1]).success)) return null;
  const body = ciclo ? ciclo[2]!.trim() : restante;
  if (!caseId.success || !action || body.length === 0 || body.length > 4000) return null;
  return {
    caseId: caseId.data,
    action: action === "PERGUNTAR" ? "need_lead_info" : "resolved",
    body,
    ...(ciclo ? { updateEventId: ciclo[1] } : {}),
  };
}

/**
 * O COMANDO SEM O ID (#5377). O aviso deixou de trazer o UUID — a equipe lia 36
 * caracteres, errava um e a resposta não achava o caso. O comando escrito à mão
 * fica `RESPONDER <orientação>` / `PERGUNTAR <pergunta>` e o CASO vem da
 * entrega do aviso: quem responde é o destinatário, e o caso é o do último aviso
 * entregue a ele. A resolução de verdade está em `comandoPeloUltimoAviso`; esta
 * função só lê o que a pessoa digitou.
 *
 * `ATUALIZACAO` sem id é recusado de propósito: o ciclo do aviso de atualização
 * é o da entrega, e aceitar a palavra solta faria a RPC procurar um evento que
 * ninguém informou.
 */
export function parseComandoSemId(
  texto: string | null | undefined,
): { action: "resolved" | "need_lead_info"; body: string } | null {
  if (!texto) return null;
  const m = /^(RESPONDER|PERGUNTAR)\s+([\s\S]+)$/i.exec(texto.trim());
  if (!m) return null;
  const body = m[2]!.trim();
  if (/^ATUALIZACAO(?:\s|$)/i.test(body)) return null;
  if (body.length === 0 || body.length > 4000) return null;
  return {
    action: m[1]!.toUpperCase() === "PERGUNTAR" ? "need_lead_info" : "resolved",
    body,
  };
}

/**
 * Intercepta apenas mensagens do telefone que recebeu avisos. Todo o resto
 * segue pelo ingestor normal. O RPC valida canal, destino e entrega do caso na
 * mesma transação em que grava a resposta e enfileira a retomada da IA.
 */
export async function consumirRespostaDoSuporteNoWhatsApp(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
    direction: "inbound" | "outbound";
    texto: string | null;
    externalId: string;
    citacao?: { idsDoAviso: string[] } | null;
  },
): Promise<boolean> {
  const { consumed } = await consumirComResultado(admin, entrada);
  return consumed;
}

/**
 * A RESPOSTA CITANDO O AVISO (issue #5257). Quem responde segura a mensagem do
 * aviso › "Responder" e escreve só o texto. A citação chega como uma lista de
 * ids candidatos já normalizada pela camada do canal, e é o `external_id` da
 * entrega que diz qual caso é. Sem entrega casada, devolve `null` e a mensagem
 * segue como qualquer outra da mesma conexão — nada de adivinhar o caso pelo
 * texto.
 *
 * Convenção para pergunta: o texto começar com `?` ou com `PERGUNTAR`.
 */
async function comandoPelaCitacao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    texto: string | null;
    citacao?: { idsDoAviso: string[] } | null;
  },
): Promise<ComandoDeRespostaDoSuporte | null> {
  const texto = entrada.texto?.trim() ?? "";
  if (!entrada.citacao || entrada.citacao.idsDoAviso.length === 0 || !texto) return null;
  const formas = entrada.citacao.idsDoAviso;
  const { data, error } = await admin
    .from("entregas_de_aviso_de_caso")
    .select("case_id, update_event_id")
    .eq("organization_id", entrada.organizationId)
    .eq("channel_session_id", entrada.channelSessionId)
    .in("external_id", formas)
    .limit(1)
    .maybeSingle();
  const linha = data as { case_id?: string; update_event_id?: string | null } | null;
  const caseId = linha?.case_id;
  if (error || !caseId || !CasoId.safeParse(caseId).success) return null;
  // O aviso de ATUALIZAÇÃO é uma entrega com `update_event_id`, e a RPC só
  // aceita a resposta quando ele vem junto (é o `ATUALIZACAO <id>` do comando
  // escrito à mão). Sem isto, citar esse aviso devolvia "caso indisponível".
  const updateEventId = linha?.update_event_id ?? null;
  if (updateEventId !== null && !CasoId.safeParse(updateEventId).success) return null;
  const pergunta = /^(\?|PERGUNTAR\b)/i.exec(texto);
  const body = (pergunta ? texto.slice(pergunta[0].length) : texto).trim();
  if (body.length === 0 || body.length > 4000) return null;
  return {
    caseId,
    action: pergunta ? "need_lead_info" : "resolved",
    body,
    ...(updateEventId ? { updateEventId } : {}),
  };
}

/**
 * O caso do ÚLTIMO aviso entregue a este número (#5377). É o que substitui o
 * id no comando digitado: o aviso chegou porque o caso é daquele destinatário,
 * e a entrega guarda `case_id` e, quando é aviso de atualização, o
 * `update_event_id` que a RPC exige. Sem entrega, devolve `null` — nada de
 * adivinhar o caso pelo texto.
 */
async function comandoPeloUltimoAviso(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    texto: string | null;
    phone: string | null;
  },
): Promise<ComandoDeRespostaDoSuporte | null> {
  const semId = parseComandoSemId(entrada.texto);
  if (!semId || !entrada.phone) return null;
  const { data, error } = await admin
    .from("entregas_de_aviso_de_caso")
    .select("case_id, update_event_id")
    .eq("organization_id", entrada.organizationId)
    .eq("channel_session_id", entrada.channelSessionId)
    .in("destino", phoneLookupVariants(entrada.phone))
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const linha = data as { case_id?: string; update_event_id?: string | null } | null;
  if (error || !linha?.case_id || !CasoId.safeParse(linha.case_id).success) return null;
  const updateEventId = linha.update_event_id ?? null;
  if (updateEventId !== null && !CasoId.safeParse(updateEventId).success) return null;
  return {
    caseId: linha.case_id,
    action: semId.action,
    body: semId.body,
    ...(updateEventId ? { updateEventId } : {}),
  };
}

export async function consumirComResultado(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
    direction: "inbound" | "outbound";
    texto: string | null;
    externalId: string;
    citacao?: { idsDoAviso: string[] } | null;
  },
): Promise<{ consumed: boolean; result: ResultadoDeRespostaWhatsApp }> {
  const interno = await ehNumeroInternoDeAviso(
    admin,
    entrada.organizationId,
    entrada.identidade,
  );
  if (!interno) return { consumed: false, result: null };
  // `ehNumeroInternoDeAviso` já memoiza a leitura; reusar o valor permite
  // consultar o opt-in sem uma segunda ida ao banco e mantém os ingestores que
  // só precisam do corte compatíveis com seus mocks/integrações.
  const config = await lerNumeroInternoDeAviso(admin, entrada.organizationId);
  // O corte acima já provou que é o número de avisos. Em modo privacidade
  // (`@lid`) o telefone vem do `remoteJidAlt` do payload, que o ingestor põe em
  // `identidade.phone`; só quando ele falta e o `@lid` casou pelo `destino_jid`
  // gravado o remetente é tomado como o próprio número cadastrado. O transporte
  // do aviso resolve o destino por telefone, então esse segundo caminho é raro.
  const phone = entrada.identidade.phone ??
    (entrada.identidade.kind === "lid" ? config.destino : null);

  // Ordem: o comando com id completo (quem ainda o tem) manda; depois a
  // citação do aviso; por último o comando sem id, resolvido pela entrega.
  // Só a entrada pode trazer citação, e só quando a conexão é a que envia os
  // avisos — a checagem de sessão abaixo continua sendo quem decide se a
  // mensagem conta.
  const comando = entrada.direction === "inbound"
    ? (parseComandoDeRespostaDoSuporte(entrada.texto) ??
       // Com a resposta pelo WhatsApp desligada a citação não é comando: sem
       // esta guarda, o membro da equipe que também é cliente (#3900) teria a
       // mensagem que cita o aviso cortada em vez de seguir como de cliente.
       (config.respostaWhatsappHabilitada && entrada.channelSessionId === config.sessaoId
         ? ((await comandoPelaCitacao(admin, entrada)) ??
            (await comandoPeloUltimoAviso(admin, {
              organizationId: entrada.organizationId,
              channelSessionId: entrada.channelSessionId,
              texto: entrada.texto,
              phone,
            })))
         : null))
    : null;

  // ── O MEMBRO DA EQUIPE QUE TAMBÉM É CLIENTE (#3900) ─────────────────────
  //
  // Em `destino_modo = 'responsavel'` o destino do aviso é o WhatsApp PESSOAL de
  // quem atende — e essa pessoa pode ser cliente da própria empresa (agência em
  // que a equipe viaja pela agência). Cortar a mensagem dela é o defeito da
  // issue: ela viaja, escreve como cliente, e a mensagem não chega ao CRM.
  //
  // A exceção é ESTREITA de propósito, e são três condições:
  //   · só ENTRADA — o eco do aviso que acabou de sair continua cortado, senão
  //     cada aviso criaria uma conversa com o próprio destinatário;
  //   · só quando NÃO há comando reconhecível — `RESPONDER`/`PERGUNTAR` do
  //     número do aviso continuam sendo resposta de caso, como antes;
  //   · só quando o destino é o WhatsApp de um membro ATIVO — cliente comum
  //     segue cortado, e é o caso de todo mundo em modo `fixo`.
  //
  // A mensagem que passa não é "quase perdida": ela segue o caminho normal do
  // ingestor, vira contato e conversa como a de qualquer cliente.
  if (entrada.direction === "inbound" && !comando && destinoDoAvisoEhDeMembroDaEquipe(config)) {
    return { consumed: false, result: null };
  }

  // Comando só vale na conexão que ENVIA os avisos. Fora dela (o número de
  // vendas, por exemplo) a mensagem segue o corte de antes: ignorada e contada,
  // sem RPC e sem resposta — uma confirmação ali gastaria o ritmo anti-banimento
  // do número de clientes e ensinaria o comando a quem não devia.
  if (!config.respostaWhatsappHabilitada || config.sessaoId !== entrada.channelSessionId) {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    return { consumed: true, result: null };
  }

  if (!comando || !phone || !entrada.externalId) {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    if (entrada.direction === "inbound" && phone && entrada.externalId &&
        /^(RESPONDER|PERGUNTAR)(?:\s|$)/i.test(entrada.texto?.trim() ?? "")) {
      await enviarConfirmacao(admin, entrada, config, "malformed");
    }
    return {
      consumed: true,
      result: entrada.direction === "inbound" && /^(RESPONDER|PERGUNTAR)(?:\s|$)/i.test(entrada.texto?.trim() ?? "")
        ? "malformed"
        : null,
    };
  }

  let data: unknown;
  let error: { message: string } | null;
  try {
    const resposta = await admin.rpc("fn_responder_caso_por_whatsapp" as never, {
      p_org: entrada.organizationId,
      p_case: comando.caseId,
      p_session: entrada.channelSessionId,
      p_phone_variants: phoneLookupVariants(phone),
      p_action: comando.action,
      p_body: comando.body,
      p_message_key: `${entrada.channelSessionId}:${entrada.externalId}`,
      p_update_event: comando.updateEventId ?? null,
    } as never);
    data = resposta.data;
    error = resposta.error;
  } catch (err) {
    data = null;
    error = { message: err instanceof Error ? err.message : String(err) };
  }
  if (error) {
    logger.warn("[case-reply-whatsapp] RPC falhou; ingestão segue e a mensagem interna não vira conversa", {
      organizationId: entrada.organizationId,
      channelSessionId: entrada.channelSessionId,
      causa: error.message,
    });
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
    return { consumed: true, result: null };
  }

  const resultado = typeof data === "string" ? data : null;
  if (resultado === "accepted") {
    // Sem usuário: quem respondeu não tem login no CRM. A origem vai no metadata.
    await audit({
      action: "ai.case_replied",
      actorUserId: null,
      organizationId: entrada.organizationId,
      resourceType: "agent_case",
      resourceId: comando.caseId,
      metadata: {
        case_action: comando.action,
        source: "whatsapp",
        channel_session_id: entrada.channelSessionId,
      },
    });
    await enviarConfirmacao(admin, entrada, config, "accepted", {
      pergunta: comando.action === "need_lead_info",
      caseId: comando.caseId,
    });
    return { consumed: true, result: "accepted" };
  } else if (resultado === "case_unavailable") {
    await enviarConfirmacao(admin, entrada, config, "unavailable");
    return { consumed: true, result: "unavailable" };
  } else if (resultado !== "duplicate") {
    await registrarMensagemIgnorada(admin, entrada.organizationId, {
      direction: entrada.direction,
      sessionId: entrada.channelSessionId,
    });
  }
  return { consumed: true, result: resultado === "duplicate" ? "duplicate" : null };
}

async function enviarConfirmacao(
  admin: SupabaseClient,
  entrada: {
    organizationId: string;
    channelSessionId: string;
    identidade: ChatIdentidade;
  },
  config: { destino: string | null },
  tipo: "accepted" | "unavailable" | "malformed",
  detalhe?: { pergunta?: boolean; caseId?: string },
): Promise<void> {
  try {
    const [{ criarTransporteDoAviso }, { criarPacingDoCanal }] = await Promise.all([
      import("@/lib/escalacao/aviso-ao-suporte.handler"),
      import("@/lib/agent-engine/pacing/ledger-supabase"),
    ]);
    const telefone = config.destino;
    if (!telefone) return;
    const transporte = await criarTransporteDoAviso(admin as never);
    const agora = new Date();
    const canal = {
      id: entrada.channelSessionId,
      status: "WORKING",
      archived_at: null,
      aceitaMensagemLivre: true,
    } as Parameters<Awaited<ReturnType<typeof criarTransporteDoAviso>>["configurado"]>[1];
    if (!(await transporte.configurado(entrada.organizationId, canal))) return;
    const destino = await transporte.resolveDestino(
      entrada.organizationId,
      canal,
      telefone,
    );
    if (!destino) return;
    const pacing = await criarPacingDoCanal(admin);
    const decisao = await pacing.decide(entrada.organizationId, entrada.channelSessionId, agora);
    if (!decisao.liberado) return;
    const { data: idiomaData } = await admin
      .from("organizations")
      .select("locale")
      .eq("id", entrada.organizationId)
      .maybeSingle();
    const idioma = normalizarIdioma((idiomaData as { locale?: string | null } | null)?.locale ?? null);
    // Contexto só depois do pacing liberar: a leitura é enfeite da confirmação,
    // e não se paga banco por mensagem que não vai sair.
    const contexto = detalhe?.caseId
      ? await lerContextoDoCaso(admin, {
          organizationId: entrada.organizationId,
          caseId: detalhe.caseId,
        })
      : null;
    // `accepted` leva o contexto do caso (cliente e assunto) para a pessoa
    // reconhecer o que foi registrado; sem contexto legível, a frase genérica.
    // O `malformed` fica FORA de `fraseDaConfirmacao`: a frase de lá ainda cita
    // `<id>` na sintaxe, e desde o #5377 o comando escrito à mão não leva UUID.
    const body = tipo === "malformed"
      ? traduzir("Formato: RESPONDER e a orientação, ou PERGUNTAR e a pergunta ao cliente.", idioma)
      : fraseDaConfirmacao({
          tipo,
          pergunta: detalhe?.pergunta ?? false,
          idioma,
          contexto,
        });
    await transporte.envia(entrada.organizationId, canal, destino, body);
    await pacing.registraEnvio(entrada.organizationId, entrada.channelSessionId, agora);
  } catch (err) {
    logger.warn("[case-reply-whatsapp] não foi possível enviar confirmação", {
      organizationId: entrada.organizationId,
      channelSessionId: entrada.channelSessionId,
      causa: err instanceof Error ? err.message : String(err),
    });
  }
}

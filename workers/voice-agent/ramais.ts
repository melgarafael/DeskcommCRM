/**
 * AS LIGAÇÕES DOS RAMAIS DAS PESSOAS.
 *
 * O áudio não passa por aqui: quem liga os dois lados é o `Dial()` do dialplan. O worker
 * vê a ligação de passagem (Stasis), grava em `voice_calls`, diz para quem tocar e devolve
 * o canal. Depois acompanha pelos eventos `Dial` (alguém atendeu) e `ChannelDestroyed`.
 *
 * A empresa sai SEMPRE da linha de `voip_ramais` achada pelo uuid do canal, nunca do número
 * discado nem do que o navegador manda.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import { encontrarContatoPorTelefoneComBloqueio } from "@/lib/channels/contato-por-telefone";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import type { QuemAtende } from "@/lib/schemas/ramais";
import { ehOperante } from "@/lib/organizacao/operante";
import {
  continueDialplan,
  hangupChannel,
  listarEndpoints,
  setChannelVariable,
  type AriChannel,
  type AriEvent,
} from "@/lib/voip/ariClient";
import { publicarLigacaoPerdida } from "@/lib/voip/evento-de-ligacao-perdida";
import { filaDoDialplan, gruposDaEquipe } from "@/lib/voip/ramais/fila-da-ligacao";
import { endpointDoPabx, ramalDoCanal, ramalDoEndpoint } from "@/lib/voip/ramais/objetos";

import { idsDaLinhaDoCanal, uuidDoAudioSocketDeEntrada } from "./canal-de-entrada";
import {
  deveRecusarChamada,
  deveRecusarChamadaPessoal,
  END_REASON_CONTACT_BLOCKED,
  END_REASON_CONTACT_PERSONAL,
} from "./recusa-bloqueado";

const SEGUNDOS_TOCANDO = "20";
/** Com a IA de reserva, toca menos: muito PABX desiste aos 20 s, e aí ela nunca assumiria. */
const SEGUNDOS_ANTES_DA_IA = "15";
/**
 * O fim dado a quem liga quando não há em quem tocar: SIP 480, "indisponível agora". Era
 * `congestion` (503, "servidor com problema"), que faz o PABX tentar a mesma ligação de novo:
 * medido, até 5 vezes em 8 segundos.
 */
const NINGUEM_PARA_ATENDER = "no_answer";
/** PABX que insiste mesmo assim: dentro deste tempo é a mesma ligação, não outra perdida. */
const REPETICAO_MS = 30_000;
/** Abaixo disto é ramal interno do PABX: não vira contato. */
const DIGITOS_DE_TELEFONE = 8;

interface Ramal {
  id: string;
  organization_id: string;
  user_id: string;
  quem_atende: QuemAtende;
  ai_agent_id: string | null;
}

async function ramalDe(admin: SupabaseClient, canal: AriChannel, lado: "ramal" | "web"): Promise<Ramal | null> {
  const dono = ramalDoCanal(canal.name);
  if (!dono || dono.lado !== lado) return null;
  const { data, error } = await admin
    .from("voip_ramais")
    .select("id, organization_id, user_id, quem_atende, ai_agent_id")
    .eq("id", dono.id)
    .eq("is_active", true)
    .maybeSingle();
  if (error || !data) return null;
  const ramal = data as Ramal;
  const { data: org } = await admin
    .from("organizations")
    .select("status")
    .eq("id", ramal.organization_id)
    .maybeSingle();
  if (!ehOperante((org as { status?: string } | null)?.status)) return null;
  return (await moduloLigado(admin, "ramais", ramal.organization_id)) ? ramal : null;
}

/** Só ACHA a ficha. Ligação no ramal de uma pessoa não cria contato nem negócio sozinha. */
async function contatoDoNumero(admin: SupabaseClient, orgId: string, numero: string) {
  if (numero.replace(/\D/g, "").length < DIGITOS_DE_TELEFONE) return null;
  const canonico = canonicalPhoneBR(numero);
  if (!canonico) return null;
  try {
    return await encontrarContatoPorTelefoneComBloqueio(admin, orgId, canonico);
  } catch (err) {
    logger.warn("[ramais] contato não consultado", { erro: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Os ramais com alguém de CRM aberto agora. */
async function ramaisComCrmAberto(): Promise<Set<string>> {
  const abertos = new Set<string>();
  for (const e of await listarEndpoints()) {
    if (!e.noAr || !e.nome.startsWith("web-")) continue;
    const id = ramalDoEndpoint(e.nome);
    if (id) abertos.add(id);
  }
  return abertos;
}

async function tocar(canalId: string, grupos: string[][], contatoId: string | null, uuidDaIa: string | null) {
  await setChannelVariable(canalId, "RAMAL_FILA", filaDoDialplan(grupos));
  await setChannelVariable(canalId, "RAMAL_SEGUNDOS", uuidDaIa ? SEGUNDOS_ANTES_DA_IA : SEGUNDOS_TOCANDO);
  // "__": o canal do navegador, criado pelo Dial, herda.
  if (contatoId) await setChannelVariable(canalId, "__CRM_CONTATO", contatoId);
  if (uuidDaIa) await setChannelVariable(canalId, "AUDIOSOCKET_UUID", uuidDaIa);
  await continueDialplan(canalId, "ramal-toca", "s", 1);
}

/**
 * O mesmo número já ligou para o mesmo lugar há instantes e ninguém atendeu? Só vale quando de
 * novo não há em quem tocar: aí a linha (e o aviso de perdida) já existe. Na dúvida, registra.
 */
async function repetePerdida(
  admin: SupabaseClient,
  p: { organizationId: string; numero: string; ramalId: string | null },
): Promise<boolean> {
  if (p.numero === "unknown") return false;
  const consulta = admin
    .from("voice_calls")
    .select("id")
    .eq("organization_id", p.organizationId)
    .eq("provider", "sip")
    .eq("direction", "inbound")
    .eq("peer_phone", p.numero)
    .is("answered_at", null)
    .gte("started_at", new Date(Date.now() - REPETICAO_MS).toISOString());
  const { data, error } = await (
    p.ramalId ? consulta.eq("metadata->>ramal_id", p.ramalId) : consulta.is("metadata->>ramal_id", null)
  ).limit(1);
  return !error && Boolean(data?.length);
}

/** Número da empresa em "Time humano": é o PABX repetindo uma ligação que não tem quem atenda? */
export async function repeticaoSemEquipe(
  admin: SupabaseClient,
  organizationId: string,
  numero: string,
): Promise<boolean> {
  if (!(await repetePerdida(admin, { organizationId, numero, ramalId: null }))) return false;
  return (await gruposDaEquipe(admin, organizationId, await ramaisComCrmAberto(), new Date())).length === 0;
}

export async function semNinguem(canalId: string): Promise<void> {
  await hangupChannel(canalId, NINGUEM_PARA_ATENDER);
}

export async function entradaNoRamal(admin: SupabaseClient, canal: AriChannel): Promise<void> {
  const ramal = await ramalDe(admin, canal, "ramal");
  if (!ramal) {
    logger.warn("[ramais] ligação para ramal desconhecido ou desligado", { canal: canal.id });
    await hangupChannel(canal.id, "normal");
    return;
  }
  const numero = canal.caller?.number || "unknown";
  const contato = await contatoDoNumero(admin, ramal.organization_id, numero);
  const recusa = deveRecusarChamada(contato?.is_blocked)
    ? END_REASON_CONTACT_BLOCKED
    : deveRecusarChamadaPessoal(contato?.is_personal)
      ? END_REASON_CONTACT_PERSONAL
      : null;
  const uuid = uuidDoAudioSocketDeEntrada(canal.id);
  const iaNaHora = ramal.quem_atende === "ia" || ramal.quem_atende === "ia_depois_pessoa";
  const triagem = ramal.quem_atende === "ia_depois_pessoa";
  const crmAberto = !iaNaHora && (await ramaisComCrmAberto()).has(ramal.id);
  if (
    ramal.quem_atende === "pessoa" &&
    !crmAberto &&
    !recusa &&
    (await repetePerdida(admin, { organizationId: ramal.organization_id, numero, ramalId: ramal.id }))
  ) {
    await semNinguem(canal.id);
    return;
  }
  const agora = new Date().toISOString();
  const { error } = await admin.from("voice_calls").insert({
    organization_id: ramal.organization_id,
    provider: "sip",
    direction: "inbound",
    status: recusa ? "ended" : "ringing",
    end_reason: recusa,
    peer_phone: numero,
    contact_id: contato?.id ?? null,
    owner_user_id: ramal.user_id,
    ai_agent_id: ramal.quem_atende === "pessoa" ? null : ramal.ai_agent_id,
    asterisk_channel_id: uuid,
    started_at: agora,
    ended_at: recusa ? agora : null,
    // Só na triagem a IA passa para a dona do ramal. "A IA atende" resolve sozinha, e a que
    // entrou porque a pessoa não atendeu devolveria a ligação para quem acabou de não pegar.
    metadata: { no_ramal: true, ramal_id: ramal.id, ...(triagem ? { passa_para_equipe: true, triagem: true } : {}) },
  });
  if (error) logger.error("[ramais] ligação recebida não registrada", { erro: error.message });
  if (recusa) {
    await hangupChannel(canal.id, "normal");
    return;
  }
  // Sem a linha gravada a IA não tem de quem é a ligação: aí toca na pessoa, em qualquer modo.
  const comIa = ramal.quem_atende !== "pessoa" && !error;
  const aberto = iaNaHora ? !comIa && (await ramaisComCrmAberto()).has(ramal.id) : crmAberto;
  if (!aberto && !comIa) {
    // Sem ninguém para tocar: devolve já, e o PABX segue a regra dele (caixa postal, desvio).
    await semNinguem(canal.id);
    return;
  }
  if (triagem && comIa) await setChannelVariable(canal.id, "DEPOIS_DA_IA", "equipe");
  await tocar(canal.id, aberto ? [[ramal.id]] : [], contato?.id ?? null, comIa ? uuid : null);
}

export async function saidaDoRamal(admin: SupabaseClient, canal: AriChannel): Promise<void> {
  const ramal = await ramalDe(admin, canal, "web");
  const numero = (canal.dialplan?.exten ?? "").replace(/^\+/, "");
  if (!ramal || !/^[0-9*#]{2,15}$/.test(numero)) {
    await hangupChannel(canal.id, "normal");
    return;
  }
  const contato = await contatoDoNumero(admin, ramal.organization_id, numero);
  const { error } = await admin.from("voice_calls").insert({
    organization_id: ramal.organization_id,
    provider: "sip",
    direction: "outbound",
    status: "ringing",
    peer_phone: numero,
    contact_id: contato?.id ?? null,
    owner_user_id: ramal.user_id,
    created_by: ramal.user_id,
    handled_by: "human",
    asterisk_channel_id: uuidDoAudioSocketDeEntrada(canal.id),
    started_at: new Date().toISOString(),
    metadata: { no_ramal: true, ramal_id: ramal.id },
  });
  if (error) {
    // Ligação que não fica no histórico não sai: o registro é a razão de ligar pelo CRM.
    logger.error("[ramais] ligação feita não registrada", { erro: error.message });
    await hangupChannel(canal.id, "congestion");
    return;
  }
  await setChannelVariable(canal.id, "RAMAL_NUMERO", numero);
  await setChannelVariable(canal.id, "RAMAL_ENDPOINT", endpointDoPabx(ramal.id));
  await continueDialplan(canal.id, "ramal-disca", "s", 1);
}

/** Quem pode receber a ligação que a IA vai passar: a dona do ramal, ou a equipe da empresa. */
async function gruposDepoisDaIa(admin: SupabaseClient, orgId: string, metadata: unknown): Promise<string[][]> {
  const ramalId = (metadata as { ramal_id?: unknown } | null)?.ramal_id;
  const abertos = await ramaisComCrmAberto();
  if (typeof ramalId === "string") return abertos.has(ramalId) ? [[ramalId]] : [];
  return gruposDaEquipe(admin, orgId, abertos, new Date());
}

/** Número da empresa em modo "Time humano": toca na equipe, ou devolve ao PABX se não há ninguém. */
export async function tocarNaEquipe(
  admin: SupabaseClient,
  canalId: string,
  organizationId: string,
  contatoId: string | null,
): Promise<void> {
  const grupos = await gruposDaEquipe(admin, organizationId, await ramaisComCrmAberto(), new Date());
  if (grupos.length === 0) await semNinguem(canalId);
  else await tocar(canalId, grupos, contatoId, null);
}

/**
 * "IA, depois time humano", primeira metade: a IA pediu uma pessoa. Aqui só se anota no banco:
 * enquanto ela fala o canal está no `AudioSocket()`, fora da Stasis, e a ARI recusa mexer nele.
 */
export async function pedirPessoa(
  admin: SupabaseClient,
  p: { callRowId: string; organizationId: string; metadata: unknown },
): Promise<boolean> {
  const grupos = await gruposDepoisDaIa(admin, p.organizationId, p.metadata);
  if (grupos.length === 0) return false;
  const { data, error } = await admin
    .from("voice_calls")
    // Sem dona até alguém pegar: é o que separa a ligação passada da que ninguém atendeu.
    .update({ handled_by: "ai_then_human", owner_user_id: null })
    .eq("id", p.callRowId)
    .eq("organization_id", p.organizationId)
    .eq("status", "connected")
    .select("id");
  return !error && Boolean(data?.length);
}

/**
 * Segunda metade: a IA se calou e o dialplan devolveu o canal. Toca na equipe se ela pediu;
 * se foi despedida comum, desliga. Quem está disponível é perguntado de novo, agora.
 */
export async function depoisDaIa(admin: SupabaseClient, canal: AriChannel): Promise<void> {
  const { data } = await admin
    .from("voice_calls")
    .select("id, organization_id, contact_id, metadata")
    .in("asterisk_channel_id", idsDaLinhaDoCanal(canal.id))
    .eq("status", "connected")
    .eq("handled_by", "ai_then_human")
    .maybeSingle();
  const linha = data as {
    id: string;
    organization_id: string;
    contact_id: string | null;
    metadata: Record<string, unknown> | null;
  } | null;
  // Já voltou uma vez: a IA terminou de se explicar. O canal acaba e a ligação fica como
  // perdida da dona do ramal, com o aviso e a conversa inteira.
  if (!linha || jaVoltouParaIa(linha.metadata)) {
    await hangupChannel(canal.id, "normal");
    return;
  }
  const grupos = await gruposDepoisDaIa(admin, linha.organization_id, linha.metadata);
  const uuid = linha.metadata?.triagem === true ? await marcarVolta(admin, linha) : null;
  if (grupos.length === 0 && !uuid) await hangupChannel(canal.id, "normal");
  else await tocar(canal.id, grupos, linha.contact_id, uuid);
}

/** A pessoa não atendeu e a ligação voltou para a IA (só no modo "A IA primeiro"). */
export function jaVoltouParaIa(metadata: unknown): boolean {
  return (metadata as { volta_para_ia?: unknown } | null)?.volta_para_ia === true;
}

/**
 * Deixa a IA de reserva para quando a pessoa não atender: o `ramal-toca` do dialplan já devolve
 * à IA quem tem `AUDIOSOCKET_UUID`. A marca vem ANTES de tocar, e sem ela gravada não há volta:
 * o AudioSocket acharia uma ligação já atendida e a derrubaria. Se a pessoa atende, não é lida.
 */
async function marcarVolta(
  admin: SupabaseClient,
  linha: { id: string; organization_id: string; metadata: Record<string, unknown> | null },
): Promise<string | null> {
  const { data, error } = await admin
    .from("voice_calls")
    .update({ metadata: { ...linha.metadata, volta_para_ia: true } })
    .eq("id", linha.id)
    .eq("organization_id", linha.organization_id)
    .eq("status", "connected")
    .select("asterisk_channel_id");
  if (error) logger.error("[ramais] volta para a IA não marcada", { erro: error.message });
  return (data?.[0] as { asterisk_channel_id: string } | undefined)?.asterisk_channel_id ?? null;
}

/** Alguém atendeu: o canal chamado diz quem, e a empresa sai da linha do ramal. */
export async function alguemAtendeu(admin: SupabaseClient, evento: AriEvent): Promise<void> {
  if (evento.dialstatus !== "ANSWER" || !evento.caller?.id) return;
  const atendeu = ramalDoCanal(evento.peer?.name);
  if (!atendeu) return;
  const { data } = await admin
    .from("voip_ramais")
    .select("organization_id, user_id")
    .eq("id", atendeu.id)
    .maybeSingle();
  const dono = data as { organization_id: string; user_id: string } | null;
  if (!dono) return;
  const linha = (mudanca: Record<string, unknown>) =>
    admin
      .from("voice_calls")
      .update(mudanca)
      .in("asterisk_channel_id", idsDaLinhaDoCanal(evento.caller!.id))
      .eq("organization_id", dono.organization_id);
  // Na ligação feita quem "atende" é o lado do PABX: a pessoa do ramal já é a dona da linha.
  const quem = atendeu.lado === "web" ? { owner_user_id: dono.user_id } : {};
  const tocando = await linha({
    ...quem,
    status: "connected",
    answered_at: new Date().toISOString(),
    handled_by: "human",
  }).in("status", ["starting", "ringing"]);
  // Vinda da IA a linha já está `connected`: só falta dizer com quem ficou.
  const daIa =
    atendeu.lado === "web"
      ? await linha(quem).eq("status", "connected").eq("handled_by", "ai_then_human")
      : { error: null };
  const erro = tocando.error ?? daIa.error;
  if (erro) logger.error("[ramais] atendimento não registrado", { erro: erro.message });
}

/**
 * O canal acabou: fecha a ligação que uma PESSOA atendeu (a da IA fecha pelo AudioSocket).
 * A que a IA passou e ninguém pegou é ligação perdida, com o mesmo aviso das outras.
 */
export async function encerrarAtendidaPorPessoa(admin: SupabaseClient, canalId: string): Promise<void> {
  const { data } = await admin
    .from("voice_calls")
    .select("id, organization_id, answered_at, handled_by, owner_user_id, contact_id, peer_phone, metadata")
    .in("asterisk_channel_id", idsDaLinhaDoCanal(canalId))
    .eq("status", "connected")
    .in("handled_by", ["human", "ai_then_human"])
    .maybeSingle();
  if (!data) return;
  const linha = data as {
    id: string;
    organization_id: string;
    answered_at: string | null;
    handled_by: string;
    owner_user_id: string | null;
    contact_id: string | null;
    peer_phone: string | null;
    metadata: { ramal_id?: string } | null;
  };
  const ninguemPegou = linha.handled_by === "ai_then_human" && !linha.owner_user_id;
  // Perdida no ramal de alguém continua sendo dela no histórico.
  const donaDoRamal =
    ninguemPegou && linha.metadata?.ramal_id
      ? await admin
          .from("voip_ramais")
          .select("user_id")
          .eq("id", linha.metadata.ramal_id)
          .eq("organization_id", linha.organization_id)
          .maybeSingle()
      : null;
  const fim = new Date();
  const { data: fechada, error } = await admin
    .from("voice_calls")
    .update({
      status: "ended",
      end_reason: ninguemPegou ? "timeout" : "user_ended",
      ...(donaDoRamal?.data ? { owner_user_id: (donaDoRamal.data as { user_id: string }).user_id } : {}),
      ended_at: fim.toISOString(),
      duration_ms: linha.answered_at ? Math.max(0, fim.getTime() - Date.parse(linha.answered_at)) : null,
    })
    .eq("id", linha.id)
    .eq("organization_id", linha.organization_id)
    .eq("status", "connected")
    .select("id");
  if (error) logger.error("[ramais] fim da ligação não registrado", { erro: error.message });
  if (error || !ninguemPegou || !fechada?.length) return;
  await publicarLigacaoPerdida(admin, {
    organizationId: linha.organization_id,
    callId: linha.id,
    contactId: linha.contact_id,
    peerPhone: linha.peer_phone,
    endReason: "timeout",
  });
}

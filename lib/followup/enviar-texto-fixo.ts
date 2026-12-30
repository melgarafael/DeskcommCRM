import {MOTIVO_DO_ENVIO_INCERTO,sendWithLedger,supabaseSendLedger} from "@/lib/agent-engine/edge/crm/send-ledger";
import { randomUUID } from "node:crypto";
import { assertAgendaEffectSupabase } from "@/lib/agenda/efeito";
import { AgendaDeferredError } from "@/lib/agenda/protecao-followup";
import { AgendaPuladoError, MOTIVO_DO_PULO } from "@/lib/agenda/escolha-no-envio";
import { escolhaDoFluxo } from "@/lib/agenda/escolha-no-envio-leitura";
import { parseServiceBoundary, StaleServiceBoundaryError } from "@/lib/atendimento/fronteira";
import { assertServiceBoundarySupabase } from "@/lib/atendimento/origem";
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { ApiError } from "@/lib/api/types";
import { decidirElegibilidadeDaConversaViaSupabase } from "@/lib/ai/elegibilidade/consulta-supabase";
import { comercialExigeHumanoViaSupabase, restricaoComercialBarra } from "@/lib/escalacao/assunto-comercial";
import { ttlDaAutorizacaoMs } from "@/lib/ai/elegibilidade/gate";
import { createSupabaseAdminClient, type FollowupJobRequest } from "@/lib/followup/engine";
import { canalDaConversa, decidirAdiamentoPorJanela, providerDoCanalDaConversa } from "@/lib/followup/janela-de-disparo";
import { aJanelaRegulatoriaSeAplica } from "@/lib/channels/janela";
import { liberaEnvioComODonoViaSupabase } from "@/lib/followup/envio-com-o-dono";
import { criarPacingDoCanal } from "@/lib/agent-engine/pacing/ledger-supabase";
import { adiamentoPorRitmo } from "@/lib/followup/ritmo-do-texto-fixo";
import { ACTION_RECHECK_MAX_MS, type EnrollmentRow } from "@/lib/followup/node-handlers";
import { completeTurnForEnrollment, type TurnBridgeAdminClient } from "@/lib/followup/turn-bridge";
import { logger } from "@/lib/logger";
import { aplicarEnviarComo, type TipoDaMidiaEnviada } from "@/lib/messaging/media/enviar-como";
import { resolverMidiaDoPasso } from "@/lib/followup/midia-do-passo";
import { recusaDeMidiaForaDaJanela } from "@/lib/messaging/media/recusa-de-midia-fora-da-janela";
import { OrgNaoOperanteError } from "@/lib/organizacao/operante";

/** Vetos de "há uma pessoa nesta conversa": quem decide o que fazer é o fluxo. */
const VETOS_DE_PESSOA: ReadonlySet<string> = new Set(["conversa_silenciada", "conversa_de_humano", "force_human"]);
/** Vetos que passam sozinhos: o passo espera em vez de encerrar a inscrição. */
const VETOS_PASSAGEIROS: ReadonlySet<string> = new Set(["canal_desativado", "org_nao_operante"]);

/**
 * #7369 — o que o veto do gate faz com o passo. Fechar só o job deixava o nó em
 * recheck até o dead-man matar a inscrição com `action_turn_never_completed`.
 * Espelha o worker (`aplicarPessoaNoComandoAoTurno`): com uma pessoa na
 * conversa, `cancel` encerra e o resto adia até o silêncio vencer ou até o
 * próximo recheck.
 */
async function desfechoDoVeto(
  admin: SupabaseClient,
  alvo: { organizationId: string; contactId: string; enrollmentId: string },
  motivo: string,
): Promise<{ kind: "skipped"; reason: string } | { kind: "deferred"; until: Date; reason: string }> {
  const agora = Date.now();
  const teto = agora + ACTION_RECHECK_MAX_MS;
  if (VETOS_PASSAGEIROS.has(motivo)) return { kind: "deferred", until: new Date(teto), reason: motivo };
  if (!VETOS_DE_PESSOA.has(motivo)) return { kind: "skipped", reason: motivo };

  const { data: inscricao, error } = await admin.from("followup_enrollments").select("pointer_id")
    .eq("organization_id", alvo.organizationId).eq("id", alvo.enrollmentId).maybeSingle();
  if (error) throw new Error(`followup_veto: ${error.message}`);
  const { data: fluxo, error: erroDoFluxo } = await admin.from("followup_flow_pointers").select("handoff_policy")
    .eq("organization_id", alvo.organizationId).eq("id", inscricao?.pointer_id).maybeSingle();
  if (erroDoFluxo) throw new Error(`followup_veto: ${erroDoFluxo.message}`);
  if (fluxo?.handoff_policy === "cancel") return { kind: "skipped", reason: "pessoa_no_comando" };

  const { data: conversas, error: erroDasConversas } = await admin.from("conversations").select("bot_silenced_until")
    .eq("organization_id", alvo.organizationId).eq("contact_id", alvo.contactId);
  if (erroDasConversas) throw new Error(`followup_veto: ${erroDasConversas.message}`);
  // `infinity` não parseia como data e fica de fora: sem fim, vale o teto.
  const fins = ((conversas ?? []) as Array<{ bot_silenced_until: string | null }>)
    .map((c) => Date.parse(c.bot_silenced_until ?? ""))
    .filter((fim) => fim > agora);
  const ate = fins.length > 0 ? Math.min(Math.max(...fins), teto) : teto;
  return { kind: "deferred", until: new Date(ate), reason: "pessoa_no_comando" };
}

function ponteSupabase(admin: SupabaseClient): TurnBridgeAdminClient {
  const base = createSupabaseAdminClient(admin);
  return {
    ...base,
    async assertFollowupJob(orgId,jobId,enrollmentId,nodeId,claim){
      if(!claim)throw new StaleServiceBoundaryError();
      const held=await admin.rpc("fn_followup_claim_current",{p_org:orgId,p_job:jobId,p_worker:claim.worker_id,p_acquired_at:claim.acquired_at});
      if(held.error)throw held.error;if(!held.data)throw new StaleServiceBoundaryError();
      const {data,error}=await admin.rpc("fn_followup_job_current",{p_org:orgId,p_job:jobId,p_enrollment:enrollmentId,p_node:nodeId});
      if(error) throw error;
      if(!data) throw new StaleServiceBoundaryError();
    },
    async loadEnrollmentById(orgId, id) {
      const { data, error } = await admin
        .from("followup_enrollments")
        .select("*")
        .eq("id", id)
        .eq("organization_id", orgId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      return data as EnrollmentRow;
    },
  };
}

/**
 * `run_after` é gravado pelo banco em MICROssegundos (`now()`); o relógio do JS só
 * tem MILIssegundos. `lte(run_after, new Date())` trunca o instante atual e deixa
 * invisível o job vencido há menos de 1 ms — medido: 62–80% de perda num
 * `update ... run_after=now()` seguido do filtro, e é o vermelho intermitente de
 * `agenda-presenca-recuperacao.spec.ts:872`. O instante do JS cobre o
 * milissegundo inteiro, então "vencido" é `run_after` antes do FIM dele.
 */
function fimDoMilissegundoCorrente(): string {
  return new Date(Date.now() + 1).toISOString();
}

/** Envia o texto fixo do fluxo neste request — sem cron e sem agent-worker. */
export async function enviarTextoFixoPendente(
  admin: SupabaseClient,
  somenteContactIds?: string[],
): Promise<number> {
  const { data: jobs, error } = await admin
    .from("job_queue")
    .select("id, organization_id, contact_id, payload, attempts, max_attempts")
    .eq("kind", "followup_turn")
    .eq("status", "pending")
    .lt("run_after",fimDoMilissegundoCorrente())
    .order("created_at", { ascending: true })
    .limit(5);
  if (error) throw new Error(error.message);

  const workerId=`inline-followup:${randomUUID()}`;
  /**
   * Fecha o job. `adiamento` devolve ele a `pending` apontando `retryAt` (sem
   * gastar tentativa) — é o desfecho de uma espera LEGÍTIMA, não de falha: a
   * janela de disparo do canal/da faixa (#2658) e a proteção de agenda.
   */
  async function settle(org:string,id:string,acquiredAt:string,done:boolean,error?:string,adiamento?:{retryAt:string|null;hold:boolean}){
    const {data:held,error:failure}=await admin.rpc("fn_followup_inline_settle",{p_org:org,p_id:id,p_worker:workerId,p_acquired_at:acquiredAt,p_done:done,p_error:error??null,p_retry_at:adiamento?.retryAt??null,p_hold:adiamento?.hold===true});
    if(failure) throw failure;
    if(!held) throw new StaleServiceBoundaryError();
  }
  let enviados = 0;
  const ponte = ponteSupabase(admin);
  // Um adapter para o drain inteiro: `criarPacingDoCanal` só monta o objeto (as
  // leituras moram em `decide`), e refazê-lo por job não compraria nada.
  const ritmoDoCanal = await criarPacingDoCanal(admin);
  for (const job of jobs ?? []) {
    const payload = (job.payload ?? {}) as FollowupJobRequest["payload"];
    const body = payload.fixed_body;
    const enrollmentId = payload.followup_enrollment_id;
    const nodeId = payload.node_id;
    const contactId = job.contact_id as string | null;
    if (typeof body !== "string" || !body || !enrollmentId || !nodeId || !contactId) continue;
    if (somenteContactIds && !somenteContactIds.includes(contactId)) continue;

    const { data: claimed, error: claimErr } = await admin
      .from("job_queue")
      .update({ status: "running",attempts:Number(job.attempts??0)+1,locked_by:workerId,locked_at:new Date().toISOString() })
      .eq("id", job.id)
      .eq("organization_id",job.organization_id)
      .eq("status", "pending")
      .lt("run_after",fimDoMilissegundoCorrente())
      .select("id,locked_by,locked_at")
      .maybeSingle();
    if (claimErr) throw new Error(claimErr.message);
    if (!claimed) continue;
    const jobClaim={worker_id:claimed.locked_by as string,acquired_at:claimed.locked_at as string};

    try {
      const { data: enr } = await admin
        .from("followup_enrollments")
        .select("current_node_id,status,revision")
        .eq("id", enrollmentId)
        .eq("organization_id", job.organization_id as string)
        .maybeSingle();
      if (!enr || enr.current_node_id !== nodeId || !["active","waiting_reply"].includes(enr.status)) {
        await settle(job.organization_id,job.id,jobClaim.acquired_at,true);
        continue;
      }
      const boundary = parseServiceBoundary((job.payload as Record<string, unknown>).service_boundary);
      await assertServiceBoundarySupabase(admin, boundary);
      const conversationId = boundary!.conversation_id;
      // #2734 — MÍDIA DO PASSO DE MENSAGEM, quando o nó de ação a declara: o
      // `fixed_body` deixa de ser a mensagem inteira e vira a LEGENDA da mídia
      // (#2972: imagem, vídeo, áudio ou documento). A classificação é
      // CONFIGURAÇÃO: o que não é um arquivo identificável não vira envio, e
      // retry não conserta — o job fecha com o motivo em vez de ficar re-tentando.
      // #5277 (item 1) — a régua é UMA nos DOIS caminhos de envio: a URL colada
      // (`fixed_media_url`, como antes) e o arquivo subido pela tela
      // (`fixed_media_storage_path`, assinado AQUI, na hora do envio). Recusa
      // não é "manda só o texto": o job fecha com o motivo em vez de re-tentar.
      const mediaUrl =
        typeof payload.fixed_media_url === "string" && payload.fixed_media_url.trim()
          ? payload.fixed_media_url.trim()
          : null;
      const mediaStoragePath =
        typeof payload.fixed_media_storage_path === "string" && payload.fixed_media_storage_path.trim()
          ? payload.fixed_media_storage_path.trim()
          : null;
      let midia: { type: TipoDaMidiaEnviada; mime: string; comoNotaDeVideo?: true } | null = null;
      let urlDaMidia: string | null = mediaUrl;
      if (mediaUrl !== null || mediaStoragePath !== null) {
        const resolvida = await resolverMidiaDoPasso(job.organization_id as string, {
          media_url: mediaUrl ?? undefined,
          media_storage_path: mediaStoragePath ?? undefined,
        });
        if (!resolvida.ok) {
          logger.warn("[followup] texto fixo com mídia recusada", {
            organization_id: job.organization_id,
            enrollment_id: enrollmentId,
            motivo: resolvida.motivo,
          });
          // O desfecho VOLTA para o enrollment como `skipped` com o motivo, igual ao
          // caminho do worker (`runFlowDrivenTurn`): fechar só o job deixava o nó de
          // ação em recheck até o dead-man matar a inscrição com
          // `action_turn_never_completed`, um motivo falso no lugar deste.
          await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, { kind: "skipped", reason: resolvida.motivo }, undefined, job.id, jobClaim);
          await settle(job.organization_id, job.id, jobClaim.acquired_at, true, resolvida.motivo);
          continue;
        }
        if (resolvida.midia !== null) {
          // Figurinha / nota de vídeo: a mesma régua do caminho do worker
          // (`aplicarEnviarComo`); o canal decide no handler.
          const escolha = aplicarEnviarComo(resolvida.midia.type, resolvida.midia.mime, payload.fixed_enviar_como);
          midia = { mime: resolvida.midia.mime, ...escolha };
          urlDaMidia = resolvida.midia.url;
        }
      }
      // GATE DE ELEGIBILIDADE — este envio inline BYPASSA `executarTurnoDoAgente`
      // (é o atalho "sem cron e sem agent-worker"), então precisa da checagem
      // por conta própria. Mesma regra pura do drain/turno. Canal 'open' → passa.
      // Bloqueio → o follow-up NÃO sai e o desfecho volta para a inscrição. Erro de
      // leitura → job volta pra `pending` (pode ser transitório) — fail-closed:
      // não envia sem confirmar.
      const elegib = await decidirElegibilidadeDaConversaViaSupabase(admin, {
        organizationId: job.organization_id as string,
        conversationId,
        agora: new Date(),
        ttlMs: ttlDaAutorizacaoMs(process.env),
      });
      if (elegib !== null && !elegib.permite) {
        // #3974 — A OPÇÃO POR FLUXO "enviar mesmo com a conversa atribuída".
        //
        // O dono da conversa aparece aqui como `conversa_de_humano`
        // (`assignee_kind = 'user'`) ou `conversa_silenciada` (o silêncio
        // `infinity` que assumir/atribuir grava). Ligada a opção E sendo a posse
        // o ÚNICO motivo (`liberaEnvioComODonoViaSupabase` confere `force_human`,
        // `ai_opt_out` e contato interno por conta própria, e NÃO libera o
        // silêncio sem dono nem a pausa manual), o envio segue.
        //
        // As réguas seguintes continuam valendo para este job: restrição
        // comercial, as duas janelas de horário, o ritmo anti-ban, a agenda e o
        // `is_blocked` da cadeia. E o veto da IA não muda — este caminho só
        // envia texto de operador.
        const posse = elegib.motivo === "conversa_de_humano" || elegib.motivo === "conversa_silenciada";
        let liberadoPelaOpcao = false;
        if (posse) {
          try {
            liberadoPelaOpcao = await liberaEnvioComODonoViaSupabase(admin, {
              organizationId: job.organization_id as string,
              contactId,
              enrollmentId: payload.followup_enrollment_id,
            });
          } catch (err) {
            // Fail-closed: não liberar sem conseguir ler o que a liberação exige.
            logger.warn("[followup] opção de envio com dono não pôde ser lida", {
              organization_id: job.organization_id,
              enrollment_id: enrollmentId,
              error: err instanceof Error ? err.message.slice(0, 160) : "erro desconhecido",
            });
          }
        }
        if (!liberadoPelaOpcao) {
          logger.info("[followup] texto fixo não enviado — conversa não elegível para IA", {
            organization_id: job.organization_id,
            conversation_id: conversationId,
            motivo: elegib.motivo,
          });
          const desfecho = await desfechoDoVeto(admin, { organizationId: job.organization_id as string, contactId, enrollmentId }, elegib.motivo);
          await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, desfecho, undefined, job.id, jobClaim);
          if (desfecho.kind === "deferred") {
            await settle(job.organization_id, job.id, jobClaim.acquired_at, false, undefined, { retryAt: desfecho.until.toISOString(), hold: true });
          } else {
            await settle(job.organization_id, job.id, jobClaim.acquired_at, true, elegib.motivo);
          }
          continue;
        }
        logger.info("[followup] texto fixo liberado pela opção do fluxo — a conversa está com uma pessoa", {
          organization_id: job.organization_id,
          conversation_id: conversationId,
          motivo: elegib.motivo,
        });
      }

      // #2877 — A RESTRIÇÃO COMERCIAL, TAMBÉM AQUI. O worker (`followup-turn.ts`)
      // manda este mesmo `fixed_body` pela cadeia, e quem pegar o job primeiro
      // manda: sem esta régua, o atalho entregava o preço que a cadeia barra. A
      // regra e a falha fechada são as da cadeia (`restricaoComercialBarra`), e o
      // desfecho é o do veto lá: passo `skipped` com o mesmo motivo, job `done` —
      // o texto não muda na próxima tentativa, então não re-agenda.
      const organizacao = job.organization_id as string;
      if (await restricaoComercialBarra(body, () => comercialExigeHumanoViaSupabase(admin, organizacao), (m, c) => logger.warn(`[followup] ${m}`, { organization_id: organizacao, ...c }))) {
        logger.info("[followup] texto fixo não enviado — restrição comercial da organização", {
          organization_id: organizacao,
          enrollment_id: enrollmentId,
        });
        await completeTurnForEnrollment(ponte, organizacao, enrollmentId, nodeId, { kind: "skipped", reason: "O envio foi recusado pelas regras do atendimento." }, undefined, job.id, jobClaim);
        await settle(organizacao, job.id, jobClaim.acquired_at, true, "commercial_requires_human");
        continue;
      }

      // #2658 — AS DUAS RÉGUAS DE HORÁRIO, TAMBÉM AQUI.
      //
      // Este atalho BYPASSA `executarTurnoDoAgente` e, junto com ele, as duas
      // réguas que o turno aplica antes de falar com o cliente: a janela de
      // DISPARO do canal (a tela de Proteção de envio) e a faixa PRÓPRIA do
      // follow-up (`followup.send_window`). O texto fixo saía de madrugada —
      // medido na issue: 8 envios de um mesmo fluxo entre 01h18 e 05h31 de
      // Brasília, com a janela em 8h–18h, e nenhum `action_deferred` gravado.
      // As duas réguas e os códigos de motivo moram em
      // `lib/followup/janela-de-disparo.ts`; os motivos são os MESMOS do
      // caminho do worker para o dossiê ter um vocabulário só.
      const adiamento = await decidirAdiamentoPorJanela(admin, {
        organizationId: job.organization_id as string,
        contactId,
        conversationId,
        enrollmentId,
      });
      if (adiamento !== null) {
        logger.info("[followup] texto fixo adiado — fora da janela de disparo", {
          organization_id: job.organization_id,
          conversation_id: conversationId,
          enrollment_id: enrollmentId,
          motivo: adiamento.reason,
          next_run_at: adiamento.until.toISOString(),
        });
        // O adiamento VOLTA para o enrollment, como no caminho do worker
        // (`followup-turn.ts`): sem o evento `action_deferred` o dead-man lê a
        // espera como worker morto e marca `dead` uma inscrição cujo envio ainda
        // vai sair na abertura. E o MESMO job volta pra `pending` apontando a
        // abertura (hold: sem gastar tentativa) — o envio sai sozinho.
        await completeTurnForEnrollment(
          ponte,
          job.organization_id,
          enrollmentId,
          nodeId,
          {
            kind: "deferred",
            until: adiamento.until,
            reason: adiamento.reason,
            // O ESCOPO da janela viaja com o adiamento: o dossiê não pode
            // chamar de "janela de 24 h" o horário de envio de uma conexão
            // por QR, onde essa janela não existe. O provedor é lido AQUI, que
            // é onde ele está disponível, e não adivinhado depois pelo nome.
            janelaRegulatoria: aJanelaRegulatoriaSeAplica(
              await providerDoCanalDaConversa(admin, job.organization_id as string, conversationId, contactId),
            ),
          },
          undefined,
          job.id,
          jobClaim,
        );
        await settle(job.organization_id, job.id, jobClaim.acquired_at, false, undefined, {
          retryAt: adiamento.until.toISOString(),
          hold: true,
        });
        continue;
      }

      // #2658-bis — O FREIO ANTI-BAN, TAMBÉM AQUI.
      //
      // Depois da janela e antes do efeito: a janela adia por HORAS, o ritmo
      // por segundos (espaçamento) ou até a meia-noite local (teto). Perguntar
      // na ordem inversa devolveria "espere 1,2 s" a um envio que só sai amanhã
      // às 8h. A decisão é a MESMA de `criarPacingDoCanal` — ver
      // `ritmo-do-texto-fixo.ts` para por que isto ADIA em vez de dormir.
      const sessaoDoRitmo = await canalDaConversa(
        admin,
        job.organization_id as string,
        conversationId,
        contactId,
      );
      if (sessaoDoRitmo !== null) {
        const ritmo = adiamentoPorRitmo(
          await ritmoDoCanal.decide(
            job.organization_id as string,
            sessaoDoRitmo,
            new Date(),
          ),
        );
        if (ritmo !== null) {
          logger.info("[followup] texto fixo adiado pelo ritmo do canal", {
            organization_id: job.organization_id,
            conversation_id: conversationId,
            enrollment_id: enrollmentId,
            motivo: ritmo.reason,
            next_run_at: ritmo.until.toISOString(),
          });
          await completeTurnForEnrollment(
            ponte,
            job.organization_id,
            enrollmentId,
            nodeId,
            {
              kind: "deferred",
              until: ritmo.until,
              reason: ritmo.reason,
              janelaRegulatoria: aJanelaRegulatoriaSeAplica(
                await providerDoCanalDaConversa(admin, job.organization_id as string, conversationId, contactId),
              ),
            },
            undefined,
            job.id,
            jobClaim,
          );
          await settle(job.organization_id, job.id, jobClaim.acquired_at, false, undefined, {
            retryAt: ritmo.until.toISOString(),
            hold: true,
          });
          continue;
        }
      }

      const proactiveContext={organizationId:job.organization_id as string,contactId,enrollmentId,nodeId,jobId:job.id,jobClaim};
      // #3813 — "Quando o contato tiver horário marcado" é escolha do FLUXO,
      // lida da configuração publicada do follow-up (`ai_agent_versions.followup`,
      // ao lado de `send_window`). Ausente = `adiar`, o comportamento de sempre.
      const escolhaDaAgenda = await escolhaDoFluxo(admin, job.organization_id as string, enrollmentId);
      try {
        await assertAgendaEffectSupabase(admin, {...proactiveContext, escolhaNoEnvio: escolhaDaAgenda});
      } catch (err) {
        // Escolha `nao_enviar`: o pulo tem MOTIVO e volta para o enrollment como
        // `skipped` — o mesmo canal dos outros pulos deste arquivo (mídia
        // recusada), e não como falha que o dead-man leria como worker morto.
        if (!(err instanceof AgendaPuladoError)) throw err;
        logger.info("[followup] texto fixo pulado — contato com horário marcado", {
          organization_id: job.organization_id,
          conversation_id: conversationId,
          enrollment_id: enrollmentId,
          motivo: MOTIVO_DO_PULO,
          appointment_id: err.protection.appointment_id,
        });
        await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, { kind: "skipped", reason: MOTIVO_DO_PULO }, undefined, job.id, jobClaim);
        await settle(job.organization_id, job.id, jobClaim.acquired_at, true, MOTIVO_DO_PULO);
        continue;
      }
      // #2734 — CANAL OFICIAL, JANELA FECHADA: a mídia não pode sair (mensagem
      // livre fora da janela é o 131047), e o texto NÃO sai sozinho no lugar dela —
      // o cliente receberia uma legenda de imagem nenhuma. Recusa explícita, com o
      // motivo no job; canal de QR e parceiros sem janela passam direto. Só o
      // caminho COM mídia passa por esta régua: o texto puro mantém o contrato de antes.
      if (midia) {
        const recusa = await recusaDeMidiaForaDaJanela(admin, {
          organizationId: job.organization_id as string,
          conversationId,
          agora: new Date(),
        });
        if (recusa) {
          logger.warn("[followup] mídia do passo recusada fora da janela", {
            organization_id: job.organization_id,
            conversation_id: conversationId,
            motivo: recusa,
          });
          // Volta para o enrollment como `skipped`, pelo mesmo motivo da recusa de tipo acima.
          await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, { kind: "skipped", reason: recusa }, undefined, job.id, jobClaim);
          await settle(job.organization_id, job.id, jobClaim.acquired_at, true, recusa);
          continue;
        }
      }
      const resultado=await sendWithLedger(supabaseSendLedger(admin),{tenantId:job.organization_id,leadId:contactId,jobId:job.id,seq:1,body},async(key,messageId)=>sendMessageHandler(
        admin,
        {organization_id:job.organization_id,actor:{type:"webhook_source",id:enrollmentId},serviceBoundary:boundary,proactiveContext,internalMessageId:messageId,requestId:key},
        // Com mídia: o `body` é a LEGENDA e o `type` diz ao canal o que é o arquivo
        // (imagem × PDF). Sem mídia: `type: "text"`, como sempre saiu daqui.
        (midia
          ? {conversation_id:conversationId,type:midia.type,body,media_url:urlDaMidia,media_mime:midia.mime,...(midia.comoNotaDeVideo?{como_nota_de_video:true}:{}),metadata:{idempotency_key:key}}
          : {conversation_id:conversationId,type:"text",body,metadata:{idempotency_key:key}}) as Parameters<typeof sendMessageHandler>[2],
      ));
      if (resultado.kind === "failed" && resultado.incerto) {
        // Pode ter saído: o passo termina com o motivo, e ninguém o repete.
        await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, { kind: "skipped", reason: MOTIVO_DO_ENVIO_INCERTO }, undefined, job.id, jobClaim);
        await settle(job.organization_id, job.id, jobClaim.acquired_at, true, MOTIVO_DO_ENVIO_INCERTO);
        continue;
      }
      if(resultado.kind!=="sent" && resultado.kind!=="already_sent") throw new Error(`message_${resultado.kind}`);
      // CONTABILIZA. Sem esta linha o envio não entrava no `pacing_ledger` e o
      // agente seguia achando o número folgado — o teto protegia metade dele.
      // Falha de gravação é ABERTA por construção: `registrarEnvioNoLedger`
      // engole o erro e loga (a mensagem JÁ saiu; derrubar aqui produziria
      // envio em dobro na tentativa seguinte).
      if (sessaoDoRitmo !== null) {
        await ritmoDoCanal.registraEnvio(
          job.organization_id as string,
          sessaoDoRitmo,
          new Date(),
        );
      }
      enviados++;
      await completeTurnForEnrollment(ponte, job.organization_id, enrollmentId, nodeId, {
        kind: "sent",
      },undefined,job.id,jobClaim);
      await settle(job.organization_id,job.id,jobClaim.acquired_at,true);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err);
      logger.warn("[dev.pipeline] envio inline falhou", { error: message });
      let revogado = false;
      if (err instanceof StaleServiceBoundaryError) {
        const {data: fato,error: falhaDeLeitura} = await admin.rpc("fn_autonomous_turn_revoked", {
          p_org: job.organization_id, p_job: job.id,
        });
        if (falhaDeLeitura) throw falhaDeLeitura;
        revogado = fato === true;
      }
      if (err instanceof OrgNaoOperanteError || revogado) {
        // Turno revogado durante pausa/tomada ou suspensão: a inscrição precisa
        // do rastro de descarte para retomar sem falso worker morto.
        const { error: falhaDoDescarte } = await admin.rpc("fn_followup_turno_descartado", { p_org: job.organization_id, p_job: job.id });
        if (falhaDoDescarte) throw falhaDoDescarte;
      }
      await settle(job.organization_id,job.id,jobClaim.acquired_at,err instanceof StaleServiceBoundaryError||err instanceof OrgNaoOperanteError,message,
        err instanceof AgendaDeferredError
          ? { retryAt: err.protection.reavaliar_em ?? null, hold: err.protection.motivo !== "leitura_indisponivel" }
          : undefined);
    }
  }
  return enviados;
}

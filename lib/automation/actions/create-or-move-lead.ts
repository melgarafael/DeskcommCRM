import { originFromAutomationEvent } from "@/lib/atendimento/origem-automacao";
/**
 * Ação `create_or_move_lead` — reusa os handlers core de /api/v1/leads
 * (mesmo caminho que REST/MCP) em vez de duplicar a lógica de criação/move.
 *
 * Actor = `webhook_source` com id = ruleId (ator automático; audit registra
 * actor_type=webhook_source). requestId = `rule:${ruleId}` — os handlers
 * propagam esse valor pro metadata.request_id dos eventos que emitem, e é
 * esse prefixo "rule:" que o engine (Task 8) usa pra não reprocessar os
 * eventos derivados (anti-loop profundidade 1: regra→ação→handler→evento).
 */
import { registerAction } from "@/lib/automation/actions";
import { marcaHerdadaDoEvento } from "@/lib/automation/parada-no-assistido";
import { mensagemDeErro } from "@/lib/automation/actions/erro-legivel";
import { ApiError } from "@/lib/api/types";
import { nomeDoContato } from "@/lib/contacts/rotulo-do-contato";
import type { ActionCtx, ActionResultDetail } from "@/lib/automation/types";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { createLeadHandler, moveLeadHandler } from "@/app/api/v1/leads/_handler";
import {
  escolheEtapaDeDestino,
  type EtapaDoFunil,
  type OrigemParaClonar,
} from "@/lib/leads/clonar-para-funil";
// A cópia dos anexos do card de origem — a MESMA dos outros dois caminhos de
// troca de funil, e idempotente de propósito (#4544).
import { AnexosNaoCopiaram, criarCloneNoFunil, reporAnexosNaCopiaExistente } from "@/lib/leads/clone-com-anexos";
import type { ResultadoDaCopiaDeAnexos } from "@/lib/leads/anexos-do-clone";
// MESMA transferência do roteador de intenção (#2155): duas implementações de
// "trocar de funil" divergiriam na primeira mudança de uma delas.
import { COLUNAS_DA_ORIGEM, transfereParaOFunil } from "@/lib/leads/transfere-para-o-funil";
// O degrau compartilhado com a captação por webhook (#3101): "o negócio aberto
// do contato neste funil" é UMA pergunta, com um dono só.
import { negocioAbertoDoContato } from "@/lib/leads/negocio-aberto-do-contato";
// O recorte do CASO (#4900): as duas regras que valem só no gatilho de caso.
import { ehGatilhoDeCaso } from "@/lib/schemas/webhooks";

/** O que a linha do tempo diz de quem levou o card — o roteador de intenção diz outra coisa. */
const RAZAO_DA_AUTOMACAO = "Levado para outro funil pela automação";

async function execute(ctx: ActionCtx, config: Record<string, unknown>): Promise<ActionResultDetail> {
  const pipelineId = typeof config.pipeline_id === "string" ? config.pipeline_id : null;
  const stageId = typeof config.stage_id === "string" ? config.stage_id : null;
  if (!pipelineId || !stageId) {
    return { type: "create_or_move_lead", status: "failed", error: "missing_config" };
  }
  // ── O MOTIVO DA PERDA (#4297) ──────────────────────────────────────────────
  //
  // Quando a etapa de destino fecha o negócio como perdido, o `moveLeadHandler`
  // exige o motivo (issue #917) — e até aqui a ação não tinha o que informar,
  // então TODA regra que apontava para a etapa de perda falhava. O motivo vem
  // da config da regra (`Motivo da perda`), e é o MESMO valor que o arrasto
  // grava: canônico do produto ou um dos motivos cadastrados no funil.
  //
  // Regra ANTIGA (gravada antes do campo) chega aqui com `""`: nada é
  // inventado, o handler recusa e o recibo mostra `lost_reason_required`. Um
  // motivo default silencioso aqui seria pior que a falha — encheria o relatório
  // de perdas com uma causa que ninguém escolheu.
  const motivoDaPerda = typeof config.lost_reason === "string" ? config.lost_reason.trim() : "";

  const handlerCtx: HandlerCtx = {
    organization_id: ctx.organizationId,
    // Doc 301 = B: a regra que rodou por causa da IA no assistido passa a marca
    // adiante — o card que ela move dispara o gatilho de etapa e, se a etapa
    // fecha o negócio, `lead.won`/`lead.lost`; sem a marca, o que fala com o
    // cliente nesses caminhos saía sem aprovação.
    actor: { type: "webhook_source", id: ctx.ruleId, ...marcaHerdadaDoEvento(ctx.event) },
    requestId: `rule:${ctx.ruleId}`,
  };
  // A LINHA INTEIRA do negócio, como `buildContext` a lê (`select *` de
  // `crm_leads`): o ramo abaixo precisa de `title`, `tags`, `custom_fields` e
  // companhia quando o caminho é a transferência (#2155).
  const lead = ctx.context.lead as OrigemParaClonar | undefined;
  const contact = ctx.context.contact as
    | { id: string; name?: string | null; display_name?: string | null; phone_number?: string | null }
    | undefined;

  // `?? undefined` porque `OrigemParaClonar.contact_id` admite `null` (a linha
  // do banco) e `publicaNoContexto` aceita `string | undefined`.
  const contactId = contact?.id ?? lead?.contact_id ?? undefined;
  handlerCtx.serviceOrigin = contactId
    ? (await originFromAutomationEvent(ctx, contactId)) ?? { kind: "unavailable", reason: "origin_capture_failed" }
    : { kind: "unavailable", reason: "origin_capture_failed" };

  try {
    if (lead) {
      if (lead.pipeline_id !== pipelineId) {
        // ── O GATILHO lead.tag_added COM O NEGÓCIO EM OUTRO FUNIL: A REGRA TRANSFERE (#2155) ──
        //
        // O caminho que TRANSFERE (`transfereParaOFunil`, o mesmo da rota
        // `POST /api/v1/leads/[id]/clone`) era alcançável SÓ pelo ramo por
        // contato — e o ramo por contato roda quando o evento NÃO traz o
        // negócio. Com o negócio no evento, o galho acima devolvia
        // `cross_pipeline_move_not_allowed` e a regra "Recepção etiqueta,
        // regra transfere" ficava sem saída: `run_count = 0` e o card parado
        // no funil de entrada.
        //
        // O escopo é ESTREITO de propósito: só `lead.tag_added`. É o gatilho
        // da que a Recepção usa para etiquetar, é o que a issue mediu, e é a
        // fatia que não pede migration. Os demais gatilhos que trazem o
        // negócio (`lead.created`, `lead.stage_changed`, …) seguem recusando —
        // a proposta principal da #2155 (destino por intenção em
        // `ai_router_members`) continua fora, porque exige migration.
        if (ctx.event?.event_type === "lead.tag_added") {
          // UMA TRANSFERÊNCIA POR EVENTO: o motor monta `context` uma vez e o
          // passa a TODAS as regras aplicáveis (`engine.ts`), e o
          // `publicaNoContexto` abaixo troca o negócio do evento pelo clone.
          // Sem esta guarda, uma 2ª regra `lead.tag_added` para outro funil
          // casando no mesmo evento transferia o clone de novo (A→B→C, ou
          // A→B→A com regras opostas). Negócio no contexto que não é o do
          // evento = outra regra já o transferiu: vale a primeira, como no ramo
          // por contato.
          if (lead.id !== ctx.event.entity_id) {
            return {
              type: "create_or_move_lead",
              status: "failed",
              error: "lead_already_transferred_in_event",
            };
          }
          const transferencia = await transfereParaOFunil(ctx.admin, ctx.organizationId, handlerCtx, lead, pipelineId, stageId, RAZAO_DA_AUTOMACAO);
          if (!transferencia.ok) {
            return { type: "create_or_move_lead", status: "failed", error: transferencia.error };
          }
          // O CLONE é o negócio das próximas ações da regra — não o que fechou.
          publicaNoContexto(ctx, transferencia.clone, contactId);
          return {
            type: "create_or_move_lead",
            status: "success",
            detail: {
              transferido: String(transferencia.clone.id ?? ""),
              origem: lead.id,
              anexos: transferencia.anexos.copiados,
              ...(transferencia.anexos.falhas > 0
                ? { anexos_com_falha: transferencia.anexos.falhas }
                : {}),
            },
          };
        }

        // ── O GATILHO lead.won COM O NEGÓCIO EM OUTRO FUNIL: A CONTINUAÇÃO (#2769) ──
        //
        // A agência fecha no funil de VENDAS e acompanha no funil de
        // PÓS-VENDA. O que a issue mediu: marcar ganho ANTES da troca escondia
        // a venda (a origem encerrava como PERDIDA com
        // `moved_to_another_pipeline`), e trocar antes de marcar ganho tirava a
        // origem dos relatórios de vendas e comissão. Os dois cantos da
        // bifurcação perdiam dado — e a saída manual ("levar o card para
        // Experiência") dependia de alguém lembrar.
        //
        // Aqui NADA é transferido: o negócio que ganhou fica GANHO, na mesma
        // etapa, intocado, e nasce um card NOVO no funil de destino com o
        // conteúdo daquele (o MESMO `montaPayloadDoClone` do `/clone`, então
        // título, descrição, contato, valor, dono, tags e campos personalizados
        // vêm juntos — nunca um card em branco). O vínculo dos dois cards é
        // `source_metadata.clonado_de`, que `montaPayloadDoClone` grava. O
        // ponteiro fica gravado no card novo, mas nenhuma tela o mostra ainda
        // (#2769, item 2) — e a origem não recebe ponteiro de volta.
        //
        // `retomado_de_lead_id` é anulado de propósito: `montaPayloadDoClone`
        // aponta para TODA origem encerrada, mas este card não é uma nova
        // TENTATIVA do mesmo negócio — é a continuação de um que JÁ ganhou, e
        // contar isso encheria "tentativas até ganhar" com o pós-venda.
        //
        // O escopo é ESTREITO de propósito: só `lead.won`. Os demais gatilhos
        // que trazem o negócio (`lead.lost`, `lead.stage_changed`, …) seguem
        // em `cross_pipeline_move_not_allowed` logo abaixo, e
        // `tests/invariants/automation-actions-crud.test.ts` continua
        // congelado batendo nesse erro.
        if (ctx.event?.event_type === "lead.won") {
          // UMA CONTINUAÇÃO POR EVENTO — a mesma guarda do `lead.tag_added`:
          // o motor monta `context` uma vez e o passa a TODAS as regras do
          // evento, e o `publicaNoContexto` abaixo troca o negócio do evento
          // pelo card novo. Sem isto, uma 2ª regra `lead.won` para outro funil
          // clonava a CLONAGEM. Só quando o motor declarou a entidade; sem
          // `entity_id` não há o que comparar.
          if (typeof ctx.event.entity_id === "string" && ctx.event.entity_id !== lead.id) {
            return {
              type: "create_or_move_lead",
              status: "failed",
              error: "lead_already_transferred_in_event",
            };
          }

          const { data: etapas, error: etapasErr } = await ctx.admin
            .from("crm_stages")
            .select("id, pipeline_id, position, is_won, is_lost, is_archived")
            .eq("organization_id", ctx.organizationId)
            .eq("pipeline_id", pipelineId)
            .eq("is_archived", false)
            .order("position", { ascending: true });
          if (etapasErr) {
            return { type: "create_or_move_lead", status: "failed", error: etapasErr.message };
          }
          // A MESMA escolha de etapa da transferência e do `/clone`: com
          // `stage_id` informado ele precisa ser etapa DESTE funil, e etapa de
          // fechamento é recusada — nascer pós-venda dentro de uma etapa de
          // ganho fecharia o card no instante em que ele nasce.
          //
          // `destino.texto`, não `destino.code`: a frase já vem em português
          // ("A etapa de destino é de fechamento…") e é ela que a aba Atividade
          // imprime. Mandar o código aqui seria exatamente o defeito da #1090 —
          // o operador lendo `stage_destino_terminal` no lugar de uma frase —
          // e a guarda de `tests/unit/motivo-de-parada-tem-frase.test.ts` cobra
          // todo código literal que sai destas ações. `texto` cai na fronteira
          // que a própria guarda declara: mensagem de gente, não código.
          const destino = escolheEtapaDeDestino((etapas ?? []) as EtapaDoFunil[], stageId);
          if (!destino.ok) {
            return { type: "create_or_move_lead", status: "failed", error: destino.texto };
          }

          // NÃO DUPLICAR (#2769, item 3): a chave é o NEGÓCIO de origem, não o
          // contato. Pelo contato, a 2ª venda do mesmo cliente achava o
          // pós-venda da 1ª, MOVIA aquele card de volta para a etapa inicial e
          // ficava sem card próprio; e um negócio sem contato reentregue
          // nascia duas vezes. Se a continuação DESTE negócio já existe neste
          // funil, nada se escreve.
          //
          // A falha da leitura é recusa, não "não achei": tratá-la como
          // ausência criaria o card de novo — a duplicata que esta guarda
          // existe para impedir.
          //
          // Card de pós-venda criado À MÃO antes desta regra não tem
          // `clonado_de` e não é reconhecido como continuação.
          const { data: continuacao, error: continuacaoErr } = await ctx.admin
            .from("crm_leads")
            .select("*")
            .eq("organization_id", ctx.organizationId)
            .eq("pipeline_id", pipelineId)
            .eq("source_metadata->clonado_de->>lead_id", lead.id)
            .limit(1)
            .maybeSingle();
          if (continuacaoErr) {
            return { type: "create_or_move_lead", status: "failed", error: continuacaoErr.message };
          }
          if (continuacao) {
            // As ações seguintes da regra enxergam a MESMA continuação que
            // enxergaram da primeira vez.
            //
            // ── A CÓPIA DOS ANEXOS É REPETIDA AQUI (#4544) ────────────────────
            //
            // "A continuação já existe" não quer dizer "os anexos já vieram":
            // uma falha de Storage na primeira execução deixava o voucher fora
            // do card para SEMPRE, porque este ramo respondia `ja_existia` e
            // nunca voltava a tentar. `copiarAnexosDoClone` é idempotente — a
            // linha nova carrega `clonado_do_attachment_id` e o índice único
            // parcial recusa o par repetido —, então repetir no card que já
            // existe conserta o que faltou sem duplicar o que já está lá. O
            // custo é uma leitura por execução; o benefício é o pós-venda não
            // ficar sem o documento porque o bucket piscou uma vez.
            //
            // ── E SÓ NUM CARD COM O MESMO DONO DA ORIGEM ─────────────────────
            //
            // Aqui o card de destino NÃO foi criado por esta execução: ele foi
            // achado por `source_metadata.clonado_de`, e a cópia roda com o
            // cliente de serviço. Quem enxerga um negócio (e os anexos dele, que
            // seguem o negócio pai) é decidido pela organização e pelo
            // `owner_user_id` — `crm_leads_select` não olha mais nada. Com o
            // MESMO dono, quem vê o destino já via a origem, e a cópia não
            // entrega documento a ninguém novo. Dono diferente (a continuação
            // foi reatribuída, ou nasceu sem dono porque o da origem não podia
            // mais ser dono): a reposição fica de fora e o recibo diz por quê;
            // a cópia da criação, que é da própria ação, segue intacta.
            return respondeComAContinuacao(
              ctx, lead, continuacao as Record<string, unknown>, contactId,
              await reporAnexosNaCopiaExistente(ctx.admin, ctx.organizationId, lead, continuacao as Record<string, unknown>),
            );
          }

          // O card novo nasce COM os anexos da origem (#4544). Os documentos da
          // venda (voucher, apólice, bilhete) ficam no card de Vendas, e o
          // pós-venda abria o card de Experiência sem eles: a cópia é do passo
          // único dos caminhos de troca de funil, e o `anexos` do retorno conta
          // o que veio (o que falhou não interrompe a continuação).
          const clonagem = await criarCloneNoFunil(ctx.admin, handlerCtx, lead, destino.etapa, {
            ajustes: { retomado_de_lead_id: null },
          }).catch((erro: unknown) => {
            // O card nasce COM os anexos ou não nasce (#4544): se o Storage
            // recusou um arquivo, a continuação não é criada vazia. A regra
            // falha com a causa, e a próxima execução tenta o card inteiro.
            if (erro instanceof AnexosNaoCopiaram) return null;
            throw erro;
          });
          if (!clonagem) {
            return {
              type: "create_or_move_lead",
              status: "failed",
              error: "os anexos do card de origem não puderam ir junto; a continuação só nasce com eles",
            };
          }
          const { clone: criado, anexos, reaproveitada } = clonagem;
          // Outra execução gravou a continuação entre a busca acima e o INSERT, e
          // o índice único recusou a segunda (#5281): a resposta é a da busca.
          if (reaproveitada) {
            return respondeComAContinuacao(
              ctx, lead, criado, contactId,
              await reporAnexosNaCopiaExistente(ctx.admin, ctx.organizationId, lead, criado),
            );
          }
          // O card novo é o negócio que as ações seguintes da regra enxergam.
          publicaNoContexto(ctx, criado, contactId);
          return {
            type: "create_or_move_lead",
            status: "success",
            detail: {
              criado: String(criado.id ?? ""),
              origem: lead.id,
              anexos: anexos.copiados,
              ...(anexos.falhas > 0 ? { anexos_com_falha: anexos.falhas } : {}),
            },
          };
        }
        return { type: "create_or_move_lead", status: "failed", error: "cross_pipeline_move_not_allowed" };
      }

      // ── lead.won NO MESMO FUNIL: A AÇÃO NÃO MOVE (#1528 + #2769) ────────────
      //
      // Com a porta de `lead.won` aberta para `create_or_move_lead`, este ramo
      // (mesmo funil) volta a ser alcançável — e é EXATAMENTE o que a #1528
      // vetou: mover o negócio recém-ganho para uma etapa aberta o REABRE,
      // `lead.stage_changed` sai do reabrir, uma regra de etapa o leva de volta
      // para a etapa de ganho, e as duas se realimentam sem fim.
      //
      // Então `lead.won` só tem uma moda aqui: CRIAR a continuação noutro
      // funil (o ramo acima). O mesmo funil não é continuação — é reescrever o
      // ganho —, e a recusa diz isso com uma frase própria na aba Atividade.
      if (ctx.event?.event_type === "lead.won") {
        return {
          type: "create_or_move_lead",
          status: "failed",
          error: "continuacao_exige_outro_funil",
        };
      }
      const movido = await moveLeadHandler(ctx.admin, handlerCtx, lead.id, {
        to_stage_id: stageId,
        ...(motivoDaPerda ? { lost_reason: motivoDaPerda } : {}),
      });
      publicaNoContexto(ctx, movido, contactId);
      return { type: "create_or_move_lead", status: "success", detail: { moved: lead.id } };
    }
    if (contact) {
      // ── O CASO (#4900): DUAS RÉGUAS SÓ DELE ─────────────────────────────
      //
      // O gatilho de caso é o único que nasce de um fato da CENTRAL e aponta
      // para o funil de ATENDIMENTO. Duas coisas que valem em todos os outros
      // gatilhos de contato estão erradas aqui, e o recorte é estreito de
      // propósito (`ehGatilhoDeCaso`), como o de `lead.tag_added` acima:
      //
      //   1. NADA DE TRANSFERIR O CARD DE OUTRO FUNIL. O contato quase sempre
      //      tem um card ABERTO em Vendas quando abre um caso no atendimento.
      //      A regra de `negocioAbertoEmOutroFunil` levaria (clonando e
      //      encerrando a origem) o card de vendas para o funil de atendimento:
      //      o board de quem vende esvaziaria a cada caso aberto. O card do
      //      atendimento é OUTRO card, criado no funil da regra.
      //   2. MESMA ETAPA É NADA A FAZER. O mesmo evento pode chegar duas vezes
      //      (o dreno re-tenta uma entrega que já moveu o card, o Reenviar da
      //      aba Atividade reenfileira a linha). `moveLeadHandler` não é no-op
      //      na mesma etapa: ele reescreve `updated_at`, reordena e emite
      //      `lead.stage_changed`. Aqui o card já está onde a regra manda, e a
      //      resposta diz isso (`ja_na_etapa`) sem escrever nada — é a
      //      idempotência que o gatilho de caso promete.
      const deCaso = ehGatilhoDeCaso(ctx.event?.event_type);
      // Gatilho de CONTATO não traz lead no contexto (`lib/automation/engine.ts`),
      // e sem isto a ação chamada de "criar/mover" só sabia criar: o contato
      // ganhava um negócio novo a cada vez que a regra rodava (#958). O negócio
      // procurado é o ABERTO no funil de destino — negócio de outro funil segue
      // fora, pela mesma regra que recusa mover entre funis.
      const existente = await negocioAbertoDoContato(ctx.admin, ctx.organizationId, contact.id, pipelineId);
      if (existente) {
        if (deCaso && existente.stage_id === stageId) {
          publicaNoContexto(ctx, { ...existente }, contact.id);
          return { type: "create_or_move_lead", status: "success", detail: { ja_na_etapa: existente.id } };
        }
        const movido = await moveLeadHandler(ctx.admin, handlerCtx, existente.id, {
          to_stage_id: stageId,
          ...(motivoDaPerda ? { lost_reason: motivoDaPerda } : {}),
        });
        publicaNoContexto(ctx, movido, contact.id);
        return { type: "create_or_move_lead", status: "success", detail: { moved: existente.id } };
      }

      // ── O CONTATO COM NEGÓCIO ABERTO EM OUTRO FUNIL: A REGRA TRANSFERE ───────
      //
      // Até aqui a busca era SÓ no funil de destino, e o contato que já tinha
      // negócio aberto em outro funil não era encontrado — a execução caía no
      // `createLeadHandler` logo abaixo e o cliente ficava com DOIS negócios
      // abertos, um em cada funil (#992). Nenhum aviso, nenhum erro: dois cards,
      // e a equipe sem saber qual dos dois é o de verdade.
      //
      // O caminho é o MESMO da rota `POST /api/v1/leads/[id]/clone` (o módulo
      // `lib/leads/clonar-para-funil.ts` decide o que se copia e qual etapa
      // recebe o clone; `encerraDemanda` fecha a origem). Duas implementações de
      // "trocar de funil" divergiriam na primeira mudança de uma delas.
      const emOutroFunil = deCaso
        ? null
        : await negocioAbertoEmOutroFunil(ctx, contact.id, pipelineId);
      if (emOutroFunil) {
        const transferencia = await transfereParaOFunil(ctx.admin, ctx.organizationId, handlerCtx, emOutroFunil, pipelineId, stageId, RAZAO_DA_AUTOMACAO);
        if (!transferencia.ok) {
          return { type: "create_or_move_lead", status: "failed", error: transferencia.error };
        }
        // O CLONE é o negócio das próximas ações da regra — não o que fechou.
        publicaNoContexto(ctx, transferencia.clone, contact.id);
        return {
          type: "create_or_move_lead",
          status: "success",
          detail: { transferido: String(transferencia.clone.id ?? ""), origem: emOutroFunil.id },
        };
      }
      const created = await createLeadHandler(ctx.admin, handlerCtx, {
        pipeline_id: pipelineId,
        stage_id: stageId,
        // O título nasce do MESMO resolvedor das telas. Remontado à mão, ele
        // gravava `Contato 543134@lid` no card do funil — e título de lead
        // não se reescreve sozinho depois.
        title: nomeDoContato(contact) ?? contact.phone_number ?? "Lead da automação",
        contact_id: contact.id,
        source: "automation",
      } as Parameters<typeof createLeadHandler>[2]);
      publicaNoContexto(ctx, created, contact.id);
      return { type: "create_or_move_lead", status: "success", detail: { created: String(created.id) } };
    }
    return { type: "create_or_move_lead", status: "skipped", detail: { reason: "no_lead_or_contact" } };
  } catch (err) {
    return {
      type: "create_or_move_lead",
      status: "failed",
      error: codigoDaRecusa(err),
    };
  }
}

/**
 * O CÓDIGO da recusa quando o erro é uma recusa de negócio — nunca o texto.
 *
 * ─── O defeito que isto fecha (#4297) ───────────────────────────────────────
 *
 * Os handlers de `/api/v1/leads` recusam com `ApiError` (422
 * `lost_reason_required`, `lost_reason_invalid`, `required_fields_missing`, …).
 * O `catch` desta ação devolvia `mensagemDeErro(err)` — a FRASE. O recibo
 * (`resultadoParaRecibo`) não reconhece frase como código, então trocava tudo
 * por `internal_error`: a aba Atividade dizia "erro interno" para uma recusa de
 * negócio que o operador consegue resolver abrindo a regra.
 *
 * `ApiError.code` é vocabulário fechado do produto (`ApiErrorCodes`, em
 * `lib/api/errors.ts` — o mesmo que a rota devolve no corpo), e o recibo já
 * aceita qualquer membro dele: `erroTecnicoConhecido` testa
 * `Object.hasOwn(ApiErrorCodes, valor)` (`resultado-para-recibo.ts`). Ou seja,
 * esta linha não abre porta para texto livre E o recibo não precisou de entrada
 * nova — o que faltava era devolver o CÓDIGO em vez da frase.
 *
 * Erro que NÃO é `ApiError` (PostgREST cru, `Error` de biblioteca, qualquer
 * objeto) continua indo pelo `mensagemDeErro`: ali o texto é a única pista, e o
 * recibo o troca pelo código fixo como sempre fez.
 */
function codigoDaRecusa(err: unknown): string {
  if (err instanceof ApiError) return err.code;
  return mensagemDeErro(err);
}

/**
 * O negócio ABERTO do contato em qualquer OUTRO funil, se houver um.
 *
 * É o caso que a #992 mediu: o contato tem negócio aberto no funil A, a regra
 * aponta para o funil B, e sem esta leitura a ação criava um segundo negócio em
 * B em vez de levar o de A. O mais recente primeiro — o mesmo desempate de
 * `negocioAbertoDoContato`, e o mesmo comportamento quando a leitura falha
 * (`null`: a ação cria, como criava antes).
 */
async function negocioAbertoEmOutroFunil(
  ctx: ActionCtx,
  contactId: string,
  pipelineId: string,
): Promise<OrigemParaClonar | null> {
  const { data } = await ctx.admin
    .from("crm_leads")
    .select(COLUNAS_DA_ORIGEM)
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contactId)
    .eq("status", "open")
    .neq("pipeline_id", pipelineId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as OrigemParaClonar | null) ?? null;
}



/**
 * As ações seguintes da MESMA regra passam a enxergar o lead.
 *
 * `assign_owner` lê `ctx.context.lead` e, num gatilho de contato, devolvia
 * `skipped: missing_input` mesmo depois de esta ação ter criado o negócio —
 * a execução inteira aparecia como "Parcial" na aba Atividade (#958). As
 * condições da regra já foram avaliadas quando isto roda (`engine.ts` filtra
 * `applicable` antes do laço), então escrever aqui não muda o que casou.
 */
/**
 * O recibo de "a continuação deste negócio já existe neste funil" — achada pela
 * busca ou devolvida pelo índice único na corrida (#5281). `anexos` é `null`
 * quando a reposição ficou de fora por dono diferente.
 */
function respondeComAContinuacao(
  ctx: ActionCtx,
  lead: OrigemParaClonar,
  continuacao: Record<string, unknown>,
  contactId: string | undefined,
  anexos: ResultadoDaCopiaDeAnexos | null,
): ActionResultDetail {
  publicaNoContexto(ctx, continuacao, contactId);
  return {
    type: "create_or_move_lead",
    status: "success",
    detail: {
      ja_existia: String(continuacao.id ?? ""),
      origem: lead.id,
      ...(anexos
        ? {
            anexos: anexos.copiados,
            anexos_que_ja_estavam: anexos.jaEstavam,
            ...(anexos.falhas > 0 ? { anexos_com_falha: anexos.falhas } : {}),
          }
        : { anexos_nao_repostos: "dono_diferente" }),
    },
  };
}

function publicaNoContexto(ctx: ActionCtx, row: Record<string, unknown>, contactId?: string): void {
  // A LINHA INTEIRA, mesclada com o que já havia no contexto — nunca um objeto
  // com três campos. `add_tag` lê `ctx.context.lead.tags` como "as tags do
  // banco" e grava `[...prev, ...added]`: com um objeto parcial, `prev` é `[]`
  // e o UPDATE APAGA as tags existentes do negócio, inclusive a de anúncio que
  // `lib/leads/nascimento-do-lead.ts` grava. `call_webhook` projeta o mesmo
  // objeto sobre LEAD_PUBLIC_FIELDS, então o corpo entregue ao endpoint do
  // cliente encolheria em silêncio pelo mesmo motivo.
  const anterior = (ctx.context.lead ?? {}) as Record<string, unknown>;
  ctx.context.lead = {
    ...anterior,
    ...row,
    contact_id: row.contact_id ?? contactId ?? anterior.contact_id ?? null,
  };
}

registerAction({ type: "create_or_move_lead", execute });

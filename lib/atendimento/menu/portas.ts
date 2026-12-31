/**
 * AS PORTAS DE PRODUÇÃO DO MENU — cada ação chama a régua que JÁ EXISTE.
 *
 * A regra desta fatia é não criar um segundo caminho para nada: o menu escolhe
 * ENTRE as réguas do produto, não escreve por conta própria.
 *
 *   • texto e arquivo → `sendMessageHandler` (`app/api/v1/messages/_handler.ts`),
 *     a porta de saída de TODOS os chamadores (Inbox, automação, agente, MCP) —
 *     a mesma que a Ouvidoria usa. O TIPO da mídia sai de
 *     `classificarMidiaComLegenda`, a régua do passo de mídia do follow-up;
 *   • fila → `triggerHandoff` (`lib/ai/handoff/orchestrator.ts`): silencia o
 *     bot, devolve a conversa para `pending` sem dono e registra a passagem.
 *     "A fila" é exatamente isso no vocabulário do Inbox
 *     (`lib/inbox/comando-da-conversa.ts`: "o automático saiu e nenhuma pessoa
 *     assumiu");
 *   • setor → `definirSetorDaConversa` (`lib/atendimento/setor-da-conversa.ts`),
 *     a porta única de `sector_id`, seguida da passagem para a fila acima;
 *   • pessoa → `fn_conversation_assign` com `reason='transfer'`, a MESMA RPC da
 *     rota `/conversations/[id]/transfer`. Ela já confere que o destino é
 *     membro ativo da organização e já silencia o bot (`bot_silenced_until =
 *     'infinity'`), então não há nada a repetir aqui.
 *
 *   • agente → o gate de elegibilidade da IA e `transferirAgenteDaConversa`
 *     (`lib/agent-engine/agent/transferir-agente.ts`), a passagem explícita que o
 *     classificador do roteador não desfaz. O turno nasce do despacho de sempre.
 *
 * ─── O que acontece quando a régua RECUSA ───────────────────────────────────
 *
 * Cada porta devolve `{ ok, motivo }` — nunca lança. Quem chama decide o que
 * fazer (o runtime cai para a fila, ou para humano), e o motivo vai para o log
 * com o nome que a régua deu (`nao_elegivel:…`, `assignee_not_eligible_member`).
 * Recusa silenciosa é o defeito que este contrato existe para impedir.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { ttlDaAutorizacaoMs } from "@/lib/ai/elegibilidade/gate";
import { decidirElegibilidadeDaConversaViaSupabase } from "@/lib/ai/elegibilidade/consulta-supabase";
import { triggerHandoff } from "@/lib/ai/handoff/orchestrator";
import { definirSetorDaConversa } from "@/lib/atendimento/setor-da-conversa";
import { patchDaConversa } from "@/lib/conversations/patch-da-conversa";
import { logger } from "@/lib/logger";
import { classificarMidiaComLegenda } from "@/lib/messaging/media/midia-com-legenda";
import type { MensagemDoMenu, PortasDoMenu } from "./atender";
import { CHAVE_NO_METADATA, type EstadoDescartado } from "./decisao";

/** A autoria do que o menu escreve: uma regra do produto, não a IA nem gente. */
const ATOR_DO_MENU = { type: "webhook_source", id: "menu-de-atendimento" } as const;

/**
 * O módulo de envio, resolvido UMA vez.
 *
 * `responde` e `enviaArquivo` são portas de uma mensagem cada, e mensagem chega
 * em rajada: sem o memo, cada envio pagava uma resolução de módulo. E o memo é
 * mais que custo — a MESMA promessa é o que garante que dois envios simultâneos
 * enxergam o mesmo módulo, e não duas resoluções independentes.
 *
 * A promessa é a que fica guardada (não o módulo): dois chamadores concorrentes
 * esperam a mesma carga em vez de dispararem uma cada. Uma falha limpa o memo —
 * o próximo envio tenta de novo em vez de herdar um erro para sempre.
 */
let envioPromessa: Promise<typeof import("@/app/api/v1/messages/_handler")> | null = null;
function moduloDeEnvio(): Promise<typeof import("@/app/api/v1/messages/_handler")> {
  envioPromessa ??= import("@/app/api/v1/messages/_handler").catch((erro: unknown) => {
    envioPromessa = null;
    throw erro;
  });
  return envioPromessa;
}

export function portasDoMenu(admin: SupabaseClient, entrada: MensagemDoMenu): PortasDoMenu {
  return {
    async responde({ texto, chave }) {
      const { sendMessageHandler } = await moduloDeEnvio();
      const mensagem = await sendMessageHandler(
        admin,
        {
          organization_id: entrada.organizationId,
          actor: ATOR_DO_MENU,
          requestId: chave,
        },
        {
          conversation_id: entrada.conversationId,
          type: "text",
          body: texto,
          metadata: { idempotency_key: chave, menu_de_atendimento: true },
        },
      );
      // O envio NÃO lança quando o canal recusa: ele devolve a linha com
      // `status='failed'`. Ler o status é a única forma de saber se o cliente
      // recebeu — o mesmo conserto que o aviso da passagem precisou.
      return (mensagem as unknown as { status?: string | null } | null)?.status !== "failed";
    },

    async liberaPosse() {
      // O envio pode demorar. Retire só a chave do menu, sem desfazer o que
      // outros gravaram nesse intervalo. A remoção continua sem condição.
      let motivo: string;
      let detail: string | undefined;
      try {
        const resultado = await patchDaConversa(admin, {
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          remover: [CHAVE_NO_METADATA],
        });
        if (resultado.ok) return true;
        motivo = resultado.motivo;
        if (resultado.motivo === "falha") detail = resultado.mensagem.slice(0, 160);
      } catch (erro) {
        motivo = "excecao";
        detail = (erro instanceof Error ? erro.message : String(erro)).slice(0, 160);
      }
      logger.warn("[menu-de-atendimento] posse não liberada após falha no envio", {
        organization_id: entrada.organizationId,
        conversation_id: entrada.conversationId,
        motivo,
        ...(detail !== undefined && { detail }),
      });
      return false;
    },

    async tomaPosse({ metadata, estadoDescartado, limite, carimboDescartado }) {
      // ── A TRAVA DA CORRIDA (#5137), e por que ela mora AQUI ──────────────
      //
      // Um UPDATE com o filtro no próprio jsonb: o PostgREST traduz o
      // `.is("metadata->menu_de_atendimento", null)` para
      // `"metadata"->'menu_de_atendimento' IS NULL` e o banco avalia o WHERE e
      // grava na MESMA instrução, sob o lock da linha. Quem chega depois
      // encontra a chave gravada e o UPDATE não casa — zero linhas, sem erro.
      //
      // O `.select("id")` é o que transforma "quantas linhas" em resposta: sem
      // ele o PostgREST devolve `data: null` nos dois desfechos e não haveria
      // como saber se ESTE chamador ganhou a posse. Uma linha = ganhou.
      //
      // ── A CHAVE MORTA (#5327) ────────────────────────────────────────────
      //
      // "Chave ausente" era a única condição, e ela não é a mesma coisa que
      // "sem estado": `lerEstadoDoMenu` também devolve `null` para a chave
      // torta e para a chave vencida — e com a chave PRESENTE o `.is(...)`
      // nunca casava, então a posse devolvia `menu_em_disputa` em toda mensagem
      // e o menu nunca saía. As duas condições abaixo são as duas formas de
      // morte que `estadoDescartadoDoMenu` nomeia, na mesma ordem da leitura:
      // sem carimbo legível (o banco vê `->> atualizado_em IS NULL`) e carimbo
      // anterior ao corte da validade. Cada uma é avaliada pelo BANCO, na mesma
      // instrução da gravação — a corrida da #5137 continua desempatada: quem
      // grava primeiro deixa um carimbo fresco, que não casa mais nenhuma das
      // duas (nem a ausência, nem o vencimento).
      //
      // Não é RPC nem migration de propósito: o estado mora em
      // `conversations.metadata`, e as três condições são o que o filtro do
      // PostgREST sabe fazer. Uma função SQL a mais seria um segundo caminho
      // para a mesma linha — e um caminho que o dublê da ingestão não executa.
      // `de_outro_atendimento` é o estado VIVO do atendimento que já foi fechado:
      // casa pelo carimbo exato que a leitura viu, então quem grava primeiro
      // muda o carimbo e o segundo não casa.
      type CondicaoDaPosse = "ausente" | EstadoDescartado;

      const condicoes: CondicaoDaPosse[] = ["ausente", ...(estadoDescartado ? [estadoDescartado] : [])];

      const tentar = (condicao: CondicaoDaPosse) => {
        const base = admin
          .from("conversations")
          .update({ metadata })
          .eq("organization_id", entrada.organizationId)
          .eq("id", entrada.conversationId);
        return (
          condicao === "ausente"
            ? base.is("metadata->menu_de_atendimento", null)
            : condicao === "sem_carimbo"
              ? base.is("metadata->menu_de_atendimento->>atualizado_em", null)
              : condicao === "vencido"
                ? base.lt("metadata->menu_de_atendimento->>atualizado_em", limite)
                : base.eq("metadata->menu_de_atendimento->>atualizado_em", carimboDescartado ?? "")
        ).select("id");
      };

      try {
        for (const condicao of condicoes) {
          const { data, error } = await tentar(condicao);
          if (error) return { ok: false, motivo: "erro_de_escrita" };
          if (Array.isArray(data) && data.length > 0) return { ok: true };
        }
        return { ok: false, motivo: "menu_em_disputa" };
      } catch {
        return { ok: false, motivo: "erro_de_escrita" };
      }
    },

    async enviaArquivo({ mediaUrl, legenda, chave }) {
      const classificada = classificarMidiaComLegenda(mediaUrl);
      if (!classificada.ok) return false;
      const { sendMessageHandler } = await moduloDeEnvio();
      const mensagem = await sendMessageHandler(
        admin,
        {
          organization_id: entrada.organizationId,
          actor: ATOR_DO_MENU,
          requestId: chave,
        },
        {
          conversation_id: entrada.conversationId,
          type: classificada.type,
          media_url: mediaUrl,
          media_mime: classificada.mime,
          ...(legenda !== null && legenda.trim() !== "" ? { body: legenda } : {}),
          metadata: { idempotency_key: chave, menu_de_atendimento: true },
        },
      );
      return (mensagem as unknown as { status?: string | null } | null)?.status !== "failed";
    },

    async passaParaFila({ chave, silencioHerdado }) {
      const resultado = await triggerHandoff({
        organizationId: entrada.organizationId,
        conversationId: entrada.conversationId,
        reason: "requested_human",
        // O menu é runtime DETERMINÍSTICO do núcleo: a passagem não veio de um
        // modelo e não veio de um humano. Sem esta origem, a linha da passagem
        // diria "motor B" e nada mais.
        origem: "runtime_nativo",
        metadata: { menu_de_atendimento: true, chave },
        // O silêncio herdado NÃO sai do banco: a checagem da passagem o ignora
        // se ele ainda for o mesmo, e a passagem o regrava `infinity`.
        ...(silencioHerdado !== undefined ? { silencioHerdadoDoMenu: silencioHerdado } : {}),
      });
      return { ok: resultado.triggered, motivo: resultado.reason };
    },

    async defineSetor({ sectorId, chave }) {
      const resultado = await definirSetorDaConversa({
        db: admin,
        organizationId: entrada.organizationId,
        conversationId: entrada.conversationId,
        sectorId,
        origem: "automacao",
        // Quem escolheu foi o CLIENTE, agora: o setor que uma pessoa marcou num
        // atendimento anterior não pode vencer a escolha que ele acabou de fazer.
        sobrescreverSetorManual: true,
        ator: { tipo: "automacao", id: ATOR_DO_MENU.id },
        requestId: chave,
      });
      return resultado.ok ? { ok: true } : { ok: false, motivo: resultado.motivo };
    },

    async passaParaAgente({ agentId, silencioHerdado }) {
      // O gate ANTES da passagem: sem ele, a conversa que a IA não pode atender
      // (número em teste, contato sem autorização) seria dada como entregue, o
      // turno a barraria calado e o cliente ficaria sem resposta nenhuma.
      const elegibilidade = await decidirElegibilidadeDaConversaViaSupabase(admin, {
        organizationId: entrada.organizationId,
        conversationId: entrada.conversationId,
        agora: new Date(),
        ttlMs: ttlDaAutorizacaoMs(process.env),
        ...(silencioHerdado !== undefined ? { silencioIgnorado: silencioHerdado } : {}),
      });
      if (elegibilidade === null) return { ok: false, motivo: "conversa_nao_encontrada" };
      if (!elegibilidade.permite) {
        return { ok: false, motivo: `nao_elegivel:${elegibilidade.motivo}` };
      }

      // Importados aqui: o motor do agente é pesado, e a ingestão de quem não tem
      // opção de agente no menu não precisa carregá-lo.
      const [{ getRequestPool }, { transferirAgenteDaConversa, TransferenciaDeAgenteRecusada }] =
        await Promise.all([
          import("@/lib/agent-engine/db/request-pool"),
          import("@/lib/agent-engine/agent/transferir-agente"),
        ]);
      try {
        await transferirAgenteDaConversa(getRequestPool(), {
          organizationId: entrada.organizationId,
          conversationId: entrada.conversationId,
          agenteDestinoId: agentId,
          motivo: "regra_de_automacao",
          solicitadoPor: null,
          revalidarMesmoAgente: true,
        });
        return { ok: true };
      } catch (erro) {
        if (erro instanceof TransferenciaDeAgenteRecusada) return { ok: false, motivo: erro.codigo };
        throw erro;
      }
    },

    async passaParaPessoa({ userId, chave }) {
      const { data, error } = await admin.rpc("fn_conversation_assign" as never, {
        p_organization_id: entrada.organizationId,
        p_conversation_id: entrada.conversationId,
        p_to_user_id: userId,
        p_reason: "transfer",
      } as never);
      if (error) return { ok: false, motivo: error.message.slice(0, 160) };
      const linha = Array.isArray(data) ? data[0] : data;
      if (!linha) return { ok: false, motivo: "conversa_nao_encontrada" };
      return { ok: true, motivo: chave };
    },
  };
}

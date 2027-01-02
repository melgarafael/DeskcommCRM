"use client";

import { useT } from "@/hooks/i18n/useT";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";

import { Input } from "@/components/ui/input";
import { PreviaComValores } from "@/components/variaveis/PreviaComValores";
import { SeletorDeVariavel, type AtalhoDeVariavel } from "@/components/variaveis/SeletorDeVariavel";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { usePipelines, usePipelineStages } from "@/hooks/webhooks/useWebhookSources";
import { useAgentsList } from "@/hooks/ai/useAgents";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { useAssignableMembers, type AssignableMember } from "@/hooks/inbox/useAssignableMembers";
import { useSectors } from "@/hooks/team/useSectors";
import { useDefaultPipeline } from "@/hooks/pipelines/useDefaultPipeline";
import {
  CHAVE_DA_ESCOLHA,
  ESCOLHA_PADRAO,
  lerEscolhaNoEnvio,
  type EscolhaNoEnvio,
} from "@/lib/agenda/escolha-no-envio";
import { EscolhaQuandoHaCompromisso } from "@/components/agenda/EscolhaQuandoHaCompromisso";
import { camposDeDataDoNegocio, camposDoFunil } from "@/lib/leads/campos-do-funil";
import { motivosDoFunil, opcoesDeMotivoDePerda } from "@/lib/leads/motivos-de-perda-do-funil";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { gatilhoSemNegocio } from "@/lib/schemas/webhooks";
import { apiClient } from "@/lib/api/client";
import { useAuth } from "@/hooks/auth/AuthProvider";
import {
  followupFlowsListQueryKey,
  type FollowupFlowPointerRow,
} from "@/hooks/followup/useFollowupFlows";
import type { PlanoDeTarefas } from "@/lib/tarefas/plano";
import { CaretDown, CaretUp, Pause, Play, X } from "@/lib/ui/icons";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";
import { GATILHO_DA_RESPOSTA_PRIVADA } from "./labels";
import {
  CAMPOS_DE_ETIQUETA_GOOGLE_ADS,
  ROTULOS_DE_ETIQUETA_GOOGLE_ADS,
  type CampoDeEtiquetaGoogleAds,
} from "@/lib/automation/etiquetas-google-ads";

/**
 * #2041 — uma pessoa fixa (a forma de sempre, sem `modo`) ou um rodízio, em que
 * a posição na `fila` é a ordem. Mesma forma do `configDoAtribuirSchema` da API.
 */
export type ConfigDoAtribuir =
  | {
      modo?: "fixo";
      user_id: string;
      /**
       * #3514 — a passagem SDR → Closer. O negócio muda de dono sempre; estas
       * duas caixas decidem se o CLIENTE vai junto. Desligadas por padrão, e
       * `undefined` (não `false`) é o que está gravado nas regras de antes: o
       * payload antigo continua idêntico.
       */
      contato?: boolean;
      conversas?: boolean;
    }
  | { modo: "rodizio"; fila: FilaDaAtribuicao }
  /**
   * #3804 — o destino dinâmico: quem recebe é o que o NEGÓCIO já tem
   * (responsável e/ou dono da carteira do cliente), e o `fallback` decide quando
   * ninguém serve. Mesma forma do `configDoAtribuirSchema` da API.
   */
  | {
      modo: "destino";
      destinos: DestinoDoAtribuir[];
      fallback:
        | { modo: "fixo"; user_id: string }
        | { modo: "rodizio"; fila: FilaDaAtribuicao };
      contato?: boolean;
      conversas?: boolean;
    };

/** Uma pessoa da fila do rodízio — a posição no array é a ordem da vez. */
export type FilaDaAtribuicao = Array<{ user_id: string; pausado: boolean }>;

/** O `config` quando o modo é o destino dinâmico (#3804). */
export type ConfigDoDestino = Extract<ConfigDoAtribuir, { modo: "destino" }>;

/** Os três jeitos de a ação escolher quem recebe. */
export type ModoDaAtribuicao = "fixo" | "rodizio" | "destino";

/**
 * Os destinos do #3804, na ordem em que são tentados — o MESMO vocabulário de
 * `DESTINOS_DO_ATRIBUTO` no schema da API (`lib/schemas/webhooks`). Aqui como
 * constante própria para a tela não puxar o zod para o bundle do cliente.
 */
export const DESTINOS_DO_ATRIBUIR = ["responsavel_do_negocio", "dono_da_carteira"] as const;
export type DestinoDoAtribuir = (typeof DESTINOS_DO_ATRIBUIR)[number];

export type ActionItem =
  | {
      type: "create_or_move_lead";
      config: {
        pipeline_id: string;
        stage_id: string;
        /**
         * #4297 — o motivo da perda, exigido quando a etapa de destino é de
         * perda (`is_lost`). O valor é o mesmo que o arrasto grava: canônico do
         * produto ou um dos motivos cadastrados no funil. Ausente = regra que
         * não passa por etapa de perda (ou regra antiga, que falha com o código
         * real no recibo).
         */
        lost_reason?: string;
      };
    }
  | {
      type: "send_whatsapp_message";
      config: {
        channel_session_id: string;
        template: string;
        media_url?: string | null;
        /** #3813 — o que o passo faz com quem tem horário marcado. Ausente = `adiar`. */
        quando_ha_compromisso?: EscolhaNoEnvio;
      };
    }
  // #2726 — o e-mail de saída: mesmo campo que a irmã de WhatsApp (`assunto`/
  // `corpo` no lugar do `template`), e `email_fixo` só preenche quando o
  // destinatário é o endereço gravado na regra. `membro_id` só preenche no
  // destinatário "membro da equipe" (#2642, recorte do PR #2834).
  | {
      type: "send_email";
      config: {
        destinatario: "contato" | "dono_do_lead" | "membro_da_equipe" | "fixo";
        email_fixo: string;
        membro_id: string;
        assunto: string;
        corpo: string;
        formato: string;
      };
    }
  | {
      type: "send_ai_message";
      config: {
        agent_id: string;
        channel_session_id: string;
        instruction: string;
        /** #3813 — mesma escolha da irmã de WhatsApp. Ausente = `adiar`. */
        quando_ha_compromisso?: EscolhaNoEnvio;
      };
    }
  | {
      type: "add_tag";
      config: { tags: string[]; destino?: "card" | "contato"; google_ads_fields?: CampoDeEtiquetaGoogleAds[] };
    }
  | {
      type: "remove_tag";
      config: { tags: string[]; destino?: "card" | "contato" };
    }
  | { type: "assign_owner"; config: ConfigDoAtribuir }
  | { type: "call_webhook"; config: { url: string; secret?: string; secret_enc?: string; include_owner?: boolean } }
  | {
      type: "start_message_flow";
      config: { flow_pointer_id: string; surface?: "followup" | "atendimento"; replace_live_flow?: boolean };
    }
  // #1540 — o lembrete interno: mesmos campos do schema da API e do nó de fluxo.
  | {
      type: "create_task";
      config: {
        titulo: string;
        vence_em_dias: number;
        atribuir_a: "dono_do_lead" | "dono_da_carteira" | { usuario_id: string };
        prioridade: string;
        /** #5357 — ligar só com `true`; desligado a chave fica fora da config. */
        anexar_a_pendente?: boolean;
      };
    }
  // #1752 — a SEQUÊNCIA: o plano mora em `organizations.settings.task_plans`,
  // e o editor só escolhe QUAL deles aplicar. `plano_id` é o id do JSON (não
  // uuid) — mesmos campos do schema da API e da ação `apply_task_plan`.
  | { type: "apply_task_plan"; config: { plano_id: string } }
  // #3727 — a data do atendimento vai para um campo de DATA do negócio; quem
  // conta os dias é a regra do gatilho de data do funil (#989). Mesmos campos
  // do schema da API: o funil dono do campo e a CHAVE do campo.
  | { type: "set_lead_date_field"; config: { pipeline_id: string; campo: string } }
  // #2642 — o destino é o WhatsApp que o ADMIN já registrou em Avisos. Por
  // isso não existe campo de número, de endereço, de pessoa nem de canal: a
  // configuração guarda só o canal, e é o executor que lê o destino
  // cadastrado. Mesmos campos do schema da API.
  | { type: "notify_team"; config: { canal: "whatsapp" } }
  // #3881 — a conversa vai para um SETOR. Mesmos campos do schema da API: o
  // setor escolhido e a caixa (desligada por padrão) que autoriza a regra a
  // reclassificar o que uma pessoa classificou à mão.
  | { type: "define_sector"; config: { sector_id: string; sobrescrever_setor_manual?: boolean } }
  // A nota de 1 a 5 pedida pela regra. Os dois campos são opcionais no schema
  // da API: ausentes, vale a pergunta da empresa e a conversa mais recente.
  | { type: "request_satisfaction"; config: { pergunta?: string; channel_session_id?: string } }
  // #5619 — arquiva a CONVERSA do contato. Config vazia de propósito: o alvo é
  // a conversa do próprio evento, e o card do funil não é tocado.
  | { type: "archive_conversation"; config: Record<string, never> }
  // #5932 — a DM para quem comentou. Só o texto é configuração: a conta e o
  // comentário saem do evento/linha, conferidos pelo executor.
  | { type: "reply_private_comment"; config: { template: string } };

/**
 * Ação recém-montada num gatilho sem negócio: "Dono do negócio" não teria a quem
 * entregar, e o sugerido passa a ser o dono da carteira do contato (#7581). Só
 * para ação nova: a de regra salva não muda sozinha, e o formulário avisa.
 */
export function acaoNovaParaOGatilho<T extends { type: string; config?: unknown }>(acao: T, gatilho: string): T {
  const config = acao.config as Record<string, unknown> | undefined;
  if (acao.type !== "create_task" || config?.atribuir_a !== "dono_do_lead" || !gatilhoSemNegocio(gatilho)) {
    return acao;
  }
  return { ...acao, config: { ...config, atribuir_a: "dono_da_carteira" } };
}

export function defaultActionConfig(type: ActionItem["type"]): ActionItem {
  switch (type) {
    case "create_or_move_lead":
      return { type, config: { pipeline_id: "", stage_id: "" } };
    case "send_whatsapp_message":
      return { type, config: { channel_session_id: "", template: "" } };
    // #2726 — o e-mail de saída: a MESMA forma que o schema da API exige
    // (`formato` sempre presente, porque a tela desenha a escolha).
    case "send_email":
      return {
        type,
        config: {
          destinatario: "contato",
          email_fixo: "",
          membro_id: "",
          assunto: "",
          corpo: "",
          formato: "texto",
        },
      };
    case "send_ai_message":
      return { type, config: { agent_id: "", channel_session_id: "", instruction: "" } };
    case "add_tag":
    case "remove_tag":
      return { type, config: { tags: [] } };
    case "assign_owner":
      return { type, config: { user_id: "" } };
    case "call_webhook":
      return { type, config: { url: "" } };
    case "start_message_flow":
      // #2647 — o padrão é follow-up, o comportamento de sempre; `atendimento`
      // é a opção que quem monta a regra escolhe, e só ela muda o caminho.
      return { type, config: { flow_pointer_id: "", surface: "followup" } };
    // #1540 — o lembrete interno: mesma forma que o schema da API exige.
    case "create_task":
      return {
        type,
        config: { titulo: "", vence_em_dias: 1, atribuir_a: "dono_do_lead", prioridade: "medium" },
      };
    case "apply_task_plan":
      return { type, config: { plano_id: "" } };
    // #3727 — o funil dono do campo e a chave dele. `campo` nasce vazio e só é
    // preenchido depois de escolher o funil: a lista de campos é DELE.
    case "set_lead_date_field":
      return { type, config: { pipeline_id: "", campo: "" } };
    // #2642 — o destino é o WhatsApp que o ADMIN cadastrou em Avisos, e só
    // ele: depois do recorte do PR #2834 não há pessoa nem canal a escolher, e
    // por isso o `config` guarda apenas o canal (o schema exige o literal).
    case "notify_team":
      return { type, config: { canal: "whatsapp" } };
    // #3881 — o setor nasce vazio: a lista é da INSTALAÇÃO (módulo `setores`) e
    // quem escolhe é quem monta a regra. Sem escolha, a regra falha nomeada no
    // disparo (`sector_id_ausente`) em vez de gravar qualquer coisa.
    case "define_sector":
      return { type, config: { sector_id: "" } };
    // Vazio de propósito: sem pergunta vale a da empresa, sem número vale a
    // conversa mais recente do contato. Chave vazia não é gravada.
    case "request_satisfaction":
    case "archive_conversation":
      return { type, config: {} };
    // #5932 — nasce vazio: a mensagem é de quem monta a regra, não um texto
    // genérico do produto. O schema recusa salvar em branco.
    case "reply_private_comment":
      return { type, config: { template: "" } };
  }
}

interface FormProps<T> {
  config: T;
  onChange: (config: T) => void;
}

/**
 * O CONFIG DO PASSO com a escolha nova — preservando o resto.
 *
 * #3813 — a escolha mora no `config` do PASSO que envia, e não no
 * `trigger_config`: é de lá que `lerEscolhaNoEnvio` a lê no disparo
 * (`send-whatsapp.ts:24`, `send-ai-message.ts:64`), e gravar no gatilho daria
 * uma tela que o motor não obedece. Cada passo tem a sua — a mesma regra pode
 * adiar o lembrete de cobrança e mandar o pós-atendimento na hora.
 *
 * `...config` é o que impede a escolha de apagar o número, a mensagem e a
 * mídia que a pessoa acabou de preencher. `adiar` é o padrão declarado da
 * leitura tolerante, então voltar para ele REMOVE a chave: a regra de antes
 * desta entrega não a tem, e um payload sem ela é byte a byte o de sempre.
 *
 * (A lista de opções e o rádio vivem em
 * `components/agenda/EscolhaQuandoHaCompromisso` — a MESMA tela serve ao
 * follow-up do agente desde esta entrega.)
 */
function configComEscolha<T extends object>(config: T, escolha: EscolhaNoEnvio): T {
  const { [CHAVE_DA_ESCOLHA]: _anterior, ...resto } = config as Record<string, unknown>;
  return (
    escolha === ESCOLHA_PADRAO ? resto : { ...resto, [CHAVE_DA_ESCOLHA]: escolha }
  ) as T;
}


function CreateOrMoveLeadForm({
  config,
  onChange,
}: FormProps<{ pipeline_id: string; stage_id: string; lost_reason?: string }>) {
  const t = useT();
  const { data: pipelinesRes, isLoading: pipelinesLoading } = usePipelines();
  const { data: boardRes, isLoading: stagesLoading } = usePipelineStages(
    config.pipeline_id || null,
  );
  const pipelines = pipelinesRes?.data ?? [];
  const stages = boardRes?.data?.stages ?? [];
  const funil = pipelines.find((p) => p.id === config.pipeline_id) ?? null;
  /**
   * #4297 — A ETAPA DE DESTINO FECHA O NEGÓCIO COMO PERDA?
   *
   * É a MESMA coluna que o #917 lê no servidor (`is_lost`), e a lista de
   * motivos é a MESMA do arrasto (`opcoesDeMotivoDePerda` sobre os
   * `settings.lost_reasons` do funil): canônicos do produto, ou os que o
   * operador cadastrou em Configurações › Funis. Redigitar a lista aqui faria a
   * regra oferecer um motivo que o banco recusa no clique.
   */
  const etapaDePerda = stages.find((s) => s.id === config.stage_id)?.is_lost === true;
  const motivos = opcoesDeMotivoDePerda(motivosDoFunil(funil?.settings ?? null));

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="space-y-1">
        <Label>{t("Funil")}</Label>
        <Select
          value={config.pipeline_id}
          onValueChange={(v) => onChange({ pipeline_id: v, stage_id: "" })}
          disabled={pipelinesLoading}
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha o funil")} />
          </SelectTrigger>
          <SelectContent>
            {pipelines.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{t("Etapa")}</Label>
        <Select
          value={config.stage_id}
          onValueChange={(v) => {
            if (stages.find((s) => s.id === v)?.is_lost !== true) {
              // Sair da etapa de perda tira o motivo junto: guardar um motivo
              // numa ação que não perde nada é dado morto, e ele voltaria a
              // valer sozinho se alguém trocasse a etapa de novo.
              onChange({ pipeline_id: config.pipeline_id, stage_id: v });
              return;
            }
            onChange({ ...config, stage_id: v });
          }}
          disabled={!config.pipeline_id || stagesLoading}
        >
          <SelectTrigger>
            <SelectValue
              placeholder={config.pipeline_id ? t("Escolha a etapa") : t("Escolha o funil primeiro")}
            />
          </SelectTrigger>
          <SelectContent>
            {stages.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {etapaDePerda ? (
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor={`motivo-da-perda-${config.stage_id}`}>{t("Motivo da perda")}</Label>
          <Select
            value={config.lost_reason ?? ""}
            onValueChange={(v) => onChange({ ...config, lost_reason: v })}
          >
            <SelectTrigger id={`motivo-da-perda-${config.stage_id}`}>
              <SelectValue placeholder={t("Escolha o motivo da perda")} />
            </SelectTrigger>
            <SelectContent>
              {motivos.map((opcao) => (
                <SelectItem key={opcao.valor} value={opcao.valor}>
                  {/* Motivo cadastrado pelo operador é DADO, não interface:
                      aparece como ele escreveu, em qualquer idioma. O canônico
                      é texto do produto e passa por t(), pelo mesmo rótulo do
                      diálogo de perda (`rotuloDoMotivoDePerda`). */}
                  {opcao.doFunil ? opcao.valor : t(rotuloDoMotivoDePerda(opcao.valor))}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t("Esta etapa fecha o negócio como perdido: a automação precisa dizer por quê.")}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * O que a automação oferece além do catálogo (#3687): o título do card e os
 * campos que a organização criou no funil. Os campos NÃO entram no catálogo: a
 * chave nasce em runtime, e o rótulo é texto que a pessoa escreveu — dado não se
 * traduz.
 *
 * `{{lead.title}}` está aqui porque o catálogo só conhece o CURINGA `lead.*`, e
 * curinga não é token: o seletor o mostra como dica, nunca como item de inserir
 * (`{{lead.*}}` iria literal para o cliente). O título é o caminho que o botão
 * antigo « Título do lead » inseria, e continua a um clique.
 *
 * As variáveis fechadas de CRM (`{{nome}}`, `{{telefone}}`…) não estão nesta
 * lista: quem as oferece é `SeletorDeVariavel`, lendo o catálogo.
 */
function atalhosDaAutomacao(settings: unknown, t: ReturnType<typeof useT>): AtalhoDeVariavel[] {
  return [
    { chave: "lead.title", rotulo: t("Título do lead"), grupo: "campo-do-negocio" },
    ...camposDoFunil(settings as Parameters<typeof camposDoFunil>[0]).map((f) => ({
      chave: f.key,
      rotulo: f.label,
    })),
  ];
}

function SendWhatsappForm({
  config,
  onChange,
}: FormProps<{
  channel_session_id: string;
  template: string;
  media_url?: string | null;
  quando_ha_compromisso?: EscolhaNoEnvio;
}>) {
  const t = useT();
  const { data: sessions } = useChannelSessions();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  // Uma regra pode ter mais de uma ação de WhatsApp: id fixo repetiria na página.
  const midiaId = React.useId();
  // Os campos cadastrados no funil (Configurações › Funis) viram botões: quem
  // monta a mensagem clica em "Serviço" em vez de adivinhar o nome interno. O
  // token é só a chave — `renderTemplate` a resolve em `lead.custom_fields`.
  const pipeline = useDefaultPipeline(true);
  const atalhos = atalhosDaAutomacao(pipeline.data?.pipeline.settings ?? null, t);

  const insertVar = (token: string) => {
    const el = textareaRef.current;
    const current = config.template;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + token + current.slice(end);
    onChange({ ...config, template: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label>{t("Número de WhatsApp")}</Label>
        <Select
          value={config.channel_session_id}
          onValueChange={(v) => onChange({ ...config, channel_session_id: v })}
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha o número")} />
          </SelectTrigger>
          <SelectContent>
            {(sessions ?? []).map((s) => (
              <SelectItem key={s.id} value={s.id} disabled={s.status !== "WORKING"}>
                {channelLabel(s) + (s.status !== "WORKING" ? t(" — desconectado") : "")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {(sessions ?? []).some((s) => s.status !== "WORKING") ? (
          <p className="text-xs text-muted-foreground">
            {t("Números desconectados aparecem desabilitados — reconecte em Conexões antes de usar.")}
          </p>
        ) : null}
      </div>
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label>{t("Mensagem")}</Label>
          <SeletorDeVariavel fonte="automacao" onInserir={insertVar} extras={atalhos} />
        </div>
        <Textarea
          ref={textareaRef}
          rows={4}
          value={config.template}
          onChange={(e) => onChange({ ...config, template: e.target.value })}
          placeholder={t("Oi {{nome}}, tudo bem?")}
        />
        <PreviaComValores texto={config.template} fonte="automacao" />
        <p className="text-xs text-muted-foreground">
          {/* NÃO cravar "7h e 22h": a janela passou a vir dos ajustes DO NÚMERO
              (Conexões), no fuso da sua organização, e quem a mudou lá veria a
              tela continuar prometendo outro horário. Rótulo visível é contrato. */}
          {t("Respeitamos a janela de envio e o limite diário configurados para esse número em Conexões — fora da janela, a mensagem espera a próxima.")}
        </p>
      </div>
      <div className="space-y-1">
        <Label htmlFor={midiaId}>{t("Imagem, vídeo, áudio ou documento (opcional)")}</Label>
        <Input
          id={midiaId}
          type="url"
          value={config.media_url ?? ""}
          onChange={(e) => onChange({ ...config, media_url: e.target.value || null })}
          placeholder="https://…/oferta.pdf"
        />
        <p className="text-xs text-muted-foreground">
          {t("Com uma imagem, um vídeo, um áudio ou um documento, a mensagem acima vira a legenda do arquivo (o áudio sai como mensagem de voz, sem legenda — o texto não vai junto). Em número oficial, fora da janela de 24h a mídia não sai — só um modelo aprovado.")}
        </p>
      </div>
      {/* #3813 — a escolha da agenda DESTE passo. */}
      <EscolhaQuandoHaCompromisso
        escolha={lerEscolhaNoEnvio(config)}
        onChange={(escolha) => onChange(configComEscolha(config, escolha))}
      />
    </div>
  );
}

/**
 * "Enviar e-mail" (#2726) — quem recebe, o assunto e o corpo.
 *
 * O corpo usa o MESMO jogo de variáveis da irmã de WhatsApp (`TEMPLATE_VARS`
 * + os campos do funil), porque quem montou a regra já escreveu aquela
 * mensagem e não deve recomeçar: `{{destino}}` resolve igual nos dois canais.
 *
 * #2642 (recorte do PR #2834) acrescentou duas coisas, e é aqui que elas
 * aparecem: o destinatário "membro da equipe" (o e-mail que antes morava no
 * `notify_team`) e o botão `{{resumo}}`, que insere o resumo automático do
 * negócio. O endereço da pessoa NÃO se digita: vem do acesso dela, e o vínculo
 * com a empresa é conferido no momento do envio — por isso o aviso embaixo do
 * campo.
 *
 * O que NÃO está aqui de propósito: transporte, credencial e remetente. O
 * envio sai pelo que já foi configurado em Admin › E-mail (SMTP ou Resend) —
 * e o aviso embaixo do corpo diz isso, porque sem ele a pessoa procura uma
 * chave nova que não existe e conclui que a ação não funciona.
 */
function SendEmailForm({
  config,
  onChange,
}: FormProps<{
  destinatario: "contato" | "dono_do_lead" | "membro_da_equipe" | "fixo";
  email_fixo: string;
  membro_id: string;
  assunto: string;
  corpo: string;
  formato: string;
}>) {
  const t = useT();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  // #7601: um id por envio, para dois "Enviar e-mail" na mesma regra não
  // ligarem o nome ao campo do outro.
  const campo = React.useId();
  const { data: membros } = useAssignableMembers(true);
  const pipeline = useDefaultPipeline(true);
  const atalhos: AtalhoDeVariavel[] = [
    ...atalhosDaAutomacao(pipeline.data?.pipeline.settings ?? null, t),
    // #2642 — a variável desta ação: o resumo do negócio montado no disparo
    // (só dado de forma fixa + atalho para a ficha; doc 176 A). Fica só no
    // e-mail de propósito: no WhatsApp da equipe o corpo É o resumo, sem
    // modelo. `{{resumo}}` entra no contexto em `send-email.ts` e o resolvedor
    // a lê de lá; não é variável de CRM, por isso não está no catálogo.
    { chave: "resumo", rotulo: t("Resumo do negócio"), grupo: "acao" },
  ];

  const insertVar = (token: string) => {
    const el = textareaRef.current;
    const current = config.corpo;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + token + current.slice(end);
    onChange({ ...config, corpo: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${campo}-destinatario`}>{t("Destinatário")}</Label>
          <Select
            value={config.destinatario}
            onValueChange={(v) =>
              onChange({
                ...config,
                destinatario: v as "contato" | "dono_do_lead" | "membro_da_equipe" | "fixo",
              })
            }
          >
            <SelectTrigger id={`${campo}-destinatario`}>
              <SelectValue placeholder={t("Escolha quem recebe")} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="contato">{t("E-mail do contato")}</SelectItem>
              <SelectItem value="dono_do_lead">{t("E-mail do responsável do negócio")}</SelectItem>
              <SelectItem value="membro_da_equipe">{t("E-mail de uma pessoa da equipe")}</SelectItem>
              <SelectItem value="fixo">{t("Endereço fixo")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${campo}-assunto`}>{t("Assunto")}</Label>
          <Input
            id={`${campo}-assunto`}
            value={config.assunto}
            onChange={(e) => onChange({ ...config, assunto: e.target.value })}
            placeholder={t("Sua viagem para {{destino}}")}
          />
        </div>
      </div>
      {config.destinatario === "fixo" ? (
        <div className="space-y-1">
          <Label htmlFor={`${campo}-email-fixo`}>{t("Endereço de e-mail")}</Label>
          <Input
            id={`${campo}-email-fixo`}
            value={config.email_fixo}
            onChange={(e) => onChange({ ...config, email_fixo: e.target.value })}
            placeholder="nome@empresa.com"
          />
          <p className="text-xs text-muted-foreground">
            {t("Um endereço fixo recebe todos os envios desta regra.")}
          </p>
        </div>
      ) : null}
      {config.destinatario === "membro_da_equipe" ? (
        <div className="space-y-1">
          <Label htmlFor={`${campo}-membro`}>{t("Pessoa da equipe")}</Label>
          <Select
            value={config.membro_id}
            onValueChange={(v) => onChange({ ...config, membro_id: v })}
          >
            <SelectTrigger id={`${campo}-membro`}>
              <SelectValue placeholder={t("Escolha quem recebe")} />
            </SelectTrigger>
            <SelectContent>
              {(membros ?? []).map((m) => (
                <SelectItem key={m.user_id} value={m.user_id}>
                  {rotuloDoMembro(m, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            {t(
              "A pessoa recebe no e-mail cadastrado no acesso dela, e o vínculo com a empresa é conferido no momento do envio.",
            )}
          </p>
        </div>
      ) : null}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${campo}-corpo`}>{t("Corpo do e-mail")}</Label>
          <SeletorDeVariavel fonte="automacao" onInserir={insertVar} extras={atalhos} />
        </div>
        <Textarea
          id={`${campo}-corpo`}
          ref={textareaRef}
          rows={5}
          value={config.corpo}
          onChange={(e) => onChange({ ...config, corpo: e.target.value })}
          placeholder={t("Oi {{nome}}, tudo bem?")}
        />
        <PreviaComValores texto={config.corpo} fonte="automacao" />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${campo}-formato`}>{t("Formato do corpo")}</Label>
        <Select value={config.formato || "texto"} onValueChange={(v) => onChange({ ...config, formato: v })}>
          <SelectTrigger id={`${campo}-formato`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="texto">{t("Texto simples")}</SelectItem>
            <SelectItem value="html">{t("HTML simples")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          "As variáveis do WhatsApp valem aqui: {{nome}}, {{primeiro_nome}}, {{lead.title}} e os campos do formulário como {{destino}}.",
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {t('Para não depender do dado, ponha um texto de reserva: {{primeiro_nome|"aluno"}}.')}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("Para escrever uma data no formato do cliente, use {{campo|data}}.")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("Para a linha sumir quando o campo estiver vazio, envolva-a: {{#campo}}rótulo {{campo}}{{/campo}}.")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          "A variável Resumo do negócio leva o nome da regra, o cliente, o telefone, o valor, a pontuação e um atalho para o negócio no CRM (quando a instalação tem endereço público), e nada do que foi conversado com o cliente. O resto do corpo vai como você escrever, inclusive as outras variáveis.",
        )}
      </p>
      <p className="text-xs text-muted-foreground">
        {t("O envio usa o e-mail configurado em Admin › E-mail (SMTP ou Resend).")}
      </p>
    </div>
  );
}

/**
 * "Mensagem escrita pela IA" — o agente publicado lê o formulário e escreve.
 *
 * Três campos e uma ordem deliberada: QUEM escreve (o agente, que carrega o
 * tom e o conhecimento do negócio), POR ONDE sai (o número), e — o campo que
 * faz a diferença — O QUE FAZER com o que a pessoa preencheu.
 *
 * Esse terceiro campo é o mesmo desenho do "Instrução para a IA" de um passo de
 * follow-up. Sem ele o agente receberia um punhado de dados e nenhuma tarefa, e
 * escreveria o genérico que qualquer IA escreve. Os exemplos abaixo do campo
 * não são enfeite: eles mostram o NÍVEL de instrução que funciona, que é a
 * dúvida real de quem nunca escreveu prompt.
 */
function SendAiMessageForm({
  config,
  onChange,
}: FormProps<{
  agent_id: string;
  channel_session_id: string;
  instruction: string;
  quando_ha_compromisso?: EscolhaNoEnvio;
}>) {
  const t = useT();
  const { data: agentes } = useAgentsList();
  const { data: sessions } = useChannelSessions();
  const publicados = (agentes ?? []).filter((a) => Boolean(a.published_version_id));
  const semPublicado = (agentes ?? []).length > 0 && publicados.length === 0;

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label>{t("Qual agente escreve")}</Label>
        <Select
          value={config.agent_id}
          onValueChange={(v) => onChange({ ...config, agent_id: v })}
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha o agente")} />
          </SelectTrigger>
          <SelectContent>
            {(agentes ?? []).map((a) => (
              <SelectItem key={a.id} value={a.id} disabled={!a.published_version_id}>
                {a.name + (a.published_version_id ? "" : t(" — não publicado"))}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {semPublicado
            ? t("Nenhum agente está publicado. Publique um em Agentes de IA para poder usá-lo aqui.")
            : t("Ele escreve com o mesmo tom e o mesmo conhecimento que usa no atendimento.")}
        </p>
      </div>

      <div className="space-y-1">
        <Label>{t("Número de WhatsApp")}</Label>
        <Select
          value={config.channel_session_id}
          onValueChange={(v) => onChange({ ...config, channel_session_id: v })}
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha o número")} />
          </SelectTrigger>
          <SelectContent>
            {(sessions ?? []).map((s) => (
              <SelectItem key={s.id} value={s.id} disabled={s.status !== "WORKING"}>
                {channelLabel(s) + (s.status !== "WORKING" ? t(" — desconectado") : "")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1">
        <Label htmlFor="ai-instruction">{t("O que a IA deve fazer com os dados")}</Label>
        <Textarea
          id="ai-instruction"
          rows={4}
          maxLength={1000}
          value={config.instruction}
          onChange={(e) => onChange({ ...config, instruction: e.target.value })}
          placeholder={t(
            "Ex.: Agradeça o interesse citando o segmento que a pessoa informou, mostre em uma frase como a gente resolve a dificuldade que ela descreveu, e pergunte qual o melhor horário para conversar.",
          )}
        />
        <p className="text-xs text-muted-foreground">
          {t("O agente já sabe que é a PRIMEIRA mensagem, logo depois de a pessoa preencher o formulário, e recebe todos os campos que ela respondeu. Aqui você diz o que fazer com eles — quanto mais concreto, melhor a mensagem.")}
        </p>
      </div>

      {/* #3813 — a mesma escolha da irmã de WhatsApp, no config DESTE passo. */}
      <EscolhaQuandoHaCompromisso
        escolha={lerEscolhaNoEnvio(config)}
        onChange={(escolha) => onChange(configComEscolha(config, escolha))}
      />
    </div>
  );
}

/**
 * `add_tag` (#2498) — as tags, e AGORA o DESTINO delas.
 *
 * O destino é opcional na forma e no efeito: quem nunca mexeu continua sem
 * chave no config e gravando no card, que é o comportamento de sempre. Só quem
 * escolhe "Contato do lead" passa a gravar na caixa que o Inbox consulta — e
 * a tela diz o que acontece quando o lead não tem contato (a ação é ignorada,
 * nunca troca de destino sozinha).
 */
function AddTagForm({
  config,
  onChange,
  tirar = false,
}: FormProps<{ tags: string[]; destino?: "card" | "contato"; google_ads_fields?: CampoDeEtiquetaGoogleAds[] }> & {
  /** `remove_tag`: a mesma tela, com as frases de quem TIRA a etiqueta. */
  tirar?: boolean;
}) {
  const t = useT();
  const [text, setText] = React.useState(config.tags.join(", "));
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label htmlFor={tirar ? "remove-tag-tags" : "add-tag-tags"}>
          {tirar ? t("Tags para tirar (separadas por vírgula)") : t("Tags (separadas por vírgula)")}
        </Label>
        <Input
          id={tirar ? "remove-tag-tags" : "add-tag-tags"}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const tags = e.target.value
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean);
            // `...config` preserva o destino escolhido: escrever `{ tags }`
            // aqui apagaria a metade da tela que o operador acabou de preencher.
            onChange({ ...config, tags });
          }}
          placeholder={t("boas-vindas, novo-lead")}
        />
      </div>
      {!tirar && (
        <fieldset className="space-y-2 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">{t("Etiquetas automáticas do Google Ads (opcional)")}</legend>
          <p className="text-xs text-muted-foreground">
            {t("Escolha os dados de origem que viram etiquetas. Só se aplica a negócios identificados como Google Ads; campos ausentes são ignorados.")}
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {CAMPOS_DE_ETIQUETA_GOOGLE_ADS.map((campo) => {
              const selecionados = config.google_ads_fields ?? [];
              const marcado = selecionados.includes(campo);
              return (
                <label key={campo} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={marcado}
                    disabled={!marcado && config.tags.length + selecionados.length >= 10}
                    onChange={(event) => onChange({
                      ...config,
                      google_ads_fields: event.target.checked
                        ? [...selecionados, campo]
                        : selecionados.filter((selecionado) => selecionado !== campo),
                    })}
                  />
                  {t(ROTULOS_DE_ETIQUETA_GOOGLE_ADS[campo])}
                </label>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            {t("Até dez etiquetas no total, com até 60 caracteres cada. O nome inclui o ID quando disponível; nomes longos usam só o ID ou são ignorados.")}
          </p>
        </fieldset>
      )}
      <div className="space-y-1">
        <Label>{tirar ? t("De onde tirar") : t("Destino da etiqueta")}</Label>
        <Select
          value={config.destino ?? "card"}
          onValueChange={(v) => onChange({ ...config, destino: v as "card" | "contato" })}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="card">{tirar ? t("Do card") : t("Card (comportamento atual)")}</SelectItem>
            <SelectItem value="contato">{tirar ? t("Do contato do lead") : t("Contato do lead")}</SelectItem>
          </SelectContent>
        </Select>
        {config.destino === "contato" && (
          <p className="text-xs text-muted-foreground">
            {tirar
              ? t("Sem contato vinculado, nenhuma etiqueta é tirada.")
              : t("Sem contato vinculado, a etiqueta não é aplicada.")}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * A fila do rodízio (#2041) — o editor de quem entra, em que ordem, e quem está
 * pausado. Ele mora em UM lugar porque a fila mora em dois: o modo `rodizio` e o
 * `fallback` do destino dinâmico (#3804) usam a MESMA fila e a mesma vez
 * (`fn_automation_rodizio_atribuir`); duplicar o editor faria a segunda cópia
 * envelhecer sozinha.
 */
function FilaDoRodizio({
  fila,
  members,
  carregandoMembros,
  onChange,
  doFallback = false,
}: {
  fila: FilaDaAtribuicao;
  members: AssignableMember[] | undefined;
  carregandoMembros: boolean;
  onChange: (fila: FilaDaAtribuicao) => void;
  /** No fallback do destino dinâmico (#3804) o título diz de qual fila se trata. */
  doFallback?: boolean;
}) {
  const t = useT();
  // Enquanto a lista de membros não chega, o nome é `null` (a tela mostra um
  // esqueleto): o começo do user_id que aparecia ali não diz nada a ninguém.
  const nomeDe = (userId: string) => {
    if (carregandoMembros) return null;
    const membro = members?.find((m) => m.user_id === userId);
    return membro ? rotuloDoMembro(membro, t) : rotuloDoMembro({ user_id: userId }, t);
  };
  const aoMudarFila = (nova: FilaDaAtribuicao) => onChange(nova);
  const trocar = (de: number, para: number) => {
    const nova = [...fila];
    const [pessoa] = nova.splice(de, 1);
    if (pessoa) nova.splice(para, 0, pessoa);
    aoMudarFila(nova);
  };
  const foraDaFila = (members ?? []).filter((m) => !fila.some((p) => p.user_id === m.user_id));

  return (
    <div className="space-y-2">
  <div className="space-y-1">
    <Label>{doFallback ? t("Fila do rodízio do fallback") : t("Fila do rodízio")}</Label>
    <p className="text-xs text-muted-foreground">
      {t("Cada lead vai para a próxima pessoa da fila, nesta ordem. Quem está pausado é pulado sem sair da fila.")}
    </p>
    {fila.length === 0 ? (
      <p className="text-xs text-muted-foreground">{t("Ninguém na fila ainda. Adicione pelo menos uma pessoa.")}</p>
    ) : (
      <ol className="space-y-1" data-testid="fila-do-rodizio" aria-busy={carregandoMembros}>
        {fila.map((pessoa, i) => {
          const nomeCarregado = nomeDe(pessoa.user_id);
          const nome = nomeCarregado ?? String(i + 1);
          // Duas partes que QUEBRAM de linha quando a largura não cabe as
          // duas (celular): o nome nunca disputa espaço com os 4 botões de
          // 44px — a 360px ele ficava com 51px, e com 0px quando pausado.
          return (
            <li
              key={pessoa.user_id}
              className="flex flex-wrap items-center gap-x-1 gap-y-0.5 rounded-md border px-2 py-1"
            >
              <div className="flex min-w-0 grow basis-48 items-center gap-1" data-testid="pessoa-da-fila">
                <span className="w-5 shrink-0 text-right text-xs text-muted-foreground">{i + 1}</span>
                {nomeCarregado === null ? (
                  <Skeleton aria-hidden className="h-4 w-24 max-w-full" />
                ) : (
                  <span
                    className={`min-w-0 flex-1 truncate text-sm ${pessoa.pausado ? "text-muted-foreground line-through" : ""}`}
                  >
                    {nomeCarregado}
                  </span>
                )}
                {pessoa.pausado ? (
                  <span className="shrink-0 text-xs text-muted-foreground">{t("pausado")}</span>
                ) : null}
              </div>
              <div className="ml-auto flex shrink-0 items-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${t("Subir na fila")}: ${nome}`}
                  disabled={i === 0}
                  onClick={() => trocar(i, i - 1)}
                >
                  <CaretUp size={16} aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${t("Descer na fila")}: ${nome}`}
                  disabled={i === fila.length - 1}
                  onClick={() => trocar(i, i + 1)}
                >
                  <CaretDown size={16} aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${pessoa.pausado ? t("Voltar ao rodízio") : t("Pausar no rodízio")}: ${nome}`}
                  onClick={() => aoMudarFila(fila.map((p, k) => (k === i ? { ...p, pausado: !p.pausado } : p)))}
                >
                  {pessoa.pausado ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`${t("Tirar da fila")}: ${nome}`}
                  onClick={() => aoMudarFila(fila.filter((_, k) => k !== i))}
                >
                  <X size={16} aria-hidden />
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
    )}
  </div>
  {foraDaFila.length > 0 ? (
    <div className="space-y-1">
      <Label>{t("Adicionar à fila")}</Label>
      <Select value="" onValueChange={(v) => aoMudarFila([...fila, { user_id: v, pausado: false }])}>
        <SelectTrigger>
          <SelectValue placeholder={t("Escolha quem entra no rodízio")} />
        </SelectTrigger>
        <SelectContent>
          {foraDaFila.map((m) => (
            <SelectItem key={m.user_id} value={m.user_id}>
              {rotuloDoMembro(m, t)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  ) : null}
    </div>
  );
}

/**
 * As caixas da #3514 — a passagem SDR → Closer. OPT-IN, e o texto diz o que NÃO
 * muda quando a caixa está desligada: quem já tem automação no ar não pode passar
 * a mover conversa por causa de uma tela nova. As mesmas caixas valem para os
 * destinos dinâmicos (#3804): lá a pessoa é resolvida no disparo, mas a passagem
 * do cliente e das conversas é a mesma decisão do operador.
 */
function OpcoesDePassagem({
  config,
  onChange,
}: {
  config: { contato?: boolean; conversas?: boolean };
  onChange: (patch: { contato?: boolean; conversas?: boolean }) => void;
}) {
  const t = useT();
  return (
    <>
        {/* #3514 — a passagem SDR → Closer. OPT-IN, e o texto diz o que NÃO
            muda quando a caixa está desligada: quem já tem automação no ar não
            pode passar a mover conversa por causa de uma tela nova. */}
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <div className="space-y-0.5">
            <Label htmlFor="atribuir-passar-contato">{t("Passar também o contato (carteira)")}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                "O cliente passa a ser deste atendente, no lugar do dono atual, e leva junto as conversas abertas que estavam com o dono anterior ou sem dono (as que a IA está atendendo ficam com a IA). Desligado, o cliente e as conversas ficam como estão.",
              )}
            </p>
          </div>
          <Switch
            id="atribuir-passar-contato"
            checked={config.contato === true}
            onCheckedChange={(v) => onChange({ ...config, contato: v ? true : undefined })}
          />
        </div>
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <div className="space-y-0.5">
            <Label htmlFor="atribuir-passar-conversas">{t("Passar também as conversas abertas do contato")}</Label>
            <p className="text-xs text-muted-foreground">
              {t(
                "As conversas abertas que hoje estão com qualquer outra pessoa vão para este atendente, como no botão Transferir. Esta opção não toca conversa encerrada nem conversa sem dono.",
              )}
            </p>
          </div>
          <Switch
            id="atribuir-passar-conversas"
            checked={config.conversas === true}
            onCheckedChange={(v) => onChange({ ...config, conversas: v ? true : undefined })}
          />
        </div>
    </>
  );
}

/** De qual pessoa a regra parte ao trocar de modo — a que já estava escolhida. */
function pessoaDaConfig(config: ConfigDoAtribuir): string {
  if (config.modo === "rodizio") return config.fila[0]?.user_id ?? "";
  if (config.modo === "destino") {
    return config.fallback.modo === "fixo" ? config.fallback.user_id : (config.fallback.fila[0]?.user_id ?? "");
  }
  return config.user_id;
}

/**
 * Troca o modo levando junto quem já estava escolhido: mudar de "pessoa fixa"
 * para "rodízio" (ou para o fallback do destino) não pode obrigar o operador a
 * escolher a pessoa de novo. As caixas da #3514 seguem com ele.
 */
function trocarModo(modo: ModoDaAtribuicao, config: ConfigDoAtribuir, onChange: (c: ConfigDoAtribuir) => void) {
  const pessoa = pessoaDaConfig(config);
  // Nem toda forma do union tem as caixas da #3514 (o rodízio puro não tem).
  const caixas = config as { contato?: boolean; conversas?: boolean };
  const passagem = {
    ...(caixas.contato === true ? { contato: true } : {}),
    ...(caixas.conversas === true ? { conversas: true } : {}),
  };
  if (modo === "rodizio") {
    onChange({ modo: "rodizio", fila: pessoa ? [{ user_id: pessoa, pausado: false }] : [] });
    return;
  }
  if (modo === "destino") {
    onChange({
      modo: "destino",
      // A ordem é a da tentativa, não a do clique: o responsável do negócio
      // primeiro, a carteira do contato depois.
      destinos: [...DESTINOS_DO_ATRIBUIR],
      fallback: { modo: "fixo", user_id: pessoa },
      ...passagem,
    });
    return;
  }
  onChange({ user_id: pessoa, ...passagem });
}

/**
 * O destino dinâmico (#3804): "responsável do negócio" e "dono da carteira do
 * contato", na ordem em que são tentados, e um fallback OBRIGATÓRIO.
 *
 * O fallback não é enfeite de formulário: sem ele, a regra que não acha ninguém
 * simplesmente não atribui e o negócio fica sem dono em silêncio — o defeito que
 * a issue existe para eliminar. Por isso ele nunca fica vazio na tela: nasce com
 * a pessoa que já estava escolhida e o rodízio com a fila de antes.
 */
function DestinoForm({ config, onChange }: { config: ConfigDoDestino; onChange: (c: ConfigDoAtribuir) => void }) {
  const t = useT();
  const { data: members, isLoading: carregandoMembros } = useAssignableMembers(true);

  // Objetos do fallback sempre com o TIPO do fallback: `{ ...config, fallback }`
  // com o literal solto alargava `modo` para `string` e o onChange recusava.
  const trocarFallback = (modoDoFallback: "fixo" | "rodizio") => {
    const pessoa = pessoaDaConfig(config);
    const fallback: ConfigDoDestino["fallback"] =
      modoDoFallback === "rodizio"
        ? { modo: "rodizio", fila: pessoa ? [{ user_id: pessoa, pausado: false }] : [] }
        : { modo: "fixo", user_id: pessoa };
    onChange({ ...config, fallback });
  };

  const alternar = (destino: (typeof DESTINOS_DO_ATRIBUIR)[number]) => {
    const ligado = config.destinos.includes(destino);
    // Pelo menos um destino: desligar o último deixaria a regra sem o que tentar,
    // e o schema da API recusa `destinos` vazio.
    if (ligado && config.destinos.length === 1) return;
    const proximos = ligado ? config.destinos.filter((d) => d !== destino) : [...config.destinos, destino];
    onChange({ ...config, destinos: DESTINOS_DO_ATRIBUIR.filter((d) => proximos.includes(d)) });
  };

  return (
    <div className="space-y-2">
      <ModoDoAtribuir modo="destino" onChange={(modo) => trocarModo(modo, config, onChange)} />
      <div className="space-y-1">
        <Label>{t("Destinos, na ordem em que são tentados")}</Label>
        <p className="text-xs text-muted-foreground">
          {t(
            "Quem recebe é o que o negócio já tem: o responsável do negócio e, se ele não houver, o dono da carteira do cliente. Uma regra só para toda a equipe — o pós-venda de quem vendeu.",
          )}
        </p>
        <ul className="space-y-1" data-testid="destinos-do-atribuir">
          {DESTINOS_DO_ATRIBUIR.map((destino, i) => (
            <li
              key={destino}
              className="flex items-center justify-between gap-3 rounded-md border p-3"
              data-testid="destino-do-atribuir"
            >
              <div className="space-y-0.5">
                <Label htmlFor={`atribuir-destino-${destino}`}>
                  {i + 1}. {destino === "responsavel_do_negocio" ? t("Responsável do negócio") : t("Dono da carteira do contato")}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {destino === "responsavel_do_negocio"
                    ? t("Quem está com o negócio hoje — no pós-venda, quem vendeu.")
                    : t("Quem cuida do cliente, mesmo quando o negócio está com outra pessoa.")}
                </p>
              </div>
              <Switch
                id={`atribuir-destino-${destino}`}
                checked={config.destinos.includes(destino)}
                disabled={config.destinos.includes(destino) && config.destinos.length === 1}
                onCheckedChange={() => alternar(destino)}
              />
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {t(
            "Quem não puder receber (saiu da equipe ou é só leitor) é pulado, e a regra segue para o próximo. A Atividade mostra qual destino decidiu.",
          )}
        </p>
      </div>
      <div className="space-y-1">
        <Label>{t("Se nenhum destino servir, atribuir a")}</Label>
        <p className="text-xs text-muted-foreground">
          {t("O fallback é obrigatório: é o que impede a regra de não atribuir e deixar o negócio sem dono em silêncio.")}
        </p>
        <Select
          value={config.fallback.modo}
          onValueChange={(v) => trocarFallback(v === "rodizio" ? "rodizio" : "fixo")}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fixo">{t("Uma pessoa fixa")}</SelectItem>
            <SelectItem value="rodizio">{t("Em rodízio entre estas pessoas")}</SelectItem>
          </SelectContent>
        </Select>
        {config.fallback.modo === "fixo" ? (
          <Select
            value={config.fallback.user_id}
            onValueChange={(v) => {
              const fallback: ConfigDoDestino["fallback"] = { modo: "fixo", user_id: v };
              onChange({ ...config, fallback });
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder={t("Escolha o atendente")} />
            </SelectTrigger>
            <SelectContent>
              {(members ?? []).map((m) => (
                <SelectItem key={m.user_id} value={m.user_id}>
                  {rotuloDoMembro(m, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <FilaDoRodizio
            fila={config.fallback.fila}
            members={members}
            carregandoMembros={carregandoMembros}
            doFallback
            onChange={(fila) => {
              const fallback: ConfigDoDestino["fallback"] = { modo: "rodizio", fila };
              onChange({ ...config, fallback });
            }}
          />
        )}
      </div>
      <OpcoesDePassagem
        config={config}
        onChange={(patch) => onChange({ ...config, ...patch })}
      />
    </div>
  );
}

function AssignOwnerForm({ config, onChange }: FormProps<ConfigDoAtribuir>) {
  const t = useT();
  const { data: members, isLoading: carregandoMembros } = useAssignableMembers(true);

  if (config.modo === "destino") {
    return <DestinoForm config={config} onChange={onChange} />;
  }

  if (config.modo === "rodizio") {
    return (
      <div className="space-y-2">
        <ModoDoAtribuir modo="rodizio" onChange={(modo) => trocarModo(modo, config, onChange)} />
        <FilaDoRodizio
          fila={config.fila}
          members={members}
          carregandoMembros={carregandoMembros}
          onChange={(fila) => onChange({ modo: "rodizio", fila })}
        />
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <ModoDoAtribuir modo="fixo" onChange={(modo) => trocarModo(modo, config, onChange)} />
      <div className="space-y-1">
        <Label>{t("Atendente")}</Label>
        <Select value={config.user_id} onValueChange={(v) => onChange({ ...config, user_id: v })}>
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha o atendente")} />
          </SelectTrigger>
          <SelectContent>
            {(members ?? []).map((m) => (
              <SelectItem key={m.user_id} value={m.user_id}>
                {rotuloDoMembro(m, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <OpcoesDePassagem config={config} onChange={(patch) => onChange({ ...config, ...patch })} />
    </div>
  );
}

/** A escolha entre pessoa fixa, rodízio e destino dinâmico. Trocar leva junto quem já estava escolhido. */
function ModoDoAtribuir({ modo, onChange }: { modo: ModoDaAtribuicao; onChange: (novo: ModoDaAtribuicao) => void }) {
  const t = useT();
  return (
    <div className="space-y-1">
      <Label>{t("Como atribuir")}</Label>
      <Select value={modo} onValueChange={(v) => v !== modo && onChange(v as ModoDaAtribuicao)}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="fixo">{t("Um atendente fixo")}</SelectItem>
          <SelectItem value="rodizio">{t("Em rodízio entre estas pessoas")}</SelectItem>
          <SelectItem value="destino">{t("Responsável do negócio ou dono da carteira")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
}

/**
 * `create_task` (#1540) — o formulário do lembrete que NÃO vira mensagem.
 *
 * Atribuição nominal (`dono_do_lead`) é o padrão e continua sendo a opção que o
 * operador mantém quando o dono do negócio muda; quem quiser fixar uma pessoa
 * escolhe na lista dos atendentes ativos (mesma lista do `assign_owner`).
 *
 * Em gatilho sem negócio essa opção some. A regra salva com ela continua a
 * mostrá-la, com o aviso, porque esconder a escolha gravada mentiria (#7581).
 */
function CreateTaskForm({
  config,
  onChange,
  triggerEvent,
}: FormProps<{
  titulo: string;
  vence_em_dias: number;
  atribuir_a: "dono_do_lead" | "dono_da_carteira" | { usuario_id: string };
  prioridade: string;
  anexar_a_pendente?: boolean;
}> & { triggerEvent?: string }) {
  const t = useT();
  const { data: members } = useAssignableMembers(true);
  const atribuido = typeof config.atribuir_a === "object" ? config.atribuir_a.usuario_id : config.atribuir_a;
  const semNegocio = gatilhoSemNegocio(triggerEvent);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="space-y-1 sm:col-span-2">
        <Label>{t("Título da tarefa")}</Label>
        <Input
          value={config.titulo}
          onChange={(e) => onChange({ ...config, titulo: e.target.value })}
          placeholder={t("Ligar para {{contact.name}} sobre {{lead.title}}")}
        />
      </div>
      <div className="space-y-1">
        <Label>{t("Vence em (dias)")}</Label>
        <Input
          type="number"
          min={0}
          max={365}
          value={config.vence_em_dias}
          onChange={(e) => onChange({ ...config, vence_em_dias: Number(e.target.value) })}
        />
      </div>
      <div className="space-y-1">
        <Label>{t("Prioridade")}</Label>
        <Select value={config.prioridade} onValueChange={(v) => onChange({ ...config, prioridade: v })}>
          <SelectTrigger>
            <SelectValue placeholder={t("Prioridade")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="low">{t("Baixa")}</SelectItem>
            <SelectItem value="medium">{t("Média")}</SelectItem>
            <SelectItem value="high">{t("Alta")}</SelectItem>
            <SelectItem value="urgent">{t("Urgente")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1 sm:col-span-2">
        <Label>{t("Atribuir a")}</Label>
        <Select
          value={atribuido}
          onValueChange={(v) =>
            onChange({
              ...config,
              atribuir_a: v === "dono_do_lead" || v === "dono_da_carteira" ? v : { usuario_id: v },
            })
          }
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Dono do negócio")} />
          </SelectTrigger>
          <SelectContent>
            {!semNegocio || atribuido === "dono_do_lead" ? (
              <SelectItem value="dono_do_lead">{t("Dono do negócio")}</SelectItem>
            ) : null}
            <SelectItem value="dono_da_carteira">{t("Dono da carteira do contato")}</SelectItem>
            {(members ?? []).map((m) => (
              <SelectItem key={m.user_id} value={m.user_id}>
                {rotuloDoMembro(m, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {semNegocio && atribuido === "dono_do_lead" ? (
          <p role="alert" className="text-xs text-destructive">
            {t("Este gatilho não traz um negócio, então a tarefa não seria criada. Escolha o dono da carteira do contato ou uma pessoa da equipe.")}
          </p>
        ) : null}
      </div>
      {/* #5357 — ligar só com `true`; desligar remove a chave para a regra
          antiga ficar byte a byte igual à de antes desta opção. */}
      <div className="flex items-center justify-between gap-3 rounded-md border p-3 sm:col-span-2">
        <div className="space-y-0.5">
          <Label>{t("Anexar à tarefa pendente do mesmo negócio")}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Padrão: cria uma tarefa nova mesmo que já exista uma pendente para o negócio. Ligue para acrescentar o título e a origem à pendente mais próxima de vencer.",
            )}
          </p>
        </div>
        <Switch
          checked={config.anexar_a_pendente === true}
          onCheckedChange={(v) => onChange({ ...config, anexar_a_pendente: v ? true : undefined })}
        />
      </div>
    </div>
  );
}

function CallWebhookForm({
  config,
  onChange,
}: FormProps<{ url: string; secret?: string; secret_enc?: string; include_owner?: boolean }>) {
  const t = useT();
  // O segredo é write-only: o servidor guarda cifrado (secret_enc) e nunca
  // devolve o valor. Digitar aqui envia `secret` novo; deixar em branco
  // preserva o secret_enc existente no round-trip do editor.
  const hasStoredSecret = Boolean(config.secret_enc) && !config.secret;
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label>{t("Endereço (URL)")}</Label>
        <Input
          type="url"
          value={config.url}
          onChange={(e) => onChange({ ...config, url: e.target.value })}
          placeholder="https://meusistema.com/webhook"
        />
      </div>
      <div className="space-y-1">
        <Label>{t("Segredo (opcional)")}</Label>
        <Input
          type="password"
          value={config.secret ?? ""}
          onChange={(e) => {
            const next = e.target.value;
            // Digitou algo novo → substitui; limpou → remove o guardado também.
            const { secret_enc: _enc, ...rest } = config;
            onChange(next ? { ...rest, secret: next } : { ...rest, secret: undefined });
          }}
          placeholder={hasStoredSecret ? t("•••••••• (definido — digite para trocar)") : t("uma senha só sua")}
        />
        <p className="text-xs text-muted-foreground">
          {hasStoredSecret
            ? t("Já existe um segredo guardado com segurança. Digitar aqui substitui; limpar remove.")
            : t("Se preencher, enviaremos uma assinatura para o outro sistema conferir que fomos nós.")}
        </p>
        {/* O guia de quem recebe (#1529). Pelo CAMINHO, em texto, e não link:
            numa instalação de marca própria um link para o repositório de
            origem apareceria para o cliente do revendedor — mesmo precedente
            do UpdatePanel, que aponta o CHANGELOG pelo nome do arquivo. */}
        <p className="text-xs text-muted-foreground">
          {t("Como o outro sistema confere a assinatura e reconhece reenvios: guia de integração em docs/integracao/webhooks-de-saida.md, na documentação do projeto.")}
        </p>
      </div>
      {/* Opt-in do responsável (#1612) — DESLIGADO é o padrão, e a frase diz o
          que muda no corpo: quem lê esta tela é justamente quem vai receber o
          POST. "Incluir" aqui é a mesma palavra do schema (`include_owner`),
          para o rótulo e o campo não parecerem coisas diferentes. */}
      <div className="flex items-center justify-between gap-3 rounded-md border p-3">
        <div className="space-y-0.5">
          <Label>{t("Incluir o responsável no corpo")}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Padrão: o aviso não diz quem atende. Ligue só se o outro sistema precisar do nome da equipe.",
            )}
          </p>
        </div>
        <Switch
          checked={config.include_owner === true}
          onCheckedChange={(v) => onChange({ ...config, include_owner: v ? true : undefined })}
        />
      </div>
    </div>
  );
}

/**
 * `start_message_flow` (#2647) — o seletor ganhou a SUPERFÍCIE do fluxo.
 *
 * O padrão é follow-up, que é o que toda regra já gravada aponta: mesma lista,
 * mesma rota e MESMO caminho de inscrição de antes. Escolher atendimento troca
 * a lista pela dos roteiros publicados (`?surface=atendimento`) e, na hora de
 * executar, a ação passa por `iniciarFluxoDeAtendimento` — a entrada da
 * palavra-gatilho e do roteador.
 *
 * Trocar de superfície LIMPA o fluxo escolhido: um id de follow-up não é um
 * roteiro, e a regra não pode ficar gravada apontando para o outro lado.
 */
function StartMessageFlowForm({
  config,
  onChange,
}: FormProps<{ flow_pointer_id: string; surface?: "followup" | "atendimento"; replace_live_flow?: boolean }>) {
  const t = useT();
  const superficie: "followup" | "atendimento" =
    config.surface === "atendimento" ? "atendimento" : "followup";
  const ehRoteiro = superficie === "atendimento";
  // O módulo é opcional por instalação (mesmo padrão do QueueTab): desligado, a
  // opção some — salvo numa regra que já a grava, para não esconder o que está salvo.
  const { activeOrg } = useAuth();
  const roteirosLigados = activeOrg?.modulos_ligados?.includes("fluxos_atendimento") === true;
  const { data, isLoading } = useQuery({
    // Mesma chave do hook de Follow-ups (com o recorte no fim, como ele faz):
    // a lista de follow-up continua a de sempre, e a dos roteiros fica separada.
    queryKey: ehRoteiro
      ? [...followupFlowsListQueryKey, "atendimento"]
      : followupFlowsListQueryKey,
    queryFn: async () => {
      const res = await apiClient.get<{ data: FollowupFlowPointerRow[] }>(
        ehRoteiro
          ? "/api/v1/ai/followup-flows?surface=atendimento"
          : "/api/v1/ai/followup-flows",
      );
      return res.data;
    },
  });
  const active = (data ?? []).filter((f) => f.status === "active");

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label>{t("Tipo de fluxo")}</Label>
        <Select
          value={superficie}
          onValueChange={(v) =>
            onChange({
              flow_pointer_id: "",
              surface: v === "atendimento" ? "atendimento" : "followup",
            })
          }
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="followup">{t("Follow-up")}</SelectItem>
            {roteirosLigados || ehRoteiro ? (
              <SelectItem value="atendimento">{t("Atendimento")}</SelectItem>
            ) : null}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{ehRoteiro ? t("Fluxo de atendimento") : t("Fluxo de follow-up")}</Label>
        <Select
          value={config.flow_pointer_id}
          onValueChange={(v) => onChange({ ...config, flow_pointer_id: v })}
          disabled={isLoading}
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Escolha um fluxo publicado")} />
          </SelectTrigger>
          <SelectContent>
            {active.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!isLoading && active.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {ehRoteiro
              ? t(
                  "Nenhum fluxo de atendimento ativo. Publique um em Fluxos de atendimento para usá-lo aqui.",
                )
              : t("Nenhum fluxo ativo. Publique um follow-up em Follow-ups para usá-lo aqui.")}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t("Só entram fluxos publicados e ativos.")}
          </p>
        )}
        {/* O roteiro não EMPURRA mensagem ao ser aberto: ele vale no próximo
            turno da conversa. Dizer isso aqui é o que evita quem liga a regra
            e espera sair uma mensagem na hora. */}
        {ehRoteiro ? (
          <p className="text-xs text-muted-foreground">
            {t(
              "O roteiro de atendimento acontece na conversa: a automação abre o atendimento e a primeira pergunta sai quando o cliente responder.",
            )}
          </p>
        ) : null}
        {/* Trocar de fluxo só existe no follow-up: o roteiro de atendimento tem a
            própria regra de um por contato. Um contato só anda em UM follow-up
            por vez; desligado, a regra perde para o fluxo que chegou antes — e
            quem acabou de pedir pode ficar sem a confirmação porque já estava
            num fluxo de remarketing. */}
        {!ehRoteiro ? (
          <div className="mt-2 flex items-center justify-between gap-3 rounded-md border p-3">
            <div className="space-y-0.5">
              <Label>{t("Tirar o contato de outro fluxo")}</Label>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Se o contato já estiver em outro fluxo, ele sai daquele e entra neste. Fluxo pausado por uma pessoa não é trocado.",
                )}
              </p>
            </div>
            <Switch
              checked={config.replace_live_flow === true}
              onCheckedChange={(v) => onChange({ ...config, replace_live_flow: v ? true : undefined })}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * `apply_task_plan` (#1752) — o seletor dos planos CADASTRADOS.
 *
 * A lista vem da MESMA rota que a tela Tarefas › Planos grava
 * (`settings/task-plans`), e é o motor quem a filtra: o que aparece aqui é
 * exatamente o que `lib/tarefas/plano.ts` aplicaria. Um `plano_id` escrito à
 * mão (regra criada pela API) morreria como `plano_nao_encontrado` em cada
 * disparo — o seletor existe para que isso só aconteça se o plano for apagado
 * DEPOIS de a regra estar pronta.
 */
function ApplyTaskPlanForm({ config, onChange }: FormProps<{ plano_id: string }>) {
  const t = useT();
  const { data, isLoading } = useQuery({
    queryKey: ["settings", "task-plans"],
    queryFn: async () =>
      (
        await apiClient.get<{ data: { planos: PlanoDeTarefas[] } }>(
          "/api/v1/settings/task-plans",
        )
      ).data,
  });
  const planos = data?.planos ?? [];

  return (
    <div className="space-y-1">
      <Label>{t("Plano de tarefa")}</Label>
      <Select
        value={config.plano_id}
        onValueChange={(v) => onChange({ plano_id: v })}
        disabled={isLoading}
      >
        <SelectTrigger>
          <SelectValue placeholder={t("Escolha um plano cadastrado")} />
        </SelectTrigger>
        <SelectContent>
          {planos.map((p) => (
            <SelectItem key={p.id} value={p.id}>
              {p.nome}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {/* Carregando não diz nada: a frase abaixo só é verdade quando a lista
          JÁ chegou, e um aviso de "nenhum plano" durante o carregamento ensina
          o operador a desistir antes de a resposta chegar. */}
      {isLoading ? null : planos.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("Nenhum plano cadastrado ainda. Cadastre em Tarefas › Planos.")}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t(
            "Cada aplicação cria as tarefas do plano na ordem e não duplica — a marca da aplicação é a prova.",
          )}
        </p>
      )}
    </div>
  );
}

/**
 * `set_lead_date_field` (#3727) — a data do comparecimento vai para um campo de
 * DATA do negócio, e quem conta os dias é o gatilho de data do funil (#989).
 *
 * As duas escolhas são as MESMAS do `trigger_config` daquele gatilho — funil e
 * chave do campo —, e a lista de campos é a `camposDeDataDoNegocio`, nunca
 * `camposDoFunil`: campo de data do CONTATO mora em `contacts.custom_fields` e a
 * varredura só lê o negócio, então oferecê-lo aqui gravaria num lugar que
 * ninguém consulta (a recusa do servidor diria o mesmo, depois do save).
 *
 * A frase de baixo é o que o operador precisa saber e o formulário não pode
 * dizer sozinho: o PRAZO não mora aqui. Quem escreve N é a regra de data, com N
 * NEGATIVO para "depois" — e é isso que faz um único campo servir à manutenção
 * de 4 meses e à de 6.
 */
function SetLeadDateFieldForm({
  config,
  onChange,
}: FormProps<{ pipeline_id: string; campo: string }>) {
  const t = useT();
  const { data: pipelinesRes, isLoading } = usePipelines();
  const pipelines = pipelinesRes?.data ?? [];
  const funil = pipelines.find((p) => p.id === config.pipeline_id) ?? null;
  const campos = camposDeDataDoNegocio(funil?.settings ?? null);

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="space-y-1">
        <Label>{t("Funil")}</Label>
        <Select
          value={config.pipeline_id}
          onValueChange={(v) => onChange({ pipeline_id: v, campo: "" })}
          disabled={isLoading}
        >
          <SelectTrigger aria-label={t("Funil")}>
            <SelectValue placeholder={t("Escolha o funil")} />
          </SelectTrigger>
          <SelectContent>
            {pipelines.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>{t("Campo de data")}</Label>
        <Select
          value={config.campo}
          onValueChange={(v) => onChange({ ...config, campo: v })}
          disabled={!config.pipeline_id}
        >
          <SelectTrigger aria-label={t("Campo de data")}>
            <SelectValue
              placeholder={config.pipeline_id ? t("Escolha o campo") : t("Escolha o funil primeiro")}
            />
          </SelectTrigger>
          <SelectContent>
            {campos.map((campo) => (
              <SelectItem key={campo.key} value={campo.key}>
                {campo.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        {t(
          "Grava a data do atendimento neste campo. Quem conta os dias é a regra “Quando faltarem N dias para uma data do funil”, com N negativo para agir depois do atendimento.",
        )}
      </p>
      {config.pipeline_id && campos.length === 0 ? (
        <p role="alert" className="text-xs text-destructive sm:col-span-2">
          {t("Este funil não tem campo de data do negócio. Crie um nas configurações do funil para usar esta ação.")}
        </p>
      ) : null}
    </div>
  );
}

/**
 * `notify_team` (#2642) — o formulário do aviso que NUNCA vai para o lead.
 *
 * Depois do recorte do PR #2834 não há escolha nenhuma aqui: o resumo vai para
 * o WhatsApp que o ADMIN cadastrou em Avisos, e o corpo é montado no disparo
 * só com dado de forma fixa e o atalho para a ficha. O formulário NÃO
 * oferece destino colado, pessoa nem texto — um campo de texto seria um
 * template, que é exatamente o defeito do aviso de caso que esta ação fecha, e
 * "quem recebe" virou pergunta sem resposta útil (o destino é o da empresa).
 *
 * O e-mail para uma pessoa da equipe mora no `send_email`, no destinatário
 * "E-mail de uma pessoa da equipe".
 */
function NotifyTeamForm() {
  const t = useT();
  return (
    <div className="space-y-1">
      <Label>{t("WhatsApp da equipe")}</Label>
      <p className="text-xs text-muted-foreground">
        {t("Vai para o WhatsApp cadastrado em Avisos.")}{" "}
        {t(
          "O resumo leva o nome da regra, o cliente, o telefone, o valor, a pontuação e um atalho para o negócio no CRM (quando a instalação tem endereço público). O que foi conversado com o cliente não vai na mensagem.",
        )}
      </p>
    </div>
  );
}

/**
 * `archive_conversation` (#5619) — o formulário que NÃO tem campo.
 *
 * A ação não escolhe destino, motivo nem texto: ela arquiva a conversa do
 * contato do evento, pelo mesmo caminho do botão Arquivar. O texto existe para
 * dizer o que muda (a conversa sai da Fila e de Todas) e o que NÃO muda (o
 * card do funil), que foi o cuidado pedido na proposta original.
 */
function ArchiveConversationForm() {
  const t = useT();
  return (
    <div className="space-y-1">
      <Label>{t("Arquivar a conversa do cliente")}</Label>
      <p className="text-xs text-muted-foreground">
        {t(
          "A conversa do contato vai para Arquivadas e sai da Fila e de Todas. A etapa do negócio não muda. Se o cliente escrever de novo, a conversa volta.",
        )}
      </p>
    </div>
  );
}

/**
 * `define_sector` (#3881) — a regra classifica a conversa num SETOR.
 *
 * A lista vem de `/api/v1/attendants/sectors` (o mesmo leitor da aba Equipe:
 * uma pergunta, um dono). Módulo `setores` desligado ⇒ a rota responde 404 e a
 * tela diz isso, em vez de oferecer uma escolha que não existe na instalação.
 *
 * A caixa de sobrescrita nasce DESMARCADA e o texto diz o que ela faz: sem ela,
 * a regra só classifica conversa sem setor ou conversa que a própria automação
 * classificou. É a precedência do trabalho manual, dita na tela de quem monta a
 * regra — não escondida no executor.
 */
function DefineSectorForm({
  config,
  onChange,
}: FormProps<{ sector_id: string; sobrescrever_setor_manual?: boolean }>) {
  const t = useT();
  const setores = useSectors();
  const lista = setores.data?.data ?? [];

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label>{t("Setor da conversa")}</Label>
        {setores.isError ? (
          <p className="text-xs text-muted-foreground">
            {t("Os setores de atendimento não estão disponíveis nesta instalação.")}
          </p>
        ) : (
          <Select
            value={config.sector_id || undefined}
            onValueChange={(v) => onChange({ ...config, sector_id: v })}
          >
            <SelectTrigger>
              <SelectValue placeholder={t("Escolha o setor")} />
            </SelectTrigger>
            <SelectContent>
              {lista.map((setor) => (
                <SelectItem key={setor.id} value={setor.id}>
                  {setor.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <p className="text-xs text-muted-foreground">
          {t(
            "A conversa passa a ser distribuída para quem atende este setor. Se ela já tiver dono, continua com ele.",
          )}
        </p>
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-0.5">
          <Label>{t("Sobrescrever o setor escolhido por uma pessoa")}</Label>
          <p className="text-xs text-muted-foreground">
            {t(
              "Desligado, a regra só classifica conversa sem setor ou que ela mesma classificou antes.",
            )}
          </p>
        </div>
        <Switch
          checked={config.sobrescrever_setor_manual === true}
          onCheckedChange={(v) =>
            onChange({ ...config, sobrescrever_setor_manual: v ? true : undefined })
          }
        />
      </div>
    </div>
  );
}

/** Valor do seletor que quer dizer "qualquer número" (o Select não aceita `""`). */
const QUALQUER_NUMERO = "__qualquer__";

/**
 * `request_satisfaction` — pede a nota de 1 a 5 na conversa do contato.
 *
 * Dois campos, os dois opcionais: a PERGUNTA (vazia = a da empresa, em
 * Configurações › Atendimento) e o NÚMERO cuja conversa recebe a pergunta
 * (vazio = a conversa mais recente de qualquer número). Campo vazio sai do
 * `config` em vez de ir como `""`: o schema da API recusa pergunta vazia.
 */
function RequestSatisfactionForm({
  config,
  onChange,
}: FormProps<{ pergunta?: string; channel_session_id?: string }>) {
  const t = useT();
  const { data: sessions } = useChannelSessions();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const perguntaId = React.useId();
  const pipeline = useDefaultPipeline(true);
  const atalhos = atalhosDaAutomacao(pipeline.data?.pipeline.settings ?? null, t);
  const pergunta = config.pergunta ?? "";

  const comPergunta = (texto: string) => {
    const { pergunta: _anterior, ...resto } = config;
    onChange(texto.trim() ? { ...resto, pergunta: texto } : resto);
  };

  const insertVar = (token: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? pergunta.length;
    const end = el?.selectionEnd ?? pergunta.length;
    comPergunta(pergunta.slice(0, start) + token + pergunta.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={perguntaId}>{t("Pergunta (deixe vazio para usar a da empresa)")}</Label>
          <SeletorDeVariavel fonte="automacao" onInserir={insertVar} extras={atalhos} />
        </div>
        <Textarea
          id={perguntaId}
          ref={textareaRef}
          rows={3}
          maxLength={500}
          value={pergunta}
          onChange={(e) => comPergunta(e.target.value)}
          placeholder={t("De 1 a 5, como foi o seu atendimento? Responda só com o número.")}
        />
        <PreviaComValores texto={pergunta} fonte="automacao" />
      </div>
      <div className="space-y-1">
        <Label>{t("Número de WhatsApp da conversa")}</Label>
        <Select
          value={config.channel_session_id || QUALQUER_NUMERO}
          onValueChange={(v) => {
            const { channel_session_id: _anterior, ...resto } = config;
            onChange(v === QUALQUER_NUMERO ? resto : { ...resto, channel_session_id: v });
          }}
        >
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={QUALQUER_NUMERO}>{t("A conversa mais recente, de qualquer número")}</SelectItem>
            {(sessions ?? []).map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {channelLabel(s)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {t(
            "A pergunta vai para a conversa mais recente do cliente (no número escolhido, quando houver um). A resposta de 1 a 5 vira a nota e dispara as automações do gatilho de nota. Fora da janela de envio do número, a pergunta espera a próxima abertura.",
          )}
        </p>
      </div>
    </div>
  );
}

/**
 * #5932 — a mensagem privada para quem comentou.
 *
 * As variáveis oferecidas são SÓ as que o evento do comentário hidrata: o
 * contato. O negócio do funil não entra no contexto deste gatilho, e prometer
 * `{{lead.*}}` aqui mandaria uma DM com a frase pela metade (ou vazia). A
 * prévia usa o MESMO `renderTemplate` da execução, com o mesmo `quandoVazio`,
 * e um exemplo sem negócio: o que ela mostra é o que sairia.
 */
const EXEMPLO_DA_RESPOSTA_PRIVADA = {
  nome: "Ana Souza",
  saudacao: "Boa tarde",
  telefone: "+5511999998888",
  email: "ana@exemplo.com",
  contact: { name: "Ana Souza" },
};

function ReplyPrivateCommentForm({
  config,
  onChange,
  triggerEvent,
}: FormProps<{ template: string }> & { triggerEvent?: string }) {
  const t = useT();
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);

  const insertVar = (token: string) => {
    const el = textareaRef.current;
    const current = config.template;
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const next = current.slice(0, start) + token + current.slice(end);
    onChange({ ...config, template: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const soVariaveisDoComentario = (chave: string) =>
    chave === "nome" ||
    chave === "primeiro_nome" ||
    chave === "saudacao" ||
    chave === "telefone" ||
    chave === "email" ||
    // O curinga continua aparecendo como DICA de como escrever `{{contact.x}}`;
    // ele não é item de inserir (a marcação com `*` iria literal).
    chave === "contact.*";

  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <Label>{t("Mensagem privada")}</Label>
          <SeletorDeVariavel
            fonte="automacao"
            onInserir={insertVar}
            filtrar={soVariaveisDoComentario}
          />
        </div>
        <Textarea
          ref={textareaRef}
          rows={4}
          value={config.template}
          onChange={(e) => onChange({ ...config, template: e.target.value })}
          placeholder={t("Oi {{primeiro_nome}}, mandei o link no seu direct.")}
        />
        <PreviaComValores
          texto={config.template}
          fonte="automacao"
          contexto={EXEMPLO_DA_RESPOSTA_PRIVADA}
          quandoVazio="vazio"
        />
        <p className="text-xs text-muted-foreground">
          {t(
            "Vai como mensagem direta para quem comentou, pela conta do Instagram que recebeu o comentário. O Instagram aceita uma resposta privada por comentário, em até 7 dias. Não é resposta pública no post.",
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            "Aqui só existem as variáveis do contato: o negócio do funil não é carregado no gatilho de comentário.",
          )}
        </p>
      </div>
      {triggerEvent !== undefined && triggerEvent !== GATILHO_DA_RESPOSTA_PRIVADA ? (
        <p role="alert" className="text-xs text-destructive">
          {t("Esta ação só existe no gatilho de comentário do Instagram. Troque o gatilho ou retire a ação.")}
        </p>
      ) : null}
    </div>
  );
}

export function ActionConfigForm({
  action,
  onChange,
  triggerEvent,
}: {
  action: ActionItem;
  onChange: (next: ActionItem) => void;
  /** O gatilho da regra em edição: recorta a resposta privada (#5932) e o responsável da tarefa (#7581). */
  triggerEvent?: string;
}) {
  switch (action.type) {
    case "create_or_move_lead":
      return (
        <CreateOrMoveLeadForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "send_whatsapp_message":
      return (
        <SendWhatsappForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "send_email":
      return (
        <SendEmailForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "send_ai_message":
      return (
        <SendAiMessageForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "add_tag":
      return (
        <AddTagForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "remove_tag":
      return (
        <AddTagForm
          tirar
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "assign_owner":
      return (
        <AssignOwnerForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "call_webhook":
      return (
        <CallWebhookForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "start_message_flow":
      return (
        <StartMessageFlowForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "create_task":
      return (
        <CreateTaskForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
          triggerEvent={triggerEvent}
        />
      );
    case "apply_task_plan":
      return (
        <ApplyTaskPlanForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "set_lead_date_field":
      return (
        <SetLeadDateFieldForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "notify_team":
      return <NotifyTeamForm />;
    case "define_sector":
      return (
        <DefineSectorForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "request_satisfaction":
      return (
        <RequestSatisfactionForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
        />
      );
    case "archive_conversation":
      return <ArchiveConversationForm />;
    case "reply_private_comment":
      return (
        <ReplyPrivateCommentForm
          config={action.config}
          onChange={(config) => onChange({ type: action.type, config })}
          triggerEvent={triggerEvent}
        />
      );
  }
}

"use client";

import { useState } from "react";

import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { ApiError } from "@/lib/api/types";
import type { FlowGraph } from "@/lib/followup/graph-schema";
import type { PublishValidationError } from "@/lib/followup/validate-publish";
import { useT } from "@/hooks/i18n/useT";
import {
  useDisableFollowupFlow,
  usePublishFollowupFlow,
  useRollbackFollowupFlow,
  useSaveFollowupFlowDraft,
  useRenameFollowupFlow,
  useUpdateCategoriaDoFluxo,
  useUpdateHandoffPolicy,
  useUpdateSendWhenAssigned,
  type FollowupFlowDetailRow,
} from "@/hooks/followup/useFollowupFlow";
import { Trash, TreeStructure } from "@/lib/ui/icons";
import { FlowStatusBadge } from "../../_components/FlowStatusBadge";
import { DeleteFollowupFlowButton } from "../../_components/DeleteFollowupFlowButton";
import { NomeCanvas } from "@/components/visual/NomeCanvas";
import { TriggerConfigControl } from "./TriggerConfigControl";
import { AvisosDeConexao } from "./AvisosDeConexao";
import { MaisAcoesDoCanvas, useDesktopDoCanvas } from "@/components/visual/MaisAcoesDoCanvas";
import { BotaoEstiloConexao } from "@/components/visual/BotaoEstiloConexao";
import type { EstiloConexao } from "@/lib/visual/estilo-conexao";

interface Props {
  flowId: string;
  flow: FollowupFlowDetailRow;
  graph: FlowGraph;
  dirty: boolean;
  selection: "node" | "edge" | null;
  onDeleteSelection: () => void;
  versaoDoGrafo?: string;
  onSaved: (graph: FlowGraph, versao?: string) => void;
  onPublishErrors: (errorsByNode: Record<string, string[]>) => void;
  onPublishSuccess: () => void;
  onAutoFit?: () => void;
  canAutoFit?: boolean;
  estiloConexao?: EstiloConexao;
  onAlternarEstiloConexao?: () => void;
}

const HANDOFF_LABEL: Record<FollowupFlowDetailRow["handoff_policy"], string> = {
  pause: "Pausar durante handoff",
  cancel: "Cancelar durante handoff",
  allow: "Permitir durante handoff",
};

const CATEGORIA_LABEL: Record<"marketing" | "servico", string> = {
  marketing: "Marketing (ofertas e promoções)",
  servico: "Serviço (confirmações e lembretes)",
};

function NomeDoFollowup({ flowId, nome, voltarPara }: { flowId: string; nome: string; voltarPara: string }) {
  const t = useT();
  const [rascunho, setRascunho] = useState(nome);
  const renomear = useRenameFollowupFlow();
  function concluir(valor: string) {
    const proximo = valor.trim();
    if (!proximo || proximo === nome) { setRascunho(nome); return; }
    renomear.mutate({ id: flowId, name: proximo }, {
      onError: (erro) => { setRascunho(nome); showApiError(erro); },
    });
  }
  return <NomeCanvas nome={rascunho} aoMudar={setRascunho} aoConcluir={concluir}
    descricao={t("Nome do fluxo")} placeholder={t("Novo fluxo")} voltarPara={voltarPara} maxLength={80} />;
}

export function PublishBar({
  flowId,
  flow,
  graph,
  dirty,
  selection,
  onDeleteSelection,
  versaoDoGrafo,
  onSaved,
  onPublishErrors,
  onPublishSuccess,
  onAutoFit,
  canAutoFit = false,
  estiloConexao = "angular",
  onAlternarEstiloConexao,
}: Props) {
  const t = useT();
  const [openDeleteSelection, setOpenDeleteSelection] = useState(false);
  const save = useSaveFollowupFlowDraft(flowId, versaoDoGrafo);
  const publish = usePublishFollowupFlow(flowId);
  const disable = useDisableFollowupFlow(flowId);
  const rollback = useRollbackFollowupFlow(flowId);
  const handoffPolicy = useUpdateHandoffPolicy(flowId);
  const categoriaDoFluxo = useUpdateCategoriaDoFluxo(flowId);
  const sendWhenAssigned = useUpdateSendWhenAssigned(flowId);
  const desktop = useDesktopDoCanvas();
  const deRoteiro = flow.surface === "atendimento";

  const onSave = () => {
    save.mutate(graph, { onSuccess: (salvo) => onSaved(graph, salvo?.updated_at) });
  };

  const onPublish = async () => {
    let versaoSalva: string | undefined;
    try {
      const salvo = await save.mutateAsync(graph);
      versaoSalva = versaoDoGrafo ? salvo?.updated_at : undefined;
      onSaved(graph, salvo?.updated_at);
    } catch {
      return; // save's own onError already toasted — don't attempt publish on a failed save
    }

    publish.mutate(versaoSalva, {
      onSuccess: () => onPublishSuccess(),
      onError: (err) => {
        if (err instanceof ApiError && err.code === "validation_failed") {
          const errors = (err.details?.errors as PublishValidationError[] | undefined) ?? [];
          const byNode: Record<string, string[]> = {};
          const flowLevel: string[] = [];
          for (const e of errors) {
            if (e.node_id) (byNode[e.node_id] ??= []).push(e.message);
            else flowLevel.push(e.message);
          }
          onPublishErrors(byNode);
          toast.error(t("Fluxo reprovado na validação — corrija os nós destacados."), {
            description: flowLevel.length > 0 ? flowLevel.join(" ") : undefined,
          });
          return;
        }
        showApiError(err);
      },
    });
  };

  const onDisable = () => disable.mutate();

  const canRollback = flow.versions_count > 1 && flow.previous_version_id !== null;
  const onRollback = () => {
    if (!flow.previous_version_id) return;
    rollback.mutate(flow.previous_version_id);
  };

  const busy =
    save.isPending || publish.isPending || disable.isPending || rollback.isPending;
  const busyDaOpcao = busy || sendWhenAssigned.isPending;

  const opcoesDoFluxo = (
    <>
      {/* O roteiro de atendimento começa por palavra-gatilho ou roteador (no
          Início do grafo) e encerra quando um humano assume (0397): o gatilho
          de relógio e a política de handoff do follow-up não valem para ele —
          na prova do #1130 esta barra aparecia igual e confundia. */}
      {!deRoteiro && <TriggerConfigControl flowId={flowId} triggerConfig={flow.trigger_config} />}

      {/* #6433 — Marketing ou Serviço: o contato que pediu «não quer ofertas»
          para de receber fluxos de Marketing e continua recebendo os de
          Serviço. Sem marcação, vale Marketing (o padrão seguro). */}
      {!deRoteiro && (
        <Select
          value={flow.categoria ?? "marketing"}
          onValueChange={(v) => categoriaDoFluxo.mutate(v as "marketing" | "servico")}
        >
          <SelectTrigger
            className="w-56 bg-surface shadow-xs"
            aria-label={t("Categoria do fluxo")}
            data-testid="flow-category"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(CATEGORIA_LABEL) as Array<keyof typeof CATEGORIA_LABEL>).map((k) => (
              <SelectItem key={k} value={k}>
                {t(CATEGORIA_LABEL[k])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {!deRoteiro && (
        <Select value={flow.handoff_policy} onValueChange={(v) => handoffPolicy.mutate(v as FollowupFlowDetailRow["handoff_policy"])}>
          <SelectTrigger className="w-56 bg-surface shadow-xs" aria-label={t("Política de handoff")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(HANDOFF_LABEL) as Array<keyof typeof HANDOFF_LABEL>).map((k) => (
              <SelectItem key={k} value={k}>
                {t(HANDOFF_LABEL[k])}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}

      {/* #3974 — a opção do FLUXO, ao lado da política de handoff: o que muda
          é o follow-up PROGRAMADO poder sair com uma pessoa dona da conversa.
          A política de handoff continua valendo para a IA responder. */}
      {!deRoteiro && (
        <label
          className="flex items-center gap-2 text-xs text-text"
          title={t(
            "Os passos de texto deste fluxo saem mesmo quando um atendente é o dono da conversa. A IA continua calada nessa conversa, e contatos com opt-out, bloqueados ou fora da janela de envio não recebem.",
          )}
        >
          <Switch
            checked={flow.send_when_assigned === true}
            onCheckedChange={(v) => sendWhenAssigned.mutate(v)}
            disabled={busyDaOpcao}
            aria-label={t("Enviar mesmo com a conversa atribuída a uma pessoa")}
            data-testid="send-when-assigned"
          />
          <span>{t("Enviar com a conversa atribuída")}</span>
        </label>
      )}
    </>
  );

  return (
    <div className="flex w-full flex-col items-start gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1">
        <NomeDoFollowup key={flow.name} flowId={flowId} nome={flow.name} voltarPara={deRoteiro ? "/app/ai/atendimento" : "/app/ai/followups"} />
        <FlowStatusBadge status={flow.status} />
        {dirty && (
          <Badge variant="warning" data-testid="dirty-indicator">
            {t("Alterações não salvas")}
          </Badge>
        )}
        <AvisosDeConexao graph={graph} />
      </div>

      <div className="flex max-w-full flex-wrap items-center gap-2 py-1">
        {desktop && opcoesDoFluxo}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="bg-surface shadow-xs"
          disabled={!dirty || busy}
          onClick={onSave}
        >
          {save.isPending ? t("Salvando…") : t("Salvar")}
        </Button>
        <Button type="button" size="sm" disabled={busy} onClick={onPublish} data-testid="publish-button">
          {publish.isPending ? t("Publicando…") : t("Publicar")}
        </Button>
        {onAlternarEstiloConexao && <BotaoEstiloConexao estilo={estiloConexao} onClick={onAlternarEstiloConexao} />}
        <MaisAcoesDoCanvas desktop={desktop}>
          {!desktop && opcoesDoFluxo}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-surface shadow-xs"
            disabled={busy || flow.status === "disabled"}
            onClick={onDisable}
          >
            {t("Desativar")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="bg-surface shadow-xs"
            disabled={busy || !canRollback}
            onClick={onRollback}
            data-testid="rollback-button"
          >
            {t("Rollback")}
          </Button>
          <span className="inline-flex items-center gap-2">
          {onAutoFit && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="bg-surface shadow-xs"
              disabled={!canAutoFit}
              onClick={onAutoFit}
              data-testid="auto-fit-flow"
            >
              <TreeStructure size={14} aria-hidden className="mr-1" />
              {t("Organizar")}
            </Button>
          )}
          {selection ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="bg-surface text-destructive shadow-xs"
                data-testid="delete-selection"
                onClick={() => setOpenDeleteSelection(true)}
              >
                <Trash size={14} aria-hidden className="mr-1" />
                {selection === "node" ? t("Excluir nó") : t("Excluir aresta")}
              </Button>
              <AlertDialog open={openDeleteSelection} onOpenChange={setOpenDeleteSelection}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {selection === "node" ? t("Excluir este nó?") : t("Excluir esta aresta?")}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {selection === "node"
                        ? t("Este nó e as arestas ligadas a ele são apagados. Não é possível desfazer.")
                        : t("A aresta entre os dois nós é apagada. Não é possível desfazer.")}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                    <AlertDialogAction
                      onClick={(e) => {
                        e.preventDefault();
                        setOpenDeleteSelection(false);
                        onDeleteSelection();
                      }}
                    >
                      {t("Excluir")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </>
          ) : (
            <span className="inline-flex rounded-sm bg-surface shadow-xs">
              <DeleteFollowupFlowButton
                flowId={flowId}
                flowName={flow.name}
                redirectToList
                listHref={deRoteiro ? "/app/ai/atendimento" : "/app/ai/followups"}
              />
            </span>
          )}
          </span>
        </MaisAcoesDoCanvas>
      </div>
    </div>
  );
}

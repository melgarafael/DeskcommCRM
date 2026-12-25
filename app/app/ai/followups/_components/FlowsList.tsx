"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

import { useT } from "@/hooks/i18n/useT";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FlowArrow, Plus, Sparkle, UploadSimple } from "@/lib/ui/icons";
import { useFollowupFlows, type FollowupFlowPointerRow } from "@/hooks/followup/useFollowupFlows";
import type { FollowupFlowSurface } from "@/lib/followup/api-schemas";
import { filtrarFluxos, type FiltroDeStatusDoFluxo } from "@/lib/followup/filtrar-fluxos";
import { ROTULO_DO_GATILHO, tipoDoGatilhoNaLista } from "@/lib/followup/rotulo-do-gatilho";
import { cn } from "@/lib/utils";
import { DeleteFollowupFlowButton } from "./DeleteFollowupFlowButton";
import { DuplicateFollowupFlowButton } from "./DuplicateFollowupFlowButton";
import { ExportFollowupFlowButton } from "./ExportFollowupFlowButton";
import { FlowsListFilters } from "./FlowsListFilters";
import { FlowStatusBadge } from "./FlowStatusBadge";
import { ImportFlowDialog } from "./ImportFlowDialog";
import { ModelosDialog } from "./ModelosDialog";
import { NewFlowDialog } from "./NewFlowDialog";
import { RenameFollowupFlowButton } from "./RenameFollowupFlowButton";

interface Props {
  initialData: FollowupFlowPointerRow[];
  canWrite: boolean;
  /** Recorte por superfície. Ausente = todos (comportamento atual). */
  surface?: FollowupFlowSurface;
}

function formatUpdatedAt(iso: string, idioma: string): string {
  return new Date(iso).toLocaleDateString(idioma, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/**
 * A política de handoff em palavra de gente, para o cartão da lista (#3104).
 *
 * A coluna mostrava o valor CRU do banco (`pause`, `cancel`, `allow`) ao lado
 * de «Handoff» — com o perfil em espanhol, «Transferencia: pause». O `value`
 * gravado continua o mesmo; o seletor da barra de publicação mantém as frases
 * longas dele («Pausar durante handoff»), porque ali há espaço para explicar.
 */
const HANDOFF_EM_PALAVRA: Record<string, string> = {
  pause: "Pausar",
  cancel: "Cancelar",
  allow: "Permitir",
};

function CorpoDoCartao({ href, children }: { href: string | null; children: ReactNode }) {
  const className = "flex flex-1 flex-col gap-3";
  if (href === null) return <div className={className}>{children}</div>;
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  );
}

export function FlowsList({ initialData, canWrite, surface }: Props) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const { data } = useFollowupFlows({ initialData, ...(surface ? { surface } : {}) });
  const [dialogOpen, setDialogOpen] = useState(false);
  const [modelosOpen, setModelosOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [status, setStatus] = useState<FiltroDeStatusDoFluxo>("all");
  const [query, setQuery] = useState("");
  const deAtendimento = surface === "atendimento";

  const flows = useMemo(() => data ?? [], [data]);
  // #4593: o casamento do termo e do status é de `lib/followup/filtrar-fluxos.ts`,
  // fora do componente e testável sem DOM. Os modelos continuam conferindo os
  // nomes da lista INTEIRA: um nome escondido pela busca segue ocupado.
  //
  // Em Follow-ups o termo casa também com o GATILHO, no rótulo do seletor da
  // tela de edição — em português e no idioma ativo. Nos fluxos de atendimento
  // o gatilho não arma nada (é sempre o padrão), e entrar com ele faria
  // «manual» achar a lista inteira.
  const filtered = useMemo(
    () =>
      filtrarFluxos(flows, {
        busca: query,
        status,
        ...(deAtendimento
          ? {}
          : {
              textosExtras: (flow: FollowupFlowPointerRow) => {
                const tipo = tipoDoGatilhoNaLista(flow.trigger_kind);
                // Índice na tabela fechada (e não `t(variavel)`): o guarda de
                // i18n confere que todo valor dela tem espanhol.
                return tipo ? [ROTULO_DO_GATILHO[tipo], t(ROTULO_DO_GATILHO[tipo])] : [];
              },
            }),
      }),
    [flows, query, status, deAtendimento, t],
  );
  // Cada superfície tem a SUA rota de editor: abrir um fluxo de atendimento não
  // pode jogar o usuário na lista de Follow-ups.
  const baseHref = deAtendimento ? "/app/ai/atendimento" : "/app/ai/followups";

  // ⚠️ "Começar de um modelo" vem ANTES de "Novo fluxo", e na tela vazia é o
  // botão cheio. Quem chega aqui numa instalação nova não sabe o que é nó, ramo
  // ou prazo de graça — mandá-lo para uma tela em branco é o caminho mais curto
  // para a clínica nunca ter follow-up nenhum. Desenhar do zero continua a um
  // clique, para quem já sabe o que quer.
  const modelosButton = (
    <Button onClick={() => setModelosOpen(true)} className="w-full sm:w-auto">
      <Sparkle size={14} aria-hidden className="mr-2" /> {t("Começar de um modelo")}
    </Button>
  );

  const newFlowButton = (
    <Button
      onClick={() => setDialogOpen(true)}
      variant={deAtendimento ? "default" : "outline"}
      className="w-full sm:w-auto"
    >
      <Plus size={14} aria-hidden className="mr-2" />
      {deAtendimento ? t("Novo fluxo de atendimento") : t("Novo fluxo")}
    </Button>
  );

  // Importar fica ao lado de "Novo fluxo", sempre como botão secundário: é o
  // caminho de quem JÁ tem um fluxo pronto (exportado aqui ou em outra conta).
  const importButton = (
    <Button
      onClick={() => setImportOpen(true)}
      variant="outline"
      className="w-full sm:w-auto"
      data-testid="import-followup-flow"
    >
      <UploadSimple size={14} aria-hidden className="mr-2" /> {t("Importar fluxo")}
    </Button>
  );

  const dialogos = canWrite && (
    <>
      <NewFlowDialog open={dialogOpen} onOpenChange={setDialogOpen} surface={surface} />
      <ImportFlowDialog open={importOpen} onOpenChange={setImportOpen} baseHref={baseHref} />
      {!deAtendimento && (
        <ModelosDialog
          open={modelosOpen}
          onOpenChange={setModelosOpen}
          nomesExistentes={flows.map((f) => f.name)}
        />
      )}
    </>
  );

  if (flows.length === 0) {
    return (
      <>
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <FlowArrow size={36} aria-hidden className="text-text-muted" />
          <h2 className="font-medium">
            {deAtendimento ? t("Nenhum fluxo de atendimento ainda") : t("Nenhum fluxo de follow-up ainda")}
          </h2>
          <p className="max-w-sm text-sm text-text-muted">
            {deAtendimento
              ? t(
                  "Os fluxos de atendimento cadastram as perguntas que a IA faz durante a conversa e o que acontece ao concluir — os dados ficam guardados por cliente.",
                )
              : t(
                  "Follow-ups reengajam contatos após silêncio, mudança de etapa, uma regra em Webhooks ou a resposta do contato — sem depender de alguém lembrar de mandar mensagem.",
                )}
          </p>
          {canWrite && (
            <div className="mt-1 flex flex-col items-center gap-2 sm:flex-row">
              {!deAtendimento && modelosButton}
              {newFlowButton}
              {importButton}
            </div>
          )}
        </Card>
        {dialogos}
      </>
    );
  }

  // Os diálogos ficam no MESMO lugar da árvore nos dois ramos — segundo filho do fragmento.
  // Dentro da <div> deste ramo, a primeira importação (a lista vai de 0 para 1) remontava o diálogo e o
  // resultado sumia: o que resolver antes de publicar e o link « Abrir o fluxo » nunca apareciam.
  return (
    <>
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <FlowsListFilters
          status={status}
          onStatusChange={setStatus}
          query={query}
          onQueryChange={setQuery}
          buscaPeloGatilho={!deAtendimento}
        />
        {canWrite && (
          <div className="flex flex-col gap-2 sm:flex-row">
            {!deAtendimento && modelosButton}
            {newFlowButton}
            {importButton}
          </div>
        )}
      </div>

      {filtered.length === 0 && (
        <Card className="p-8 text-center text-sm text-text-muted">
          {t("Nenhum fluxo corresponde aos filtros atuais.")}
        </Card>
      )}

      <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {filtered.map((flow) => (
          <li key={flow.id}>
            <Card
              className={cn(
                "flex h-full flex-col gap-3 p-4",
                canWrite && "transition-colors hover:border-accent-400",
              )}
            >
              <CorpoDoCartao href={canWrite ? `${baseHref}/${flow.id}` : null}>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 flex-1 truncate font-medium" title={flow.name}>
                    {flow.name}
                  </h3>
                  <FlowStatusBadge status={flow.status} />
                </div>
                <dl className="grid grid-cols-2 gap-2 pt-1 text-xs">
                  <div>
                    <dt className="text-text-muted">{t("Versão")}</dt>
                    <dd className="font-mono">{flow.active_version_id ? t("publicada") : "—"}</dd>
                  </div>
                  <div>
                    <dt className="text-text-muted">{t("Handoff")}</dt>
                    <dd className="font-mono">
                      {t(HANDOFF_EM_PALAVRA[flow.handoff_policy] ?? flow.handoff_policy)}
                    </dd>
                  </div>
                </dl>
                <p className="mt-auto pt-2 text-xs text-text-muted">
                  {t("Atualizado em")} {formatUpdatedAt(flow.updated_at, tagDoIdioma)}
                </p>
              </CorpoDoCartao>
              {canWrite && (
                <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-2">
                  <RenameFollowupFlowButton flowId={flow.id} flowName={flow.name} />
                  <DuplicateFollowupFlowButton flowId={flow.id} />
                  <ExportFollowupFlowButton flowId={flow.id} />
                  <DeleteFollowupFlowButton flowId={flow.id} flowName={flow.name} listHref={baseHref} />
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
    {dialogos}
    </>
  );
}

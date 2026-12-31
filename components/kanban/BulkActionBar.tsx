"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PontoDaEtiqueta } from "@/components/tags/PontoDaEtiqueta";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useActiveOrg, useUser } from "@/hooks/auth/AuthProvider";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import type { Idioma } from "@/lib/i18n/idiomas";
import { apiClient } from "@/lib/api/client";
import { ROLE_RANK } from "@/lib/auth/types";
import { useBulkAction } from "@/hooks/kanban/useBulkAction";
import { resolveVocabulary } from "@/lib/kanban/vocabulary";
import { filtrarEtiquetas } from "@/lib/kanban/filtrar-etiquetas";
import type { PipelineVocabulary, Stage } from "@/lib/kanban/types";
import { LoseLeadDialog } from "./LoseLeadDialog";
import { LevarLoteParaOutroFunilDialog } from "./LevarLoteParaOutroFunilDialog";
import { InscreverEmFollowupEmLote } from "./InscreverEmFollowupEmLote";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

/**
 * O substantivo do funil é um RÓTULO: sozinho na tela ele vem capitalizado
 * ("Negócio", "Negocio"), e é assim que está no dicionário. No MEIO de uma
 * frase o espanhol não capitaliza substantivo comum — "1 Negocio seleccionado"
 * está errado (#5232), e a barra monta a frase colando o rótulo no meio.
 *
 * Só a PRIMEIRA letra desce, e só fora do pt-BR: em português a tela continua
 * exatamente a de hoje ("1 Negócio selecionado"), porque traduzir não pode
 * mudar o produto de quem já usa (a regra do guarda de i18n). Palavra livre do
 * funil que já venha em minúscula ("pedido") passa intacta.
 */
function noMeioDaFrase(texto: string, idioma: Idioma): string {
  if (idioma === "pt-BR" || texto === "") return texto;
  return texto.charAt(0).toLocaleLowerCase(idioma) + texto.slice(1);
}

interface BulkActionBarProps {
  selectedIds: string[];
  stages: Stage[];
  pipelineId: string;
  /**
   * Como ESTE funil chama o que está nos cards. Vem de `crm_pipelines.vocabulary`
   * — é o pilar que faz o mesmo código servir e-commerce, clínica e imobiliária
   * trocando só as palavras. Sem isto a barra dizia "lead" para todo mundo.
   */
  vocabulary?: PipelineVocabulary | null;
  /**
   * Tags dos leads do quadro — sem isto o menu só oferecia "nova tag" (#852).
   *
   * ⚠️ OBRIGATÓRIA, e sem default. Como opcional com `= []`, apagar a linha que
   * a liga em `app/app/pipelines/[id]/_client.tsx` — o ÚNICO ponto de uso do
   * repo — fazia o recurso inteiro sumir do produto em silêncio: sem erro, sem
   * typecheck vermelho, com a lista simplesmente vazia. O default silencioso é
   * a fiação esquecida que ninguém vê.
   */
  tagsExistentes: string[];
  onClear: () => void;
  /** O título do card — o resultado de "levar para outro funil" nomeia quem ficou. */
  tituloDe?: (leadId: string) => string | undefined;
}

export function BulkActionBar({
  selectedIds,
  stages,
  pipelineId,
  vocabulary,
  tagsExistentes,
  onClear,
  tituloDe,
}: BulkActionBarProps) {
  const [outroFunilOpen, setOutroFunilOpen] = useState(false);
  const t = useT();
  const idioma = useIdioma();
  const user = useUser();
  const activeOrg = useActiveOrg();
  const vocab = resolveVocabulary(vocabulary);
  const bulk = useBulkAction(pipelineId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loseOpen, setLoseOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  // D10: só olha propostas quando a confirmação de excluir abre, e no máximo
  // 50 negócios (o mesmo teto que a rota em lote já aplica por chamada) — um
  // aviso agregado, sem citar cada número, porque consultar um a um aqui
  // custaria uma chamada por card selecionado.
  const [algumTemProposta, setAlgumTemProposta] = useState(false);
  useEffect(() => {
    if (!confirmDelete || selectedIds.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAlgumTemProposta(false);
      return;
    }
    let cancelado = false;
    Promise.all(
      selectedIds.slice(0, 50).map((id) =>
        apiClient.get<{ data: Array<{ status: string }> }>(`/api/v1/proposals?lead_id=${id}`),
      ),
    )
      .then((respostas) => {
        if (cancelado) return;
        setAlgumTemProposta(
          respostas.some((r) => r.data.some((p) => p.status !== "rascunho" && p.status !== "cancelada")),
        );
      })
      .catch(() => {
        if (!cancelado) setAlgumTemProposta(false);
      });
    return () => {
      cancelado = true;
    };
  }, [confirmDelete, selectedIds]);

  // Reatribuir dono em lote é ≥manager NA ROTA (spec 04 §6.5). Sem este gate a
  // barra oferecia "Atribuir a…" para um `agent`, que clicava e recebia 403 —
  // controle decorativo, o pior tipo: parece que o sistema falhou, quando ele
  // só nunca teve permissão de mostrar aquilo.
  const podeAtribuir = Boolean(
    user.is_platform_admin || (activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.manager),
  );
  const { data: members } = useAssignableMembers(podeAtribuir);

  // Todo o RESTO da barra é escrita de `agent`+ — a rota em lote só sobe para
  // `manager` no `assign` (`app/api/v1/leads/bulk/route.ts`,
  // `roleDoLote`); para o `viewer` a escrita é recusada por desenho, ele é
  // read-only. Sem este gate o `viewer` via as etapas do "Mover para…",
  // "Tag…", "Marcar como perdido…" e "Excluir": quatro cliques que morriam em
  // 403, e a barra parecendo quebrada para quem só queria olhar (#5232).
  // Some o controle, como já acontece em funil arquivado — desabilitar com dica
  // ainda prometeria uma ação que o servidor recusa.
  const podeEscreverEmLote = Boolean(
    user.is_platform_admin || (activeOrg && ROLE_RANK[activeOrg.role] >= ROLE_RANK.agent),
  );

  // Esc to clear selection
  useEffect(() => {
    // Com "levar para outro funil" aberto, o Esc é do diálogo: limpar a
    // seleção desmontaria a barra (e o diálogo) no meio do lote, e o
    // resultado — quem foi recusado e por quê — sumiria sem ser lido.
    if (selectedIds.length === 0 || outroFunilOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClear();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [selectedIds.length, onClear, outroFunilOpen]);

  if (selectedIds.length === 0) return null;

  // O substantivo do funil só entra no SINGULAR. Plural de palavra livre é
  // heurística que erra ("Negociação" → "Negociaçãos"), e a contagem já diz
  // tudo que o plural diria: "12 selecionados" não fica pior que "12 Pacientes
  // selecionados", e nunca fica errado.
  // O card é o NEGÓCIO (`vocab.deal`: "Pedido" no e-commerce), não a pessoa
  // (`vocab.lead`: "Cliente") — o resto do funil já chama o card de negócio (#3811).
  // No meio da frase ele desce a inicial fora do pt-BR (#5232).
  const rotuloDaContagem =
    selectedIds.length === 1
      ? `1 ${noMeioDaFrase(t(vocab.deal), idioma)} ${t("selecionado")}`
      : `${selectedIds.length} ${t("selecionados")}`;

  const runMove = (stageId: string) => {
    bulk.mutate(
      {
        action: "move",
        lead_ids: selectedIds,
        // Sem `position_in_stage`: um escalar não posiciona N cards sem
        // empatá-los, e empate quebra o `midpoint()` do arrasto seguinte. Quem
        // dá a posição de cada um é `fn_mover_leads_em_lote` (migration 0209).
        params: { stage_id: stageId },
      },
      { onSuccess: () => onClear() },
    );
  };

  const runAssign = (ownerId: string | null) => {
    bulk.mutate(
      {
        action: "assign",
        lead_ids: selectedIds,
        params: { owner_user_id: ownerId },
      },
      {
        onSuccess: (res) => {
          const n = res.data.updated_count;
          toast.success(
            ownerId === null
              ? `${n} ${t(n > 1 ? "ficaram sem responsável." : "ficou sem responsável.")}`
              : `${n} ${t(n > 1 ? "atribuídos." : "atribuído.")}`,
          );
          onClear();
        },
      },
    );
  };

  const runTagAdd = (escolhida?: string) => {
    const tag = (escolhida ?? tagInput).trim();
    if (!tag) return;
    bulk.mutate(
      { action: "tag", lead_ids: selectedIds, params: { add: [tag] } },
      {
        onSuccess: () => {
          setTagInput("");
          onClear();
        },
      },
    );
  };

  const runDelete = () => {
    bulk.mutate(
      { action: "delete", lead_ids: selectedIds, params: {} },
      {
        onSuccess: () => {
          setConfirmDelete(false);
          onClear();
        },
      },
    );
  };

  // F2 (#2484): "Marcar como perdido" em lote = mover para a etapa de PERDA do
  // funil com UM motivo único, pela `leads/bulk` que já decide o motivo (#917,
  // ação `move`, `params.lost_reason`). Nada de rota nova: o diálogo de motivo é
  // o MESMO do card (`LoseLeadDialog`) e a escrita é a rota que já existe.
  //
  // A ação só existe onde o funil TEM etapa de perda: sem ela o lote cairia em
  // `pipeline_no_lost_stage`/404 depois do clique. O card tem a mesma ação
  // porque o funil dele sempre tem a etapa (o `lose` a procura no servidor);
  // aqui ela não é garantida pela tela, então o gatilho é condicionado — o
  // `stages` que a barra já recebe diz quem é.
  const etapaDePerda = stages.find((s) => s.is_lost) ?? null;

  const runLose = async (motivo: string) => {
    if (!etapaDePerda) return;
    const res = await bulk.mutateAsync({
      action: "move",
      lead_ids: selectedIds,
      params: { stage_id: etapaDePerda.id, lost_reason: motivo },
    });
    const n = res.data.updated_count;
    toast.success(`${n} ${t(n > 1 ? "marcados como perdidos." : "marcado como perdido.")}`);
    onClear();
  };

  return (
    <>
      {/* `w-fit` sozinho não tinha teto: seis itens (rótulo + 5 ações) numa
          linha só passavam da largura da tela em qualquer smartphone e essa
          barra `sticky` virava scroll horizontal da PÁGINA inteira — a barra
          é `mx-auto`, então o excesso ficava invisível dos dois lados, não só
          cortado. `max-w-[calc(100vw-2rem)]` + `flex-wrap` deixam a barra
          quebrar em linhas em vez de vazar. */}
      <div
        data-lote-selecionados={selectedIds.length}
        className="sticky bottom-4 z-30 mx-auto flex w-fit max-w-[calc(100vw-2rem)] flex-wrap items-center justify-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 shadow-md"
      >
        <span className="text-sm font-medium">{rotuloDaContagem}</span>

        {podeEscreverEmLote && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={bulk.isPending}>
                  {t("Mover para…")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuLabel>{t("Etapa")}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {stages.map((s) => (
                  <DropdownMenuItem key={s.id} onClick={() => runMove(s.id)}>
                    {s.name}
                  </DropdownMenuItem>
                ))}
                {/* Outro FUNIL fica no mesmo menu: é a mesma pergunta ("para
                    onde vai?"), e quem procura não precisa achar um segundo botão. */}
                {/* "Outro funil…" fica sob o MESMO gate da escrita em lote —
                    a rota trata toda ação que não é `assign` como `agent`+
                    (#5024, #5232): para o `viewer` nem o menu existe. */}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid="lote-outro-funil"
                  onClick={() => setOutroFunilOpen(true)}
                >
                  {t("Outro funil…")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Extraído do PR #418 (@clinicacentrodosorrisosc-code): a lista de
                atendentes. Antes só dava para atribuir a SI MESMO, e "redistribuir
                a carteira" — o caso que faz a ação em lote existir — era o único
                que a barra não atendia.
                Gate PRÓPRIO, e mais estreito: `assign` é ≥manager, então ele fica
                dentro do de escrita (`agent`+) e o `agent` não o vê. */}
            {podeAtribuir && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button size="sm" variant="outline" disabled={bulk.isPending}>
                    {t("Responsável…")}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onClick={() => runAssign(user.id)}>{t("Eu")}</DropdownMenuItem>
                  {(members ?? [])
                    .filter((m) => m.user_id !== user.id)
                    .map((m) => (
                      <DropdownMenuItem key={m.user_id} onClick={() => runAssign(m.user_id)}>
                        {rotuloDoMembro(m, t)}
                      </DropdownMenuItem>
                    ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => runAssign(null)}>
                    {t("Remover responsável")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}

            {/* #5411: a rota do lote existia sem chamador. Fica sob o MESMO gate
                do `requireRole("manager")` dela — `podeAtribuir` é ≥manager, e
                mostrá-la a um `agent` prometeria um 403. */}
            {podeAtribuir && (
              <InscreverEmFollowupEmLote
                selectedIds={selectedIds}
                onConcluir={onClear}
                tituloDe={tituloDe}
              />
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline" disabled={bulk.isPending}>
                  Tag…
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <div className="flex items-center gap-2 p-2">
                  <Input
                    value={tagInput}
                    onChange={(e) => setTagInput(e.target.value)}
                    placeholder={t("nova tag")}
                    className="h-8 w-40"
                    onKeyDown={(e) => {
                      // ⚠️ O MENU DO RADIX FAZ TYPEAHEAD A CADA TECLA DE UM
                      // CARACTERE dentro do conteúdo — sem exceção para `<input>`
                      // (@radix-ui/react-menu 2.1.24, `onKeyDown` do Content:
                      // `if (!isModifierKey && isCharacterKey) handleTypeaheadSearch(key)`,
                      // que faz `newItem.focus()` no item que casa o prefixo).
                      //
                      // Enquanto o menu não tinha item nenhum, isso era inofensivo.
                      // Com a lista de tags existentes ao lado, digitar "verão" com
                      // "vip" na lista levava o foco para o item "vip" já na PRIMEIRA
                      // tecla: as teclas seguintes não chegavam ao campo e o Enter
                      // aplicava "vip" a TODOS os selecionados — que ainda emite
                      // `lead.tag_added` por lead, gatilho real de automação.
                      // Medido em jsdom: sem esta linha o campo recebia "g" ao
                      // digitar "goo".
                      //
                      // A condição é a MESMA do Radix, e não um `stopPropagation`
                      // seco: assim ArrowUp/ArrowDown continuam navegando os itens a
                      // partir do campo. O Escape não depende disto — o
                      // DismissableLayer escuta `keydown` no document com
                      // `{ capture: true }`, fase que roda antes de qualquer handler
                      // React, então o menu continua fechando.
                      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
                        e.stopPropagation();
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        runTagAdd();
                      }
                    }}
                  />
                  <Button size="sm" onClick={() => runTagAdd()} disabled={!tagInput.trim()}>
                    {t("Adicionar")}
                  </Button>
                </div>
                {filtrarEtiquetas(tagsExistentes, tagInput)
                  .slice(0, 10)
                  .map((tag) => (
                    <DropdownMenuItem key={tag} onClick={() => runTagAdd(tag)}>
                      <PontoDaEtiqueta tag={tag} className="mr-2" />
                      {tag}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {etapaDePerda && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setLoseOpen(true)}
                disabled={bulk.isPending}
              >
                {t("Marcar como perdido…")}
              </Button>
            )}

            <Button
              size="sm"
              variant="destructive"
              onClick={() => setConfirmDelete(true)}
              disabled={bulk.isPending}
            >
              {t("Excluir")}
            </Button>
          </>
        )}

        <Button size="sm" variant="ghost" onClick={onClear}>
          {t("Cancelar")}
        </Button>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {selectedIds.length === 1
                ? t("Excluir 1 {item}?").replace("{item}", noMeioDaFrase(t(vocab.deal), idioma))
                : t("Excluir {n} selecionados?").replace("{n}", String(selectedIds.length))}
            </DialogTitle>
            <DialogDescription>
              {t("Esta ação remove o que está selecionado. Não pode ser desfeita.")}
              {algumTemProposta && (
                <> {t("Propostas já enviadas continuam disponíveis em Propostas.")}</>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              {t("Cancelar")}
            </Button>
            <Button variant="destructive" onClick={runDelete} disabled={bulk.isPending}>
              {t("Excluir")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* F2 (#2484): o MESMO diálogo de motivo do card, reusado — em modo lote
          ele entrega o motivo escolhido ao `runLose`, que escreve pela
          `leads/bulk`. Motivo é obrigatório (o diálogo já barra o "Confirmar"
          sem motivo) e a escrita respeita organização/permissão de cada item na
          rota. Só monta quando há etapa de perda (mesmo gate do gatilho). */}
      {/* Só monta aberto: fechado, não há por que consultar os destinos. */}
      {outroFunilOpen && (
        <LevarLoteParaOutroFunilDialog
          open
          onOpenChange={setOutroFunilOpen}
          pipelineId={pipelineId}
          leadIds={selectedIds}
          tituloDe={tituloDe}
          onConcluido={onClear}
        />
      )}

      {etapaDePerda && (
        <LoseLeadDialog
          open={loseOpen}
          onOpenChange={setLoseOpen}
          pipelineId={pipelineId}
          onConfirm={runLose}
          submitting={bulk.isPending}
        />
      )}
    </>
  );
}

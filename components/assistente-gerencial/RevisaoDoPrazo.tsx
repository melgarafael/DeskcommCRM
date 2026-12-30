"use client";

import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { PropostaDePrazo } from "@/lib/assistente-gerencial/prazo-da-tarefa";
import { diaLocalDoPrazo, tarefaEstaAberta, type Tarefa } from "@/lib/tarefas/tipos";

function horario(data: Date, tagIdioma: string) {
  return data.toLocaleString(tagIdioma, {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "shortOffset",
  });
}

export function RevisaoDoPrazo({
  proposta,
  organizacao,
  usuario,
  concluir,
}: {
  proposta: PropostaDePrazo;
  organizacao: string;
  usuario: string;
  concluir: (texto: string, mostrarTarefas: boolean, rotulo?: string) => void;
}) {
  const t = useT();
  const tagIdioma = useTagDeIdioma();
  const cache = useQueryClient();
  const [aberto, abrir] = useState(false);
  const [salvando, salvar] = useState(false);
  const enviou = useRef(false);
  const { id, titulo, anterior, versao, dia, hora } = proposta;
  const data = new Date(dia + "T" + hora + ":00");
  // O navegador normaliza horas inexistentes numa troca de fuso. Não aceitar essa troca silenciosa.
  if (
    !Number.isFinite(+data) ||
    diaLocalDoPrazo(data.toISOString()) !== dia ||
    data.toTimeString().slice(0, 5) !== hora ||
    +data === Date.parse(anterior)
  )
    return <p>{t("Escolha outro prazo no futuro.")}</p>;

  function cancelar() {
    if (!enviou.current) concluir(t("Revisão cancelada."), false);
  }
  async function confirmar(agora: number) {
    if (enviou.current) return;
    if (+data <= agora) {
      concluir(t("Escolha outro prazo no futuro."), false);
      return;
    }
    enviou.current = true;
    salvar(true);
    let resposta: { id: string; versao: string } | undefined;
    try {
      const resultado = await apiClient.patch<{ data: { id: string; versao: string } }>(
        "/api/v1/assistente-gerencial/tarefa",
        { id, anterior, versao, novo: data.toISOString() },
        { headers: { "x-assistente-empresa": organizacao, "x-assistente-usuario": usuario } },
      );
      resposta = resultado.data;
    } catch (erro) {
      if (erro instanceof ApiError && !erro.semEnvelope && erro.status < 500) {
        concluir(erro.message, true);
        return;
      }
      // Se a resposta se perdeu, consultar o estado sem repetir a escrita.
    }
    void cache.invalidateQueries({ queryKey: ["crm_tasks"] });
    void cache.invalidateQueries({ queryKey: ["board"] });
    let texto = resposta
      ? t("Alteração registrada. Não consegui confirmar o prazo atual. Confira em Tarefas.")
      : t("Não consegui confirmar a alteração. Confira em Tarefas.");
    try {
      const { data: lista } = await apiClient.get<{ data: { tasks: Tarefa[] } }>(
        "/api/v1/tasks?id=" + id + "&assigned_to=me",
      );
      const atual = lista.tasks.find(
        (item) =>
          item.id === id && item.organization_id === organizacao && item.assigned_to === usuario,
      );
      if (
        atual &&
        tarefaEstaAberta(atual.status) &&
        atual.title === titulo &&
        atual.due_date &&
        Date.parse(atual.due_date) === +data
      ) {
        const conferido = resposta?.id === id && resposta.versao === atual.updated_at;
        texto =
          (conferido
            ? t("Novo prazo salvo e conferido.")
            : t(
                "A tarefa está com o prazo pedido. Não consegui confirmar se foi esta solicitação que o alterou.",
              )) +
          " " +
          horario(data, tagIdioma);
      }
    } catch {
      // O aviso preserva a distinção entre confirmação da escrita e leitura indisponível.
    }
    concluir(texto, true, titulo);
  }
  return (
    <>
      <Button type="button" variant="secondary" className="min-h-11" onClick={() => abrir(true)}>
        {t("Revisar prazo")}
      </Button>
      <Dialog
        open={aberto}
        onOpenChange={(novo) => {
          if (!novo) cancelar();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Alterar prazo da tarefa")}</DialogTitle>
            <DialogDescription className="[overflow-wrap:anywhere]">{titulo}</DialogDescription>
          </DialogHeader>
          <dl className="space-y-3 text-sm">
            <div>
              <dt>{t("Prazo atual")}</dt>
              <dd>{horario(new Date(anterior), tagIdioma)}</dd>
            </div>
            <div className="rounded-lg bg-muted p-3">
              <dt>{t("Novo prazo")}</dt>
              <dd className="font-semibold">{horario(data, tagIdioma)}</dd>
            </div>
          </dl>
          <p className="text-sm text-text-muted">
            {t("Os avisos seguem o novo prazo e suas preferências.")}
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={cancelar}
              disabled={salvando}
            >
              {t("Cancelar")}
            </Button>
            <Button
              type="button"
              className="min-h-11"
              onClick={() => void confirmar(Date.now())}
              disabled={salvando}
            >
              {salvando ? t("Processando") : t("Confirmar novo prazo")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

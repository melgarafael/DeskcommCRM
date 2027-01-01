"use client";
import { useT } from "@/hooks/i18n/useT";
import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { X, Trash } from "@/lib/ui/icons";
import { blocoStudioSchema, type BlocoStudio } from "@/lib/assistente-gerencial/studio/blocos";
import { useMapaSessao } from "./MapaSessao";
import {
  painelCanvasFlutuante,
  painelCanvasLado,
  painelCanvasSuperficie,
} from "@/lib/visual/painel-canvas";

export function PainelBlocoStudio({
  id,
  label,
  bloco,
}: {
  id: string;
  label: string;
  bloco: BlocoStudio;
}) {
  const t = useT();
  const mapa = useMapaSessao();
  const [falhaFiltros, avisarFalha] = useState(false);
  const [etapas, setEtapas] = useState<Array<{ id: string; name: string }>>([]);
  const [responsaveis, setResponsaveis] = useState<
    Array<{
      user_id: string;
      full_name: string | null;
      email: string | null;
      revoked_at: string | null;
    }>
  >([]);
  useEffect(() => {
    if (bloco.tipo !== "oportunidades") return;
    let ativo = true;
    void Promise.all([
      apiClient.get<{ data: { etapas: Array<{ id: string; name: string }> } }>(
        "/api/v1/assistente-gerencial/studio?tipo=filtros&periodo=30",
        {
          headers: {
            "X-Editor-Org": mapa.sessao.organizacao,
            "X-Editor-User": mapa.sessao.usuario,
          },
        },
      ),
      apiClient.get<{
        data: Array<{
          user_id: string;
          full_name: string | null;
          email: string | null;
          revoked_at: string | null;
        }>;
      }>("/api/v1/team"),
    ])
      .then(([filtros, equipe]) => {
        if (ativo) {
          avisarFalha(false);
          setEtapas(filtros.data.etapas);
          setResponsaveis(equipe.data.filter((pessoa) => !pessoa.revoked_at));
        }
      })
      .catch(() => {
        if (ativo) avisarFalha(true);
      });
    return () => {
      ativo = false;
    };
  }, [bloco.tipo, mapa.sessao.organizacao, mapa.sessao.usuario]);
  const ladoPainel = mapa.flutuante ? "esquerda" : "direita";
  function atualizar(parcial: Record<string, unknown>) {
    const validado = blocoStudioSchema.safeParse({ ...bloco, ...parcial });
    if (validado.success) mapa.atualizarTopico(id, { bloco: validado.data });
  }
  return (
    <aside
      className={`${painelCanvasFlutuante} lg:top-24! lg:max-h-[calc(100%_-_7rem)]! ${painelCanvasSuperficie} ${painelCanvasLado[ladoPainel]}`}
      aria-label={t("Configurar bloco selecionado")}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 p-4 pb-2">
        <h2 className="text-sm font-semibold text-text">{t("Configurar bloco")}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("Fechar configuração")}
          onClick={() => mapa.setSelecionadoId(null)}
        >
          <X aria-hidden />
        </Button>
      </div>
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4 pt-0 text-xs text-text-muted">
        <label className="flex flex-col gap-1">
          {t("Título")}
          <Input
            key={`${id}-${label}`}
            defaultValue={label}
            maxLength={140}
            onBlur={(e) => {
              if (e.target.value.trim()) mapa.atualizarTopico(id, { label: e.target.value.trim() });
            }}
          />
        </label>
        {(bloco.tipo === "indicadores" ||
          bloco.tipo === "oportunidades" ||
          bloco.tipo === "meta_ads" ||
          bloco.tipo === "google_ads") && (
          <label className="flex flex-col gap-1">
            {t("Período de criação / análise")}
            <Select
              value={String(bloco.periodo)}
              onValueChange={(valor) => atualizar({ periodo: Number(valor) })}
            >
              <SelectTrigger aria-label={t("Período")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">{t("7 dias")}</SelectItem>
                <SelectItem value="30">{t("30 dias")}</SelectItem>
                <SelectItem value="90">{t("90 dias")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        )}
        {bloco.tipo === "indicadores" && (
          <label className="flex flex-col gap-1">
            {t("Indicador")}
            <Select value={bloco.metrica} onValueChange={(valor) => atualizar({ metrica: valor })}>
              <SelectTrigger aria-label={t("Indicador")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="total">{t("Todas")}</SelectItem>
                <SelectItem value="abertos">{t("Abertas")}</SelectItem>
                <SelectItem value="ganhos">{t("Ganhas")}</SelectItem>
                <SelectItem value="perdidos">{t("Perdidas")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        )}
        {bloco.tipo === "oportunidades" && (
          <label className="flex flex-col gap-1">
            {t("Status")}
            <Select value={bloco.status} onValueChange={(valor) => atualizar({ status: valor })}>
              <SelectTrigger aria-label={t("Status da oportunidade")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="open">{t("Abertas")}</SelectItem>
                <SelectItem value="won">{t("Ganhas")}</SelectItem>
                <SelectItem value="lost">{t("Perdidas")}</SelectItem>
              </SelectContent>
            </Select>
          </label>
        )}
        {bloco.tipo === "oportunidades" && (
          <>
            {falhaFiltros && (
              <p role="alert">
                {t(
                  "Não foi possível carregar as etapas e os responsáveis. Reabra o painel para tentar novamente.",
                )}
              </p>
            )}
            <label className="flex flex-col gap-1">
              {t("Etapa do funil")}
              <Select
                value={bloco.etapaId ?? "todas"}
                onValueChange={(valor) =>
                  atualizar({ etapaId: valor === "todas" ? undefined : valor })
                }
              >
                <SelectTrigger aria-label={t("Etapa do funil")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="todas">{t("Todas as etapas")}</SelectItem>
                  {etapas.map((etapa) => (
                    <SelectItem key={etapa.id} value={etapa.id}>
                      {etapa.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              {t("Responsável")}
              <Select
                value={bloco.responsavelId ?? "todos"}
                onValueChange={(valor) =>
                  atualizar({ responsavelId: valor === "todos" ? undefined : valor })
                }
              >
                <SelectTrigger aria-label={t("Responsável")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="todos">{t("Todos")}</SelectItem>
                  {responsaveis.map((pessoa) => (
                    <SelectItem key={pessoa.user_id} value={pessoa.user_id}>
                      {pessoa.full_name ?? pessoa.email ?? t("Membro da equipe")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              {t("Sem atualização do registro")}
              <Select
                value={String(bloco.semAtualizacaoDias ?? "qualquer")}
                onValueChange={(valor) =>
                  atualizar({
                    semAtualizacaoDias: valor === "qualquer" ? undefined : Number(valor),
                  })
                }
              >
                <SelectTrigger aria-label={t("Dias sem atualização")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="qualquer">{t("Qualquer data")}</SelectItem>
                  <SelectItem value="7">{t("Mais de 7 dias")}</SelectItem>
                  <SelectItem value="14">{t("Mais de 14 dias")}</SelectItem>
                  <SelectItem value="30">{t("Mais de 30 dias")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
          </>
        )}
        {bloco.tipo === "plano" && (
          <>
            <label className="flex flex-col gap-1">
              {t("Objetivo")}
              <Input
                key={`${id}-${bloco.objetivo}`}
                defaultValue={bloco.objetivo}
                maxLength={140}
                onBlur={(e) => atualizar({ objetivo: e.target.value.trim() })}
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("Etapas (uma por linha, até 8)")}
              <Textarea
                key={`${id}-${bloco.etapas.join("|")}`}
                rows={5}
                defaultValue={bloco.etapas.join("\n")}
                onBlur={(e) =>
                  atualizar({
                    etapas: e.target.value
                      .split("\n")
                      .map((item) => item.trim())
                      .filter(Boolean)
                      .slice(0, 8),
                  })
                }
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("Prioridade")}
              <Select
                value={bloco.prioridade}
                onValueChange={(valor) => atualizar({ prioridade: valor })}
              >
                <SelectTrigger aria-label={t("Prioridade do plano")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="baixa">{t("Baixa")}</SelectItem>
                  <SelectItem value="normal">{t("Normal")}</SelectItem>
                  <SelectItem value="alta">{t("Alta")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              {t("Status")}
              <Select value={bloco.status} onValueChange={(valor) => atualizar({ status: valor })}>
                <SelectTrigger aria-label={t("Status do plano")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="planejado">{t("Planejado")}</SelectItem>
                  <SelectItem value="em_andamento">{t("Em andamento")}</SelectItem>
                  <SelectItem value="concluido">{t("Concluído")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              {t("Responsável (texto)")}
              <Input
                key={`${id}-${bloco.responsavel ?? ""}`}
                defaultValue={bloco.responsavel ?? ""}
                maxLength={100}
                onBlur={(e) => atualizar({ responsavel: e.target.value.trim() })}
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("Prazo")}
              <Input
                type="date"
                key={`${id}-${bloco.prazo ?? ""}`}
                defaultValue={bloco.prazo ?? ""}
                onBlur={(e) => atualizar({ prazo: e.target.value || undefined })}
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("Observações")}
              <Textarea
                rows={2}
                key={`${id}-${bloco.observacoes ?? ""}`}
                defaultValue={bloco.observacoes ?? ""}
                maxLength={500}
                onBlur={(e) => atualizar({ observacoes: e.target.value.trim() })}
              />
            </label>
            <p>{t("O plano é salvo junto com o espaço. Ele não cria tarefas no CRM.")}</p>
          </>
        )}
        {bloco.tipo === "google_ads" && (
          <p>
            {t(
              "A leitura de campanhas do Google Ads ainda não está disponível. A conexão de conversões não autoriza análise de campanhas.",
            )}
          </p>
        )}
        <div className="border-t border-border pt-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="gap-1 text-error-fg"
            onClick={() => mapa.excluirTopico(id)}
          >
            <Trash aria-hidden />
            {t("Excluir bloco")}
          </Button>
        </div>
      </div>
    </aside>
  );
}

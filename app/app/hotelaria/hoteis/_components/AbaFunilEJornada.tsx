"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { etapasPorFunil, useEtapasDeGatilho } from "@/hooks/followup/useEtapasDeGatilho";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { STATUS_CANONICOS, type StatusCanonico } from "@/lib/hotelaria/contrato";

import { mensagemDoErro, ROTULO_DO_STATUS, URL_DOS_HOTEIS, type HotelDetalhado } from "./tipos";

interface RegraSemFunil {
  id: string;
  name: string;
  trigger_event: "lead.won" | "lead.lost";
}

type Escolha = { tipo: "hospedagem" } | { tipo: "existente"; funilId: string; etapas: Partial<Record<StatusCanonico, string>> };

/**
 * Aba Funil e jornada. Todo hotel tem funil (decisão 5): cada reserva é um
 * negócio, finalizada = ganho, cancelada = perdido. Antes de confirmar, a tela
 * lista as automações de ganho/perda sem filtro de funil — elas passariam a
 * rodar para as reservas. Depois, as automações prontas, criadas desligadas.
 */
export function AbaFunilEJornada({ hotel, aoMudar }: { hotel: HotelDetalhado; aoMudar: () => Promise<void> }) {
  const t = useT();
  const { etapas, carregando } = useEtapasDeGatilho();
  const funis = etapasPorFunil(etapas);
  const funilAtual = funis.find((f) => f.id === hotel.funil_id);

  const [escolha, setEscolha] = useState<Escolha | null>(null);
  const [regrasSemFunil, setRegrasSemFunil] = useState<RegraSemFunil[] | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [jornada, setJornada] = useState<{ criadas: number; ja_existiam: number; aviso?: string } | null>(null);
  const [erroDaJornada, setErroDaJornada] = useState<string | null>(null);

  async function preparar(nova: Escolha) {
    setEscolha(nova);
    setOcupado(true);
    try {
      const r = await apiClient.get<{ data: { regras_sem_funil: RegraSemFunil[] } }>(`${URL_DOS_HOTEIS}/${hotel.id}/funil`);
      setRegrasSemFunil(r.data.regras_sem_funil);
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível conferir as automações de ganho e perda.")));
      setEscolha(null);
    } finally {
      setOcupado(false);
    }
  }

  async function confirmar() {
    if (!escolha) return;
    setOcupado(true);
    try {
      await apiClient.post(
        `${URL_DOS_HOTEIS}/${hotel.id}/funil`,
        escolha.tipo === "hospedagem" ? {} : { funil_id: escolha.funilId, etapa_por_status: escolha.etapas },
      );
      toast.success(t("Funil do hotel salvo."));
      setEscolha(null);
      setRegrasSemFunil(null);
      await aoMudar();
    } catch (falha) {
      toast.error(mensagemDoErro(falha, t("Não foi possível salvar o funil.")));
    } finally {
      setOcupado(false);
    }
  }

  async function criarJornada() {
    setOcupado(true);
    setErroDaJornada(null);
    try {
      const r = await apiClient.post<{ data: { criadas: number; ja_existiam: number; aviso?: string } }>(
        `${URL_DOS_HOTEIS}/${hotel.id}/jornada`,
        {},
      );
      setJornada(r.data);
    } catch (falha) {
      setErroDaJornada(mensagemDoErro(falha, t("Não foi possível criar as automações.")));
    } finally {
      setOcupado(false);
    }
  }

  const funilEscolhido = escolha?.tipo === "existente" ? funis.find((f) => f.id === escolha.funilId) : undefined;
  const escolhaCompleta =
    escolha?.tipo === "hospedagem" ||
    (escolha?.tipo === "existente" && STATUS_CANONICOS.every((s) => Boolean(escolha.etapas[s])));

  return (
    <div className="space-y-6">
      <Card className="space-y-4 p-6">
        <p className="font-medium">{t("Funil das reservas")}</p>
        <p className="text-sm">
          {hotel.funil_id
            ? `${t("Funil atual:")} ${funilAtual?.nome ?? (carregando ? t("Carregando…") : t("(funil arquivado ou removido)"))}`
            : t("Este hotel ainda não tem funil. Sem funil, a reserva não vira negócio.")}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={ocupado} onClick={() => void preparar({ tipo: "hospedagem" })}>
            {t("Criar funil Hospedagem")}
          </Button>
          <Select
            value={escolha?.tipo === "existente" ? escolha.funilId : ""}
            onValueChange={(funilId) => void preparar({ tipo: "existente", funilId, etapas: {} })}
            disabled={ocupado || carregando}
          >
            <SelectTrigger className="w-64" aria-label={t("Escolher um funil existente")}>
              <SelectValue placeholder={t("Escolher um funil existente")} />
            </SelectTrigger>
            <SelectContent>
              {funis.map((f) => (
                <SelectItem key={f.id} value={f.id}>
                  {f.nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {escolha?.tipo === "existente" && funilEscolhido && (
          <div className="space-y-2">
            <p className="text-sm">{t("Em que etapa fica a reserva em cada status:")}</p>
            {STATUS_CANONICOS.map((s) => (
              <div key={s} className="grid items-center gap-2 sm:grid-cols-[12rem_1fr]">
                <span className="text-sm">{t(ROTULO_DO_STATUS[s])}</span>
                <Select
                  value={escolha.etapas[s] ?? ""}
                  onValueChange={(etapa) => setEscolha({ ...escolha, etapas: { ...escolha.etapas, [s]: etapa } })}
                >
                  <SelectTrigger aria-label={t(ROTULO_DO_STATUS[s])}>
                    <SelectValue placeholder={t("Etapa")} />
                  </SelectTrigger>
                  <SelectContent>
                    {funilEscolhido.etapas.map((e) => (
                      <SelectItem key={e.stageId} value={e.stageId}>
                        {e.stageName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        )}

        {escolha && regrasSemFunil && regrasSemFunil.length > 0 && (
          <div className="space-y-2 rounded-md border border-warning-border bg-warning-bg p-4 text-sm">
            <p>
              {t("Estas automações rodam quando QUALQUER negócio é ganho ou perdido — inclusive as reservas finalizadas e canceladas:")}
            </p>
            <ul className="list-disc pl-5">
              {regrasSemFunil.map((r) => (
                <li key={r.id}>
                  <Link className="underline" href={`/app/webhooks/automacoes/${r.id}`} target="_blank">
                    {r.name}
                  </Link>
                </li>
              ))}
            </ul>
            <p>{t("Abra cada uma e filtre pelo funil antes de continuar.")}</p>
          </div>
        )}

        {escolha && regrasSemFunil && (
          <div className="flex gap-2">
            <Button type="button" disabled={ocupado || !escolhaCompleta} onClick={() => void confirmar()}>
              {t("Confirmar funil")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setEscolha(null);
                setRegrasSemFunil(null);
              }}
            >
              {t("Cancelar")}
            </Button>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-6">
        <p className="font-medium">{t("Automações prontas da estadia")}</p>
        <p className="text-sm text-text-muted">
          {t("Confirmação da reserva, véspera da chegada, boas-vindas no check-in, nota no check-out, pedido de avaliação e nota baixa vira tarefa. Todas nascem desligadas.")}
        </p>
        {!hotel.channel_session_id && (
          <p className="text-sm text-warning-fg">{t("Escolha o número de WhatsApp do hotel em Dados antes de criar as automações.")}</p>
        )}
        <Button type="button" disabled={ocupado || !hotel.channel_session_id} onClick={() => void criarJornada()}>
          {t("Criar automações prontas (desligadas)")}
        </Button>
        {erroDaJornada && <p className="text-sm text-destructive">{erroDaJornada}</p>}
        {jornada && (
          <div className="space-y-1 text-sm">
            <p>
              {t("{n} automações criadas.").replace("{n}", String(jornada.criadas))}{" "}
              {jornada.ja_existiam > 0 && t("{n} já existiam.").replace("{n}", String(jornada.ja_existiam))}
            </p>
            {jornada.aviso && <p className="text-warning-fg">{jornada.aviso}</p>}
            <p>
              <Link className="underline" href="/app/webhooks">
                {t("Abrir as automações")}
              </Link>{" "}
              — {t("Revise o texto e ligue cada uma.")}
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}

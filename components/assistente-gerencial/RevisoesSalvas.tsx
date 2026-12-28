"use client";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api/client";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import type { Revisao } from "./RevisaoDoPlano";

type Item = {
  id: string;
  inicio: string;
  salvos: number;
  parte?: number | null;
  partes?: number | null;
  total: number;
  incerto: boolean;
  concluido: boolean;
  encerrado: boolean;
};
const rota = "/api/v1/assistente-gerencial/revisoes";
export function RevisoesSalvas({
  abrir,
  organizacao,
  usuario,
}: {
  abrir: (r: Revisao) => void;
  organizacao: string;
  usuario: string;
}) {
  const t = useT();
  const idioma = useTagDeIdioma();
  const [lista, listar] = useState<Item[] | null>(null),
    [erro, falhar] = useState(""),
    [ocupado, ocupar] = useState(false);
  const requisicao = useRef<AbortController | null>(null);
  useEffect(() => () => requisicao.current?.abort(), []);
  async function consultar(id?: string, acao?: "retomar" | "encerrar") {
    if (requisicao.current) return;
    const ctrl = new AbortController();
    requisicao.current = ctrl;
    const opcoes = {
      signal: ctrl.signal,
      headers: { "X-Assistente-Empresa": organizacao, "X-Assistente-Pessoa": usuario },
    };
    ocupar(true);
    falhar("");
    try {
      if (id && acao === "retomar") {
        const { data } = await apiClient.post<{ data: Revisao }>(rota, { id, acao }, opcoes);
        if (!ctrl.signal.aborted) {
          if (
            data.plano.dados.id !== id ||
            data.plano.dados.org !== organizacao ||
            data.plano.dados.usuario !== usuario
          )
            throw new Error(t("A organização mudou. Reabra a tela."));
          abrir(data);
          listar(null);
        }
      } else {
        if (id) await apiClient.post(rota, { id, acao }, opcoes);
        const { data } = await apiClient.get<{ data: Item[] }>(rota, opcoes);
        if (!ctrl.signal.aborted) listar(data);
      }
    } catch (e) {
      if (!ctrl.signal.aborted)
        falhar(
          e instanceof Error ? e.message : t("Não foi possível consultar as revisões salvas."),
        );
    } finally {
      requisicao.current = null;
      if (!ctrl.signal.aborted) ocupar(false);
    }
  }
  return (
    <div className="shrink-0 px-2 pb-1 text-xs">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={ocupado}
        aria-expanded={lista !== null}
        onClick={() => (lista === null ? void consultar() : listar(null))}
      >
        {t("Revisões salvas")}
      </Button>
      {lista && (
        <div
          className="max-h-[min(9rem,22dvh)] space-y-1 overflow-y-auto rounded-xl border border-border bg-card p-2"
          aria-label={t("Revisões salvas")}
        >
          {lista.length === 0 && <p>{t("Nenhuma revisão salva nos últimos sete dias.")}</p>}
          {lista.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center gap-1">
              <span>
                {item.parte && item.partes && (
                  <strong className="block">
                    {t("Revisão deste pedido")} · {item.parte}/{item.partes}
                  </strong>
                )}
                {new Date(item.inicio).toLocaleString(idioma)} · {item.salvos}/{item.total} ·{" "}
                {item.id.slice(0, 6)}
                {item.incerto && <> · {t("Resultado pendente")}</>}
              </span>
              {item.encerrado ? (
                <span>{t("Revisão encerrada")}</span>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={ocupado}
                  onClick={() => void consultar(item.id, "retomar")}
                >
                  {item.concluido ? t("Ver resultado") : t("Retomar revisão")}
                </Button>
              )}
              {!item.concluido && !item.encerrado && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={ocupado}
                  onClick={() => void consultar(item.id, "encerrar")}
                >
                  {t("Encerrar revisão")}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {erro && <p role="alert">{erro}</p>}
    </div>
  );
}

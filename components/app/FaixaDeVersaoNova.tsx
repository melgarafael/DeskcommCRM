"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { AvisoFechavel } from "@/components/ui/AvisoFechavel";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ehErroDeChunk, ehVersaoDeRelease, haVersaoNova } from "@/lib/pwa/versao-da-aplicacao";

/** Intervalo da consulta com a aba à vista (a aba oculta não consulta). */
const INTERVALO_DA_CONSULTA_MS = 5 * 60_000;
/** Erro de pedaço em sequência (uma tela carrega vários) vira UMA consulta. */
const ESPERA_ENTRE_CONSULTAS_POR_ERRO_MS = 30_000;

/**
 * AVISO DE VERSÃO NOVA (ADR-0006, D7).
 *
 * Quem deixa o aplicativo aberto por dias — ou o instalou no celular — segue
 * rodando o código de quando abriu, enquanto o servidor já é outro. Esta faixa
 * compara a versão com que a aba carregou com a que o servidor roda agora e
 * AVISA. Nunca recarrega sozinha: a pessoa pode estar no meio de uma resposta.
 *
 * A versão carregada vem do layout e é travada na primeira renderização: se o
 * layout renderizar de novo já com a versão nova (um `router.refresh()`), a
 * prop muda mas esta faixa continua comparando com o código que a aba de fato
 * carregou.
 *
 * Só há o que comparar entre versões publicadas (`X.Y.Z`): numa instalação de
 * desenvolvimento ou sem versão, não consulta nada.
 */
export function FaixaDeVersaoNova({ versaoCarregada }: { versaoCarregada: string }) {
  const t = useT();
  const [carregada] = useState(versaoCarregada);
  const comparavel = ehVersaoDeRelease(carregada);

  const { data: atual, refetch } = useQuery({
    queryKey: ["versao-da-aplicacao"],
    enabled: comparavel,
    staleTime: 60_000,
    refetchInterval: INTERVALO_DA_CONSULTA_MS,
    refetchOnWindowFocus: true,
    // Erro, 401 e 5xx são "sem notícia": a próxima rodada tenta de novo.
    retry: false,
    queryFn: async () =>
      (await apiClient.get<{ data: { version: string } }>("/api/v1/system/versao-em-execucao")).data
        .version,
  });

  // Erro de pedaço = o código carregado ficou para trás. Só força uma consulta
  // (e não mexe no erro: não há `preventDefault`), com espera entre consultas.
  const ultimaConsultaPorErro = useRef(0);
  useEffect(() => {
    if (!comparavel) return;
    const aoErrar = (motivo: unknown) => {
      if (!ehErroDeChunk(motivo)) return;
      const agora = Date.now();
      if (agora - ultimaConsultaPorErro.current < ESPERA_ENTRE_CONSULTAS_POR_ERRO_MS) return;
      ultimaConsultaPorErro.current = agora;
      void refetch();
    };
    const rejeicao = (evento: PromiseRejectionEvent) => aoErrar(evento.reason);
    const erro = (evento: ErrorEvent) => aoErrar(evento.error ?? { message: evento.message });
    window.addEventListener("unhandledrejection", rejeicao);
    window.addEventListener("error", erro);
    return () => {
      window.removeEventListener("unhandledrejection", rejeicao);
      window.removeEventListener("error", erro);
    };
  }, [comparavel, refetch]);

  const ha = haVersaoNova(carregada, atual);

  // Melhor esforço: já deixa o navegador buscar o service worker novo. Não
  // depende dele para nada, e falha em silêncio (sem SW, sem permissão, offline).
  useEffect(() => {
    if (!ha || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker
      .getRegistration()
      .then((registro) => registro?.update())
      .catch(() => undefined);
  }, [ha]);

  if (!ha || typeof atual !== "string") return null;

  return (
    <AvisoFechavel
      chave="versao-nova"
      versao={atual}
      role="status"
      className="border-b border-sky-300 bg-sky-50 px-4 py-2 text-sm text-sky-950 dark:border-sky-800/60 dark:bg-sky-950/60 dark:text-sky-50"
      conteudoClassName="flex-wrap justify-between gap-x-3 gap-y-1"
    >
      <span className="break-words">
        {t(
          "Nova versão do sistema disponível. Recarregue a página quando terminar o que está fazendo.",
        )}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => window.location.reload()}
        // 44px de alvo no celular (`min-h-11 lg:min-h-0`); as cores seguem a faixa, não o tema do botão.
        className="min-h-11 border-current text-inherit hover:border-current hover:bg-black/5 hover:text-inherit lg:min-h-0 dark:hover:bg-white/10"
      >
        {t("Recarregar")}
      </Button>
    </AvisoFechavel>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { AvisoFechavel } from "@/components/ui/AvisoFechavel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import type { Faixa } from "@/lib/recados/faixa";
import { Info, Megaphone, Note, Play, ShieldWarning, X } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";

import { abrirRecados, useAcoesDosRecados, useRecados } from "./dados";
import { chavesNaTela, URL_DO_VIDEO_DA_APRESENTACAO } from "./regras";

export const ID_DO_ICONE_DE_RECADOS = "icone-de-recados";

/** Escrita pedida por um clique que o servidor recusou: a pessoa precisa saber, e por quê. */
export function avisarFalhaDeEscrita(erro: unknown): void {
  if (erro instanceof ApiError && erro.code === "mfa_required") irAoDesafioDeMfa();
  else showApiError(erro);
}

/**
 * O topo está livre? O invólucro da faixa de recado está sempre na pilha, e ele
 * é o único filho dela quando nenhuma outra faixa do produto está na tela —
 * toda faixa inativa devolve `null`. No servidor a resposta é "não": a faixa
 * comum nunca sai no HTML e a hidratação não descasa. A faixa é montada uma
 * vez só, no layout: a pilha é a mãe do invólucro.
 */
const pilhaDeFaixas = () => document.querySelector("[data-faixa-de-recado]")?.parentElement;

function assinarAPilha(avisar: () => void): () => void {
  const pilha = pilhaDeFaixas();
  if (!pilha) return () => {};
  const observador = new MutationObserver(avisar);
  observador.observe(pilha, { childList: true });
  return () => observador.disconnect();
}

function useTopoLivre(): boolean {
  return useSyncExternalStore(
    assinarAPilha,
    () => pilhaDeFaixas()?.childElementCount === 1,
    () => false,
  );
}

// 44px de alvo no toque; as cores seguem a faixa, não o tema do botão.
const BOTAO_DA_FAIXA =
  "min-h-11 min-w-11 border-current text-inherit hover:border-current hover:bg-black/5 hover:text-inherit lg:min-h-0 lg:min-w-0 dark:hover:bg-white/10";
const FAIXA = "border-b px-4 py-2 text-sm text-foreground";

function BotaoFechar({ rotulo, aoFechar }: { rotulo: string; aoFechar: () => void }) {
  return (
    <button
      type="button"
      onClick={aoFechar}
      aria-label={rotulo}
      title={rotulo}
      className="ds-alvo-44 -mr-1 shrink-0 rounded-md p-1 opacity-75 transition-opacity hover:bg-black/10 hover:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 dark:hover:bg-white/10"
    >
      <X size={16} aria-hidden />
    </button>
  );
}

type FaseDaEstreia = "estreia" | "desligado" | "so_avisos";

export function FaixaDeRecado() {
  const t = useT();
  const router = useRouter();
  // `lidoEm` muda a cada leitura do painel que deu certo.
  const { data: painel, dataUpdatedAt: lidoEm } = useRecados();
  const acoes = useAcoesDosRecados();
  const inicioDoTexto = useRef<HTMLSpanElement | null>(null);
  const topoLivre = useTopoLivre();

  const [anuncio, setAnuncio] = useState("");
  const [fase, setFase] = useState<FaseDaEstreia>("estreia");
  const [estreiaFechada, setEstreiaFechada] = useState(false);
  const [jaTinhaBuscado, setJaTinhaBuscado] = useState(false);
  // O que valia antes de "Desligar": é isso que o "Desfazer" devolve — não "tudo
  // ligado", que ligaria uma chave que já estava desligada (ou travada no servidor).
  const [antesDeDesligar, setAntesDeDesligar] = useState({ avisos: true, oportunidades: true });
  const [comumFechada, setComumFechada] = useState<string | null>(null);
  const avisadas = useRef(new Set<string>());

  const faixa = painel?.faixa ?? null;
  // Depois do primeiro clique a estreia é da tela: o servidor pode ter deixado
  // de escolhê-la (tudo desligado), e a confirmação com "Desfazer" ainda está aberta.
  const estreiaNaTela =
    painel !== undefined &&
    faixa?.tipo !== "seguranca" &&
    !estreiaFechada &&
    (fase !== "estreia" || faixa?.tipo === "estreia");
  const chaveDaComum = faixa && faixa.tipo !== "seguranca" && faixa.tipo !== "estreia" ? faixa.ids.join(",") : null;
  const comumNaTela = !estreiaNaTela && chaveDaComum !== null && chaveDaComum !== comumFechada && topoLivre;

  // Só o que foi DESENHADO conta. Ninguém clicou em nada, então a falha não vira
  // aviso na tela — mas também não se perde: o registro que não chegou é tentado
  // de novo a cada leitura do painel (`lidoEm`), enquanto a faixa estiver
  // desenhada. Sem ele a estreia nunca começa a contar as 24 h.
  useEffect(() => {
    if (!estreiaNaTela || avisadas.current.has("estreia")) return;
    avisadas.current.add("estreia");
    acoes.estreia("aviso_exibido").catch(() => avisadas.current.delete("estreia"));
  }, [estreiaNaTela, acoes, lidoEm]);

  // A de segurança não espera o topo: conta como exibida assim que é escolhida.
  const exibida = faixa?.tipo === "seguranca" ? `seguranca:${faixa.ids.join(",")}` : comumNaTela ? chaveDaComum : null;
  useEffect(() => {
    if (!faixa || exibida === null || avisadas.current.has(exibida)) return;
    avisadas.current.add(exibida);
    acoes.faixa("exibida", faixa.ids).catch(() => avisadas.current.delete(exibida));
  }, [exibida, faixa, acoes, lidoEm]);

  const focarOIcone = () => document.getElementById(ID_DO_ICONE_DE_RECADOS)?.focus();
  const focarOTexto = () => requestAnimationFrame(() => inicioDoTexto.current?.focus());

  async function mudarChaves(avisos: boolean, oportunidades: boolean, proxima: FaseDaEstreia, dito: string) {
    try {
      await acoes.chaves({ avisos, oportunidades }, "estreia");
    } catch (erro) {
      avisarFalhaDeEscrita(erro);
      return;
    }
    setFase(proxima);
    setAnuncio(dito);
    focarOTexto();
  }

  function fecharEstreia() {
    setEstreiaFechada(true);
    setAnuncio(
      fase === "desligado"
        ? t("Fechado. Para religar: Configurações, Recados.")
        : t("Fechado. Os recados continuam no cabeçalho."),
    );
    focarOIcone();
    acoes
      .estreia("estreia_fechada")
      .catch(avisarFalhaDeEscrita)
      // As chaves mudaram por aqui: o cabeçalho (calculado no servidor) acompanha.
      .finally(() => {
        if (fase !== "estreia") router.refresh();
      });
  }

  function encerrarComum(verAoFechar: boolean) {
    if (!faixa || chaveDaComum === null) return;
    setComumFechada(chaveDaComum);
    if (verAoFechar) {
      const [unico] = faixa.ids;
      abrirRecados(faixa.ids.length === 1 && unico ? { tipo: "recado", id: unico } : { tipo: "lista" });
    } else {
      setAnuncio(t("Fechado. O recado continua em Recados, no cabeçalho."));
      focarOIcone();
    }
    acoes.faixa("encerrada", faixa.ids).catch(avisarFalhaDeEscrita);
  }

  const tituloDe = (id: string | undefined) => painel?.recados.find((r) => r.id === id)?.titulo ?? "";

  let conteudo: ReactNode = null;
  if (painel && faixa?.tipo === "seguranca") {
    const id = faixa.ids[0] ?? "";
    conteudo = (
      <AvisoFechavel
        chave="recado-de-seguranca"
        versao={id}
        role="alert"
        className={cn(FAIXA, "border-error bg-error-bg")}
        conteudoClassName="flex-wrap justify-between gap-x-3 gap-y-1"
        aoFechar={() => {
          setAnuncio(t("Aviso fechado nesta sessão. Ele continua em Recados."));
          focarOIcone();
        }}
      >
        <div className="flex min-w-0 items-start gap-2">
          <ShieldWarning aria-hidden size={16} className="mt-0.5 shrink-0 text-error-fg" />
          <span className="break-words">
            <strong>{t("Aviso de segurança.")}</strong> {tituloDe(id)}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={BOTAO_DA_FAIXA}
          onClick={() => abrirRecados({ tipo: "recado", id })}
        >
          {t("Ver o aviso")}
        </Button>
      </AvisoFechavel>
    );
  } else if (painel && estreiaNaTela) {
    conteudo = (
      <div role="status" className={cn(FAIXA, "border-accent bg-accent-soft")}>
        <div className="flex w-full items-start gap-x-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="flex min-w-0 items-start gap-2">
              <Note aria-hidden size={16} className="mt-0.5 shrink-0 text-accent" />
              <span ref={inicioDoTexto} tabIndex={-1} className="break-words outline-hidden">
                {fase === "estreia" && (
                  <>
                    <strong>{t("Novo nesta versão: recados.")}</strong>{" "}
                    {painel.marca_propria
                      ? t(
                          "Quem mantém este sistema agora pode deixar avisos sobre ele. Nada é buscado até amanhã. Você escolhe se recebe.",
                        )
                      : t(
                          "Quem mantém este sistema agora pode deixar avisos sobre ele e oportunidades comerciais de parceiros. Nada é buscado até amanhã. Você escolhe o que recebe.",
                        )}
                  </>
                )}
                {fase === "desligado" && (
                  <>
                    <strong>{t("Recados desligados.")}</strong>{" "}
                    {jaTinhaBuscado
                      ? t("Seu sistema não busca mais nada.")
                      : t("Seu sistema não chegou a buscar nada.")}{" "}
                    {t("Isso inclui os avisos de falha de segurança.")}
                  </>
                )}
                {fase === "so_avisos" && (
                  <>
                    <strong>{t("Avisos sobre o sistema ligados.")}</strong>{" "}
                    {t(
                      "A partir de amanhã você recebe correções, falhas de segurança e versões novas. Oportunidades ficam desligadas. Para mudar: Configurações › Recados.",
                    )}
                  </>
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {fase === "estreia" && URL_DO_VIDEO_DA_APRESENTACAO !== "" && (
                <a
                  href={URL_DO_VIDEO_DA_APRESENTACAO}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hidden min-h-11 items-center gap-1 text-xs underline underline-offset-2 sm:inline-flex lg:min-h-0"
                >
                  <Play aria-hidden size={14} />
                  {t("Vídeo de 1 min")}
                </a>
              )}
              {fase === "estreia" && (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={BOTAO_DA_FAIXA}
                    onClick={() => abrirRecados({ tipo: "apresentacao" })}
                  >
                    {t("Ver como funciona")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={BOTAO_DA_FAIXA}
                    onClick={() => {
                      const jaBuscou = painel.estreia.ja_buscou;
                      setJaTinhaBuscado(jaBuscou);
                      setAntesDeDesligar(chavesNaTela(painel.preferencias));
                      void mudarChaves(
                        false,
                        false,
                        "desligado",
                        `${t("Recados desligados.")} ${
                          jaBuscou ? t("Seu sistema não busca mais nada.") : t("Seu sistema não chegou a buscar nada.")
                        } ${t("Isso inclui os avisos de falha de segurança.")}`,
                      );
                    }}
                  >
                    {t("Desligar")}
                  </Button>
                </>
              )}
              {fase === "desligado" && (
                <>
                  {/* Com marca própria só existem os avisos: "manter só os avisos" é o próprio "Desfazer". */}
                  {!painel.marca_propria && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={BOTAO_DA_FAIXA}
                      onClick={() =>
                        void mudarChaves(
                          true,
                          false,
                          "so_avisos",
                          t("Avisos sobre o sistema ligados. Oportunidades ficam desligadas."),
                        )
                      }
                    >
                      {t("Manter só os avisos sobre o sistema")}
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={BOTAO_DA_FAIXA}
                    onClick={() =>
                      void mudarChaves(
                        antesDeDesligar.avisos,
                        antesDeDesligar.oportunidades,
                        "estreia",
                        // "Continuam ligados" só é verdade se algo estava ligado antes.
                        antesDeDesligar.avisos || (antesDeDesligar.oportunidades && !painel.marca_propria)
                          ? t("Desfeito. Os recados continuam ligados.")
                          : t("Desfeito. Os recados continuam desligados."),
                      )
                    }
                  >
                    {t("Desfazer")}
                  </Button>
                </>
              )}
            </div>
          </div>
          <BotaoFechar rotulo={t("Fechar")} aoFechar={fecharEstreia} />
        </div>
      </div>
    );
  } else if (painel && faixa && comumNaTela) {
    conteudo = (
      <div
        role="status"
        aria-label={t("Recado novo")}
        className={cn(
          FAIXA,
          faixa.avisos > 0 ? "border-info bg-info-bg" : "border-border bg-surface-elevated",
        )}
      >
        <div className="flex w-full items-center gap-x-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <TextoDaFaixaComum faixa={faixa} titulo={tituloDe(faixa.ids[0])} />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={BOTAO_DA_FAIXA}
              onClick={() => encerrarComum(true)}
            >
              {t("Ver")}
            </Button>
          </div>
          <BotaoFechar rotulo={t("Fechar")} aoFechar={() => encerrarComum(false)} />
        </div>
      </div>
    );
  }

  return (
    // `bg-background` por baixo do tom: os tons são translúcidos e a pilha é
    // `sticky` — sem fundo, a página rolada apareceria através da faixa.
    <div data-faixa-de-recado className="bg-background">
      {conteudo}
      <span aria-live="polite" className="sr-only">
        {anuncio}
      </span>
    </div>
  );
}

function TextoDaFaixaComum({ faixa, titulo }: { faixa: Faixa; titulo: string }) {
  const t = useT();
  const { avisos, oportunidades } = faixa;
  const n = String(avisos + oportunidades);

  if (faixa.tipo === "aviso") {
    return (
      <>
        <Info aria-hidden size={16} className="shrink-0 text-info" />
        <span className="break-words">
          <strong>{t("Aviso sobre o sistema.")}</strong> {titulo}
        </span>
      </>
    );
  }
  if (faixa.tipo === "oportunidade") {
    return (
      <>
        <Badge variant="neutral">
          <Megaphone aria-hidden size={12} />
          {t("Oportunidade")}
        </Badge>
        <span className="break-words">
          <span className="text-muted-foreground">{t("Conteúdo comercial de parceiro.")}</span> {titulo}
        </span>
      </>
    );
  }
  if (oportunidades === 0) {
    return (
      <>
        <Info aria-hidden size={16} className="shrink-0 text-info" />
        <strong className="break-words">
          {t("{n} avisos novos sobre o sistema.").replace("{n}", () => n)}
        </strong>
      </>
    );
  }
  if (avisos === 0) {
    return (
      <>
        <Badge variant="neutral">
          <Megaphone aria-hidden size={12} />
          {t("Oportunidades")}
        </Badge>
        <span className="break-words">
          <strong>{t("{n} oportunidades novas.").replace("{n}", () => n)}</strong>{" "}
          <span className="text-muted-foreground">{t("Conteúdo comercial de parceiros.")}</span>
        </span>
      </>
    );
  }
  return (
    <>
      <Info aria-hidden size={16} className="shrink-0 text-info" />
      <span className="break-words">
        <strong>{t("{n} recados novos:").replace("{n}", () => n)}</strong>{" "}
        {avisos === 1 && oportunidades === 1
          ? t("1 sobre o sistema e 1 oportunidade comercial.")
          : oportunidades === 1
            ? t("{a} sobre o sistema e 1 oportunidade comercial.").replace("{a}", () => String(avisos))
            : t("{a} sobre o sistema e {o} oportunidades comerciais.")
                .replace("{a}", () => String(avisos))
                .replace("{o}", () => String(oportunidades))}
      </span>
    </>
  );
}

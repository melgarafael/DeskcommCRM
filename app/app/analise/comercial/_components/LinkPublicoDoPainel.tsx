"use client";

/**
 * "Link para TV" na Configuração do painel comercial: gera, troca e revoga o
 * link público só leitura (`/painel/<chave>`).
 *
 * A chave aparece UMA vez, logo depois de gerar: o servidor guarda só o hash
 * e não sabe mostrá-la de novo. Perdeu o link? Gera outro (o anterior para de
 * abrir). Trocar e revogar pedem confirmação, porque derrubam a TV que estiver
 * usando o link atual.
 */
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import { copyToClipboard } from "@/lib/clipboard";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

const botao = "rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50";

type Confirmando = "trocar" | "revogar" | null;

export function LinkPublicoDoPainel({ ativoDesde }: { ativoDesde: string | null }) {
  const t = useT();
  const tag = useTagDeIdioma();
  const router = useRouter();
  const [ocupado, setOcupado] = useState(false);
  const [mensagem, setMensagem] = useState<string | null>(null);
  const [linkNovo, setLinkNovo] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState<Confirmando>(null);

  const desde = ativoDesde
    ? new Intl.DateTimeFormat(tag, { dateStyle: "short", timeStyle: "short" }).format(new Date(ativoDesde))
    : null;

  async function gerar() {
    setOcupado(true);
    setMensagem(null);
    setConfirmando(null);
    try {
      const resposta = await fetch("/api/v1/painel-comercial/link-publico", { method: "POST" });
      const json = (await resposta.json().catch(() => null)) as
        | { data?: { caminho?: string }; error?: { message?: string } }
        | null;
      if (!resposta.ok || !json?.data?.caminho) {
        setMensagem(json?.error?.message ?? t("Não foi possível gerar o link. Tente novamente."));
        return;
      }
      setLinkNovo(`${window.location.origin}${json.data.caminho}`);
      router.refresh();
    } catch {
      setMensagem(t("Não foi possível gerar o link. Tente novamente."));
    } finally {
      setOcupado(false);
    }
  }

  async function revogar() {
    setOcupado(true);
    setMensagem(null);
    setConfirmando(null);
    try {
      const resposta = await fetch("/api/v1/painel-comercial/link-publico", { method: "DELETE" });
      if (!resposta.ok) {
        const json = (await resposta.json().catch(() => null)) as { error?: { message?: string } } | null;
        setMensagem(json?.error?.message ?? t("Não foi possível revogar o link. Tente novamente."));
        return;
      }
      setLinkNovo(null);
      setMensagem(t("Link revogado. Quem tinha o link não vê mais o painel."));
      router.refresh();
    } catch {
      setMensagem(t("Não foi possível revogar o link. Tente novamente."));
    } finally {
      setOcupado(false);
    }
  }

  async function copiar() {
    if (!linkNovo) return;
    // `copyToClipboard` cobre também o navegador fora de contexto seguro (regra de `lib/clipboard.test.ts`).
    if (await copyToClipboard(linkNovo)) setMensagem(t("Link copiado."));
    else setMensagem(t("Não foi possível copiar. Selecione o link e copie à mão."));
  }

  return (
    <section aria-labelledby="link-para-tv" className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-col gap-1">
        <h2 id="link-para-tv" className="font-semibold">
          {t("Link para TV")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("Um link só leitura deste painel, para deixar aberto numa TV. Atualiza sozinho a cada 5 minutos. Não mostra a roleta nem a configuração.")}
        </p>
        <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100">
          {t("Qualquer pessoa com o link vê os números do painel, sem senha. Não publique o link; se ele vazar, gere outro ou revogue.")}
        </p>
      </div>

      <p className="text-sm">
        {desde ? `${t("Link ativo desde")} ${desde}.` : t("Nenhum link ativo.")}
      </p>

      {linkNovo ? (
        <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3">
          <label className="grid gap-1 text-xs font-medium">
            {t("Copie agora: este link não aparece de novo.")}
            <input
              readOnly
              value={linkNovo}
              onFocus={(e) => e.currentTarget.select()}
              className="rounded-md border bg-background px-2 py-1 font-mono text-xs"
            />
          </label>
          <div>
            <button type="button" className={botao} onClick={() => void copiar()}>
              {t("Copiar link")}
            </button>
          </div>
        </div>
      ) : null}

      {confirmando ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>
            {confirmando === "trocar"
              ? t("O link atual vai parar de funcionar. Gerar outro?")
              : t("O link atual vai parar de funcionar. Revogar?")}
          </span>
          <button
            type="button"
            className={`${botao} ${confirmando === "revogar" ? "border-destructive text-destructive" : ""}`}
            disabled={ocupado}
            onClick={() => void (confirmando === "trocar" ? gerar() : revogar())}
          >
            {confirmando === "trocar" ? t("Sim, gerar outro") : t("Sim, revogar")}
          </button>
          <button type="button" className={botao} disabled={ocupado} onClick={() => setConfirmando(null)}>
            {t("Cancelar")}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${botao} bg-primary text-primary-foreground`}
            disabled={ocupado}
            onClick={() => (desde ? setConfirmando("trocar") : void gerar())}
          >
            {desde ? t("Gerar outro link") : t("Gerar link")}
          </button>
          {desde ? (
            <button type="button" className={botao} disabled={ocupado} onClick={() => setConfirmando("revogar")}>
              {t("Revogar")}
            </button>
          ) : null}
        </div>
      )}

      {mensagem ? (
        <span role="status" className="text-sm">
          {mensagem}
        </span>
      ) : null}
    </section>
  );
}

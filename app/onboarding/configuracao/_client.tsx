"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  aplicarBlueprintDeConfiguracao,
  pularBlueprintDeConfiguracao,
} from "@/app/actions/onboarding/aplicarBlueprint";
import { useT } from "@/hooks/i18n/useT";
import {
  BLUEPRINTS,
  LIMITE_DO_ATALHO,
  LIMITE_DO_CORPO,
  LIMITE_DO_TITULO,
  MAXIMO_DE_RESPOSTAS,
  type BlueprintDeConfiguracao,
  type RespostaDoBlueprint,
} from "@/lib/onboarding/blueprint-de-configuracao";

/**
 * O blueprint proposto, EDITÁVEL antes de existir.
 *
 * ⚠️ O QUE SE GRAVA É O QUE ESTÁ NA TELA. A proposta viaja de volta no envio,
 * como no passo do funil: a action não reescolhe o catálogo nem reaplica um
 * texto que a pessoa não viu. A leitura só aconteceu no servidor; aqui não há
 * nenhuma escrita até o clique em aplicar.
 */
export function BlueprintClient({ inicial }: { inicial: BlueprintDeConfiguracao }) {
  const t = useT();
  const [escolhido, setEscolhido] = useState(inicial.id);
  const [respostas, setRespostas] = useState<RespostaDoBlueprint[]>(inicial.respostas);
  const [trocando, setTrocando] = useState(false);
  const [pending, startTransition] = useTransition();

  const incompleta = respostas.some((r) => !r.titulo.trim() || !r.corpo.trim());

  function renomear(indice: number, campo: keyof RespostaDoBlueprint, valor: string) {
    setRespostas((atuais) =>
      atuais.map((r, i) =>
        i === indice ? { ...r, [campo]: campo === "atalho" ? valor || null : valor } : r,
      ),
    );
  }

  function remover(indice: number) {
    setRespostas((atuais) => atuais.filter((_, i) => i !== indice));
  }

  function adicionar() {
    setRespostas((atuais) =>
      atuais.length >= MAXIMO_DE_RESPOSTAS
        ? atuais
        : [...atuais, { titulo: "", corpo: "", atalho: null }],
    );
  }

  function usarModelo(id: string) {
    const modelo = BLUEPRINTS.find((b) => b.id === id);
    if (!modelo) return;
    setEscolhido(modelo.id);
    setRespostas(modelo.respostas.map((r) => ({ ...r })));
    setTrocando(false);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-lg border bg-background p-6">
        <div>
          <h3 className="text-sm font-medium">{t("Respostas rápidas")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "Essas respostas entram como respostas rápidas compartilhadas do WhatsApp. Você continua podendo editar ou apagar depois em Respostas rápidas.",
            )}
          </p>
        </div>

        <ol className="space-y-3">
          {respostas.map((resposta, indice) => (
            <li key={indice} className="space-y-2 rounded-md border p-3">
              <div className="flex items-start justify-between gap-2">
                <span
                  aria-hidden
                  className="pt-2 text-xs text-muted-foreground"
                >
                  {indice + 1}
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <label className="block text-xs font-medium" htmlFor={`titulo-${indice}`}>
                    {t("Título")}
                  </label>
                  <Input
                    id={`titulo-${indice}`}
                    value={resposta.titulo}
                    onChange={(e) => renomear(indice, "titulo", e.target.value)}
                    maxLength={LIMITE_DO_TITULO}
                  />
                  <label className="block text-xs font-medium" htmlFor={`corpo-${indice}`}>
                    {t("Texto")}
                  </label>
                  <Textarea
                    id={`corpo-${indice}`}
                    value={resposta.corpo}
                    onChange={(e) => renomear(indice, "corpo", e.target.value)}
                    maxLength={LIMITE_DO_CORPO}
                    rows={3}
                  />
                  <label className="block text-xs font-medium" htmlFor={`atalho-${indice}`}>
                    {t("Atalho (opcional)")}
                  </label>
                  <Input
                    id={`atalho-${indice}`}
                    value={resposta.atalho ?? ""}
                    onChange={(e) => renomear(indice, "atalho", e.target.value)}
                    maxLength={LIMITE_DO_ATALHO}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => remover(indice)}
                >
                  {t("Remover")}
                </Button>
              </div>
            </li>
          ))}
        </ol>

        <div className="flex items-center justify-between pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={adicionar}
            disabled={respostas.length >= MAXIMO_DE_RESPOSTAS}
          >
            {t("Adicionar resposta")}
          </Button>
          {respostas.length >= MAXIMO_DE_RESPOSTAS ? (
            <span className="text-xs text-muted-foreground">
              {MAXIMO_DE_RESPOSTAS} {t("respostas é o máximo — mais que isso vira um catálogo, não um começo.")}
            </span>
          ) : null}
        </div>
      </div>

      <div className="space-y-3">
        {trocando ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {BLUEPRINTS.map((modelo) => (
              <button
                key={modelo.id}
                type="button"
                onClick={() => usarModelo(modelo.id)}
                className="rounded-md border p-3 text-left text-sm hover:bg-muted"
              >
                <span className="font-medium">{t(modelo.comoSeApresenta)}</span>
                <span className="mt-1 block text-xs text-muted-foreground">
                  {modelo.respostas.map((r) => r.titulo).join(" · ")}
                </span>
              </button>
            ))}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setTrocando(true)}
            className="text-sm text-muted-foreground underline underline-offset-2"
          >
            {t("Prefiro começar de um modelo pronto")}
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => startTransition(async () => void (await pularBlueprintDeConfiguracao()))}
        >
          {t("Pular por enquanto")}
        </Button>

        <div className="flex flex-wrap items-center gap-3">
          {incompleta ? (
            <span className="text-xs text-amber-700 dark:text-amber-500">
              {t("Dê um título e um texto para cada resposta.")}
            </span>
          ) : null}
          <Button
            type="button"
            disabled={pending || incompleta || respostas.length === 0}
            onClick={() =>
              startTransition(async () => {
                const fd = new FormData();
                fd.set("blueprint", JSON.stringify({ id: escolhido, respostas }));
                const res = await aplicarBlueprintDeConfiguracao(fd);
                // Sucesso redireciona no servidor; só o desfecho ruim volta.
                if (res && !res.ok) toast.error(t(res.erro));
              })
            }
          >
            {pending ? t("Aplicando...") : t("Aplicar estas respostas")}
          </Button>
        </div>
      </div>
    </div>
  );
}

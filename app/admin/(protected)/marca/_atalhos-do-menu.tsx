"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { updateAtalhosDoMenu } from "@/app/actions/settings/updateAtalhosDoMenu";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { MAX_ATALHOS_DO_MENU, hostDoAtalho, type AtalhoDoMenu } from "@/lib/branding/atalhos-do-menu";

type Linha = { nome: string; url: string };

/**
 * O cartão "Atalhos no menu" de `/admin/marca`: até 3 links que aparecem no
 * menu lateral de TODAS as organizações desta instalação, para quem vende o
 * CRM junto com outro sistema, uma central de ajuda ou um portal de faturas.
 *
 * Fica nesta tela porque é aparência da INSTALAÇÃO, como o CSS e o tema: o
 * admin de uma organização não decide o menu das outras.
 *
 * A lista segue a ordem de cadastro (sem subir/descer). Abaixo de cada
 * endereço, o HOST em punycode — é o que a barra mostra no `title`, e é como
 * um domínio parecido com o verdadeiro aparece de cara. Quem valida é a ação
 * (`updateAtalhosDoMenu`); a tela só mostra os erros por campo que ela devolve.
 */
export function AtalhosDoMenuDaInstalacao({ gravados }: { gravados: readonly AtalhoDoMenu[] }) {
  const t = useT();
  const router = useRouter();
  const [linhas, setLinhas] = useState<Linha[]>(gravados.map((a) => ({ nome: a.nome, url: a.url })));
  const [erros, setErros] = useState<Record<string, string>>({});
  const [isPending, startTransition] = useTransition();

  function mudar(indice: number, campo: keyof Linha, valor: string) {
    setLinhas((atual) => atual.map((l, i) => (i === indice ? { ...l, [campo]: valor } : l)));
  }

  function salvar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const r = await updateAtalhosDoMenu({ atalhos: linhas });
      if (r.ok) {
        setErros({});
        setLinhas(r.atalhos.map((a) => ({ nome: a.nome, url: a.url })));
        toast.success(t("Atalhos do menu salvos."));
        router.refresh();
        return;
      }
      if ("erros" in r) {
        setErros(r.erros);
        toast.error(t("Confira os atalhos marcados."));
        return;
      }
      toast.error(t(r.erro));
    });
  }

  return (
    <form onSubmit={salvar} className="max-w-3xl" data-testid="atalhos-do-menu">
      <Card className="space-y-4 p-6">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">{t("Atalhos no menu")}</h2>
          <p className="text-sm text-text-muted">
            {t(
              "Até 3 links que aparecem no menu lateral de todas as empresas desta instalação e abrem em nova aba. Servem para levar ao outro sistema que você vende junto, a uma central de ajuda ou a um portal de faturas.",
            )}
          </p>
        </div>

        {linhas.length === 0 && (
          <p className="text-sm text-text-muted">{t("Nenhum atalho. O menu fica como está.")}</p>
        )}

        <ol className="space-y-4">
          {linhas.map((linha, i) => {
            const host = hostDoAtalho(linha.url.trim());
            const chaveNome = `atalhos.${i}.nome`;
            const chaveUrl = `atalhos.${i}.url`;
            const erroNome = erros[chaveNome];
            const erroUrl = erros[chaveUrl];
            return (
              <li key={i} className="space-y-2 rounded-md border p-3" data-testid={`atalho-${i}`}>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <div className="space-y-1">
                    <Label htmlFor={`atalho-${i}-nome`}>{t("Nome no menu")}</Label>
                    <Input
                      id={`atalho-${i}-nome`}
                      value={linha.nome}
                      maxLength={64}
                      onChange={(e) => mudar(i, "nome", e.target.value)}
                      aria-invalid={erroNome ? true : undefined}
                      aria-describedby={erroNome ? `atalho-${i}-nome-erro` : undefined}
                      disabled={isPending}
                    />
                    {erroNome && (
                      <p id={`atalho-${i}-nome-erro`} className="text-xs text-destructive">
                        {t(erros[chaveNome]!)}
                      </p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`atalho-${i}-url`}>{t("Endereço (https://)")}</Label>
                    <Input
                      id={`atalho-${i}-url`}
                      value={linha.url}
                      inputMode="url"
                      spellCheck={false}
                      onChange={(e) => mudar(i, "url", e.target.value)}
                      aria-invalid={erroUrl ? true : undefined}
                      aria-describedby={`atalho-${i}-url-ajuda`}
                      disabled={isPending}
                    />
                    <p id={`atalho-${i}-url-ajuda`} className="text-xs text-text-muted">
                      {host ? (
                        <>
                          {t("Abre em")} <code data-testid={`atalho-${i}-host`}>{host}</code>
                        </>
                      ) : null}
                      {linha.url.includes("?") && (
                        <span className="block">
                          {t("Este endereço fica visível a todas as pessoas de todas as empresas.")}
                        </span>
                      )}
                    </p>
                    {erroUrl && <p className="text-xs text-destructive">{t(erros[chaveUrl]!)}</p>}
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={isPending}
                    onClick={() => {
                      setLinhas((atual) => atual.filter((_, j) => j !== i));
                      setErros({});
                    }}
                  >
                    {t("Remover")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>

        {erros.atalhos && <p className="text-sm text-destructive">{t(erros.atalhos)}</p>}

        <div className="flex flex-wrap justify-between gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isPending || linhas.length >= MAX_ATALHOS_DO_MENU}
            onClick={() => setLinhas((atual) => [...atual, { nome: "", url: "" }])}
          >
            {t("Adicionar atalho")}
          </Button>
          <Button type="submit" disabled={isPending}>
            {isPending ? t("Salvando…") : t("Salvar atalhos")}
          </Button>
        </div>
      </Card>
    </form>
  );
}

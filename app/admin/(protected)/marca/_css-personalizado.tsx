"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { updateCustomBrandingCss } from "@/app/actions/settings/updateCustomBrandingCss";
import { Aviso } from "@/components/ui/aviso";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";

const EXEMPLO_CLARO = `.text-muted-foreground {\n  color: #52645a;\n}\n\n.rounded-md {\n  border-radius: 12px;\n}`;
const EXEMPLO_ESCURO = `.nav-grupo-crm .rounded-md:hover {\n  background-color: #1f3a2b;\n}\n\n.card {\n  background-color: #10261a;\n}`;

/**
 * O editor das DUAS folhas de CSS personalizado (#4463).
 *
 * São dois campos porque o problema tem duas metades: uma cor fixa que fica boa
 * no claro fica ilegível no escuro, e até aqui não havia como escrever uma regra
 * só para o escuro. O campo do escuro é prefixado com
 * `:root:root[data-theme="dark"]` no servidor, então o texto que o cliente
 * escreve continua sendo só seletor de classe.
 */
export function CssPersonalizado({
  gravado,
  gravadoEscuro,
  erroAtual,
  erroAtualEscuro,
}: {
  gravado: string;
  gravadoEscuro: string;
  erroAtual: string | null;
  erroAtualEscuro: string | null;
}) {
  const t = useT();
  const router = useRouter();
  const [css, setCss] = useState(gravado);
  const [cssEscuro, setCssEscuro] = useState(gravadoEscuro);
  const [isPending, startTransition] = useTransition();

  function salvar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    startTransition(async () => {
      const resultado = await updateCustomBrandingCss({ claro: css, escuro: cssEscuro });
      if (resultado.ok) {
        toast.success(t("CSS personalizado salvo."));
        router.refresh();
        return;
      }
      toast.error(t(resultado.error));
    });
  }

  return (
    <form onSubmit={salvar}>
      <GrupoDeAjustes
        titulo={t("CSS personalizado")}
        descricao={t(
          "Ajustes visuais do login e de todas as telas, em todas as empresas desta instalação.",
        )}
        rodape={
          <div className="flex justify-end">
            <Button type="submit" disabled={isPending}>
              {isPending ? t("Salvando…") : t("Salvar CSS")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 px-5 py-4">
          {erroAtual ? (
            <Aviso
              tom="erro"
              titulo={t("O CSS salvo não foi aplicado porque contém uma regra inválida.")}
            >
              {erroAtual}
            </Aviso>
          ) : null}
          <Field
            label={t("CSS dos dois temas")}
            description={t(
              "Use seletores de classe e propriedades visuais (cores, bordas, sombras e tipografia). Sem seletores globais ou por ID, @rules, URLs, scripts, !important ou propriedades de layout e posicionamento. Até 16 KB. Deixe vazio e salve para remover.",
            )}
          >
            <Textarea
              id="custom_css"
              value={css}
              onChange={(evento) => setCss(evento.target.value)}
              rows={12}
              maxLength={16_384}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="font-mono text-xs"
            />
          </Field>
        </div>
        <div className="space-y-4 px-5 py-4">
          {erroAtualEscuro ? (
            <Aviso
              tom="erro"
              titulo={t("O CSS salvo não foi aplicado porque contém uma regra inválida.")}
            >
              {erroAtualEscuro}
            </Aviso>
          ) : null}
          <Field
            label={t("CSS do tema escuro")}
            description={t(
              "Vale só com o tema escuro ativo, e vence o campo de cima. As regras são as mesmas.",
            )}
          >
            <Textarea
              id="custom_css_escuro"
              value={cssEscuro}
              onChange={(evento) => setCssEscuro(evento.target.value)}
              rows={8}
              maxLength={16_384}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="font-mono text-xs"
            />
          </Field>
          <details className="text-sm">
            <summary className="w-fit cursor-pointer rounded-sm py-1.5 text-accent hover:underline">
              {t("Ver exemplo")}
            </summary>
            <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {EXEMPLO_CLARO}
            </pre>
            <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {EXEMPLO_ESCURO}
            </pre>
          </details>
        </div>
      </GrupoDeAjustes>
    </form>
  );
}

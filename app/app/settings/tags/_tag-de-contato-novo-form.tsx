"use client";

/**
 * A TAG DE CONTATO NOVO NA TELA DE TAGS (doc 436, opção B; ideia do #5441).
 *
 * Um campo só: o nome da tag. Vazio = desligado, que é como toda organização
 * nasce. Quem aplica a tag é o banco, ao criar a ficha (migration 9611); o
 * texto de ajuda diz de onde vêm as fichas novas e que as antigas ficam como
 * estão, porque "liguei e meus contatos não mudaram" é a primeira dúvida.
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirTagDeContatoNovo } from "@/app/actions/settings/definirTagDeContatoNovo";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { TAMANHO_MAXIMO_DA_TAG } from "@/lib/contacts/tag-normalizada";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

const ERRO: Record<string, string> = {
  validation_failed: "A tag passou do tamanho máximo.",
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um gerente ou administrador pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
  erro_ao_gravar: "Não consegui gravar agora. Tente de novo em instantes.",
};

export function TagDeContatoNovoForm({ tag, idioma }: { tag: string | null; idioma: Idioma }) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [texto, setTexto] = useState(tag ?? "");
  const [isPending, startTransition] = useTransition();

  function salvar(evento: React.FormEvent) {
    evento.preventDefault();
    startTransition(async () => {
      const r = await definirTagDeContatoNovo({ tag: texto });
      if (r.ok) {
        // Espelha o que o servidor normalizou (aparada, minúscula).
        setTexto(r.tag ?? "");
        toast.success(r.tag ? t("Tag de contato novo salva.") : t("Tag de contato novo desligada."));
        router.refresh();
        return;
      }
      toast.error(t(ERRO[r.error] ?? "Não consegui salvar agora."));
    });
  }

  return (
    <Card className="p-6">
      <form onSubmit={salvar} className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{t("Tag para contato novo")}</h3>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Toda ficha nova recebe esta tag ao nascer: de uma conversa nova no WhatsApp, Instagram ou Messenger, e da importação da agenda do celular, do histórico de conversas ou de empresas e pessoas. Contatos que já existem não são tocados.",
            )}
          </p>
        </div>

        <div className="flex max-w-sm flex-col gap-2">
          <Input
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            maxLength={TAMANHO_MAXIMO_DA_TAG}
            placeholder="novocontato"
            aria-label={t("Tag para contato novo")}
          />
          <p className="text-xs text-muted-foreground">
            {t("Deixe em branco para desligar — o comportamento de antes.")}
          </p>
        </div>

        <div>
          <Button type="submit" disabled={isPending}>
            {isPending ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </form>
    </Card>
  );
}

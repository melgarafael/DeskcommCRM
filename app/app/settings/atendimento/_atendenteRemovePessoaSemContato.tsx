"use client";

/**
 * A OPÇÃO DO DOC 544 (#6399): o atendente que exclui o último contato de uma
 * pessoa leva a pessoa junto, como o gerente?
 *
 * Só aparece com o módulo Empresas e pessoas ligado na empresa. Salva no clique,
 * como as vizinhas. O texto diz os dois lados: quem liga precisa saber que dá
 * aos atendentes o poder de excluir pessoas, e não só a que ficou sem contato
 * por acaso (doc 544, B2: nada nos dados distingue os dois casos, então a
 * opção diz o poder em vez de fingir uma guarda); quem deixa desligado, que a
 * pessoa sem contato fica até um gerente removê-la.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { definirAtendenteRemovePessoaSemContato } from "@/app/actions/settings/definirAtendenteRemovePessoaSemContato";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";

const ERRO: Record<string, string> = {
  unauthenticated: "Sua sessão expirou. Entre de novo.",
  forbidden_tenant: "Você não está em nenhuma organização ativa.",
  forbidden_role: "Só um administrador da organização pode mudar esta opção.",
  mfa_required: "Confirme o segundo fator para salvar esta mudança.",
};

export function AtendenteRemovePessoaSemContato({
  ligada,
  idioma,
  podeMudar,
}: {
  ligada: boolean;
  idioma: Idioma;
  /** Espelha o `admin` que a action cobra. Cortesia, não autorização. */
  podeMudar: boolean;
}) {
  const t = (texto: string) => traduzir(texto, idioma);
  const router = useRouter();
  const [valor, setValor] = useState(ligada);
  const [isPending, startTransition] = useTransition();

  function mudar(novo: boolean) {
    setValor(novo);
    startTransition(async () => {
      const r = await definirAtendenteRemovePessoaSemContato(novo);
      if (r.ok) {
        setValor(r.ligado);
        toast.success(t("Opção salva."));
        router.refresh();
        return;
      }
      setValor(!novo);
      toast.error(t(ERRO[r.error] ?? "Não consegui salvar agora."));
    });
  }

  return (
    <Card className="p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="atendente_remove_pessoa_sem_contato">
            {t("Atendente pode remover a pessoa que ficou sem contato")}
          </Label>
          <p className="max-w-2xl text-xs text-muted-foreground">
            {t(
              "Quando alguém exclui o último contato de uma pessoa, a pessoa fica sem telefone nem e-mail. Gerente e administrador sempre a removem junto, com os vínculos dela com empresas, e o diálogo de exclusão avisa antes. Ligar esta opção dá aos atendentes o poder de excluir pessoas, com os vínculos delas com empresas: na prática, qualquer pessoa desta empresa, não só a que ficou sem contato por acaso. Serve para a equipe em que ninguém é gerente. Cada pessoa removida fica registrada na auditoria. Desligada, o atendente exclui só o contato, e a pessoa fica até um gerente ou administrador usar \"Excluir pessoa\" na ficha dela.",
            )}
          </p>
          <p className="max-w-2xl text-xs" data-testid="atendente-remove-pessoa-estado">
            {valor
              ? t("Ligado: os atendentes podem excluir pessoas desta empresa, com os vínculos delas.")
              : t("Desligado: só gerente e administrador removem a pessoa junto com o último contato dela.")}
          </p>
          {!podeMudar && (
            <p className="text-xs text-muted-foreground">
              {t("Só um administrador da organização pode mudar esta opção.")}
            </p>
          )}
        </div>
        <Switch
          id="atendente_remove_pessoa_sem_contato"
          checked={valor}
          disabled={isPending || !podeMudar}
          onCheckedChange={mudar}
        />
      </div>
    </Card>
  );
}

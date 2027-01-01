"use client";

import { useState, useTransition } from "react";

import { updateSignupMode } from "@/app/actions/settings/updateSignupMode";
import { Aviso } from "@/components/ui/aviso";
import { GrupoDeAjustes, LinhaDeAjuste } from "@/components/ui/linha-de-ajuste";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";
import type { ModoDeCadastro } from "@/lib/auth/politica-de-cadastro";

/**
 * O interruptor salva na hora, sem botão de confirmar. É reversível com um
 * clique, e o registro de quem trocou (e de qual valor para qual) fica na
 * trilha de auditoria — que é onde a pergunta "por que ninguém mais consegue
 * criar conta?" é respondida.
 */
export function FormularioDeCadastro({ modoInicial }: { modoInicial: ModoDeCadastro }) {
  const t = useT();
  const [modo, setModo] = useState<ModoDeCadastro>(modoInicial);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, startTransition] = useTransition();

  function trocar(novo: ModoDeCadastro) {
    const anterior = modo;
    setErro(null);
    // Otimista, e com volta explícita no erro: sem a volta, uma falha de
    // gravação deixaria a tela dizendo "fechado" com o cadastro aberto — o
    // pior estado possível para uma configuração de acesso.
    setModo(novo);
    startTransition(async () => {
      const r = await updateSignupMode({ signup_mode: novo });
      if (!r.ok) {
        setModo(anterior);
        setErro(
          t(
            ehRecusaDeEscrita(r.error)
              ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
              : "Não deu para salvar. Tente de novo em instantes.",
          ),
        );
      }
    });
  }

  return (
    <>
      {modo === "so_convite" && (
        <Aviso tom="atencao">
          {t(
            "O convite é a única entrada, inclusive para você. Convide pela tela de Equipe antes de precisar.",
          )}
        </Aviso>
      )}
      <GrupoDeAjustes
        titulo={t("Quem pode criar conta")}
        descricao={t(
          "Vale para a instalação inteira. Quem já tem conta continua entrando normalmente.",
        )}
        rodape={
          erro ? (
            <p className="text-error-fg" role="alert">
              {erro}
            </p>
          ) : null
        }
      >
        <LinhaDeAjuste
          rotulo={t("Cadastro apenas por convite")}
          htmlFor="so-convite"
          descricao={
            modo === "so_convite"
              ? t(
                  "Só entra quem recebeu um convite. Quem abre o cadastro sem convite vai para o login.",
                )
              : modo === "com_aprovacao"
                ? t("Desligado: quem chega sem convite cria a conta e espera a sua aprovação.")
                : t("Desligado: qualquer pessoa cria uma conta e abre a própria empresa.")
          }
          controle={
            <Switch
              id="so-convite"
              checked={modo === "so_convite"}
              onCheckedChange={(ligado) => trocar(ligado ? "so_convite" : "aberto")}
              disabled={pendente}
              aria-label={t("Cadastro apenas por convite")}
            />
          }
        />
        {/* A chave do recorte do PR #714 (migration 0383). Nasce desligada, e
            fica inerte com o convite obrigatório: nesse modo ninguém sem
            convite chega a pedir empresa. */}
        <LinhaDeAjuste
          rotulo={t("Cadastro com aprovação")}
          htmlFor="com-aprovacao"
          descricao={
            modo === "com_aprovacao"
              ? t(
                  "Quem cria conta sem convite pede a empresa, e ela só é criada quando você aprova o pedido nesta tela.",
                )
              : modo === "so_convite"
                ? t("Não se aplica: com o convite obrigatório, ninguém chega a pedir empresa.")
                : t("Ligue se você hospeda várias empresas e quer decidir quem entra.")
          }
          controle={
            <Switch
              id="com-aprovacao"
              checked={modo === "com_aprovacao"}
              onCheckedChange={(ligado) => trocar(ligado ? "com_aprovacao" : "aberto")}
              disabled={pendente || modo === "so_convite"}
              aria-label={t("Cadastro com aprovação")}
            />
          }
        />
      </GrupoDeAjustes>
    </>
  );
}

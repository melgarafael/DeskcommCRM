"use client";

import { useState } from "react";

import { salvarAtivacaoAssistente } from "@/app/actions/settings/ativacaoAssistente";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { MENSAGEM_DA_RECUSA_DE_ESCRITA } from "@/lib/auth/recusa-de-escrita-de-admin";
import {
  POLITICAS_ASSISTENTE,
  type PoliticaAssistente,
} from "@/lib/instalacao/politica-assistente";

export function AtivacaoAssistente({ inicial }: { inicial: PoliticaAssistente | null }) {
  const t = useT();
  const [salva, setSalva] = useState(inicial);
  const [escolha, setEscolha] = useState(inicial);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState("");
  const [confirmada, setConfirmada] = useState(false);
  const opcoes = {
    individual: t("Cada empresa decide"),
    todas: t("Ligado por padrão para todas as empresas"),
    desligado: t("Desligado para todas"),
  };

  async function salvar() {
    if (!escolha || !salva || enviando) return;
    setEnviando(true);
    setConfirmada(false);
    const falha = t("Não foi possível confirmar a ativação. Recarregue a página.");
    try {
      const resultado = await salvarAtivacaoAssistente({ anterior: salva, politica: escolha });
      if (!resultado.ok) {
        const codigo = resultado.error;
        setErro(
          codigo === "conflito"
            ? t("A configuração mudou. Recarregue a página e tente novamente.")
            : codigo === "falha"
              ? falha
              : t(MENSAGEM_DA_RECUSA_DE_ESCRITA[codigo]),
        );
        return;
      }
      setSalva(resultado.politica);
      setConfirmada(true);
    } catch {
      setErro(falha);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <fieldset className="mt-4 space-y-3 border-t pt-4" disabled={enviando}>
      <legend className="text-sm font-medium">{t("Ativação do assistente")}</legend>
      {!salva ? (
        <p role="alert">{t("Não foi possível verificar a ativação do assistente.")}</p>
      ) : (
        <>
          {POLITICAS_ASSISTENTE.map((valor) => (
            <label key={valor} className="flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="radio"
                name="ativacao-assistente"
                value={valor}
                checked={escolha === valor}
                onChange={() => {
                  setEscolha(valor);
                  setErro("");
                  setConfirmada(false);
                }}
              />
              {opcoes[valor]}
            </label>
          ))}
          <p className="max-w-2xl text-sm text-text-muted">
            {escolha === "todas"
              ? t(
                  "A IA começa ligada nas empresas novas e nas que ainda não escolheram. Quem desligou continua com a IA desligada. Cada empresa pode mudar sua escolha e usa seu próprio provedor.",
                )
              : escolha === "individual"
                ? t("Cada empresa mantém sua escolha anterior. Nas novas, a IA começa desligada.")
                : t("A IA fica indisponível sem apagar as escolhas das empresas.")}
          </p>
          <Button
            type="button"
            size="sm"
            disabled={salva === escolha || enviando || !!erro}
            onClick={salvar}
          >
            {enviando ? t("Salvando…") : t("Salvar ativação")}
          </Button>
          {confirmada && (
            <p role="status" className="text-sm">
              {t("Ativação salva.")}
            </p>
          )}
          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

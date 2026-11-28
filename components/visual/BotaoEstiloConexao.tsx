"use client";

import { useT } from "@/hooks/i18n/useT";
import { interpolarTexto } from "@/lib/assistente-gerencial/textos";
import { Button } from "@/components/ui/button";
import { FlowArrow } from "@/lib/ui/icons";
import { proximoEstiloConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";

export function BotaoEstiloConexao({
  estilo,
  onClick,
}: {
  estilo: EstiloConexao;
  onClick: () => void;
}) {
  const t = useT();
  const nomeTraduzido = (id: EstiloConexao) =>
    id === "angular" ? t("Angular (atual)") : id === "suave" ? t("Curva suave") : t("Curva fluida");
  const atual = nomeTraduzido(estilo);
  const proximo = nomeTraduzido(proximoEstiloConexao(estilo));
  const rotulo = interpolarTexto(
    t("Linhas do canvas: {atual}. Clique para usar {proximo} em todas as conexões."),
    { atual, proximo },
  );
  return (
    <Button
      type="button"
      size="icon"
      variant="outline"
      className="shrink-0 bg-surface shadow-xs"
      aria-label={rotulo}
      title={rotulo}
      onClick={onClick}
    >
      <FlowArrow aria-hidden />
    </Button>
  );
}

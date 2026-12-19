"use client";

import { useT } from "@/hooks/i18n/useT";
import { Button } from "@/components/ui/button";
import { FlowArrow } from "@/lib/ui/icons";
import { nomesEstiloConexao, proximoEstiloConexao, type EstiloConexao } from "@/lib/visual/estilo-conexao";

export function BotaoEstiloConexao({
  estilo,
  onClick,
}: {
  estilo: EstiloConexao;
  onClick: () => void;
}) {
  const t = useT();
  const atual = t(nomesEstiloConexao[estilo]);
  const proximo = t(nomesEstiloConexao[proximoEstiloConexao(estilo)]);
  const rotulo = t("Linhas do canvas: {atual}. Clique para usar {proximo} em todas as conexões.").replace("{atual}", atual).replace("{proximo}", proximo);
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

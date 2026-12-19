"use client";
import { useT } from "@/hooks/i18n/useT";
import type { IndicadorComercial, LeituraComercial } from "@/lib/leads/leitura-comercial";

/**
 * O CONSUMIDOR MÍNIMO da leitura comercial (#4088): mostra o indicador e os
 * motivos do negócio onde a nota e o radar já aparecem — no cabeçalho do
 * dossiê (nota) e na linha do radar (risco) —, sem painel novo.
 *
 * O texto dos motivos e das faltas já chega traduzido pela rota; aqui só o
 * título e o rótulo do indicador passam pelo dicionário da tela.
 */
const ROTULO_DO_INDICADOR: Record<IndicadorComercial, string> = {
  risco: "Risco",
  oportunidade: "Oportunidade",
  acompanhar: "Acompanhar",
  insuficiente: "Insuficiente",
};

export function LeituraComercialDoNegocio({
  leitura,
  compacto = false,
}: {
  leitura: LeituraComercial;
  compacto?: boolean;
}) {
  const t = useT();

  return (
    <section
      data-testid="leitura-comercial"
      data-indicador={leitura.indicador}
      data-risco={leitura.risco}
      className={compacto ? "mt-1 text-[11px]" : "rounded-md border border-border p-2 text-xs"}
    >
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="font-medium text-text">{t("Leitura comercial")}</span>
        <span
          data-testid="leitura-indicador"
          className="font-medium text-text-muted"
        >
          {t(ROTULO_DO_INDICADOR[leitura.indicador])}
        </span>
      </p>

      {leitura.motivos.length > 0 ? (
        <ul className="mt-0.5 space-y-0.5">
          {leitura.motivos.map((motivo, i) => (
            <li
              key={`${motivo.tipo}-${motivo.frase}-${i}`}
              data-testid="leitura-motivo"
              data-tipo={motivo.tipo}
              className="flex flex-wrap items-baseline gap-x-1 text-text-muted"
            >
              {motivo.pontos !== null ? (
                <span className="shrink-0 tabular-nums">
                  {motivo.pontos > 0 ? "+" : "−"}
                  {Math.abs(motivo.pontos)}
                </span>
              ) : null}
              <span className="min-w-0 text-text">{motivo.frase}</span>
              <span className="text-[10px] text-text-muted">
                {motivo.origem.tabela}.{motivo.origem.campo}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {leitura.faltas.map((falta, i) => (
        <p
          key={`${falta.codigo}-${i}`}
          data-testid="leitura-falta"
          className="mt-0.5 text-text-muted"
        >
          <span className="text-text">{falta.frase}</span>{" "}
          <span className="text-[10px] text-text-muted">
            {falta.origem.tabela}.{falta.origem.campo}
          </span>
        </p>
      ))}
    </section>
  );
}

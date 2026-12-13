"use client";

/**
 * A série diária do painel comercial — o mesmo Recharts e o mesmo desenho do
 * `SeriePanel` de Desempenho. Recebe os baldes prontos do servidor (agregados)
 * e os rótulos já traduzidos.
 */
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

const CORES = ["var(--color-primary, #2563eb)", "#16a34a", "#d97706", "#7c3aed"];

export function GraficoDiario({
  dados,
  series,
}: {
  dados: Array<Record<string, string | number>>;
  series: { chave: string; rotulo: string }[];
}) {
  const tag = useTagDeIdioma();
  const rotuloDoDia = (dia: string) => {
    const d = new Date(`${dia}T00:00:00`);
    return Number.isNaN(d.getTime()) ? dia : d.toLocaleDateString(tag, { day: "2-digit", month: "2-digit" });
  };
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={dados} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
          <XAxis dataKey="dia" tickFormatter={rotuloDoDia} fontSize={12} />
          <YAxis allowDecimals={false} fontSize={12} width={40} />
          <Tooltip labelFormatter={(v) => rotuloDoDia(String(v))} />
          <Legend />
          {series.map((s, i) => (
            <Line
              key={s.chave}
              type="monotone"
              dataKey={s.chave}
              name={s.rotulo}
              stroke={CORES[i % CORES.length]}
              strokeWidth={2}
              dot={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

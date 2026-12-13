/**
 * Os blocos de apresentação do painel comercial (servidor): número do topo,
 * tabela e aviso de "aguardando dado". Só desenham o que recebem, já traduzido.
 */
import type { ReactNode } from "react";

export function Numero({ rotulo, valor, dica }: { rotulo: string; valor: string; dica?: string }) {
  return (
    <div className="rounded-xl border bg-card px-4 py-3">
      <span className="block text-xs text-muted-foreground">{rotulo}</span>
      <strong className="mt-1 block text-2xl tabular-nums">{valor}</strong>
      {dica ? <span className="mt-1 block text-xs text-muted-foreground">{dica}</span> : null}
    </div>
  );
}

export function Secao({ titulo, children, nota }: { titulo: string; children: ReactNode; nota?: string }) {
  return (
    <section className="rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <h2 className="font-semibold">{titulo}</h2>
        {nota ? <span className="text-xs text-muted-foreground">{nota}</span> : null}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Tabela({
  colunas,
  linhas,
  vazio,
}: {
  colunas: string[];
  linhas: (string | number)[][];
  vazio: string;
}) {
  if (!linhas.length) return <p className="text-sm text-muted-foreground">{vazio}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {colunas.map((c, i) => (
              <th key={c} scope="col" className={`px-3 py-2 ${i > 0 ? "text-right" : ""}`}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {linhas.map((linha, i) => (
            <tr key={`${String(linha[0])}-${i}`}>
              {linha.map((celula, j) => (
                <td key={j} className={`px-3 py-2 ${j > 0 ? "text-right tabular-nums" : "font-medium"}`}>
                  {celula}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

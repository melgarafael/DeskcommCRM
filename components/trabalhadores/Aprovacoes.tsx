"use client";

import Link from "next/link";
import { useState } from "react";

import { EmptyState } from "@/components/empty/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { usePropostas } from "@/hooks/trabalhadores/consultas";
import type { FiltroDeProposta } from "@/lib/trabalhadores/respostas";
import { ClipboardText } from "@/lib/ui/icons";

import { dataHora } from "./formatos";
import { CarregarMais, Casca, Consulta, Lista, useFormato } from "./pecas";
import { OPERACAO, ORIGEM_DA_PROPOSTA, situacaoNaTela } from "./rotulos";

const FILTROS: { valor: FiltroDeProposta; rotulo: string }[] = [
  { valor: "pendentes", rotulo: "Esperando decisão" },
  { valor: "decididas", rotulo: "Já decididas" },
  { valor: "todas", rotulo: "Todas" },
];

export function Aprovacoes() {
  const { t, tag, fuso } = useFormato();
  const [filtro, setFiltro] = useState<FiltroDeProposta>("pendentes");
  const consulta = usePropostas(filtro);
  return (
    <Casca aba="/app/trabalhadores/aprovacoes">
      <p className="max-w-3xl text-sm text-text-muted">
        {t("Tudo o que espera a sua decisão está aqui: o que a equipe preparou e o que os seus agentes sugeriram aprender.")}
      </p>
      <div role="group" aria-label={t("Filtrar propostas")} className="flex flex-wrap gap-2">
        {FILTROS.map((f) => (
          <Button
            key={f.valor}
            size="sm"
            variant="outline"
            ativo={f.valor === filtro}
            aria-pressed={f.valor === filtro}
            onClick={() => setFiltro(f.valor)}
          >
            {t(f.rotulo)}
          </Button>
        ))}
      </div>
      <Consulta
        consulta={{ ...consulta, data: consulta.data?.pages.flatMap((p) => p.data) }}
        estaVazio={(l) => l.length === 0}
        vazio={
          <EmptyState
            icon={ClipboardText}
            headline="Nada para mostrar aqui"
            subcopy="Quando a equipe preparar uma mudança, ela aparece aqui com o antes e o depois. Só muda o que você aprovar ou o que couber no limite que você autorizou antes."
          />
        }
      >
        {(lista) => (
          <Lista rotulo={t("Propostas")}>
            {lista.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                <div className="min-w-0 flex-1 basis-60 space-y-1">
                  <Link
                    href={`/app/trabalhadores/propostas/${p.id}`}
                    className="font-medium [overflow-wrap:anywhere] hover:underline focus-visible:ring-2 focus-visible:ring-accent-500 focus-visible:outline-hidden"
                  >
                    {p.titulo ?? t(OPERACAO[p.operacao])}
                  </Link>
                  <p className="text-xs text-text-muted">
                    {[
                      t(OPERACAO[p.operacao]),
                      p.tarefa_id === null && p.origem ? t(ORIGEM_DA_PROPOSTA[p.origem]) : null,
                      p.itens_total === 1
                        ? t("1 mudança")
                        : t("{n} mudanças").replace("{n}", p.itens_total.toLocaleString(tag)),
                      p.situacao === "em_revisao" && p.valida_ate
                        ? t("vale até {data}").replace("{data}", dataHora(p.valida_ate, tag, fuso))
                        : dataHora(p.criada_em, tag, fuso),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {p.situacao === "em_revisao" && !p.posso_decidir ? (
                    <p className="text-xs text-text-muted">{t("Só um administrador pode aprovar.")}</p>
                  ) : null}
                </div>
                <Badge variant={situacaoNaTela(p).tom}>{t(situacaoNaTela(p).rotulo)}</Badge>
              </li>
            ))}
          </Lista>
        )}
      </Consulta>
      <CarregarMais consulta={consulta} />
    </Casca>
  );
}

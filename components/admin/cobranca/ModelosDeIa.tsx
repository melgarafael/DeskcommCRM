"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import { formatarDolaresPorMilhao } from "@/lib/ai/catalogo/preco-do-modelo";
import { apiClient } from "@/lib/api/client";
import type { ModeloOferecido } from "@/lib/ai/modelos-do-plano/vocabulario";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

/**
 * Os modelos que rodam com a chave da instalação, em todos os planos. `lib/ai/modelos-do-plano/regra.ts`.
 * `guiaHref` vem pronto da página (`enderecoDaDocumentacao`), já `null` com marca própria.
 */
export function ModelosDosPlanos({ modelos, atuais, guiaHref }: { modelos: ModeloOferecido[]; atuais: string[]; guiaHref: string | null }) {
  const t = useT();
  return (
    <ListaDeModelos
      titulo={t("Modelos de IA incluídos nos planos")}
      explicacao={t("Seus clientes só podem trocar o atendente para um destes modelos, que a sua chave paga. Para usar outro, eles cadastram a própria chave.")}
      vazio={t("Nenhum marcado: os clientes podem usar qualquer modelo com a sua chave.")}
      url="/api/v1/admin/cobranca/modelos"
      modelos={modelos}
      atuais={atuais}
      incluidos={[]}
      guiaHref={guiaHref}
    />
  );
}

/** Os modelos a mais desta empresa, além dos de todos os planos. */
export function ModelosDaEmpresa({ orgId, modelos, incluidos, atuais }: { orgId: string; modelos: ModeloOferecido[]; incluidos: string[]; atuais: string[] }) {
  const t = useT();
  return (
    <ListaDeModelos
      titulo={t("Modelos de IA só para esta empresa")}
      explicacao={t("Libere aqui um modelo mais caro só para ela. A sua chave paga, e o gasto entra no limite de IA do plano dela: com um modelo mais caro, o limite chega antes.")}
      vazio={t("Nenhum a mais: valem os modelos incluídos nos planos.")}
      url={`/api/v1/admin/tenants/${orgId}/modelos`}
      modelos={modelos}
      atuais={atuais}
      incluidos={incluidos}
    />
  );
}

interface PropsDaLista {
  titulo: string;
  explicacao: string;
  vazio: string;
  url: string;
  modelos: ModeloOferecido[];
  atuais: string[];
  /** Já valem por outro caminho: aparecem marcados e travados. */
  incluidos: string[];
  guiaHref?: string | null;
}

function ListaDeModelos({ titulo, explicacao, vazio, url, modelos, atuais, incluidos, guiaHref }: PropsDaLista) {
  const t = useT();
  const idioma = useIdioma();
  const router = useRouter();
  const [marcados, setMarcados] = useState<ReadonlySet<string>>(new Set(atuais));
  const [ocupado, setOcupado] = useState(false);
  // Um modelo já liberado que saiu do catálogo continua à vista: salvar não pode apagá-lo calado.
  const foraDoCatalogo = atuais.filter((id) => !modelos.some((m) => m.id === id));
  const linhas: ModeloOferecido[] = [...foraDoCatalogo.map((id) => ({ id, nome: id, entrada: null, saida: null })), ...modelos];
  const preco = (v: number | null) => formatarDolaresPorMilhao(v, idioma) ?? "—";

  function marcar(id: string, sim: boolean) {
    const novo = new Set(marcados);
    if (sim) novo.add(id);
    else novo.delete(id);
    setMarcados(novo);
  }

  async function salvar() {
    setOcupado(true);
    try {
      await apiClient.patch(url, { modelos: [...marcados] });
      toast.success(t("Modelos salvos."));
      router.refresh();
    } catch (e) {
      showApiError(e);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <Card className="max-w-2xl space-y-4 p-6" data-testid="modelos-de-ia">
      <div className="space-y-1">
        <h2 className="text-base font-semibold">{titulo}</h2>
        <p className="text-sm text-muted-foreground">{explicacao}</p>
        {guiaHref && (
          <p className="text-xs">
            <a
              href={guiaHref}
              target="_blank"
              rel="noopener noreferrer"
              className="text-muted-foreground underline hover:text-foreground"
            >
              {t("Como funciona (guia)")}
            </a>
          </p>
        )}
        <p className="text-sm font-medium">{marcados.size === 0 ? vazio : `${t("Modelos marcados:")} ${marcados.size}`}</p>
      </div>
      <ul className="max-h-80 space-y-1 overflow-y-auto rounded-md border p-2">
        {linhas.map((m) => {
          const incluido = incluidos.includes(m.id);
          return (
            <li key={m.id}>
              <label className="flex cursor-pointer items-center gap-3 rounded-sm px-2 py-1.5 text-sm hover:bg-accent">
                <input
                  type="checkbox"
                  className="size-4 shrink-0"
                  checked={incluido || marcados.has(m.id)}
                  disabled={incluido}
                  onChange={(e) => marcar(m.id, e.target.checked)}
                />
                <span className="min-w-0 flex-1 truncate">{m.nome}</span>
                {incluido && <span className="shrink-0 text-xs text-muted-foreground">{t("Em todos os planos")}</span>}
                <span className="shrink-0 text-xs text-muted-foreground">{`${preco(m.entrada)} · ${preco(m.saida)}`}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        {t("Preço de entrada e de saída por 1 milhão de tokens. O modelo padrão do produto vale sempre. Quem já atendia com outro modelo segue até 01/02/2027, com aviso na Central.")}
      </p>
      <Button disabled={ocupado} onClick={() => void salvar()}>{t("Salvar modelos")}</Button>
    </Card>
  );
}

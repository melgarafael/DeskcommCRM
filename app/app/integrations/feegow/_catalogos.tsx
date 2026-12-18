"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Panel, Pick } from "../_ui";
import { useT } from "@/hooks/i18n/useT";

type Item = {
  id: number | string;
  nome: string;
  unidade_id: number | null;
  valor_centavos: number | null;
  planos: { plano_id: number; plano: string }[];
};

export function CatalogosFeegow({ configurado }: { configurado: boolean }) {
  const t = useT();
  const categorias = [
    ["unidades", t("Unidades")],
    ["locais", t("Locais")],
    ["profissionais", t("Profissionais")],
    ["especialidades", t("Especialidades")],
    ["procedimentos", t("Procedimentos (consultas particulares)")],
    ["convenios", t("Convênios e planos")],
  ] as const;
  const [categoria, setCategoria] = useState<string>("unidades");
  const [itens, setItens] = useState<Item[] | null>(null);
  const [erro, setErro] = useState("");
  const [buscando, setBuscando] = useState(false);

  async function consultar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBuscando(true);
    setErro("");
    setItens(null);
    try {
      const resposta = await fetch(
        `/api/v1/integrations/feegow/catalogos?categoria=${encodeURIComponent(categoria)}`,
      );
      const json = await resposta.json();
      if (!resposta.ok) {
        setErro(json.error?.message ?? t("Não foi possível carregar o catálogo."));
        return;
      }
      setItens(json.data);
    } catch {
      setErro(t("Conexão indisponível. Tente novamente."));
    } finally {
      setBuscando(false);
    }
  }

  return (
    <Panel
      title={t("Catálogos do Feegow")}
      description={t("Consulte os cadastros da clínica e confira seus identificadores.")}
    >
      {configurado ? (
        <form className="flex flex-wrap items-end gap-3" onSubmit={consultar}>
          <Pick
            label={t("Catálogo")}
            value={categoria}
            placeholder=""
            disabled={buscando}
            onChange={(event) => {
              setCategoria(event.target.value);
              setItens(null);
              setErro("");
            }}
            options={categorias.map(([id, nome]) => ({ value: id, label: nome }))}
          />
          <Button type="submit" disabled={buscando}>
            {buscando ? t("Consultando…") : t("Consultar catálogo")}
          </Button>
        </form>
      ) : (
        <p>{t("Salve a conexão na aba Configuração para consultar os catálogos.")}</p>
      )}
      {erro && (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 p-3 text-sm text-destructive"
        >
          {erro}
        </p>
      )}
      {itens?.length === 0 && <p>{t("Nenhum registro encontrado.")}</p>}
      {itens && itens.length > 0 && (
        <ul className="divide-y rounded-lg border px-4" aria-live="polite">
          {itens.map((item, indice) => (
            <li key={`${item.id}:${indice}`} className="py-3">
              <p className="font-medium">{item.nome}</p>
              <p className="text-muted-foreground">
                ID {item.id}
                {categoria === "locais" &&
                  item.unidade_id !== null &&
                  ` · ${t("Unidade")} ${item.unidade_id}`}
                {item.valor_centavos !== null &&
                  ` · ${(item.valor_centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}`}
              </p>
              {item.planos.length > 0 && (
                <ul className="mt-1">
                  {item.planos.map((plano) => (
                    <li key={plano.plano_id}>
                      {plano.plano} · ID {plano.plano_id}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

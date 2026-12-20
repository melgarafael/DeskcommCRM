"use client";
/**
 * AS SUGESTÕES DAS ETIQUETAS DO PÚBLICO DA CAMPANHA (#6404).
 *
 * ─── Por que o `datalist` e não um seletor novo ─────────────────────────────
 *
 * Os dois campos de público ("Com alguma destas etiquetas" e "Sem nenhuma
 * destas etiquetas") são texto separado por vírgula e continuam sendo: a lista
 * de sugestões vem do MESMO vocabulário de contatos que a ficha e o Inbox já
 * leem (`useContactTagVocabulary`), sem mudar a string nem o array que o
 * filtro salva. Assim a pessoa escolhe um nome existente em vez de copiar e
 * colar, e o que já estava digitado (inclusive uma etiqueta nova) continua
 * aceito.
 *
 * ─── O aviso de nome inexistente ────────────────────────────────────────────
 *
 * Um erro de digitação antes deixava contatos de fora sem aviso. Quando o
 * vocabulário da organização já chegou, comparamos cada nome digitado pela
 * MESMA chave larga do autocompletar (sem caixa e sem acento) e mostramos os
 * que não casam com nenhuma etiqueta existente. Sem a lista carregada não há
 * como afirmar que um nome não existe, então não aparece aviso.
 */
import { useMemo } from "react";

import { Input } from "@/components/ui/input";
import { useOrgIdDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";
import {
  chaveDeComparacaoDeEtiqueta,
  etiquetaExistentePara,
  etiquetasConhecidas,
} from "@/lib/contacts/etiquetas";

/** A lista separada por vírgula vira nomes aparados, sem vazios. */
export function etiquetasDoTexto(bruto: string): string[] {
  return bruto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Os nomes digitados nos dois campos que não casam com o vocabulário da
 * organização, na ordem em que apareceram e sem repetir pela chave de
 * comparação. Um nome vazio não é um erro de digitação.
 */
export function etiquetasDesconhecidas(
  textos: readonly string[],
  conhecidas: readonly string[],
): string[] {
  const vistas = new Set<string>();
  const desconhecidas: string[] = [];
  for (const texto of textos) {
    for (const nome of etiquetasDoTexto(texto)) {
      const chave = chaveDeComparacaoDeEtiqueta(nome);
      if (vistas.has(chave)) continue;
      vistas.add(chave);
      if (etiquetaExistentePara(conhecidas, nome) === null) desconhecidas.push(nome);
    }
  }
  return desconhecidas;
}

interface CampoProps {
  id: string;
  value: string;
  onChange: (valor: string) => void;
  placeholder?: string;
}

/**
 * O `<Input>` de sempre com a lista de sugestões do vocabulário da
 * organização. O `value` continua a string separada por vírgula e o `onChange`
 * continua recebendo esse texto cru — nada muda no que a tela salva.
 */
export function CampoDeEtiquetasDoPublico({ id, value, onChange, placeholder }: CampoProps) {
  const t = useT();
  const orgId = useOrgIdDaOrgAtiva();
  const vocabulario = useContactTagVocabulary(orgId);
  const sugestoes = useMemo(
    () => etiquetasConhecidas({ vocabulario: vocabulario.data }),
    [vocabulario.data],
  );
  const listaId = `${id}-sugestoes`;

  return (
    <>
      <Input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder ?? t("separe por vírgula")}
        list={listaId}
        autoComplete="off"
      />
      <datalist id={listaId}>
        {sugestoes.map((tag) => (
          <option key={tag} value={tag} />
        ))}
      </datalist>
    </>
  );
}

interface AvisoProps {
  comAlgumaTag: string;
  semTags: string;
}

/**
 * O aviso da prévia para os nomes digitados que ainda não existem como
 * etiqueta da organização. Só aparece depois que o vocabulário chegou.
 */
export function AvisoDeEtiquetasDesconhecidas({ comAlgumaTag, semTags }: AvisoProps) {
  const t = useT();
  const orgId = useOrgIdDaOrgAtiva();
  const vocabulario = useContactTagVocabulary(orgId);
  const conhecidas = useMemo(
    () => etiquetasConhecidas({ vocabulario: vocabulario.data }),
    [vocabulario.data],
  );
  const desconhecidas = useMemo(
    () => etiquetasDesconhecidas([comAlgumaTag, semTags], conhecidas),
    [comAlgumaTag, semTags, conhecidas],
  );

  if (!Array.isArray(vocabulario.data) || desconhecidas.length === 0) return null;

  return (
    <p
      role="status"
      data-testid="aviso-etiquetas-desconhecidas"
      className="text-sm text-amber-600"
    >
      {t("Estas etiquetas não existem na organização:")}{" "}
      <strong>{desconhecidas.join(", ")}</strong>
    </p>
  );
}

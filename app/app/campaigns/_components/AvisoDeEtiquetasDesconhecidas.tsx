"use client";
/**
 * O AVISO DA PRÉVIA PARA ETIQUETA QUE NÃO EXISTE NA ORGANIZAÇÃO (#6404).
 *
 * ─── Por que ele existe ─────────────────────────────────────────────────────
 *
 * Desde o #6555 os campos de público das campanhas são seletores de chips: um
 * nome digitado que ainda não existe vira chip e o filtro é salvo como sempre.
 * O que faltava era o aviso: com um erro de digitação, o chip entra na lista e
 * a prévia traz zero contatos em silêncio.
 *
 * ─── Por que a conferência usa a busca COMPLETA ─────────────────────────────
 *
 * A leitura sem busca de `GET /api/v1/contact-tags` lê só os 1000 contatos com
 * etiqueta atualizados mais recentemente e devolve no máximo 200 etiquetas.
 * Para SUGERIR isso basta; para AFIRMAR que um nome não existe, não: uma
 * etiqueta que só está em contato antigo apareceria como inexistente e quem
 * confiasse no aviso apagaria um filtro válido. Cada nome é conferido com a
 * busca (`?busca=`, RPC `fn_vocabulario_de_tags_pagina`), que enxerga o
 * vocabulário curado inteiro — o mesmo caminho que o campo de chips já usa nas
 * sugestões.
 *
 * Sem resposta do vocabulário (carregando ou erro) não há aviso: não dá para
 * afirmar que um nome não existe.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import { useOrgIdDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";
import { chaveDeComparacaoDeEtiqueta, etiquetaExistentePara } from "@/lib/contacts/etiquetas";

/**
 * Os nomes que valem no filtro, sem repetir pela chave larga (caixa e acento),
 * na ordem em que apareceram. Texto vazio não é nome.
 */
export function nomesDoFiltro(textos: readonly (string | null | undefined)[]): string[] {
  const vistas = new Set<string>();
  const nomes: string[] = [];
  for (const texto of textos) {
    for (const bruto of (texto ?? "").split(",")) {
      const nome = bruto.trim();
      if (nome === "") continue;
      const chave = chaveDeComparacaoDeEtiqueta(nome);
      if (vistas.has(chave)) continue;
      vistas.add(chave);
      nomes.push(nome);
    }
  }
  return nomes;
}

interface ConferirProps {
  nome: string;
  aoConferir: (chave: string, existe: boolean) => void;
}

/**
 * Uma consulta POR NOME na busca completa. Chamada como filho (um componente
 * por nome) para o hook de react-query rodar no nível de componente, e não em
 * laço.
 */
function ConferirEtiqueta({ nome, aoConferir }: ConferirProps) {
  const orgId = useOrgIdDaOrgAtiva();
  const consulta = useContactTagVocabulary(orgId, nome);
  const chave = chaveDeComparacaoDeEtiqueta(nome);
  const existe = Array.isArray(consulta.data)
    ? etiquetaExistentePara(consulta.data, nome) !== null
    : null;

  useEffect(() => {
    if (existe !== null) aoConferir(chave, existe);
  }, [chave, existe, aoConferir]);

  return null;
}

interface Props {
  comAlgumaTag: string;
  semTags: string;
  comAlgumaTagPendente?: string | null;
  semTagsPendente?: string | null;
}

/**
 * O aviso da área do público para os nomes escolhidos que não existem como
 * etiqueta da organização. Só aparece depois que a busca de cada nome respondeu.
 */
export function AvisoDeEtiquetasDesconhecidas({
  comAlgumaTag,
  semTags,
  comAlgumaTagPendente = null,
  semTagsPendente = null,
}: Props) {
  const t = useT();
  const nomes = useMemo(
    () => nomesDoFiltro([comAlgumaTag, comAlgumaTagPendente, semTags, semTagsPendente]),
    [comAlgumaTag, comAlgumaTagPendente, semTags, semTagsPendente],
  );
  const [conferidas, setConferidas] = useState<Record<string, boolean>>({});
  const aoConferir = useCallback((chave: string, existe: boolean) => {
    setConferidas((atual) => (atual[chave] === existe ? atual : { ...atual, [chave]: existe }));
  }, []);

  const desconhecidas = nomes.filter(
    (nome) => conferidas[chaveDeComparacaoDeEtiqueta(nome)] === false,
  );

  return (
    <>
      {nomes.map((nome) => (
        <ConferirEtiqueta key={nome} nome={nome} aoConferir={aoConferir} />
      ))}
      {desconhecidas.length > 0 && (
        <p
          role="status"
          data-testid="aviso-etiquetas-desconhecidas"
          className="text-sm text-amber-600"
        >
          {t("Estas etiquetas não existem na organização:")}{" "}
          <strong>{desconhecidas.join(", ")}</strong>
        </p>
      )}
    </>
  );
}

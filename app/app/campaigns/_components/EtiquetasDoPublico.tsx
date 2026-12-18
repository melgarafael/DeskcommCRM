"use client";
/**
 * O CAMPO DE ETIQUETAS DO PÚBLICO DA CAMPANHA (#6404).
 *
 * ─── Por que ele existe ─────────────────────────────────────────────────────
 *
 * "Com alguma destas etiquetas" e "Sem nenhuma destas etiquetas" eram `<Input>`
 * de texto livre separado por vírgula, então a pessoa copiava o nome de cada
 * etiqueta de outra tela e um erro de digitação deixava contato de fora sem
 * aviso. Aqui o campo REAPROVEITA o seletor de chips da ficha do contato
 * (`EtiquetasDoContato`, #2732): mesma busca, mesmas sugestões do vocabulário
 * da organização e mesma criação de etiqueta que ainda não existe.
 *
 * ─── O contrato continua o de antes ─────────────────────────────────────────
 *
 * O estado das duas telas (Nova e Editar) e o filtro salvo
 * (`audience_filter.com_alguma_tag` / `sem_tags`) sempre foram uma LISTA de
 * nomes. A tela guarda essa lista como texto separado por vírgula só para o
 * formulário; este componente converte texto ↔ array na borda — a grafia salva
 * e o contrato da API não mudam. Assim um rótulo que contém vírgula continua
 * preservado quando o campo não é editado (`montarFiltroComBase`), exatamente
 * como antes.
 *
 * ─── Texto livre continua aceito ────────────────────────────────────────────
 *
 * O seletor oferece o vocabulário da organização, mas NÃO fecha a lista nele:
 * digitar um nome que ainda não existe e confirmar (Enter ou "Criar etiqueta")
 * cria a etiqueta, como o campo de texto livre fazia. O teto é o do schema do
 * filtro (`filtroDeAudienciaSchema`), 10 etiquetas por campo.
 */
import { useMemo, useState } from "react";

import { EtiquetasDoContato } from "@/components/contacts/EtiquetasDoContato";
import { useOrgIdDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { useT } from "@/hooks/i18n/useT";

/** O teto de etiquetas de cada campo em `filtroDeAudienciaSchema`. */
const MAXIMO_NO_PUBLICO = 10;

interface Props {
  /** `id` do campo na tela, para o `<Label htmlFor>` irmão. */
  id: string;
  /** Lista separada por vírgula, na forma que a tela já guardava. */
  value: string;
  onChange: (bruto: string) => void;
  /** Rótulo acessível do campo e das sugestões (o mesmo do `<Label>`). */
  rotulo: string;
}

function listar(bruto: string): string[] {
  return bruto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function EtiquetasDoPublico({ id, value, onChange, rotulo }: Props) {
  const t = useT();
  const orgId = useOrgIdDaOrgAtiva();
  const [busca, setBusca] = useState("");
  const vocabulario = useContactTagVocabulary(orgId);
  const procuradas = busca.trim();
  const encontradas = useContactTagVocabulary(orgId, procuradas);
  const etiquetas = useMemo(() => listar(value), [value]);

  return (
    <div data-testid={`campo-${id}`}>
      <EtiquetasDoContato
        inputId={id}
        value={etiquetas}
        onChange={(proximas) => onChange(proximas.join(", "))}
        vocabulario={vocabulario.data}
        encontradas={procuradas ? encontradas.data : undefined}
        onDigitar={setBusca}
        erroNoVocabulario={vocabulario.isError || (procuradas !== "" && encontradas.isError)}
        textoVazio={t("Nenhuma etiqueta escolhida.")}
        rotuloCampo={rotulo}
        placeholder={t("Digite para buscar etiquetas…")}
        maximo={MAXIMO_NO_PUBLICO}
      />
    </div>
  );
}

"use client";

/**
 * A SEÇÃO "CAMPOS PERSONALIZADOS" DA FICHA DO CONTATO, EM LEITURA (#5256).
 *
 * O valor do campo de escopo `contato` só existia no diálogo de edição. Aqui
 * ele é DESENHADO, não editado: rótulo da definição e valor formatado, um por
 * linha, na ordem em que o funil declara os campos. A régua de o que aparece e
 * de como cada tipo é escrito vive em `lib/contacts/campos-do-contato-em-leitura`
 * — este componente só monta a lista e some quando ela está vazia.
 *
 * Nada daqui escreve: não há `onChange`, nem input, nem estado. Editar continua
 * sendo o diálogo, na mesma régua (e no mesmo PATCH) de antes.
 */
import type { CustomFieldDef } from "@/lib/schemas/settings";
import { linhasDosCamposEmLeitura } from "@/lib/contacts/campos-do-contato-em-leitura";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";

interface Props {
  /** As definições do escopo `contato`, na ordem do funil. */
  campos: readonly CustomFieldDef[];
  /** `contacts.custom_fields` — o valor, nunca a definição. */
  valores: Record<string, unknown> | null | undefined;
  /** A moeda da organização, para o campo `currency`. */
  moeda: string;
}

export function CamposPersonalizadosDaFicha({ campos, valores, moeda }: Props) {
  const t = useT();
  const linhas = linhasDosCamposEmLeitura(campos, valores, moeda);
  // Nenhum campo preenchido: a seção não existe. Um título sem linhas embaixo
  // leria como falha de cadastro, e é exatamente o que a ausência não é.
  if (linhas.length === 0) return null;

  return (
    <Card className="mt-4 p-4" data-testid="campos-personalizados">
      <h2 className="text-lg font-semibold">{t("Campos personalizados")}</h2>
      <dl className="mt-2 space-y-2 text-sm">
        {linhas.map((linha) => (
          <div key={linha.chave}>
            <dt className="text-xs uppercase text-muted-foreground">{linha.rotulo}</dt>
            <dd className="mt-0.5 break-words">{linha.valor}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

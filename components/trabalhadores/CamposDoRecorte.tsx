"use client";

import { Field, FieldRow } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { channelLabel, useChannelSessions } from "@/hooks/channels/useChannelSessions";
import { usePipelinesDaPaleta } from "@/hooks/pipelines/usePipelinesDaPaleta";
import type { Referencia } from "@/lib/trabalhadores/respostas";

import { useFormato } from "./pecas";

export interface RecorteEscolhido {
  canal: string;
  funil: string;
}

/**
 * A que canal e a que funil o trabalho se limita. Vazio não limita. `atuais`: o que já está gravado, que
 * continua na lista mesmo depois de apagado, para a pessoa ver o que trocar.
 */
export function CamposDoRecorte({
  valor,
  aoMudar,
  atuais = [],
  semFunil = false,
}: {
  valor: RecorteEscolhido;
  aoMudar: (mudou: Partial<RecorteEscolhido>) => void;
  atuais?: (Referencia | null)[];
  semFunil?: boolean;
}) {
  const { t } = useFormato();
  const canais = useChannelSessions();
  const funis = usePipelinesDaPaleta(!semFunil);
  const opcoes = (lista: { id: string; nome: string }[], escolhido: string) =>
    !escolhido || lista.some((x) => x.id === escolhido)
      ? lista
      : [...lista, { id: escolhido, nome: atuais.find((x) => x?.id === escolhido)?.nome ?? t("não está mais disponível") }];
  const campo = (chave: keyof RecorteEscolhido, rotulo: string, todos: string, lista: { id: string; nome: string }[], falhou: boolean) => (
    <Field label={rotulo} description={falhou ? t("Não foi possível carregar a lista. Recarregue a página para escolher.") : undefined}>
      <NativeSelect value={valor[chave]} onChange={(e) => aoMudar({ [chave]: e.target.value })}>
        <option value="">{todos}</option>
        {opcoes(lista, valor[chave]).map((x) => (
          <option key={x.id} value={x.id}>
            {x.nome}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
  return (
    <div className="space-y-2">
      <FieldRow cols={2}>
        {campo("canal", t("Canal"), t("Todos os canais"), (canais.data ?? []).map((c) => ({ id: c.id, nome: channelLabel(c, t) })), canais.isError)}
        {semFunil
          ? null
          : campo("funil", t("Funil"), t("Todos os funis"), (funis.data ?? []).map((f) => ({ id: f.id, nome: f.name })), funis.isError)}
      </FieldRow>
      <p className="text-xs text-text-muted">
        {t("A equipe só lê, conta e muda o que é do canal e do funil escolhidos. Alguns números, como o tempo de resposta, continuam da empresa inteira e vêm marcados.")}
      </p>
    </div>
  );
}

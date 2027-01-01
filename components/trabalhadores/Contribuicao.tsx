"use client";

import { useState, type FormEvent } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useBaixarContribuicao, useTrazerContribuicao } from "@/hooks/trabalhadores/acoes";
import { resultadoDaContribuicaoSchema, type TarefaDetalhe } from "@/lib/trabalhadores/respostas";

import { baixarArquivo } from "./formatos";
import { Aviso, Comando, Secao, useFormato } from "./pecas";

const COMANDO_PREPARAR = "bash hostgator-setup-kit/contribuidor.sh preparar";

/** Esta tarefa não roda aqui: o pedido vai para um programa separado, sem os dados dos clientes. */
export function Contribuicao({ tarefa }: { tarefa: TarefaDetalhe }) {
  const { t } = useFormato();
  const papel = useAuth().activeOrg?.role;
  const baixar = useBaixarContribuicao(tarefa.id);
  const [arquivo, setArquivo] = useState<string | null>(null);
  if (tarefa.situacao === "concluida" || tarefa.situacao === "cancelada") return null;
  if (papel !== "admin") {
    return (
      <Aviso titulo={t("Esta melhoria é preparada fora do sistema.")}>
        {t("Só um administrador da empresa baixa o pedido e traz o resultado.")}
      </Aviso>
    );
  }
  return (
    <Secao titulo={t("Preparar a melhoria")}>
      <Card className="space-y-6 p-5 text-sm">
        <p>
          {t(
            "O pedido vai para um programa separado no seu servidor, que não vê conversas nem clientes. Ele pesquisa se a melhoria já existe, prepara a mudança e testa. Enviar ao projeto continua sendo decisão sua.",
          )}
        </p>
        <ol className="list-decimal space-y-4 pl-5">
          <li className="space-y-2">
            <p>{t("Baixe o pedido e coloque o arquivo na pasta do sistema, no servidor.")}</p>
            <Button
              variant="outline"
              disabled={baixar.isPending}
              onClick={() =>
                baixar.mutate(undefined, {
                  onSuccess: ({ nome, conteudo }) => {
                    baixarArquivo(nome, conteudo, "text/markdown");
                    setArquivo(nome);
                  },
                })
              }
            >
              {t("Baixar o pedido")}
            </Button>
          </li>
          <li className="space-y-2">
            <p>{t("No servidor, dentro dessa pasta, rode o comando. Ele mostra o texto e pede a sua confirmação antes de começar.")}</p>
            <Comando texto={`${COMANDO_PREPARAR} ${arquivo ?? "pedido.md"}`} />
          </li>
          <li className="space-y-3">
            <p>{t("Quando terminar, abra a pasta “contribuicoes” e cole aqui o conteúdo dos arquivos.")}</p>
            <Trazer tarefaId={tarefa.id} />
          </li>
        </ol>
      </Card>
    </Secao>
  );
}

function Trazer({ tarefaId }: { tarefaId: string }) {
  const { t } = useFormato();
  const trazer = useTrazerContribuicao(tarefaId);
  const [pesquisa, setPesquisa] = useState("");
  const [minuta, setMinuta] = useState("");
  const [testes, setTestes] = useState("");
  const [erro, setErro] = useState(false);
  function enviar(e: FormEvent) {
    e.preventDefault();
    const lido = resultadoDaContribuicaoSchema.safeParse({
      pesquisa,
      ...(minuta.trim() ? { minuta } : {}),
      ...(testes.trim() ? { testes } : {}),
    });
    setErro(!lido.success);
    if (lido.success) trazer.mutate(lido.data, { onSuccess: () => toast.success(t("Resultado guardado na tarefa.")) });
  }
  return (
    <form onSubmit={enviar} noValidate className="space-y-4">
      <Field
        label={t("Pesquisa (arquivo pesquisa.md)")}
        error={erro ? t("Cole o texto inteiro do arquivo de pesquisa.") : undefined}
      >
        <Textarea rows={4} maxLength={60_000} value={pesquisa} onChange={(e) => setPesquisa(e.target.value)} />
      </Field>
      <Field
        label={t("Texto da mudança (arquivo minuta-do-pr.md)")}
        description={t("Deixe em branco se veio só a pesquisa.")}
      >
        <Textarea rows={3} maxLength={30_000} value={minuta} onChange={(e) => setMinuta(e.target.value)} />
      </Field>
      <Field label={t("Testes (arquivo testes.md)")} description={t("Deixe em branco se veio só a pesquisa.")}>
        <Textarea rows={3} maxLength={30_000} value={testes} onChange={(e) => setTestes(e.target.value)} />
      </Field>
      <Button type="submit" disabled={trazer.isPending}>
        {t("Guardar o resultado")}
      </Button>
    </form>
  );
}

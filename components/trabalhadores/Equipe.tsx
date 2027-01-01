"use client";

import Link from "next/link";
import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";

import { EmptyState } from "@/components/empty/EmptyState";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  useClonarTrabalhador,
  useExportarTrabalhador,
  useImportarTrabalhador,
  useMudarTrabalhador,
  useUsarModelo,
} from "@/hooks/trabalhadores/acoes";
import { useEquipe, useModelos } from "@/hooks/trabalhadores/consultas";
import {
  trabalhadorExportadoSchema,
  type RevisaoDoTrabalhador,
  type Trabalhador,
  type TrabalhadorExportado,
} from "@/lib/trabalhadores/respostas";
import { Plus, Users } from "@/lib/ui/icons";

import { FormularioDoTrabalhador } from "./FormularioDoTrabalhador";
import { useContaDoTrabalhador } from "./contas";
import { baixarArquivo, custo, dataHora, numero } from "./formatos";
import { Aviso, Casca, Consulta, Dados, Detalhes, Lista, Secao, useFormato } from "./pecas";
import { AUTONOMIA, FUNCAO, FUNCAO_FAZ, MODALIDADE, PROGRAMA } from "./rotulos";

export function Equipe() {
  const { t } = useFormato();
  const equipe = useEquipe();
  const [editando, setEditando] = useState<Trabalhador | "novo" | null>(null);
  const [arquivados, setArquivados] = useState(false);
  return (
    <Casca aba="/app/trabalhadores/equipe">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => setEditando("novo")}>
          <Plus aria-hidden />
          {t("Criar trabalhador")}
        </Button>
        <Importar />
      </div>
      <Aviso
        titulo={t("Quer alguém para conversar com os clientes?")}
        acao={
          <Button asChild variant="outline">
            <Link href="/app/ai/agents/new">{t("Criar agente")}</Link>
          </Button>
        }
      >
        {t("Agente atende os clientes. Trabalhador ajuda a sua equipe por dentro: analisa, prepara e mede.")}
      </Aviso>
      <Consulta
        consulta={equipe}
        estaVazio={(l) => l.length === 0}
        vazio={
          <EmptyState
            icon={Users}
            headline="Ninguém na equipe ainda"
            subcopy="Comece por um modelo pronto, logo abaixo, ou crie o seu."
            primary={{ label: t("Criar trabalhador"), onClick: () => setEditando("novo") }}
          />
        }
      >
        {(todos) => {
          const visiveis = todos.filter((x) => arquivados || !x.arquivado_em);
          const guardados = todos.filter((x) => x.arquivado_em).length;
          return (
            <Secao
              titulo={t("Sua equipe")}
              acao={
                guardados > 0 ? (
                  <Button
                    size="sm"
                    variant="outline"
                    ativo={arquivados}
                    aria-pressed={arquivados}
                    onClick={() => setArquivados((v) => !v)}
                  >
                    {t("Mostrar arquivados ({n})").replace("{n}", String(guardados))}
                  </Button>
                ) : null
              }
            >
              <div className="space-y-4">
                {visiveis.map((x) => (
                  <Cartao key={x.id} trabalhador={x} aoEditar={() => setEditando(x)} />
                ))}
              </div>
            </Secao>
          );
        }}
      </Consulta>
      <Modelos />
      {editando ? (
        <FormularioDoTrabalhador
          inicial={editando === "novo" ? null : editando}
          aoFechar={() => setEditando(null)}
        />
      ) : null}
    </Casca>
  );
}

function Cartao({ trabalhador: x, aoEditar }: { trabalhador: Trabalhador; aoEditar: () => void }) {
  const { t, tag } = useFormato();
  const mudar = useMudarTrabalhador();
  const clonar = useClonarTrabalhador();
  const exportar = useExportarTrabalhador();
  const [arquivando, setArquivando] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const conta = useContaDoTrabalhador();
  const levar = () => exportar.mutate(x.id, { onSuccess: (dados) => baixar(x.nome, dados) });
  return (
    <Card className="space-y-4 p-5">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <h3 className="font-semibold [overflow-wrap:anywhere]">{x.nome}</h3>
          <div className="flex flex-wrap gap-2">
            {x.funcoes.map((f) => (
              <Badge key={f} variant="neutral">
                {t(FUNCAO[f])}
              </Badge>
            ))}
            {x.arquivado_em ? <Badge variant="neutral">{t("Arquivado")}</Badge> : null}
          </div>
          {x.missao ? <p className="text-sm [overflow-wrap:anywhere]">{x.missao}</p> : null}
        </div>
        {x.arquivado_em ? null : (
          <Switch
            checked={x.ativo}
            disabled={mudar.isPending}
            aria-label={t("{nome} pode trabalhar").replace("{nome}", x.nome)}
            onCheckedChange={(ativo) => mudar.mutate({ id: x.id, revisao: x.revisao, ativo })}
          />
        )}
      </div>
      {conta.semConta(x) ? (
        <p className="text-sm text-warning-fg">{t("Sem conta: ele só começa a trabalhar depois que você escolher uma.")}</p>
      ) : null}
      {conta.deOutraPessoa(x) ? (
        <p className="text-sm text-warning-fg">
          {conta.porQueNao(x)}
        </p>
      ) : null}
      <p className="text-sm text-text-muted">
        {[
          t("{n} tarefas concluídas").replace("{n}", x.numeros.tarefas_concluidas.toLocaleString(tag)),
          t("{n} em andamento").replace("{n}", x.numeros.em_andamento.toLocaleString(tag)),
          `${t("Achados que você confirmou")}: ${numero(x.numeros.achados_confirmados, t, tag)}`,
          `${t("Achados que você corrigiu")}: ${numero(x.numeros.achados_corrigidos, t, tag)}`,
        ].join(" · ")}
      </p>
      <div className="flex flex-wrap gap-2">
        {x.arquivado_em ? (
          <Button
            size="sm"
            variant="outline"
            disabled={mudar.isPending}
            onClick={() => mudar.mutate({ id: x.id, revisao: x.revisao, arquivado: false })}
          >
            {t("Trazer de volta")}
          </Button>
        ) : (
          <>
            <Button size="sm" variant="outline" onClick={aoEditar}>
              {t("Editar")}
            </Button>
            <Button size="sm" variant="outline" disabled={clonar.isPending} onClick={() => clonar.mutate(x.id, { onSuccess: () => toast.success(t("Cópia criada.")) })}>
              {t("Criar uma cópia")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={exportar.isPending}
              onClick={() => (x.instrucoes?.trim() || x.missao?.trim() ? setConferindo(true) : levar())}
            >
              {t("Exportar")}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setArquivando(true)}>
              {t("Arquivar")}
            </Button>
          </>
        )}
      </div>
      <Detalhes titulo={t("Como ele trabalha")}>
        <div className="space-y-4">
          <Dados
            itens={[
              [t("Autonomia"), t(AUTONOMIA[x.autonomia])],
              [t("Programa"), `${t(PROGRAMA[x.programa])} · ${t(MODALIDADE[x.modalidade])}`],
              [t("Modelo de IA"), x.modelo ?? t("Padrão do programa")],
              [t("Execuções por dia"), numero(x.limite_por_dia, t, tag)],
              [t("Minutos por execução"), numero(x.minutos_por_execucao, t, tag)],
              [t("Consultas por execução"), numero(x.chamadas_por_execucao, t, tag)],
              ...(x.modalidade === "chave"
                ? ([[t("Gasto máximo por mês"), custo(x.custo_por_mes_centavos * 10_000, t, tag)]] as [string, string][])
                : []),
            ]}
          />
          {x.instrucoes ? (
            <div className="space-y-1 text-sm">
              <p className="text-text-muted">{t("Instruções")}</p>
              <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{x.instrucoes}</p>
            </div>
          ) : null}
          <Revisoes revisoes={x.revisoes} />
        </div>
      </Detalhes>
      <AlertDialog open={conferindo} onOpenChange={setConferindo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("O arquivo leva o que você escreveu")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("O nome, a missão e as instruções vão como estão. Se citam clientes, preços ou combinados da empresa, quem receber o arquivo também lê. Confira antes de enviar a alguém.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {x.missao ? <p className="text-sm [overflow-wrap:anywhere]">{x.missao}</p> : null}
          {x.instrucoes ? (
            <p tabIndex={0} className="max-h-48 overflow-y-auto text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
              {x.instrucoes}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={levar}>{t("Exportar mesmo assim")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={arquivando} onOpenChange={setArquivando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Arquivar {nome}?").replace("{nome}", x.nome)}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Ele para de receber tarefas e as rotinas dele deixam de rodar. O que já entregou continua guardado e você pode trazê-lo de volta.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Voltar")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => mudar.mutate({ id: x.id, revisao: x.revisao, arquivado: true })}>
              {t("Arquivar trabalhador")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

const CAMPO: Record<string, string> = {
  missao: "missão",
  instrucoes: "instruções",
  funcoes: "funções",
  ferramentas: "o que pode consultar",
  autonomia: "autonomia",
  programa: "programa",
  modalidade: "forma de conexão",
  modelo: "modelo de IA",
  limite_por_dia: "execuções por dia",
  minutos_por_execucao: "minutos por execução",
  chamadas_por_execucao: "consultas por execução",
  custo_por_execucao_centavos: "gasto por execução",
  custo_por_mes_centavos: "gasto por mês",
};

function Revisoes({ revisoes }: { revisoes: RevisaoDoTrabalhador[] }) {
  const { t, tag, fuso } = useFormato();
  if (revisoes.length === 0) return null;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-text-muted">{t("Mudanças feitas nele")}</p>
      <ol className="space-y-2">
        {revisoes.map((r) => {
          const campos = r.campos.filter((c) => c in CAMPO).map((c) => t(CAMPO[c] ?? ""));
          return (
            <li key={r.numero}>
              <p>
                {campos.length > 0
                  ? t("Mudou: {campos}").replace("{campos}", campos.join(", "))
                  : r.numero === 1
                    ? t("Criação")
                    : t("Mudança")}
              </p>
              <p className="text-xs text-text-muted">
                {`${dataHora(r.criada_em, tag, fuso)} · ${r.autor?.nome ?? t("Pessoa que saiu da empresa")}`}
              </p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function baixar(nome: string, dados: TrabalhadorExportado) {
  const arquivo = `trabalhador-${nome.normalize("NFD").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}.json`;
  baixarArquivo(arquivo, JSON.stringify(dados, null, 2), "application/json");
}

const TAMANHO_MAXIMO = 200_000;

function Importar() {
  const { t } = useFormato();
  const importar = useImportarTrabalhador();
  const arquivo = useRef<HTMLInputElement>(null);
  async function ler(e: ChangeEvent<HTMLInputElement>) {
    const escolhido = e.target.files?.[0];
    e.target.value = "";
    if (!escolhido) return;
    let conteudo: unknown = null;
    if (escolhido.size <= TAMANHO_MAXIMO) {
      try {
        conteudo = JSON.parse(await escolhido.text());
      } catch {
        // Arquivo que não é JSON cai na mesma recusa do que tem outro formato, logo abaixo.
      }
    }
    const lido = trabalhadorExportadoSchema.safeParse(conteudo);
    if (!lido.success) {
      toast.error(t("Este arquivo não é de um trabalhador exportado por este sistema."));
      return;
    }
    importar.mutate(lido.data, {
      onSuccess: () => toast.success(t("Trabalhador importado. Escolha uma conta para ele começar.")),
    });
  }
  return (
    <>
      <input
        ref={arquivo}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        tabIndex={-1}
        aria-label={t("Arquivo do trabalhador")}
        onChange={(e) => void ler(e)}
      />
      <Button variant="outline" disabled={importar.isPending} onClick={() => arquivo.current?.click()}>
        {t("Importar")}
      </Button>
    </>
  );
}

function Modelos() {
  const { t } = useFormato();
  const modelos = useModelos();
  const usar = useUsarModelo();
  const [usado, setUsado] = useState<{ modelo: string; trabalhador: string } | null>(null);
  return (
    <Secao titulo={t("Modelos prontos")}>
      <Consulta
        consulta={modelos}
        estaVazio={(l) => l.length === 0}
        vazio={<p className="text-sm text-text-muted">{t("Nenhum modelo pronto agora. Crie o trabalhador do seu jeito em “Criar trabalhador”.")}</p>}
      >
        {(lista) => (
          <Lista>
            {lista.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start gap-3 px-5 py-4">
                <div className="min-w-0 flex-1 basis-60 space-y-1 text-sm">
                  <p className="font-medium">
                    {m.nome}
                    {m.segmento ? <span className="font-normal text-text-muted">{` · ${m.segmento}`}</span> : null}
                  </p>
                  <p className="text-text-muted">{m.descricao}</p>
                  <ul className="text-xs text-text-muted">
                    {m.funcoes.map((f) => (
                      <li key={f}>{t(FUNCAO_FAZ[f])}</li>
                    ))}
                  </ul>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={usar.isPending}
                  aria-label={t("Usar o modelo {nome}").replace("{nome}", m.nome)}
                  onClick={() =>
                    usar.mutate(m.id, {
                      onSuccess: ({ id }) => {
                        toast.success(t("Trabalhador criado."));
                        setUsado({ modelo: m.id, trabalhador: id });
                      },
                    })
                  }
                >
                  {t("Usar")}
                </Button>
                {usado?.modelo === m.id && m.tarefas_sugeridas.length > 0 ? (
                  <div role="status" className="basis-full space-y-2 text-sm">
                    <p className="font-medium">{t("Trabalhador criado. Quer começar por uma destas tarefas?")}</p>
                    <ul className="flex flex-wrap gap-2">
                      {m.tarefas_sugeridas.map((s) => (
                        <li key={s.titulo}>
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/app/trabalhadores/nova?${new URLSearchParams({ tipo: s.tipo, pedido: s.pedido, trabalhador: usado.trabalhador })}`}>{s.titulo}</Link>
                          </Button>
                        </li>
                      ))}
                    </ul>
                    <p className="text-text-muted">{t("Você revê o pedido antes de criar a tarefa.")}</p>
                  </div>
                ) : null}
              </li>
            ))}
          </Lista>
        )}
      </Consulta>
    </Secao>
  );
}

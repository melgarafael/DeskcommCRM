"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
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
import {
  conexoesExternasQueryKey,
  removerConexao,
  testarConexao,
  useConexoesExternas,
  type ConexaoExternaRow,
} from "@/hooks/external-db/useConexoesExternas";
import { useT } from "@/hooks/i18n/useT";
import { urlDaLoja } from "@/lib/external-db/loja-woocommerce";
import { PencilSimple, Plus, PlugsConnected, Trash } from "@/lib/ui/icons";

import { FormularioDeConexao } from "./FormularioDeConexao";
import { AvisoDoTeste } from "./AvisoDoTeste";

/** Nome próprio de cada motor: não passa por `t()`. */
const NOME_DO_MOTOR: Record<ConexaoExternaRow["db_type"], string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  oracle: "Oracle",
  woocommerce_api: "WooCommerce",
};

interface Props {
  initialData: ConexaoExternaRow[];
  canWrite: boolean;
}

function EstadoDaConexao({ conexao }: { conexao: ConexaoExternaRow }) {
  const t = useT();
  if (!conexao.enabled) {
    return <Badge variant="secondary">{t("Desativada")}</Badge>;
  }
  if (conexao.last_test_ok === true) {
    return <Badge variant="success">{t("Conectada")}</Badge>;
  }
  if (conexao.last_test_ok === false) {
    return <Badge variant="error">{t("Falha no último teste")}</Badge>;
  }
  return <Badge variant="outline">{t("Não testada")}</Badge>;
}

function ResumoDasFontes({ conexao, canWrite }: { conexao: ConexaoExternaRow; canWrite: boolean }) {
  const t = useT();
  if (conexao.source_mode === "all") {
    return <p className="text-xs text-muted-foreground">{t("Tudo liberado")}</p>;
  }
  if (conexao.sources_count === 0) {
    return (
      <p className="text-xs text-amber-700 dark:text-amber-400">
        {t("O assistente ainda não enxerga nada deste banco.")}{" "}
        {canWrite && (
          <Link href={`/app/integracao-dados/${conexao.id}?fontes=1`} className="underline">
            {t("Escolher o que ele pode ler")}
          </Link>
        )}
      </p>
    );
  }
  return (
    <p className="text-xs text-muted-foreground">
      {conexao.sources_count === 1 ? t("1 tabela liberada") : `${conexao.sources_count} ${t("tabelas liberadas")}`}
    </p>
  );
}

export function ListaDeConexoes({ initialData, canWrite }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const router = useRouter();
  const { data } = useConexoesExternas({ initialData });
  const [formAberto, setFormAberto] = useState(false);
  const [emEdicao, setEmEdicao] = useState<ConexaoExternaRow | null>(null);
  const [paraRemover, setParaRemover] = useState<ConexaoExternaRow | null>(null);
  const [testesEmAndamento, setTestesEmAndamento] = useState<ReadonlySet<string>>(() => new Set());

  const conexoes = data ?? [];

  async function testar(conexao: ConexaoExternaRow) {
    setTestesEmAndamento((atuais) => new Set(atuais).add(conexao.id));
    try {
      const resultado = await testarConexao(conexao.id);
      if (resultado.ok) {
        toast.success(t("Conexão bem-sucedida."));
        if (resultado.aviso) {
          toast.warning(t("O teste passou, mas há um aviso sobre o usuário deste banco. Veja no cartão da conexão."));
        }
        if (canWrite && conexao.db_type !== "woocommerce_api" && conexao.source_mode === "list" && conexao.sources_count === 0) {
          // Conexão nova que acabou de passar no teste: o passo que falta é escolher o que o assistente lê.
          router.push(`/app/integracao-dados/${conexao.id}?fontes=1`);
        }
      } else {
        toast.error(resultado.erro ? t(resultado.erro) : t("Não foi possível conectar."));
      }
      await qc.invalidateQueries({ queryKey: conexoesExternasQueryKey });
    } catch (err) {
      showApiError(err);
    } finally {
      setTestesEmAndamento((atuais) => {
        const restantes = new Set(atuais);
        restantes.delete(conexao.id);
        return restantes;
      });
    }
  }

  async function remover() {
    if (!paraRemover) return;
    try {
      await removerConexao(paraRemover.id);
      toast.success(t("Conexão removida."));
      await qc.invalidateQueries({ queryKey: conexoesExternasQueryKey });
    } catch (err) {
      showApiError(err);
    } finally {
      setParaRemover(null);
    }
  }

  function abrirNova() {
    setEmEdicao(null);
    setFormAberto(true);
  }

  function abrirEdicao(conexao: ConexaoExternaRow) {
    setEmEdicao(conexao);
    setFormAberto(true);
  }

  if (conexoes.length === 0) {
    return (
      <>
        <Card className="flex flex-col items-center gap-3 p-10 text-center">
          <PlugsConnected size={28} aria-hidden className="text-muted-foreground" />
          <h2 className="font-medium">{t("Nenhum banco externo conectado ainda")}</h2>
          <p className="max-w-md text-sm text-muted-foreground">
            {t(
              "Quando o seu outro sistema guarda os dados num banco PostgreSQL ou MySQL, conecte-o aqui e o agente passa a responder com esses dados — pedido, assinatura, matrícula, saldo.",
            )}
          </p>
          <p className="max-w-md text-sm text-muted-foreground">
            {t("Tem uma loja WooCommerce? Ligue pelo banco do site ou só com uma chave de leitura da loja.")}
          </p>
          {canWrite && (
            <Button className="mt-1" onClick={abrirNova}>
              <Plus size={14} aria-hidden className="mr-2" /> {t("Conectar banco de dados")}
            </Button>
          )}
        </Card>

        {formAberto && (
          <FormularioDeConexao open onOpenChange={setFormAberto} conexao={emEdicao} />
        )}
      </>
    );
  }

  return (
    <>
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-medium text-muted-foreground">
          {conexoes.length === 1 ? t("1 conexão") : `${conexoes.length} ${t("conexões")}`}
        </h2>
        {canWrite && (
          <Button size="sm" onClick={abrirNova}>
            <Plus size={14} aria-hidden className="mr-2" /> {t("Nova conexão")}
          </Button>
        )}
      </div>

      <div className="flex flex-col gap-3">
        {conexoes.map((conexao) => (
          <Card key={conexao.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <Link
                  href={`/app/integracao-dados/${conexao.id}`}
                  className="truncate font-medium hover:underline"
                >
                  {conexao.label}
                </Link>
                <EstadoDaConexao conexao={conexao} />
                <Badge variant="outline">
                  {NOME_DO_MOTOR[conexao.db_type]}
                </Badge>
              </div>
              <p className="truncate text-sm text-muted-foreground">
                {conexao.db_type === "woocommerce_api"
                  ? urlDaLoja(conexao)
                  : `${conexao.host}:${conexao.port}/${conexao.database_name}`}{" "}
                · {conexao.username}
              </p>
              {conexao.last_test_ok === false && conexao.last_test_error && (
                <p className="truncate text-xs text-destructive">
                  {conexao.db_type === "woocommerce_api" ? t(conexao.last_test_error) : conexao.last_test_error}
                </p>
              )}
              <AvisoDoTeste aviso={conexao.last_test_aviso} />
              {conexao.db_type !== "woocommerce_api" && <ResumoDasFontes conexao={conexao} canWrite={canWrite} />}
              {conexao.db_type !== "woocommerce_api" && !conexao.customer_key_column && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {t(
                    "Nas conversas, o assistente consulta este banco sem limitar ao cliente que está falando. Escolha, em Editar, a coluna que identifica o cliente.",
                  )}
                </p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" size="sm" asChild>
                <Link href={`/app/integracao-dados/${conexao.id}`}>{t("Explorar")}</Link>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={testesEmAndamento.has(conexao.id)}
                onClick={() => testar(conexao)}
              >
                {testesEmAndamento.has(conexao.id) ? t("Testando…") : t("Testar")}
              </Button>
              {canWrite && (
                <>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("Editar")}
                    title={t("Editar")}
                    onClick={() => abrirEdicao(conexao)}
                  >
                    <PencilSimple size={16} aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("Remover")}
                    title={t("Remover")}
                    onClick={() => setParaRemover(conexao)}
                  >
                    <Trash size={16} aria-hidden />
                  </Button>
                </>
              )}
            </div>
          </Card>
        ))}
      </div>

      {formAberto && <FormularioDeConexao open onOpenChange={setFormAberto} conexao={emEdicao} />}

      <AlertDialog open={paraRemover !== null} onOpenChange={(aberto) => !aberto && setParaRemover(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Remover esta conexão?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "A senha guardada é apagada e o agente deixa de enxergar esse banco. O banco de origem não é tocado — só a conexão daqui.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction onClick={remover}>{t("Remover")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

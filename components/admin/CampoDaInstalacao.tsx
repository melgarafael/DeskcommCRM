"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";

import {
  salvarConfiguracaoDaInstalacao,
  voltarConfiguracaoAoPadrao,
} from "@/app/actions/admin/salvarConfiguracaoDaInstalacao";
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
import { InputAction } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { traduzir } from "@/lib/i18n/dicionario";
import type { Idioma } from "@/lib/i18n/idiomas";
import type { ChaveDaInstalacao } from "@/lib/instalacao/catalogo";
import type { EstadoParaTela } from "@/lib/instalacao/config";

/**
 * UM CAMPO DE CONFIGURAÇÃO DA INSTALAÇÃO — e o mesmo em toda tela que o mostre.
 *
 * Nasceu dentro de `/admin/configuracao`. Saiu de lá quando a chave do serviço
 * externo de e-mail se mudou para `/admin/email` (DEC-009, opção A): "como o meu
 * servidor manda e-mail" é um assunto só, e estava dividido em duas telas.
 *
 * ⚠️ O QUE ESTE ARQUIVO IMPEDE é a segunda cópia. Duas telas mostrando a mesma
 * linha do banco com dois formulários diferentes é como nasce a divergência que
 * ninguém percebe: uma delas ganha uma correção (o aviso de origem, o estado
 * depois de salvar, o botão de voltar ao padrão) e a outra fica para trás,
 * mostrando ao operador uma verdade que já mudou.
 *
 * A ação do servidor decide a autorização e resolve a chave pelo catálogo —
 * nunca pelo que a tela mandar. Ver `app/actions/admin/salvarConfiguracaoDaInstalacao.ts`.
 */
export interface LinhaDaInstalacao {
  readonly definicao: ChaveDaInstalacao;
  readonly estado: EstadoParaTela;
}

/**
 * A situação do valor em vigor — só quando ela pede atenção.
 *
 * Valor salvo nesta tela não ganha selo: é o esperado, e o campo já o mostra.
 * Sobram os dois casos que mudam o que a pessoa faz: falta preencher, ou o valor
 * vem do ambiente do servidor e salvar aqui passa por cima dele.
 */
export function Origem({
  fonte,
  idioma,
}: {
  fonte: "banco" | "ambiente" | "ausente";
  idioma: Idioma;
}) {
  if (fonte === "banco") return null;
  return fonte === "ausente" ? (
    <Badge variant="warning">{traduzir("Não configurado", idioma)}</Badge>
  ) : (
    <Badge variant="neutral">{traduzir("Definido no servidor", idioma)}</Badge>
  );
}

export function CampoEditavel({ linha, idioma }: { linha: LinhaDaInstalacao; idioma: Idioma }) {
  const t = (s: string) => traduzir(s, idioma);
  const { definicao } = linha;
  const ehSegredo = definicao.natureza === "segredo";
  const [valor, setValor] = useState(linha.estado.valorVisivel ?? "");
  const [confirmando, setConfirmando] = useState(false);
  const [salvando, comecar] = useTransition();
  // O estado mostrado é LOCAL, inicializado pelo servidor e atualizado pelo
  // corpo da resposta de cada ação.
  //
  // ⚠️ E NÃO HÁ `router.refresh()` DENTRO DA TRANSIÇÃO: ele é atropelado pelos
  // prefetches da barra lateral, nunca completa, e a transição fica pendente para
  // sempre com o campo `[disabled]`. `revalidatePath` na própria ação já cuida da
  // próxima navegação.
  const [estado, setEstado] = useState(linha.estado);
  const mudou = valor.trim() !== (estado.valorVisivel ?? "");

  function aplicar(novo: EstadoParaTela) {
    setEstado(novo);
    setValor(novo.valorVisivel ?? "");
  }

  function salvar() {
    comecar(async () => {
      const r = await salvarConfiguracaoDaInstalacao(definicao.chave, valor);
      if (r.ok) {
        aplicar(r.estado);
        toast.success(t("Pronto, já está valendo."));
      } else {
        toast.error(t(r.erro));
      }
    });
  }

  function tirar() {
    setConfirmando(false);
    comecar(async () => {
      const r = await voltarConfiguracaoAoPadrao(definicao.chave);
      if (r.ok) {
        aplicar(r.estado);
        toast.success(
          r.estado.configurado ? t("Voltou ao valor do servidor.") : t("Valor apagado."),
        );
      } else {
        toast.error(t(r.erro));
      }
    });
  }

  return (
    <div className="px-5 py-4">
      <InputAction
        id={`config-${definicao.chave}`}
        label={
          <span className="inline-flex flex-wrap items-center gap-2">
            {t(definicao.rotulo)}
            <Origem fonte={estado.fonte} idioma={idioma} />
          </span>
        }
        description={t(definicao.explicacao)}
        action={
          <div className="flex gap-2 max-sm:[&>*]:flex-1 sm:[&>*]:h-full!">
            {/*
              ⚠️ IDENTIDADE POR CHAVE, e não "o primeiro Salvar da tela": este campo
              também é desenhado em `/admin/email`, que já tem um "Salvar" antes
              dele no DOM.
            */}
            <Button
              data-testid={`salvar-${definicao.chave}`}
              onClick={salvar}
              disabled={salvando || valor.trim().length === 0 || !mudou}
            >
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
            {estado.fonte === "banco" && (
              <Button
                data-testid={`voltar-${definicao.chave}`}
                variant="outline"
                onClick={() => setConfirmando(true)}
                disabled={salvando}
              >
                {estado.temNoServidor ? t("Usar o do servidor") : t("Apagar")}
              </Button>
            )}
          </div>
        }
      >
        <Input
          type={ehSegredo ? "password" : "text"}
          autoComplete="off"
          spellCheck={false}
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          placeholder={ehSegredo && estado.configurado ? `••••${estado.last4 ?? ""}` : undefined}
          disabled={salvando}
        />
      </InputAction>

      <AlertDialog open={confirmando} onOpenChange={setConfirmando}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {estado.temNoServidor ? t("Voltar ao valor do servidor?") : t("Apagar este valor?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {estado.temNoServidor
                ? t(
                    "O valor salvo nesta tela é apagado, e passa a valer o que está no ambiente do servidor.",
                  )
                : t(
                    "O servidor não tem outro valor para pôr no lugar: o campo fica vazio até você preencher de novo.",
                  )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction data-testid={`confirmar-voltar-${definicao.chave}`} onClick={tirar}>
              {estado.temNoServidor ? t("Usar o do servidor") : t("Apagar")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

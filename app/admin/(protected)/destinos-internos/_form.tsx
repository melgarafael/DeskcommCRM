"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { updateDestinosInternos } from "@/app/actions/settings/updateDestinosInternos";
import { Button } from "@/components/ui/button";
import { Aviso } from "@/components/ui/aviso";
import { Field } from "@/components/ui/field";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

interface Props {
  readonly listaInicial: readonly string[];
  /** A lista que está na tela veio do `.env`, porque ninguém nunca salvou aqui. */
  readonly vemDoPiso: boolean;
}

/**
 * Uma entrada por linha, com botão de salvar — e NÃO um interruptor que salva
 * ao digitar, como `/admin/cadastro`. A diferença é o que se perde ao errar:
 * lá é um estado de dois valores, reversível com um clique; aqui é uma lista
 * que o operador monta, e salvar a cada tecla gravaria `10.` e `10.1.` no
 * caminho de digitar `10.1.0.0/16`.
 */
export function FormularioDeDestinosInternos({ listaInicial, vemDoPiso }: Props) {
  const t = useT();
  const router = useRouter();
  const [texto, setTexto] = useState(listaInicial.join("\n"));
  const [erro, setErro] = useState<string | null>(null);
  const [salvo, setSalvo] = useState(false);
  const [pendente, iniciar] = useTransition();

  function salvar() {
    setErro(null);
    setSalvo(false);
    iniciar(async () => {
      const r = await updateDestinosInternos({ destinos: texto });
      if (r.ok) {
        setSalvo(true);
        router.refresh();
        return;
      }
      // A entrada recusada volta NOMEADA. "Valor inválido" mandaria o operador
      // conferir dez linhas para achar a que tem um espaço no meio.
      if ("invalidas" in r && r.invalidas && r.invalidas.length > 0) {
        setErro(`${t("Não entendi estas linhas:")} ${r.invalidas.join(", ")}`);
        return;
      }
      setErro(
        t(
          ehRecusaDeEscrita(r.error)
            ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
            : "Não deu para salvar. Tente de novo em instantes.",
        ),
      );
    });
  }

  return (
    <div className="space-y-4">
      <Aviso tom="atencao">
        {t(
          "Cada endereço liberado passa a receber dados e a chave da instalação. Libere só o endereço exato de um serviço seu, nunca uma faixa inteira por comodidade.",
        )}
      </Aviso>

      {/*
        ONDE ESTÁ O QUE VALE. Sem isto, quem tem a lista no `.env` salva achando
        que confirmou, e o que fez foi desligar o arquivo.
      */}
      {vemDoPiso && listaInicial.length > 0 ? (
        <Aviso data-testid="destinos-vem-do-env">
          {t(
            "Esta lista vem do ambiente do servidor. Ao salvar aqui, passa a valer só o que está nesta tela.",
          )}
        </Aviso>
      ) : null}

      <GrupoDeAjustes
        titulo={t("Endereços liberados")}
        descricao={t(
          "O sistema recusa qualquer endereço interno que não esteja nesta lista. Ela vale para o que a instalação configura; o endereço que uma empresa escolhe no painel dela continua sem acesso à rede interna.",
        )}
        rodape={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              {erro ? (
                <p className="text-error-fg" role="alert">
                  {erro}
                </p>
              ) : salvo ? (
                <p className="text-success-fg" role="status">
                  {t("Lista salva.")}
                </p>
              ) : null}
            </div>
            <Button onClick={salvar} disabled={pendente} data-testid="salvar-destinos">
              {pendente ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        }
      >
        <div className="px-5 py-4">
          <Field
            label={t("Um endereço por linha")}
            description={t(
              "Aceita um IP (10.1.2.7) ou uma faixa (10.1.0.0/16), não o nome da máquina. Endereço liberado pode usar http; os demais precisam de https.",
            )}
          >
            <Textarea
              id="destinos"
              data-testid="destinos-internos"
              rows={6}
              value={texto}
              onChange={(e) => {
                setTexto(e.target.value);
                setSalvo(false);
              }}
              placeholder={"10.1.2.7\n10.1.0.0/16"}
              spellCheck={false}
              className="font-mono"
            />
          </Field>
        </div>
      </GrupoDeAjustes>
    </div>
  );
}

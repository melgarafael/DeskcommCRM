"use client";

import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { updateGoogleOAuth } from "@/app/actions/settings/updateGoogleOAuth";
import { clientSecretTemFormato } from "@/lib/agenda/google/oauth";
import { Button } from "@/components/ui/button";
import { Aviso } from "@/components/ui/aviso";
import { Badge } from "@/components/ui/badge";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { CampoParaCopiar } from "@/components/ui/campo-para-copiar";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";

interface Props {
  readonly clientIdSalvo: string | null;
  /**
   * SE existe segredo gravado — nunca QUAL. Devolver o valor para preencher o
   * campo o vazaria a cada render, para qualquer XSS, para o payload do RSC e
   * para o cache do navegador. Mesma disciplina de `hasToken` em
   * `app/api/v1/channels/official/route.ts`.
   */
  readonly temSegredoSalvo: boolean;
  readonly atualizadoEm: string | null;
  /** O par está no `.env` desta instalação (o piso de rollback). */
  readonly temNoAmbiente: boolean;
  readonly enderecoDeRetorno: string;
}

export function FormularioDoGoogle({
  clientIdSalvo,
  temSegredoSalvo,
  atualizadoEm,
  temNoAmbiente,
  enderecoDeRetorno,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [clientId, setClientId] = useState(clientIdSalvo ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [salvando, iniciar] = useTransition();

  // O secret digitado tem caractere que não existe numa chave do Google (aspa,
  // vírgula, espaço — a marca da colagem errada do JSON de credenciais). Só vale
  // quando há algo digitado: vazio significa "mantenha o que está gravado". A
  // cerca é a MESMA do servidor (`clientSecretTemFormato`), para não divergir.
  const secretComFormatoRuim =
    clientSecret.trim().length > 0 && !clientSecretTemFormato(clientSecret);

  const podeSalvar =
    clientId.trim().length >= 10 &&
    !secretComFormatoRuim &&
    // Sem segredo gravado, ele é OBRIGATÓRIO — salvar só o client id deixaria a
    // instalação com meia credencial, que é indistinguível de nenhuma para o
    // resolvedor e não diz isso a ninguém.
    (temSegredoSalvo || clientSecret.trim().length >= 10);

  const configurado = temSegredoSalvo || temNoAmbiente;

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("Google Agenda desta instalação")}
        descricao={t(
          "Cadastre o aplicativo do Google uma vez. Depois, cada pessoa conecta a própria agenda.",
        )}
        estado={
          <Badge variant={configurado ? "success" : "neutral"}>
            {configurado ? t("Configurado") : t("Não configurado")}
          </Badge>
        }
      />

      {/* ONDE ESTÁ O QUE VALE: quem tem o par no ambiente abre a tela vazia e
          concluiria que não há nada configurado. */}
      {temNoAmbiente ? (
        <Aviso data-testid="google-tem-no-ambiente">
          {t(
            "O ambiente do servidor já tem estas credenciais. O que você salvar aqui passa a valer no lugar delas.",
          )}
        </Aviso>
      ) : null}
      {/* Trocar o client id ou a chave invalida os refresh tokens já emitidos: toda
          conexão cai em `token_expired`. É do Google, e silencioso se a tela não avisar. */}
      {configurado ? (
        <Aviso tom="atencao">
          {t(
            "Trocar uma credencial em uso desconecta as agendas: quem já conectou precisa conectar de novo. Nenhum compromisso é perdido.",
          )}
        </Aviso>
      ) : null}

      <GrupoDeAjustes
        titulo={t("Aplicativo do Google")}
        rodape={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-text-muted">
              {atualizadoEm
                ? t("Última alteração em {data}.").replace("{data}", () => atualizadoEm)
                : t("Nunca configurado por aqui.")}
            </span>
            <Button
              data-testid="google-salvar"
              disabled={!podeSalvar || salvando}
              onClick={() =>
                iniciar(async () => {
                  const r = await updateGoogleOAuth({
                    client_id: clientId.trim(),
                    // Campo vazio = "mantenha o que está gravado". Mandar string
                    // vazia faria o Zod recusar e a tela culpar quem só queria
                    // corrigir o id.
                    ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
                  });
                  if (!r.ok) {
                    toast.error(
                      t(
                        ehRecusaDeEscrita(r.error)
                          ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]
                          : r.error,
                      ),
                    );
                    return;
                  }
                  toast.success(t("Credenciais do Google salvas."));
                  setClientSecret("");
                  router.refresh();
                })
              }
            >
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        }
      >
        <ol className="list-decimal space-y-1.5 py-4 pr-5 pl-10 text-sm text-text-muted">
          <li>{t("No Google Cloud, crie um projeto e ative a Google Calendar API.")}</li>
          <li>{t("Em Credenciais, crie um ID do cliente OAuth do tipo Aplicativo da Web.")}</li>
          <li>
            {t("Em URIs de redirecionamento autorizados, cole o endereço de retorno abaixo.")}
          </li>
          <li>{t("Copie o ID do cliente e a chave secreta para os campos desta tela.")}</li>
        </ol>
        <div className="space-y-4 px-5 py-4">
          {/* O Google compara BYTE A BYTE: digitar à mão é a origem clássica do
              `redirect_uri_mismatch`, por isso o campo tem botão de copiar. */}
          <CampoParaCopiar
            id="redirect"
            data-testid="google-redirect"
            label={t("Endereço de retorno")}
            valor={enderecoDeRetorno}
          />
          <Field label={t("ID do cliente")}>
            <Input
              id="client-id"
              data-testid="google-client-id"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
              spellCheck={false}
            />
          </Field>
          <Field
            label={t("Chave secreta do cliente")}
            error={
              secretComFormatoRuim ? (
                <span data-testid="google-secret-formato-ruim">
                  {t(
                    "Essa chave tem aspas, vírgula ou espaço — sinal de que veio colada junto com o resto do arquivo. Copie só o valor que começa com GOCSPX-, sem nada colado depois.",
                  )}
                </span>
              ) : undefined
            }
            description={
              temSegredoSalvo
                ? t(
                    "Já existe uma chave cadastrada. Deixe em branco para mantê-la, ou digite uma nova para substituir.",
                  )
                : t("Ela é guardada cifrada e nunca volta a aparecer nesta tela.")
            }
          >
            <Input
              id="client-secret"
              data-testid="google-client-secret"
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={temSegredoSalvo ? t("••••••••  (já cadastrada)") : "GOCSPX-…"}
            />
          </Field>
        </div>
      </GrupoDeAjustes>
    </div>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";

import { updateMicrosoftOAuth } from "@/app/actions/settings/updateMicrosoftOAuth";
import { Button } from "@/components/ui/button";
import { Aviso } from "@/components/ui/aviso";
import { Badge } from "@/components/ui/badge";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { CampoParaCopiar } from "@/components/ui/campo-para-copiar";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

interface Props {
  readonly clientIdSalvo: string | null;
  readonly diretorioSalvo: string | null;
  /** SE existe segredo gravado — nunca qual. */
  readonly temSegredoSalvo: boolean;
  readonly enderecoDeRetorno: string;
}

export function FormularioDaMicrosoft({
  clientIdSalvo,
  diretorioSalvo,
  temSegredoSalvo,
  enderecoDeRetorno,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [clientId, setClientId] = useState(clientIdSalvo ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [diretorio, setDiretorio] = useState(diretorioSalvo ?? "");
  const [salvando, iniciar] = useTransition();
  const podeSalvar =
    clientId.trim().length >= 36 && (temSegredoSalvo || clientSecret.trim().length >= 10);

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("Agenda do Outlook desta instalação")}
        descricao={t(
          "Cadastre o aplicativo da Microsoft uma vez. Depois, cada pessoa conecta a própria agenda.",
        )}
        estado={
          <Badge variant={temSegredoSalvo ? "success" : "neutral"}>
            {temSegredoSalvo ? t("Configurado") : t("Não configurado")}
          </Badge>
        }
      />
      <Aviso tom="atencao">
        {t(
          "O segredo da Microsoft vence. Anote a data e troque antes, senão as agendas param de atualizar.",
        )}
      </Aviso>

      <GrupoDeAjustes
        titulo={t("Aplicativo da Microsoft")}
        rodape={
          <div className="flex justify-end">
            <Button
              data-testid="microsoft-salvar"
              disabled={!podeSalvar || salvando}
              onClick={() =>
                iniciar(async () => {
                  const r = await updateMicrosoftOAuth({
                    client_id: clientId.trim(),
                    tenant: diretorio.trim(),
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
                  toast.success(t("Credenciais da Microsoft salvas."));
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
          <li>
            {t("No portal do Microsoft Entra, abra Registros de aplicativo e crie um registro.")}
          </li>
          <li>
            {t(
              "Em tipos de conta, aceite contas de qualquer diretório e contas pessoais, ou só o seu diretório.",
            )}
          </li>
          <li>
            {t("Em Autenticação, adicione a plataforma Web com o endereço de retorno abaixo.")}
          </li>
          <li>
            {t(
              "Em Permissões de API, adicione as permissões delegadas User.Read, Calendars.ReadWrite e offline_access.",
            )}
          </li>
          <li>{t("Em Certificados e segredos, crie um segredo do cliente e copie o Valor.")}</li>
        </ol>
        <div className="space-y-4 px-5 py-4">
          <CampoParaCopiar
            id="redirect"
            data-testid="microsoft-redirect"
            label={t("Endereço de retorno")}
            valor={enderecoDeRetorno}
          />
          <Field label={t("ID do aplicativo (cliente)")}>
            <Input
              id="client-id"
              data-testid="microsoft-client-id"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="00000000-0000-0000-0000-000000000000"
              spellCheck={false}
            />
          </Field>
          <Field
            label={t("Valor do segredo do cliente")}
            description={
              temSegredoSalvo
                ? t(
                    "Já existe uma chave cadastrada. Deixe em branco para mantê-la, ou digite uma nova para substituir.",
                  )
                : t("O segredo é guardado cifrado e nunca volta a aparecer nesta tela.")
            }
          >
            <Input
              id="client-secret"
              data-testid="microsoft-client-secret"
              type="password"
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder={temSegredoSalvo ? t("••••••••  (já cadastrada)") : undefined}
            />
          </Field>
          <Field
            label={t("ID do diretório (opcional)")}
            description={t(
              "Em branco, aceita contas de qualquer empresa e contas pessoais. Preencha se o aplicativo é só do seu diretório.",
            )}
          >
            <Input
              id="tenant"
              data-testid="microsoft-tenant"
              value={diretorio}
              onChange={(e) => setDiretorio(e.target.value)}
              spellCheck={false}
            />
          </Field>
        </div>
      </GrupoDeAjustes>
    </div>
  );
}

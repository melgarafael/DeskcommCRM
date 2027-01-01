"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  rotacionarVerifyTokenDaMeta,
  updateEmbeddedSignupDaMeta,
  updateMetaApp,
  type UpdateMetaAppResult,
} from "@/app/actions/settings/updateMetaApp";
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
import { Button } from "@/components/ui/button";
import { Aviso } from "@/components/ui/aviso";
import { Badge } from "@/components/ui/badge";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { CampoParaCopiar } from "@/components/ui/campo-para-copiar";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";

interface Props {
  /**
   * SE existe chave gravada — nunca QUAL, nem cifrada. Mesma disciplina de
   * `temSegredoSalvo` em `/admin/google` e de `hasToken` no canal oficial.
   */
  readonly temSegredoSalvo: boolean;
  /** SE existe token gravado. O valor não tem leitura: sai só da action que o gera. */
  readonly temTokenSalvo: boolean;
  readonly tokenGeradoEm: string | null;
  readonly atualizadoEm: string | null;
  /** O par está no `.env` desta instalação (o piso de rollback). */
  readonly temNoAmbiente: boolean;
  readonly leituraFalhou: boolean;
  /** App ID do Embedded Signup (#4074). Não é segredo — volta preenchido. */
  readonly appId?: string;
  /** Configuration ID do Embedded Signup. Não é segredo. */
  readonly configId?: string;
}

/** O piso do schema da action. Abaixo disso o Zod recusa e a tela culparia o dono. */
const TAMANHO_MINIMO_DA_CHAVE = 16;

export function FormularioDaMeta({
  temSegredoSalvo,
  temTokenSalvo,
  tokenGeradoEm,
  atualizadoEm,
  temNoAmbiente,
  leituraFalhou,
  appId = "",
  configId = "",
}: Props) {
  const t = useT();
  const router = useRouter();
  const [chave, setChave] = useState("");
  /**
   * O token recém-gerado vive SÓ aqui, na memória desta aba. Recarregar a página
   * o perde — e isso é o desenho, não um defeito: a tela diz para copiar agora e
   * oferece gerar outro.
   */
  const [tokenNovo, setTokenNovo] = useState<string | null>(null);
  const [confirmandoTroca, setConfirmandoTroca] = useState(false);
  const [ocupado, iniciar] = useTransition();
  const [embedded, setEmbedded] = useState({ app_id: appId, config_id: configId });
  const idValido = (v: string) => v.trim() === "" || /^\d{5,30}$/.test(v.trim());
  const podeSalvarEmbedded =
    idValido(embedded.app_id) &&
    idValido(embedded.config_id) &&
    (embedded.app_id.trim() !== appId || embedded.config_id.trim() !== configId);

  const podeSalvar = chave.trim().length >= TAMANHO_MINIMO_DA_CHAVE;

  function motivoDaRecusa(r: Extract<UpdateMetaAppResult, { ok: false }>): string {
    if (ehRecusaDeEscrita(r.error)) return t(MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]);
    switch (r.error) {
      case "invalid_input":
        return t(
          "A chave parece incompleta. Copie de novo do painel da Meta — ela tem 32 caracteres.",
        );
      case "app_secret_obrigatorio":
        return t("Cadastre a chave secreta do aplicativo primeiro. Sem ela o token não vale.");
      case "nada_para_salvar":
        return t("Nada mudou. Digite uma chave nova para substituir a atual.");
      case "leitura_do_app_falhou":
        return t(
          "Não consegui conferir o que já está gravado, então nada foi alterado. Tente de novo em instantes.",
        );
      default:
        // Cifra indisponível ou erro do banco: o texto da action diz qual, e
        // quem administra o servidor precisa dele para agir. Nada foi gravado.
        return `${t("Não deu para salvar, e nada foi gravado.")} ${t(r.error)}`;
    }
  }

  function aoGravar(r: UpdateMetaAppResult, sucesso: string) {
    if (!r.ok) {
      toast.error(motivoDaRecusa(r));
      return;
    }
    if (r.verifyToken) setTokenNovo(r.verifyToken);
    toast.success(sucesso);
    router.refresh();
  }

  function salvar() {
    iniciar(async () => {
      const r = await updateMetaApp({ app_secret: chave.trim() });
      if (r.ok) setChave("");
      aoGravar(r, t("Chave secreta salva."));
    });
  }

  function salvarEmbedded() {
    iniciar(async () => {
      const r = await updateEmbeddedSignupDaMeta({
        app_id: embedded.app_id.trim(),
        config_id: embedded.config_id.trim(),
      });
      if (!r.ok && r.error === "embedded_invalido") {
        toast.error(
          t("O App ID e o Configuration ID são só números. Copie de novo do painel da Meta."),
        );
        return;
      }
      aoGravar(r, t("Conexão pelo Facebook salva."));
    });
  }

  function gerarToken() {
    setConfirmandoTroca(false);
    iniciar(async () => {
      aoGravar(await rotacionarVerifyTokenDaMeta(), t("Token de verificação gerado."));
    });
  }

  const configurado = (temSegredoSalvo && temTokenSalvo) || temNoAmbiente;

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("API Oficial da Meta desta instalação")}
        descricao={t(
          "Confere que cada mensagem do número oficial veio mesmo da Meta. Depois, cada empresa conecta o próprio número em Conexões.",
        )}
        estado={
          leituraFalhou ? null : (
            <Badge variant={configurado ? "success" : "neutral"}>
              {configurado ? t("Configurado") : t("Não configurado")}
            </Badge>
          )
        }
      />

      {leituraFalhou ? (
        <Aviso tom="erro">
          {t(
            "Não deu para ler a configuração salva agora, então o que aparece abaixo pode não ser o que está valendo. Recarregue a página antes de trocar qualquer coisa.",
          )}
        </Aviso>
      ) : null}
      {temNoAmbiente ? (
        <Aviso data-testid="meta-tem-no-ambiente">
          {t(
            "O ambiente do servidor já tem a chave e o token. O que você salvar aqui passa a valer no lugar deles, e o token desta tela é o que precisa estar no painel da Meta.",
          )}
        </Aviso>
      ) : null}

      <GrupoDeAjustes
        titulo={t("Chave do aplicativo")}
        rodape={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-text-muted">
              {atualizadoEm
                ? `${t("Última alteração em")} ${atualizadoEm}.`
                : t("Nunca configurado por aqui.")}
            </span>
            <Button data-testid="meta-salvar" disabled={!podeSalvar || ocupado} onClick={salvar}>
              {ocupado ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        }
      >
        <div className="px-5 py-4">
          <Field
            label={t("Chave secreta do aplicativo")}
            description={
              temSegredoSalvo
                ? t(
                    "Já existe uma chave cadastrada. Deixe em branco para mantê-la, ou digite uma nova para substituir.",
                  )
                : t(
                    "Fica no painel da Meta, em Configurações do app › Básico. Ela é guardada cifrada e nunca volta a aparecer nesta tela.",
                  )
            }
          >
            <Input
              id="meta-app-secret"
              data-testid="meta-app-secret"
              type="password"
              autoComplete="off"
              value={chave}
              onChange={(e) => setChave(e.target.value)}
              placeholder={
                temSegredoSalvo ? t("••••••••  (já cadastrada)") : t("32 letras e números")
              }
            />
          </Field>
        </div>
      </GrupoDeAjustes>

      <GrupoDeAjustes
        titulo={t("Token de verificação")}
        descricao={
          <span data-testid="meta-token-estado">
            {temTokenSalvo && tokenGeradoEm
              ? `${t("Gerado em")} ${tokenGeradoEm}.`
              : temTokenSalvo
                ? t("Já existe um token gerado.")
                : t("Ainda não existe. O sistema cria o token quando você salva a chave secreta.")}
          </span>
        }
        rodape={
          temSegredoSalvo ? (
            <div className="flex justify-end">
              <Button
                variant="outline"
                data-testid="meta-gerar-token"
                disabled={ocupado}
                // Sem token gravado não há o que derrubar: gera direto. Com token,
                // a troca invalida o que está colado na Meta e pede confirmação.
                onClick={() => (temTokenSalvo ? setConfirmandoTroca(true) : gerarToken())}
              >
                {temTokenSalvo ? t("Gerar novo token") : t("Gerar token")}
              </Button>
            </div>
          ) : null
        }
      >
        <div className="space-y-4 px-5 py-4 text-sm text-text-muted">
          {tokenNovo ? (
            <>
              <Aviso tom="atencao" titulo={t("Copie agora.")}>
                {t(
                  "Por segurança, ele não aparece de novo depois que você sair desta página. Se perder, é só gerar outro aqui.",
                )}
              </Aviso>
              <CampoParaCopiar
                id="meta-token-gerado"
                data-testid="meta-token-gerado"
                testidDoBotao="meta-copiar-token"
                label={t("Seu token de verificação")}
                valor={tokenNovo}
              />
            </>
          ) : null}
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>{t("No painel da Meta, abra WhatsApp › Configuração › Webhook.")}</li>
            <li>{t("Em “Verificar token”, cole este token.")}</li>
            <li>
              {t(
                "Em “URL de callback”, cole o endereço do número, que aparece em Conexões depois de conectá-lo.",
              )}{" "}
              {/* Outra aba de propósito: o token recém-gerado vive só nesta página. */}
              <Link
                href="/app/connections?aba=oficial"
                target="_blank"
                rel="noopener noreferrer"
                data-testid="meta-abrir-conexoes"
                className="font-medium text-accent hover:underline"
              >
                {t("Abrir Conexões em outra aba")}
              </Link>
            </li>
          </ol>
        </div>
      </GrupoDeAjustes>

      <GrupoDeAjustes
        data-testid="meta-embedded-signup"
        titulo={t("Conexão pelo Facebook (Embedded Signup)")}
        descricao={
          <>
            {t(
              "Opcional, para quem tem o app aprovado como Tech Provider. A empresa conecta o número numa janela da Meta, sem copiar token.",
            )}{" "}
            <a
              href="https://developers.facebook.com/docs/whatsapp/solution-providers/get-started-for-tech-providers"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="meta-tech-provider"
              className="font-medium text-accent hover:underline"
            >
              {t("O que é um Tech Provider")}
            </a>
          </>
        }
        rodape={
          <div className="flex justify-end">
            <Button
              data-testid="meta-salvar-embedded"
              disabled={!podeSalvarEmbedded || ocupado}
              onClick={salvarEmbedded}
            >
              {ocupado ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 px-5 py-4">
          {!temSegredoSalvo ? (
            <Aviso tom="atencao">
              {t("O botão só aparece com a chave secreta do aplicativo, acima, cadastrada.")}
            </Aviso>
          ) : null}
          <FieldRow>
            <Field
              label={t("App ID (ID do aplicativo)")}
              description={t(
                "No painel da Meta, em Configurações do app › Básico, no topo da página.",
              )}
            >
              <Input
                id="meta-app-id"
                data-testid="meta-app-id"
                inputMode="numeric"
                autoComplete="off"
                value={embedded.app_id}
                onChange={(e) => setEmbedded((v) => ({ ...v, app_id: e.target.value }))}
                placeholder="1899991748030546"
              />
            </Field>
            <Field
              label={t("Configuration ID (ID da configuração)")}
              description={t(
                "No painel da Meta, em Login do Facebook para Empresas › Configurações, a configuração do WhatsApp Embedded Signup.",
              )}
            >
              <Input
                id="meta-config-id"
                data-testid="meta-config-id"
                inputMode="numeric"
                autoComplete="off"
                value={embedded.config_id}
                onChange={(e) => setEmbedded((v) => ({ ...v, config_id: e.target.value }))}
                placeholder="123456789012345"
              />
            </Field>
          </FieldRow>
        </div>
      </GrupoDeAjustes>

      <AlertDialog open={confirmandoTroca} onOpenChange={setConfirmandoTroca}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Gerar um novo token de verificação?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "O token atual deixa de valer na hora. As mensagens que já chegam continuam chegando, porque elas são conferidas pela chave secreta. O que muda: a Meta só consegue confirmar o endereço do webhook de novo depois que você colar o token novo no painel dela.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction data-testid="meta-confirmar-novo-token" onClick={gerarToken}>
              {t("Gerar novo token")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

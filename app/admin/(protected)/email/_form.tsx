"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { checkSmtp, updateSmtp } from "@/app/actions/settings/smtp";
import { CampoEditavel, type LinhaDaInstalacao } from "@/components/admin/CampoDaInstalacao";
import { AbasNaUrl } from "@/components/ui/abas-na-url";
import { Aviso } from "@/components/ui/aviso";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CabecalhoDaTela } from "@/components/ui/cabecalho-da-tela";
import { Field, FieldRow } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { GrupoDeAjustes } from "@/components/ui/linha-de-ajuste";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/hooks/i18n/useT";
import {
  MENSAGEM_DA_RECUSA_DE_ESCRITA,
  ehRecusaDeEscrita,
} from "@/lib/auth/recusa-de-escrita-de-admin";
import type { SmtpSecurity } from "@/lib/email/config";
import type { Idioma } from "@/lib/i18n/idiomas";

interface Props {
  readonly host: string;
  readonly porta: number;
  readonly seguranca: SmtpSecurity;
  readonly usuario: string;
  readonly remetente: string;
  readonly nomeDoRemetente: string;
  /**
   * SE existe senha gravada — nunca QUAL. Mesma disciplina de `temSegredoSalvo`
   * em `/admin/google`: devolver o valor o serializaria no payload do RSC a cada
   * render desta tela.
   */
  readonly temSenhaSalva: boolean;
  /** De onde vieram os valores acima: o banco, o `.env` do servidor, ou nada. */
  readonly origem: "database" | "environment" | "none";
  /**
   * Quem entrega o e-mail AGORA. `resend` aqui não é defeito: é a instalação
   * que já mandava e-mail antes desta tela existir, e continua mandando.
   */
  readonly transporte: "smtp" | "resend" | "nenhum";
  /**
   * As chaves do SERVIÇO EXTERNO de envio, vindas do catálogo da instalação
   * (`telaDona: "email"`). Chegam prontas do servidor — valor visível ou os
   * quatro últimos do segredo, nunca o segredo inteiro.
   */
  readonly servicoExterno: readonly LinhaDaInstalacao[];
  readonly idioma: Idioma;
}

export function FormularioDeSmtp({
  host,
  porta,
  seguranca,
  usuario,
  remetente,
  nomeDoRemetente,
  temSenhaSalva,
  origem,
  transporte,
  servicoExterno,
  idioma,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [form, setForm] = useState({
    host,
    port: String(porta),
    security: seguranca,
    username: usuario,
    password: "",
    from_email: remetente,
    from_name: nomeDoRemetente,
  });
  const [ocupado, iniciar] = useTransition();
  /**
   * Só os campos de TEXTO. `security` tem tipo próprio e sai do `<select>` como
   * `string`; escrevê-lo por aqui obrigaria a alargar o estado para `string` e a
   * perder, no formulário, a única garantia que existe de que o valor enviado é
   * um dos três que o banco aceita.
   */
  type CampoDeTexto = Exclude<keyof typeof form, "security">;
  const set = (chave: CampoDeTexto, valor: string) =>
    setForm((atual) => ({ ...atual, [chave]: valor }));
  const setSeguranca = (valor: string) =>
    setForm((atual) => ({ ...atual, security: valor as SmtpSecurity }));

  const testar = () =>
    iniciar(async () => {
      const r = await checkSmtp();
      if (r.ok) {
        toast.success(t("Servidor de e-mail conectado e autenticado."));
        return;
      }
      if ("error" in r) {
        toast.error(t(MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error]));
        return;
      }
      // Três desfechos, três frases: "não deu" mandaria o operador conferir as
      // quatro coisas de uma vez. É a mesma lição do `dominio_nao_verificado`
      // da Resend — erro que não nomeia a causa vira caça ao fantasma.
      if (r.reason === "not_configured") {
        toast.error(t("Preencha e salve o servidor e o remetente antes de testar."));
      } else if (r.reason === "authentication_failed") {
        toast.error(t("O servidor respondeu, mas recusou o usuário e a senha."));
      } else {
        toast.error(
          t("Não foi possível falar com o servidor. Confira o endereço, a porta e a segurança."),
        );
      }
    });

  const salvar = () =>
    iniciar(async () => {
      const r = await updateSmtp(form);
      if (!r.ok) {
        toast.error(
          t(ehRecusaDeEscrita(r.error) ? MENSAGEM_DA_RECUSA_DE_ESCRITA[r.error] : r.error),
        );
        return;
      }
      toast.success(t("Servidor de e-mail salvo."));
      set("password", "");
      router.refresh();
    });

  const servidorProprio = (
    <>
      {/* A precedência fica VISÍVEL, e antes dos campos: quem tem as `SMTP_*` no
          ambiente abre a tela com tudo preenchido e precisa saber disso ANTES de salvar. */}
      {origem === "environment" ? (
        <Aviso data-testid="smtp-origem-ambiente">
          {t(
            "Estes valores vêm do ambiente do servidor. O que você salvar aqui passa a valer no lugar deles.",
          )}
        </Aviso>
      ) : transporte === "resend" ? (
        <Aviso>
          {t(
            "O e-mail já sai pelo serviço externo. Salvar um servidor aqui passa a entrega para ele.",
          )}
        </Aviso>
      ) : null}

      <GrupoDeAjustes
        titulo={t("Servidor próprio (SMTP)")}
        descricao={t(
          "Use os dados da caixa de e-mail da sua hospedagem. Eles ficam no painel dela, em contas de e-mail.",
        )}
        rodape={
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              data-testid="smtp-testar"
              disabled={ocupado}
              onClick={testar}
            >
              {t("Testar conexão")}
            </Button>
            <Button type="button" data-testid="smtp-salvar" disabled={ocupado} onClick={salvar}>
              {ocupado ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4 px-5 py-4">
          <Field
            label={t("Endereço do servidor")}
            description={t("Só o endereço, sem a porta. Em geral é smtp seguido do seu domínio.")}
          >
            <Input
              id="smtp-host"
              data-testid="smtp-host"
              value={form.host}
              onChange={(e) => set("host", e.target.value)}
              spellCheck={false}
            />
          </Field>
          <FieldRow>
            <Field label={t("Segurança")}>
              <NativeSelect
                id="smtp-security"
                data-testid="smtp-security"
                value={form.security}
                onChange={(e) => setSeguranca(e.target.value)}
              >
                <option value="starttls">{t("STARTTLS (normalmente a porta 587)")}</option>
                <option value="tls">{t("TLS/SSL (normalmente a porta 465)")}</option>
                <option value="none">{t("Sem criptografia")}</option>
              </NativeSelect>
            </Field>
            <Field label={t("Porta")}>
              <Input
                id="smtp-port"
                data-testid="smtp-port"
                inputMode="numeric"
                value={form.port}
                onChange={(e) => set("port", e.target.value)}
                placeholder="587"
              />
            </Field>
          </FieldRow>
          <FieldRow>
            <Field label={t("Usuário")}>
              <Input
                id="smtp-username"
                data-testid="smtp-username"
                value={form.username}
                onChange={(e) => set("username", e.target.value)}
                placeholder="nao-responda@seudominio.com"
                spellCheck={false}
              />
            </Field>
            <Field
              label={t("Senha")}
              description={
                temSenhaSalva
                  ? t(
                      "Já existe uma senha gravada. Deixe em branco para mantê-la, ou digite uma nova para substituir.",
                    )
                  : t("Ela é guardada cifrada e nunca volta a aparecer nesta tela.")
              }
            >
              <Input
                id="smtp-password"
                data-testid="smtp-password"
                type="password"
                autoComplete="off"
                value={form.password}
                onChange={(e) => set("password", e.target.value)}
                placeholder={temSenhaSalva ? "••••••••" : undefined}
              />
            </Field>
          </FieldRow>
        </div>
        <div className="px-5 py-4">
          <FieldRow>
            <Field label={t("E-mail que aparece como remetente")}>
              <Input
                id="smtp-from-email"
                data-testid="smtp-from-email"
                type="email"
                value={form.from_email}
                onChange={(e) => set("from_email", e.target.value)}
                placeholder="nao-responda@seudominio.com"
              />
            </Field>
            <Field label={t("Nome que aparece como remetente")}>
              <Input
                id="smtp-from-name"
                data-testid="smtp-from-name"
                value={form.from_name}
                onChange={(e) => set("from_name", e.target.value)}
                placeholder={t("Nome da sua empresa")}
              />
            </Field>
          </FieldRow>
        </div>
      </GrupoDeAjustes>
    </>
  );

  /**
   * O SERVIÇO EXTERNO. Os campos são o MESMO componente da tela de Configuração,
   * lendo a mesma linha do banco pela mesma ação: uma segunda cópia do formulário
   * é como as duas telas começariam a divergir.
   */
  const pelaResend = (
    <>
      {transporte === "smtp" ? (
        <Aviso>
          {t(
            "O servidor próprio está em uso e tem preferência. Para o serviço externo assumir, apague o endereço do servidor próprio e salve.",
          )}
        </Aviso>
      ) : null}
      <GrupoDeAjustes
        data-testid="email-servico-externo"
        titulo={t("Serviço externo (Resend)")}
        descricao={t(
          "Um serviço que entrega o e-mail por você. Bom para quem não tem caixa de e-mail na hospedagem.",
        )}
      >
        <ol className="list-decimal space-y-1.5 py-4 pr-5 pl-10 text-sm text-text-muted">
          <li>
            {t("Crie uma conta em")}{" "}
            <a
              href="https://resend.com"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-accent hover:underline"
            >
              resend.com
            </a>
            .
          </li>
          <li>
            {t(
              "Em Domains, adicione o seu domínio e copie os registros para o DNS dele. Espere o domínio ficar como Verified.",
            )}
          </li>
          <li>{t("Em API Keys, crie uma chave com permissão de envio e cole abaixo.")}</li>
          <li>{t("Informe um remetente que termine com esse mesmo domínio.")}</li>
        </ol>
        {servicoExterno.map((linha) => (
          <CampoEditavel key={linha.definicao.chave} linha={linha} idioma={idioma} />
        ))}
      </GrupoDeAjustes>
    </>
  );

  return (
    <div className="space-y-6">
      <CabecalhoDaTela
        titulo={t("E-mail da instalação")}
        descricao={t(
          "Por onde saem os convites da equipe, a recuperação de senha e os avisos de privacidade.",
        )}
        estado={
          transporte === "nenhum" ? (
            <Badge variant="warning">{t("Não configurado")}</Badge>
          ) : (
            <span data-testid="smtp-estado">
              <Badge variant="success">
                {transporte === "smtp"
                  ? t("Em uso: servidor próprio")
                  : t("Em uso: serviço externo")}
              </Badge>
            </span>
          )
        }
      />
      {transporte === "nenhum" ? (
        <Aviso tom="atencao" data-testid="smtp-estado">
          {t(
            "Nenhum e-mail sai por enquanto. Os convites aparecem como link para copiar, e ninguém recupera a senha sozinho. Escolha um dos dois caminhos abaixo.",
          )}
        </Aviso>
      ) : null}
      <AbasNaUrl
        rotulo={t("E-mail da instalação")}
        inicial={transporte === "resend" ? "servico-externo" : "servidor-proprio"}
        abas={[
          { id: "servidor-proprio", rotulo: t("Servidor próprio"), painel: servidorProprio },
          ...(servicoExterno.length > 0
            ? [{ id: "servico-externo", rotulo: t("Serviço externo"), painel: pelaResend }]
            : []),
        ]}
      />
    </div>
  );
}

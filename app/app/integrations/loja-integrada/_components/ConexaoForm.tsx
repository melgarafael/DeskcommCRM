"use client";

/**
 * O formulário da conexão da Loja Integrada (#5315). A tela em si é Server
 * Component; este pedaço é cliente só porque guarda o que foi digitado e mostra
 * o resultado da Server Action sem recarregar a página.
 *
 * O segredo NUNCA volta do servidor: o campo nasce vazio mesmo quando a loja já
 * está conectada, e o texto abaixo diz que vazio não mantém o anterior.
 */
import { useState, useTransition, type FormEvent } from "react";

import { saveLojaIntegradaConnection } from "@/app/actions/integrations/saveLojaIntegradaConnection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { traduzir } from "@/lib/i18n/dicionario";

type Idioma = Parameters<typeof traduzir>[1];

/**
 * Cada erro vira um literal dentro de `traduzir`, não uma chave montada em
 * runtime: `tests/unit/i18n-espanhol-cobre-a-tela.test.ts` recusa chave que o
 * código não escreveu, porque ela não está em dicionário nenhum e sairia em
 * português para quem escolheu espanhol.
 */
function mensagemDoErro(codigo: string, idioma: Idioma): string {
  switch (codigo) {
    case "validation_failed":
      return traduzir("Confira a chave da loja (só números) e o segredo.", idioma);
    case "unauthenticated":
      return traduzir("Sua sessão expirou. Entre de novo.", idioma);
    case "forbidden_tenant":
      return traduzir("Escolha uma empresa antes de conectar.", idioma);
    case "forbidden_role":
      return traduzir("Somente administradores podem conectar integrações.", idioma);
    case "mfa_required":
      return traduzir("Confirme o segundo fator para salvar a conexão.", idioma);
    case "modulo_desligado":
      return traduzir("A Loja Integrada está desligada nesta instalação.", idioma);
    case "cifra_indisponivel":
      return traduzir("Não foi possível cifrar o segredo; nada foi gravado.", idioma);
    case "loja_ja_conectada":
      return traduzir(
        "Esta loja já está conectada a outra empresa desta instalação. Confira o número da loja.",
        idioma,
      );
    case "erro_ao_gravar":
      return traduzir("Não foi possível gravar a conexão. Tente de novo.", idioma);
    default:
      return traduzir("Não foi possível salvar a conexão.", idioma);
  }
}

export function ConexaoForm({
  storeAtual,
  podeSalvar,
  idioma,
}: {
  storeAtual: string | null;
  podeSalvar: boolean;
  idioma: Idioma;
}) {
  const [storeId, setStoreId] = useState(storeAtual ?? "");
  const [segredo, setSegredo] = useState("");
  const [mensagem, setMensagem] = useState<{ erro: boolean; texto: string } | null>(null);
  const [pendente, iniciar] = useTransition();

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    setMensagem(null);
    iniciar(async () => {
      const resultado = await saveLojaIntegradaConnection({ store_id: storeId, secret: segredo });
      if (resultado.ok) {
        setSegredo("");
        setMensagem({ erro: false, texto: traduzir("Conexão salva.", idioma) });
        return;
      }
      const texto = mensagemDoErro(resultado.error, idioma);
      setMensagem({ erro: true, texto });
    });
  }

  return (
    <form onSubmit={enviar} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="loja-integrada-store">{traduzir("Chave da loja", idioma)}</Label>
        <Input
          id="loja-integrada-store"
          name="store_id"
          inputMode="numeric"
          value={storeId}
          onChange={(evento) => setStoreId(evento.target.value)}
          placeholder={traduzir("O número da loja no painel da Loja Integrada", idioma)}
          disabled={!podeSalvar || pendente}
          required
        />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor="loja-integrada-secret">{traduzir("Segredo do webhook", idioma)}</Label>
        <Input
          id="loja-integrada-secret"
          name="secret"
          type="password"
          autoComplete="new-password"
          value={segredo}
          onChange={(evento) => setSegredo(evento.target.value)}
          placeholder={traduzir("O segredo combinado no painel da loja", idioma)}
          disabled={!podeSalvar || pendente}
          required
        />
        <p className="text-xs text-muted-foreground">
          {traduzir(
            "O segredo é gravado cifrado e não aparece de novo. Para trocar a chave da loja, cole o segredo outra vez.",
            idioma,
          )}
        </p>
      </div>

      <div className="flex items-center gap-3">
        <Button type="submit" disabled={!podeSalvar || pendente}>
          {pendente
            ? traduzir("Salvando…", idioma)
            : storeAtual
              ? traduzir("Salvar conexão", idioma)
              : traduzir("Conectar Loja Integrada", idioma)}
        </Button>
        {mensagem ? (
          <p
            className={
              mensagem.erro ? "text-sm text-destructive" : "text-sm text-muted-foreground"
            }
            role="status"
          >
            {mensagem.texto}
          </p>
        ) : null}
      </div>

      {!podeSalvar ? (
        <p className="text-xs text-muted-foreground">
          {traduzir("Somente administradores podem conectar integrações.", idioma)}
        </p>
      ) : null}
    </form>
  );
}

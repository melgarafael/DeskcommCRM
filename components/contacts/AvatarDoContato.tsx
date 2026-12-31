"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { ApiError } from "@/lib/api/types";
import { ArrowsClockwise, Trash, UploadSimple } from "@/lib/ui/icons";

/**
 * Foto de perfil do contato, com o caminho de troca manual (migration 9663).
 *
 * ─── POR QUE A TELA EXISTE ──────────────────────────────────────────────────
 *
 * A foto do contato vinha de um único lugar: o WhatsApp. Quem não tem foto lá
 * — prospecção, lead de formulário, fornecedor — ficava só com as iniciais,
 * mesmo quando o operador sabe exatamente quem é a pessoa. Poder colocar uma
 * imagem, ainda que escolhida à mão, é o que permite reconhecer o cliente na
 * lista e no funil.
 *
 * ─── O SELO NÃO É DECORAÇÃO ─────────────────────────────────────────────────
 *
 * Quando a imagem foi colocada pela equipe, ele aparece: a foto do WhatsApp é
 * a que o cliente escolheu para si, a manual é uma decisão da operação — e quem
 * olha a ficha precisa saber qual das duas está vendo. O selo lê a COLUNA
 * (`avatar_source`), nunca a presença de arquivo: contato com foto do WhatsApp
 * não ganha selo nenhum.
 *
 * ─── O QUE A TELA NÃO PROMETE ───────────────────────────────────────────────
 *
 * Não recorta nem redimensiona: envia o arquivo como está. A validação de
 * verdade é do servidor (tipo pelos bytes, teto de 2 MB) — aqui só se evita o
 * envio obviamente errado, e a recusa do servidor é mostrada como veio.
 */
interface Props {
  contactId: string;
  nome: string;
  /** `contacts.avatar_source`: 'whatsapp' (padrão) | 'manual'. */
  origem: string | null | undefined;
  /**
   * `contacts.avatar_updated_at`, a versão da foto. É o SERVIDOR que a muda:
   * envio da equipe e refresh do WhatsApp gravam `now()`, remover zera, e
   * anonimizar (pela cascata do app e pela função SQL) grava `now()` de novo.
   * Nulo = nunca houve foto ou ela foi removida: não há o que pedir.
   */
  versao: string | null | undefined;
  /** Falso em contato anonimizado ou em sessão de suporte só-leitura. */
  podeEditar: boolean;
  /** Chamado depois de enviar/remover, para a ficha recarregar o contato. */
  onMudou?: () => void;
}

const TAMANHO_MAXIMO = 2 * 1024 * 1024;

function iniciaisDe(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return "?";
  const primeira = partes[0]?.[0] ?? "";
  const ultima = partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? "") : "";
  return (primeira + ultima).toUpperCase();
}

export function AvatarDoContato({ contactId, nome, origem, versao, podeEditar, onMudou }: Props) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [ocupado, setOcupado] = useState(false);
  // A URL leva a versão do SERVIDOR, não um contador local. A rota responde
  // 307 com `Cache-Control: private, max-age=240`, então o browser guarda o
  // redirect por URL. Um contador por montagem (o que havia aqui) repetia
  // `?v=0` a cada vez que a ficha abria, e a foto removida ou trocada voltava
  // do cache — medido na prova pela tela do #5751. Com a versão do banco, toda
  // troca de foto é uma URL que o browser nunca viu.
  const src = versao ? `/api/v1/contacts/${contactId}/avatar?v=${encodeURIComponent(versao)}` : null;
  // A falha fica presa à URL que falhou: quando a versão muda, tenta de novo.
  const [srcSemArquivo, setSrcSemArquivo] = useState<string | null>(null);
  const semArquivo = srcSemArquivo === src;

  const manual = origem === "manual";

  async function enviar(file: File) {
    if (file.size > TAMANHO_MAXIMO) {
      toast.error(t("A imagem precisa ter até 2 MB."));
      return;
    }
    setOcupado(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const corpo = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string; details?: Record<string, unknown> };
        } | null;
        throw new ApiError(
          res.status,
          corpo?.error?.code ?? "internal_error",
          corpo?.error?.details,
          "",
          corpo?.error?.message,
          corpo === null,
        );
      }
      // A versão nova chega pelo `onMudou` (a ficha relê o contato).
      toast.success(t("Imagem do contato atualizada."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
      // Permite reenviar o MESMO arquivo depois de uma recusa: sem isto o
      // `onChange` não dispara de novo para o mesmo caminho.
      if (input.current) input.current.value = "";
    }
  }

  async function remover() {
    setOcupado(true);
    try {
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, { method: "DELETE" });
      if (!res.ok) {
        const corpo = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string; details?: Record<string, unknown> };
        } | null;
        throw new ApiError(
          res.status,
          corpo?.error?.code ?? "internal_error",
          corpo?.error?.details,
          "",
          corpo?.error?.message,
          corpo === null,
        );
      }
      // Iniciais já, sem esperar a releitura: a URL atual não tem mais arquivo.
      setSrcSemArquivo(src);
      toast.success(t("Imagem removida. O contato volta a usar a foto do WhatsApp."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  /**
   * Pede ao cron que busque a foto do WhatsApp agora, em vez de esperar os
   * 7 dias do `REFRESH_AFTER_DAYS`. Fora de 'manual', o `DELETE` da rota
   * PRESERVA o caminho da foto e grava o carimbo mais antigo possível: o
   * contato entra na varredura seguinte e a foto atual continua na tela até
   * o cron trocá-la.
   *
   * Só aparece quando a origem NÃO é 'manual': o cron pula quem está em
   * 'manual' e um `DELETE` aqui apagaria a imagem escolhida pela equipe. A
   * tela diz isso em vez de mostrar um botão que não faz o que promete.
   */
  async function atualizarDoWhatsapp() {
    setOcupado(true);
    try {
      const res = await fetch(`/api/v1/contacts/${contactId}/avatar`, { method: "DELETE" });
      if (!res.ok) {
        const corpo = (await res.json().catch(() => null)) as {
          error?: { code?: string; message?: string; details?: Record<string, unknown> };
        } | null;
        throw new ApiError(
          res.status,
          corpo?.error?.code ?? "internal_error",
          corpo?.error?.details,
          "",
          corpo?.error?.message,
          corpo === null,
        );
      }
      // Sem `setSrcSemArquivo`: a foto atual segue valendo até o cron trocá-la
      // (o DELETE preserva o caminho e só move a versão).
      toast.success(t("Atualização pedida. A foto do WhatsApp será buscada na próxima varredura."));
      onMudou?.();
    } catch (err) {
      showApiError(err);
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="flex items-center gap-3">
      <div className="relative flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
        {src === null || semArquivo ? (
          <span className="text-sm font-semibold text-muted-foreground" aria-hidden>
            {iniciaisDe(nome)}
          </span>
        ) : (
          // A rota devolve 404 quando não há foto; o `onError` cai nas iniciais.
          // eslint-disable-next-line @next/next/no-img-element -- imagem de 56px vinda de rota autenticada; next/image exigiria otimizador e allowlist
          <img
            src={src}
            alt={t("Foto do contato")}
            className="h-full w-full object-cover"
            onError={() => setSrcSemArquivo(src)}
          />
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">{t("Foto do contato")}</span>
          {/* O selo: mesma régua da coluna, como os de "Bloqueado" e "Pessoal"
              na ficha — não some por a imagem ter sido trocada. */}
          {manual && <Badge variant="secondary">{t("Enviada pela equipe")}</Badge>}
        </div>

        {podeEditar && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={ocupado}
              onClick={() => input.current?.click()}
            >
              <UploadSimple size={14} weight="bold" aria-hidden />
              <span>{manual ? t("Trocar imagem") : t("Enviar imagem")}</span>
            </Button>
            {!manual && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={ocupado}
                onClick={() => void atualizarDoWhatsapp()}
              >
                <ArrowsClockwise size={14} weight="bold" aria-hidden />
                <span>{t("Atualizar foto do WhatsApp")}</span>
              </Button>
            )}
            {manual && (
              <Button type="button" size="sm" variant="ghost" disabled={ocupado} onClick={remover}>
                <Trash size={14} weight="bold" aria-hidden />
                <span>{t("Remover imagem")}</span>
              </Button>
            )}
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg"
              className="sr-only"
              // O botão acima é o controle; sem isto o leitor de tela e o Tab
              // achavam dois "Enviar imagem".
              aria-hidden
              tabIndex={-1}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void enviar(file);
              }}
            />
          </div>
        )}

        {/* Com foto manual o cron não visita o contato (`avatar_source =
            'manual'`), então o botão de buscar a foto do WhatsApp sumiria sem
            explicação. A frase diz o que fazer: remover a imagem devolve o
            contato à varredura. */}
        {podeEditar && manual && (
          <span className="text-xs text-muted-foreground">
            {t(
              "A foto atual foi enviada pela equipe. O WhatsApp não sobrescreve uma imagem enviada pela equipe; remova a imagem para voltar à foto do WhatsApp.",
            )}
          </span>
        )}
      </div>
    </div>
  );
}

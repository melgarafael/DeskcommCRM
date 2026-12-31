"use client";
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateProfile } from "@/app/actions/settings/updateProfile";
import { useT } from "@/hooks/i18n/useT";
import { IDIOMAS_VISIVEIS } from "@/lib/i18n/registro";
import { TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL } from "@/lib/profile/avatar";
import {
  profileSchema,
  SEM_PREFERENCIA_DE_IDIOMA,
  type Locale,
} from "@/lib/schemas/settings";
import { FUSOS_OFERECIDOS } from "@/lib/tempo/fusos";

// A mesma lista de toda tela de fuso — ver `lib/tempo/fusos.ts`.
const TIMEZONES = FUSOS_OFERECIDOS.map((f) => f.codigo);

/**
 * `accept` do seletor de arquivo — o MESMO conjunto que a rota fareja nos bytes
 * (`lib/profile/avatar-arquivo.ts`). Ajuda o seletor do sistema a esconder o que
 * não serve; NÃO é defesa: quem escolhe o `accept` é o navegador, e o servidor
 * decide pelo conteúdo do arquivo de qualquer forma.
 */
const ACEITA = "image/png,image/jpeg,image/webp";
const TIPOS_ACEITOS = ["image/png", "image/jpeg", "image/webp"] as const;

/** 2 MB em texto, para a frase de recusa não divergir do teto real. */
const LIMITE_EM_MB = Math.round(TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL / (1024 * 1024));

interface Props {
  email: string;
  initialFullName: string | null;
  initialAvatarUrl: string | null;
  initialLocale: Locale | typeof SEM_PREFERENCIA_DE_IDIOMA;
  initialTimezone: string;
}

/** O corpo de erro da rota, no formato de `fail()` de `lib/api/wrappers`. */
type RespostaDeErro = { error?: { code?: string; message?: string } };

export function ProfileForm({
  email,
  initialFullName,
  initialAvatarUrl,
  initialLocale,
  initialTimezone,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [fullName, setFullName] = useState(initialFullName ?? "");
  const [locale, setLocale] = useState<Locale | typeof SEM_PREFERENCIA_DE_IDIOMA>(initialLocale);
  const [timezone, setTimezone] = useState(initialTimezone);
  const [avatarUrl, setAvatarUrl] = useState(initialAvatarUrl ?? "");
  // Upload and removal already persist the photo. Only an edit to the URL
  // field should write it again, as another tab may have replaced the file.
  const savedAvatar = useRef(avatarUrl);
  const [isPending, startTransition] = useTransition();

  // Estado PRÓPRIO do envio da foto, separado do "Salvar" do formulário: são duas
  // operações diferentes (uma grava os campos, a outra sobe um arquivo) e
  // misturá-las faria o spinner de uma aparecer na outra.
  const [enviandoFoto, setEnviandoFoto] = useState(false);
  const [removendoFoto, setRemovendoFoto] = useState(false);
  const [erroDaFoto, setErroDaFoto] = useState<string | null>(null);
  const arquivoRef = useRef<HTMLInputElement>(null);
  const busy = isPending || enviandoFoto || removendoFoto;

  /** A frase que a pessoa lê para cada recusa NOMEADA da rota. */
  function mensagemDeRecusa(codigo: string | undefined, doServidor: string | undefined): string {
    switch (codigo) {
      case "payload_too_large":
        return t("A foto precisa ter até {n} MB.").replace("{n}", String(LIMITE_EM_MB));
      case "unsupported_media_type":
        return t("A foto precisa ser PNG, JPG ou WebP.");
      case "avatar_svg_recusado":
        return t("SVG não é aceito como foto de perfil.");
      case "rate_limited":
        return t("Muitas trocas de foto seguidas. Tente em alguns minutos.");
      case "unauthenticated":
        return t("Sua sessão expirou. Entre de novo para enviar a foto.");
      default:
        // A mensagem do servidor é o último recurso: melhor uma frase em
        // português do que "erro inesperado" sem nada.
        return doServidor ?? t("Não foi possível enviar a foto.");
    }
  }

  async function enviarFoto(arquivo: File) {
    setErroDaFoto(null);
    // Conferência local ANTES da rede: o arquivo grande demais não precisa
    // viajar 2 MB para ouvir o mesmo "não".
    if (arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL) {
      setErroDaFoto(t("A foto precisa ter até {n} MB.").replace("{n}", String(LIMITE_EM_MB)));
      return;
    }
    if (!TIPOS_ACEITOS.includes(arquivo.type as (typeof TIPOS_ACEITOS)[number])) {
      setErroDaFoto(t("A foto precisa ser PNG, JPG ou WebP."));
      return;
    }

    setEnviandoFoto(true);
    try {
      const corpo = new FormData();
      corpo.append("file", arquivo);
      const resposta = await fetch("/api/v1/profile/avatar", { method: "POST", body: corpo });
      if (!resposta.ok) {
        const json = (await resposta.json().catch(() => null)) as RespostaDeErro | null;
        setErroDaFoto(mensagemDeRecusa(json?.error?.code, json?.error?.message));
        return;
      }
      const json = (await resposta.json()) as { data?: { avatar_url?: string } };
      savedAvatar.current = json.data?.avatar_url ?? "";
      setAvatarUrl(savedAvatar.current);
      toast.success(t("A foto foi atualizada."));
      // O menu do topo lê o usuário do layout do servidor: sem o refresh ele
      // continuaria com a foto antiga até a próxima navegação.
      router.refresh();
    } catch {
      setErroDaFoto(t("Não foi possível enviar a foto."));
    } finally {
      setEnviandoFoto(false);
      // Permite escolher o MESMO arquivo de novo depois de uma recusa.
      if (arquivoRef.current) arquivoRef.current.value = "";
    }
  }

  async function removerFoto() {
    setErroDaFoto(null);
    setRemovendoFoto(true);
    try {
      const resposta = await fetch("/api/v1/profile/avatar", { method: "DELETE" });
      if (!resposta.ok) {
        const json = (await resposta.json().catch(() => null)) as RespostaDeErro | null;
        setErroDaFoto(json?.error?.message ?? t("Não foi possível remover a foto."));
        return;
      }
      savedAvatar.current = "";
      setAvatarUrl("");
      toast.success(t("A foto foi removida."));
      router.refresh();
    } catch {
      setErroDaFoto(t("Não foi possível remover a foto."));
    } finally {
      setRemovendoFoto(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const parsed = profileSchema.safeParse({
      full_name: fullName || null,
      locale,
      timezone,
      ...(avatarUrl !== savedAvatar.current ? { avatar_url: avatarUrl || null } : {}),
    });
    if (!parsed.success) {
      toast.error(t("Dados inválidos."));
      return;
    }
    startTransition(async () => {
      const r = await updateProfile(parsed.data);
      if (r.ok) {
        savedAvatar.current = avatarUrl;
        toast.success(t("Perfil atualizado."));
      } else toast.error(`${t("Erro")}: ${r.error}`);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-xl">
      <Card className="space-y-4 p-6">
        {/* ── A FOTO, POR ARQUIVO (issue #6002) ──────────────────────────────
            O campo de URL continua abaixo, para quem já tem link. Esta parte é
            a porta de quem não tem onde hospedar a imagem: o arquivo vai para o
            Storage da própria instalação (bucket privado) e volta por uma rota
            same-origin, com sessão. */}
        <div className="space-y-3">
          <Label htmlFor="avatar_arquivo">{t("Foto do perfil")}</Label>
          <div className="flex items-center gap-4">
            <Avatar className="h-16 w-16">
              {avatarUrl ? <AvatarImage src={avatarUrl} alt={t("Foto do perfil")} /> : null}
              <AvatarFallback>
                {(fullName.trim() || email).slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={arquivoRef}
                id="avatar_arquivo"
                type="file"
                accept={ACEITA}
                className="sr-only"
                disabled={busy}
                onChange={(e) => {
                  const arquivo = e.target.files?.[0];
                  if (arquivo) void enviarFoto(arquivo);
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => arquivoRef.current?.click()}
              >
                {enviandoFoto ? t("Enviando…") : t("Enviar foto")}
              </Button>
              {avatarUrl ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void removerFoto()}
                >
                  {removendoFoto ? t("Removendo…") : t("Remover foto")}
                </Button>
              ) : null}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("PNG, JPG ou WebP, até {n} MB. A imagem fica guardada nesta instalação.")
              .replace("{n}", String(LIMITE_EM_MB))}
          </p>
          {erroDaFoto ? (
            <p role="alert" className="text-sm text-destructive">
              {erroDaFoto}
            </p>
          ) : null}
        </div>

        <div className="space-y-2">
          <Label htmlFor="email">{t("Email")}</Label>
          <Input id="email" value={email} disabled />
          <p className="text-xs text-muted-foreground">
            {t("Trocar email — em breve.")}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="full_name">{t("Nome completo")}</Label>
          <Input
            id="full_name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            maxLength={120}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="locale">{t("Idioma")}</Label>
            <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
              <SelectTrigger id="locale">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={SEM_PREFERENCIA_DE_IDIOMA}>
                  {t("Seguir o idioma da empresa")}
                </SelectItem>
                {/* A lista vem do registro, e só com o que o nível deixa
                    aparecer. Idiomas em construção ficam fora até atenderem
                    a régua de cobertura correspondente. */}
                {IDIOMAS_VISIVEIS.map(({ codigo, nomeNativo }) => (
                  <SelectItem key={codigo} value={codigo}>
                    {nomeNativo}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="timezone">{t("Fuso horário")}</Label>
            <Select value={timezone} onValueChange={setTimezone}>
              <SelectTrigger id="timezone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TIMEZONES.map((tz) => (
                  <SelectItem key={tz} value={tz}>
                    {tz}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="avatar_url">{t("Avatar URL")}</Label>
          <Input
            id="avatar_url"
            // Native URL validation would reject the same-origin path of an
            // uploaded photo. The profile schema validates manual edits.
            type="text"
            inputMode="url"
            disabled={busy}
            placeholder="https://…"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Prefere um link? Cole o endereço de uma imagem. A foto enviada acima tem prioridade na tela.")}
          </p>
        </div>
        <div className="flex sm:justify-end">
          <Button type="submit" disabled={busy} className="w-full sm:w-auto">
            {isPending ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </Card>
    </form>
  );
}

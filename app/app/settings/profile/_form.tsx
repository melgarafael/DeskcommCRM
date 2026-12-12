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
import {
  TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL,
  URL_DO_AVATAR_DO_PERFIL,
} from "@/lib/perfil/avatar";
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
 * (`lib/perfil/avatar.ts`). Ajuda o seletor do sistema a esconder o que não
 * serve; NÃO é defesa: quem decide o tipo é o servidor, pelo conteúdo.
 */
const ACEITA = "image/jpeg,image/png";

/** O corpo de erro da rota, no formato de `fail()` de `lib/api/wrappers`. */
type RespostaDeErro = { error?: { code?: string; message?: string } };

interface Props {
  email: string;
  initialFullName: string | null;
  initialAvatarUrl: string | null;
  /** `user.updated_at` — a versão do preview, renovada a cada troca de foto. */
  initialAvatarVersao: string;
  initialLocale: Locale | typeof SEM_PREFERENCIA_DE_IDIOMA;
  initialTimezone: string;
}

function iniciais(nome: string | null, email: string): string {
  if (nome && nome.trim()) {
    return nome
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0])
      .join("")
      .toUpperCase();
  }
  return email.slice(0, 2).toUpperCase();
}

export function ProfileForm({
  email,
  initialFullName,
  initialAvatarUrl,
  initialAvatarVersao,
  initialLocale,
  initialTimezone,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [fullName, setFullName] = useState(initialFullName ?? "");
  const [locale, setLocale] = useState<Locale | typeof SEM_PREFERENCIA_DE_IDIOMA>(initialLocale);
  const [timezone, setTimezone] = useState(initialTimezone);
  const [avatarUrl, setAvatarUrl] = useState(initialAvatarUrl ?? "");
  const [avatarVersao, setAvatarVersao] = useState(initialAvatarVersao);
  const [isPending, startTransition] = useTransition();

  // Estado PRÓPRIO do envio da foto, separado do "Salvar" do formulário: são
  // duas operações diferentes (uma grava os campos, a outra sobe um arquivo) e
  // misturá-las faria o spinner de uma aparecer na outra.
  const [enviandoFoto, setEnviandoFoto] = useState(false);
  const [removendoFoto, setRemovendoFoto] = useState(false);
  const arquivoRef = useRef<HTMLInputElement>(null);

  // A foto guardada NESTA instalação é reconhecida pela URL same-origin; o
  // campo de URL continua valendo para quem tem imagem pública.
  const temFotoNoStorage = avatarUrl === URL_DO_AVATAR_DO_PERFIL;
  const srcDaPrevia = temFotoNoStorage
    ? `${URL_DO_AVATAR_DO_PERFIL}?v=${encodeURIComponent(avatarVersao)}`
    : avatarUrl;

  /** A frase que a pessoa lê para cada recusa NOMEADA da rota. */
  function mensagemDeRecusa(codigo: string | undefined, doServidor: string | undefined): string {
    switch (codigo) {
      case "payload_too_large":
        return t("A foto precisa ter até 2 MB.");
      case "unsupported_media_type":
      case "avatar_svg_recusado":
        return t("A foto precisa ser JPG ou PNG.");
      default:
        // A mensagem do servidor é o último recurso: melhor uma frase em
        // português do que "erro inesperado" sem nada.
        return doServidor ?? t("Não foi possível enviar a foto.");
    }
  }

  async function enviarFoto(arquivo: File) {
    // Conferência local ANTES da rede: um arquivo grande demais não precisa
    // viajar 2 MB para ouvir o mesmo "não".
    if (arquivo.size > TAMANHO_MAXIMO_DO_AVATAR_DO_PERFIL) {
      toast.error(t("A foto precisa ter até 2 MB."));
      return;
    }

    setEnviandoFoto(true);
    try {
      const corpo = new FormData();
      corpo.append("file", arquivo);
      const resposta = await fetch(URL_DO_AVATAR_DO_PERFIL, { method: "POST", body: corpo });
      if (!resposta.ok) {
        const json = (await resposta.json().catch(() => null)) as RespostaDeErro | null;
        toast.error(mensagemDeRecusa(json?.error?.code, json?.error?.message));
        return;
      }
      setAvatarUrl(URL_DO_AVATAR_DO_PERFIL);
      // Bust imediato do preview; o `router.refresh()` logo abaixo troca pelo
      // `updated_at` novo que o servidor manda no próximo render.
      setAvatarVersao(String(Date.now()));
      toast.success(t("A foto foi atualizada."));
      // O menu do topo lê o usuário do layout do servidor: sem o refresh ele
      // continuaria com a foto antiga até a próxima navegação.
      router.refresh();
    } catch {
      toast.error(t("Não foi possível enviar a foto."));
    } finally {
      setEnviandoFoto(false);
      // Permite escolher o MESMO arquivo de novo depois de uma recusa.
      if (arquivoRef.current) arquivoRef.current.value = "";
    }
  }

  async function removerFoto() {
    setRemovendoFoto(true);
    try {
      const resposta = await fetch(URL_DO_AVATAR_DO_PERFIL, { method: "DELETE" });
      if (!resposta.ok) {
        const json = (await resposta.json().catch(() => null)) as RespostaDeErro | null;
        toast.error(json?.error?.message ?? t("Não foi possível remover a foto."));
        return;
      }
      setAvatarUrl("");
      setAvatarVersao(String(Date.now()));
      toast.success(t("A foto foi removida."));
      router.refresh();
    } catch {
      toast.error(t("Não foi possível remover a foto."));
    } finally {
      setRemovendoFoto(false);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = profileSchema.safeParse({
      full_name: fullName || null,
      locale,
      timezone,
      avatar_url: avatarUrl || null,
    });
    if (!parsed.success) {
      toast.error(t("Dados inválidos."));
      return;
    }
    startTransition(async () => {
      const r = await updateProfile(parsed.data);
      if (r.ok) toast.success(t("Perfil atualizado."));
      else toast.error(`${t("Erro")}: ${r.error}`);
    });
  }

  const ocupadoComFoto = enviandoFoto || removendoFoto;

  return (
    <form onSubmit={handleSubmit} className="max-w-xl">
      <Card className="space-y-4 p-6">
        {/* ── A FOTO, POR ARQUIVO (#6002) ────────────────────────────────────
            O campo de URL continua abaixo, para quem já tem link. Esta parte é
            a porta de quem não tem onde hospedar a imagem: o arquivo vai para
            o Storage da própria instalação e volta pela rota same-origin, que
            é a única forma de o CSP (`img-src 'self'`) deixar a foto aparecer. */}
        <div className="space-y-3">
          <Label htmlFor="avatar_arquivo">{t("Foto do perfil")}</Label>
          <div className="flex items-center gap-4">
            <Avatar className="h-16 w-16">
              {srcDaPrevia ? <AvatarImage src={srcDaPrevia} alt={t("Foto do perfil")} /> : null}
              <AvatarFallback>{iniciais(fullName, email)}</AvatarFallback>
            </Avatar>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={arquivoRef}
                id="avatar_arquivo"
                type="file"
                accept={ACEITA}
                className="sr-only"
                disabled={ocupadoComFoto}
                onChange={(e) => {
                  const arquivo = e.target.files?.[0];
                  if (arquivo) void enviarFoto(arquivo);
                }}
              />
              <Button
                type="button"
                variant="outline"
                disabled={ocupadoComFoto}
                onClick={() => arquivoRef.current?.click()}
              >
                {enviandoFoto ? t("Enviando…") : t("Enviar foto")}
              </Button>
              {temFotoNoStorage ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={ocupadoComFoto}
                  onClick={() => void removerFoto()}
                >
                  {removendoFoto ? t("Removendo…") : t("Remover foto")}
                </Button>
              ) : null}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t("JPG ou PNG, até 2 MB. A imagem fica guardada nesta instalação.")}
          </p>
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
            // `text` e não `url`: depois de enviar uma foto, o valor gravado é a
            // URL same-origin (`/api/v1/profile/avatar`), e a validação nativa
            // de `type=url` recusaria o formulário inteiro ao salvar. Quem
            // valida é o `profileSchema`, que aceita os dois formatos.
            type="text"
            inputMode="url"
            placeholder="https://…"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {t("Prefere um link? Cole o endereço de uma imagem. A foto enviada acima tem prioridade na tela.")}
          </p>
        </div>
        <div className="flex sm:justify-end">
          <Button type="submit" disabled={isPending} className="w-full sm:w-auto">
            {isPending ? t("Salvando…") : t("Salvar")}
          </Button>
        </div>
      </Card>
    </form>
  );
}

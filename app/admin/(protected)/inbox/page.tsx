import { ChatCircle } from "@/lib/ui/icons";
import { requirePlatformAdmin } from "@/lib/auth/requirePlatformAdmin";
import { loadAuthUser } from "@/lib/auth/server";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";

export default async function AdminInboxIndexPage() {
  await requirePlatformAdmin();
  const idioma = normalizarIdioma((await loadAuthUser())?.idioma);

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center text-muted-foreground">
      <ChatCircle size={40} weight="duotone" className="opacity-40" aria-hidden />
      <p className="text-sm font-medium">
        {traduzir("Selecione uma conversa para visualizar", idioma)}
      </p>
      <p className="max-w-xs text-xs opacity-70">
        {traduzir(
          "Esta caixa é só para leitura. Para responder, abra a empresa e use “Acompanhar organização”.",
          idioma,
        )}
      </p>
    </div>
  );
}

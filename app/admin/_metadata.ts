import "server-only";
import type { Metadata } from "next";

import { loadAuthUser } from "@/lib/auth/server";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";

export function metadataDoAdmin(metadata: Metadata & { title: string }) {
  return async function generateMetadata(): Promise<Metadata> {
    const usuario = await loadAuthUser();
    return { ...metadata, title: traduzir(metadata.title, usuario?.idioma ?? IDIOMA_PADRAO) };
  };
}

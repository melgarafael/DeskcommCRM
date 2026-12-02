import type { Metadata } from "next";
import { AstryxProvider } from "@/components/astryx/AstryxProvider";
import { ContactsListClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contatos" };

// Piloto do Astryx (docs/design/astryx-analise.md): esta é a única tela que
// carrega o design system novo. O provedor fica AQUI, e não no layout, para que
// o CSS dele não entre nas outras telas enquanto a migração é por tela.
export default function ContactsPage() {
  return (
    <AstryxProvider>
      <ContactsListClient />
    </AstryxProvider>
  );
}

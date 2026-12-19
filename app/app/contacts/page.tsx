import type { Metadata } from "next";
import { VistaDaPagina } from "@/components/inbox/VistaDaPagina";
import { ContactsListClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contatos" };

export default function ContactsPage() {
  return (
    <VistaDaPagina>
      <ContactsListClient />
    </VistaDaPagina>
  );
}

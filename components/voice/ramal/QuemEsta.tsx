"use client";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useContact } from "@/hooks/contacts/useContact";
import { useT } from "@/hooks/i18n/useT";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { rotuloDoContato } from "@/lib/contacts/rotulo-do-contato";

/** Nome da ficha quando a ligação tem uma; senão o número. */
export function useQuemEsta(contatoId: string | null, numero: string): string {
  const t = useT();
  const { data } = useContact(contatoId ?? "");
  if (contatoId && data?.data) return rotuloDoContato(data.data);
  if (!/^\+?[0-9*#]+$/.test(numero)) return t("Número não identificado");
  return numero.length >= 8 ? phoneForDisplay(numero) : numero;
}

export function FotoDeQuemEsta({ contatoId, nome }: { contatoId: string | null; nome: string }) {
  return (
    <Avatar className="h-10 w-10 shrink-0">
      {contatoId ? (
        <AvatarImage src={`/api/v1/contacts/${contatoId}/avatar`} alt="" className="object-cover" />
      ) : null}
      <AvatarFallback className="bg-primary/15 text-sm font-semibold text-primary">
        {nome.trim().charAt(0).toUpperCase() || "?"}
      </AvatarFallback>
    </Avatar>
  );
}

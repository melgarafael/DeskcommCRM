"use client";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useTelefone } from "@/components/voice/ramal/TelefoneContext";
import { useT } from "@/hooks/i18n/useT";
import { Phone } from "@/lib/ui/icons";

/** "Ligar pelo ramal" na ficha e na conversa. Só existe para quem tem ramal e telefone na ficha. */
export function LigarPeloRamal({
  contatoId,
  numero,
  comoItemDeMenu = false,
}: {
  contatoId: string;
  numero: string | null | undefined;
  comoItemDeMenu?: boolean;
}) {
  const telefone = useTelefone();
  const t = useT();
  if (!telefone || !numero) return null;
  const parado = telefone.estado !== "pronto" || !!telefone.ligacao;
  const ligar = () => telefone.ligar(numero, contatoId);
  const miolo = (
    <>
      <Phone size={16} weight="bold" aria-hidden className={comoItemDeMenu ? "mr-2" : undefined} />
      <span>{t("Ligar pelo ramal")}</span>
    </>
  );
  return comoItemDeMenu ? (
    <DropdownMenuItem data-testid="acao-ligar-ramal" disabled={parado} onSelect={ligar}>
      {miolo}
    </DropdownMenuItem>
  ) : (
    <Button variant="outline" className="shrink-0" data-testid="acao-ligar-ramal" disabled={parado} onClick={ligar}>
      {miolo}
    </Button>
  );
}

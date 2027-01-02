import { redirect } from "next/navigation";

import { VoltaDaCompra } from "@/components/cobranca/VoltaDaCompra";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sua assinatura", robots: { index: false } };

/** A volta do checkout de quem comprou pelo site. Só lê a URL: o efeito é da action. */
export default async function CompraPage({ searchParams }: {
  searchParams: Promise<{ checkout_id?: string | string[]; motivo?: string | string[] }>;
}) {
  const { checkout_id, motivo } = await searchParams;
  const checkoutId = typeof checkout_id === "string" ? checkout_id : null;
  if (checkoutId === null && typeof motivo !== "string") redirect("/login");
  return <VoltaDaCompra checkoutId={checkoutId} motivo={motivo === "tentativas" ? "tentativas" : "indisponivel"} />;
}

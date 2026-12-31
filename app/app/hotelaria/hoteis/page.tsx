import type { Metadata } from "next";

import { portaDosHoteis } from "./_porta";
import { ListaDeHoteis } from "./_components/ListaDeHoteis";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Hotéis" };

export default async function HoteisPage() {
  await portaDosHoteis();
  return <ListaDeHoteis />;
}

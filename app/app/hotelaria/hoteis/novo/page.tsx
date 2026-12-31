import type { Metadata } from "next";

import { portaDosHoteis } from "../_porta";
import { NovoHotel } from "../_components/NovoHotel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Cadastrar hotel" };

export default async function NovoHotelPage() {
  await portaDosHoteis();
  return <NovoHotel />;
}

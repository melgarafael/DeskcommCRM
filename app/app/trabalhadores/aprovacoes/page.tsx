import { Aprovacoes } from "@/components/trabalhadores/Aprovacoes";

import { portaDosTrabalhadores } from "../_porta";

export const dynamic = "force-dynamic";

export default async function Page() {
  await portaDosTrabalhadores();
  return <Aprovacoes />;
}

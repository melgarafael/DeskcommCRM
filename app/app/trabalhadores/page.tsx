import { Inicio } from "@/components/trabalhadores/Inicio";

import { portaDosTrabalhadores } from "./_porta";

export const dynamic = "force-dynamic";

export default async function Page() {
  await portaDosTrabalhadores();
  return <Inicio />;
}

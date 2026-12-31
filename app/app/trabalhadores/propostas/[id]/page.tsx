import { PropostaNaTela } from "@/components/trabalhadores/PropostaNaTela";

import { idDoEndereco, portaDosTrabalhadores } from "../../_porta";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await portaDosTrabalhadores();
  const id = await idDoEndereco(params);
  return <PropostaNaTela key={id} id={id} />;
}

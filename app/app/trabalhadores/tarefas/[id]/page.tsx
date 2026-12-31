import { DetalheDaTarefa } from "@/components/trabalhadores/DetalheDaTarefa";

import { idDoEndereco, portaDosTrabalhadores } from "../../_porta";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await portaDosTrabalhadores();
  const id = await idDoEndereco(params);
  return <DetalheDaTarefa key={id} id={id} />;
}

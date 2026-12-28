import "server-only";
import { randomUUID } from "node:crypto";
import { definirSetorDaConversa } from "@/lib/atendimento/setor-da-conversa";
import { STATUS_ENCERRADOS } from "@/lib/inbox/comando-da-conversa";
import { createAdminClient } from "@/lib/supabase/admin";
import { conversaVisivel, setoresAtivos } from "./fila-do-operador";
import type { Passo } from "./plano";
import { Impedimento, mudou, type ContextoPlano } from "./preparar-plano";

type Setor = Extract<Passo, { tipo: "setor_da_conversa" }>;
type Alvo = Pick<Setor, "id" | "pessoa" | "dono" | "setor" | "ficha" | "versao">;

export async function prepararSetor(
  c: ContextoPlano,
  base: Alvo,
  nome: string,
  aposRepasse: string | null,
): Promise<Setor> {
  const setores = await setoresAtivos(c);
  const alvos = setores.filter(
    (s) => s.name.localeCompare(nome, "pt-BR", { sensitivity: "accent" }) === 0,
  );
  if (alvos.length !== 1)
    throw new Impedimento("Confira o nome do setor disponível nesta empresa.");
  const alvo = alvos[0]!;
  return {
    tipo: "setor_da_conversa",
    ...base,
    operacao: randomUUID(),
    destino: alvo.id,
    nomeSetor: alvo.name,
    setorAnterior: setores.find((s) => s.id === base.setor)?.name ?? null,
    aposRepasse,
  };
}
export async function revisarSetor(c: ContextoPlano, p: Setor, incerto: boolean, proximo: boolean) {
  const conv = await conversaVisivel(c, p.id);
  const ativo = (await setoresAtivos(c)).some((s) => s.id === p.destino && s.name === p.nomeSetor);
  if (!ativo || conv.contact_id !== p.ficha) throw new Impedimento(mudou);
  if (incerto) return conv;
  const depoisDoRepasse = proximo && p.aposRepasse !== null;
  if (
    conv.sector_id !== p.setor ||
    conv.assigned_to_user_id !== (depoisDoRepasse ? p.aposRepasse : p.dono) ||
    (!depoisDoRepasse && conv.updated_at !== p.versao) ||
    STATUS_ENCERRADOS.has(conv.status)
  )
    throw new Impedimento(mudou);
  return conv;
}
export async function executarSetor(c: ContextoPlano, p: Setor, antes: () => Promise<void>) {
  const conv = await revisarSetor(c, p, false, true);
  await antes();
  const r = await definirSetorDaConversa({
    db: c.db,
    admin: createAdminClient(),
    organizationId: c.org,
    conversationId: p.id,
    sectorId: p.destino,
    origem: "manual",
    ator: { tipo: "user", userId: c.usuario },
    requestId: p.operacao,
    revisao: {
      ficha: p.ficha,
      dono: conv.assigned_to_user_id,
      setor: p.setor,
      versao: conv.updated_at,
    },
  });
  if (!r.ok || !r.mudou) throw new Impedimento(mudou);
}
export async function conferirSetor(c: ContextoPlano, p: Setor) {
  const conv = await revisarSetor(c, p, true, true);
  if (conv.sector_id !== p.destino) throw new Impedimento(mudou);
  const { data } = await createAdminClient()
    .from("api_audit_log")
    .select("created_at")
    .eq("organization_id", c.org)
    .eq("actor_user_id", c.usuario)
    .eq("resource_type", "conversation")
    .eq("resource_id", p.id)
    .eq("action", "conversation.sector_changed")
    .eq("request_id", p.operacao)
    .eq("metadata->>para", p.destino)
    .eq("metadata->>mudou", "true")
    .maybeSingle()
    .throwOnError();
  if (!data)
    throw new Impedimento("O CRM não confirmou a operação. Confira o histórico da conversa.");
  return { id: p.operacao, versao: data.created_at };
}

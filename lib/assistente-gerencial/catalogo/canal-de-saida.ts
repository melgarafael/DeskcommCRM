import "server-only";
import { PROVIDERS_DE_TELEFONE, modoDeCampanhaDoCanal } from "@/lib/channels/capabilities";
import { canalDesativado } from "@/lib/channels/desativado";
import { acesso, Impedimento, termo, unico, type ContextoPlano } from "./preparar-plano";

function canais(c: ContextoPlano) {
  return c.db
    .from("channel_sessions")
    .select("id,display_name,status,provider,metadata")
    .eq("organization_id", c.org)
    .in("provider", [...PROVIDERS_DE_TELEFONE])
    .is("archived_at", null);
}

export function estadoDoCanalDeSaida(canal: { status: string; provider: string; metadata?: unknown } | null) {
  if (!canal) return "indisponivel";
  if (canal.status !== "WORKING" || canalDesativado(canal.metadata)) return "desconectado";
  const modo = modoDeCampanhaDoCanal(canal.provider);
  if (modo === "template") return "requer_modelo";
  return modo === "text" ? "aceita_primeiro_texto" : "sem_inicio_de_conversa";
}

export async function consultarCanaisDeSaida(c: ContextoPlano) {
  await acesso(c, "channel_sessions");
  const { data } = await canais(c).order("display_name").order("id").limit(31).throwOnError();
  return {
    canais: data.slice(0, 30).map((s) => ({
      nome: s.display_name,
      conectado: s.status === "WORKING" && !canalDesativado(s.metadata),
      primeiro_contato: modoDeCampanhaDoCanal(s.provider),
    })),
    ha_mais: data.length > 30,
  };
}

export async function resolverCanalDeSaida(c: ContextoPlano, nome: string) {
  await acesso(c, "channel_sessions");
  const { data } = await canais(c).ilike("display_name", termo(nome)).limit(2).throwOnError();
  const canal = unico(data, "Escolha pelo nome uma conexão de saída da empresa em Conexões.");
  const estado = estadoDoCanalDeSaida(canal);
  if (estado === "desconectado")
    throw new Impedimento(
      "O canal de saída está desconectado. Confira a conexão antes de continuar.",
    );
  if (estado === "requer_modelo")
    throw new Impedimento(
      "Este canal exige um modelo aprovado para iniciar a conversa. Revise o modelo pelo CRM.",
    );
  if (estado !== "aceita_primeiro_texto" || !canal.display_name)
    throw new Impedimento("Esta conexão não está disponível para iniciar a conversa por texto.");
  return { id: canal.id, nome: canal.display_name };
}

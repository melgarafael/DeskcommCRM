import "server-only";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { PROVEDOR_COM_AVISOS_DO_APARELHO } from "@/lib/channels/capabilities";
import {
  CHAVE_MENSAGENS_DO_APARELHO_IGNORADAS as chave,
  mensagemDoAparelhoIgnorada,
  mensagensDoAparelhoIgnoradasUpdateSchema as schema,
  normalizarParaCasar as normal,
  type EntradaIgnorada,
} from "@/lib/channels/mensagens-do-aparelho-ignoradas";
import { chaveDoPasso } from "../assinatura-do-plano";
import { Impedimento, mudou, unico, type ContextoPlano } from "./preparar-plano";
import type {
  PassoAtendimento,
  ConsultaDeAtendimento,
  AjusteDeAtendimento,
} from "./atendimento-revisado-schema";
import type { ConsultasDeAtendimento } from "./atendimento-revisado";

type Aviso = Extract<PassoAtendimento["efeito"], { canal: string }>;
const assinar = (org: string, lista: EntradaIgnorada[]) =>
  chaveDoPasso(
    org,
    "avisos_do_aparelho",
    lista.map((x) => x.texto),
  );
async function ler(c: ContextoPlano, nome: string) {
  const a = await requireRole("admin", { resource: "channel_sessions", requestId: c.requestId });
  if (!a.ok || a.org.orgId !== c.org || a.user.id !== c.usuario)
    throw new Impedimento("Sem permissão para esta operação.");
  const { data } = await c.db
    .from("channel_sessions")
    .select("id,updated_at")
    .eq("organization_id", c.org)
    .eq("provider", PROVEDOR_COM_AVISOS_DO_APARELHO)
    .eq("display_name", nome)
    .is("archived_at", null)
    .limit(2)
    .throwOnError();
  const x = unico(data, "Indique o nome exato de uma conexão por aparelho, sem nomes duplicados.");
  // Metadados da sessão ficam no servidor. Só o resultado da comparação vai para a conversa.
  const { data: atual } = await createAdminClient()
    .from("channel_sessions")
    .select("metadata")
    .eq("organization_id", c.org)
    .eq("id", x.id)
    .eq("updated_at", x.updated_at)
    .is("archived_at", null)
    .maybeSingle()
    .throwOnError();
  if (!atual) throw new Impedimento(mudou);
  const meta = atual.metadata ?? {};
  if (typeof meta !== "object" || Array.isArray(meta)) throw new Impedimento(mudou);
  const lista = schema.safeParse({ ignorar: meta[chave] ?? [] });
  if (!lista.success) throw new Impedimento("Confira a configuração dos avisos na conexão.");
  return { id: x.id, versao: x.updated_at, meta, lista: lista.data.ignorar };
}
export async function consultarAvisos(
  c: ContextoPlano,
  p: Extract<ConsultaDeAtendimento, { canal: string }>,
  refs: ConsultasDeAtendimento,
) {
  const x = await ler(c, p.canal);
  refs.set("canal/" + p.canal, { id: x.id, versao: x.versao });
  return {
    canal: p.canal,
    quantidade: x.lista.length,
    exemplo_ignorado: p.exemplo ? mensagemDoAparelhoIgnorada(x.lista, p.exemplo) : null,
    trecho_exato: p.exemplo ? x.lista.some((v) => normal(v.texto) === normal(p.exemplo!)) : null,
    efeito:
      "Uma mensagem enviada pelo aparelho que contenha um trecho cadastrado não pausa a IA, mesmo se digitada por uma pessoa.",
  };
}
export function alterarAvisos(
  lista: EntradaIgnorada[],
  p: Extract<AjusteDeAtendimento, { canal: string }>,
) {
  const incluir = p.acao === "incluir_excecao";
  const restantes = lista.filter((x) => normal(x.texto) !== normal(p.trecho));
  if (incluir && mensagemDoAparelhoIgnorada(lista, p.trecho))
    throw new Impedimento("Esse aviso já está coberto por uma exceção.");
  if (!incluir && restantes.length === lista.length)
    throw new Impedimento("Informe o trecho exato da exceção que quer remover.");
  const resultado = schema.safeParse({
    ignorar: incluir ? [...lista, { texto: p.trecho, modo: "contem" }] : restantes,
  });
  if (!resultado.success)
    throw new Impedimento("Confira o texto e o limite de 20 avisos por conexão.");
  return resultado.data.ignorar;
}
export async function prepararAviso(
  c: ContextoPlano,
  p: Extract<AjusteDeAtendimento, { canal: string }>,
  refs: ConsultasDeAtendimento,
  mensagem: string,
) {
  const texto = normal(mensagem),
    trecho = normal(p.trecho);
  if (
    !texto.includes(trecho) ||
    (p.acao === "incluir_excecao" &&
      trecho.length < 8 &&
      !['"' + trecho + '"', "“" + trecho + "”", "'" + trecho + "'"].some((t) => texto.includes(t)))
  )
    throw new Impedimento("Escreva o aviso exato do aparelho entre aspas para conferir a exceção.");
  const ref = refs.get("canal/" + p.canal);
  if (!ref) throw new Impedimento("Confira primeiro os avisos do aparelho nessa conexão.");
  const x = await ler(c, p.canal);
  if (ref.id !== x.id || ref.versao !== x.versao) throw new Impedimento(mudou);
  const nova = alterarAvisos(x.lista, p);
  return {
    id: x.id,
    versao: x.versao,
    efeito: { ...p, quantidade: nova.length, assinatura: assinar(c.org, nova) },
  };
}
export async function reverAviso(c: ContextoPlano, p: PassoAtendimento, e: Aviso, feito: boolean) {
  const x = await ler(c, e.canal);
  if (x.id !== p.id || (x.versao === p.versao) === feito) throw new Impedimento(mudou);
  const nova = feito ? x.lista : alterarAvisos(x.lista, e);
  if (assinar(c.org, nova) !== e.assinatura) throw new Impedimento(mudou);
  return { x, nova };
}
export async function gravarAviso(
  c: ContextoPlano,
  p: PassoAtendimento,
  e: Aviso,
  antes: () => Promise<void>,
) {
  const { x, nova } = await reverAviso(c, p, e, false);
  // A RPC de substituição não recebe a versão aprovada. Condicionar a escrita à revisão
  // de toda a sessão preserva também alterações concorrentes em outras chaves.
  await antes();
  const { data } = await createAdminClient()
    .from("channel_sessions")
    .update({ metadata: { ...x.meta, [chave]: nova.map(({ texto, modo }) => ({ texto, modo })) } })
    .eq("organization_id", c.org)
    .eq("id", p.id)
    .eq("updated_at", x.versao)
    .eq("provider", PROVEDOR_COM_AVISOS_DO_APARELHO)
    .eq("display_name", e.canal)
    .is("archived_at", null)
    .select("id")
    .maybeSingle()
    .throwOnError();
  if (!data) throw new Impedimento(mudou);
  await audit({
    action: "channel.device_messages_ignored_updated",
    actorUserId: c.usuario,
    organizationId: c.org,
    resourceType: "channel_session",
    resourceId: p.id,
    requestId: p.operacao,
    metadata: { entries_count: nova.length, via: "assistente" },
  });
}

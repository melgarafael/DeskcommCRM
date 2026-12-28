import "server-only";
import { chaveDoMotivoDePerda } from "@/lib/leads/motivo-da-perda";
import { rotuloDoMotivoDePerda } from "@/lib/schemas/leads";
import { randomUUID } from "node:crypto";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import { conversationTagSchema, conversationTagsSchema } from "@/lib/schemas/messaging";
import { normalizarDadoProposto, valorAceitavel } from "@/lib/contacts/proposta-de-dado";
import { preparaEncerramentoDemanda } from "@/lib/leads/encerramento";
import { hashDoCorpo } from "@/lib/api/idempotency";
import { createAdminClient } from "@/lib/supabase/admin";
import { montarRevisao } from "./plano";
import { acesso, termo, unico, type ContextoPlano } from "./preparar-plano";
import {
  lerAlvo,
  lerNegocio,
  exigirRegistro as exigir,
  type RegistrosConsultados,
} from "./leitura-do-registro";
import { relerTarefa, type TarefasConsultadas } from "./tarefas-da-equipe";
import type { AlvoRegistro, AjusteRegistro, PassoRegistro } from "./registro-comercial-schema";

type Efeito = PassoRegistro["efeito"];
const ausente = "Consulte o registro nesta rodada antes de preparar a mudança.";
export function autoria(c: ContextoPlano, operacao: string) {
  return {
    organization_id: c.org,
    actor: { type: "user" as const, id: c.usuario },
    requestId: operacao,
  };
}
export async function vinculo(c: ContextoPlano, negocio: string, contato: string) {
  await acesso(c, "crm_leads");
  const { data } = await c.db
    .from("crm_lead_links")
    .select("id,metadata")
    .eq("organization_id", c.org)
    .eq("lead_id", negocio)
    .eq("target_kind", "contact")
    .eq("link_kind", "related")
    .eq("target_id", contato)
    .maybeSingle()
    .throwOnError();
  if (!data) return null;
  const info = data.metadata;
  exigir(info && typeof info === "object" && !Array.isArray(info));
  exigir(info.papel == null || typeof info.papel === "string");
  return { id: data.id, papel: info.papel ?? null };
}
async function validarAlvo(c: ContextoPlano, alvo: AlvoRegistro) {
  const lido = await lerAlvo(c, alvo.origem, alvo.id);
  exigir(lido.alvo.assinatura === alvo.assinatura);
  return lido.motivos;
}

// A revisão usa as mesmas opções do cartão. Só o valor persistível entra no plano.
function motivoDePerda(opcoes: string[] | undefined, pedido: string | null) {
  exigir(opcoes);
  if (pedido && opcoes.includes(pedido)) return pedido;
  const chave = chaveDoMotivoDePerda(pedido);
  const candidatos = opcoes.filter((v) => chaveDoMotivoDePerda(v) === chave);
  const [valor] = candidatos;
  exigir(
    valor && candidatos.length === 1,
    "Mostre estas opções de motivo de perda do funil e pergunte qual delas usar: " +
      opcoes.slice(0, 20).map(rotuloDoMotivoDePerda).join(", ") +
      ".",
  );
  return valor;
}
async function conferirSugestao(c: ContextoPlano, e: Extract<Efeito, { acao: "propor_dado" }>) {
  exigir(valorAceitavel(e.campo, e.valor), "Confira o valor informado pelo cliente.");
  const { data: f } = await c.db
    .from("contacts")
    .select("name,email,phone_number,birthdate")
    .eq("organization_id", c.org)
    .eq("id", e.alvo.id)
    .maybeSingle()
    .throwOnError();
  exigir(f);
  const anterior = f[e.campo];
  exigir(
    !anterior || normalizarDadoProposto(e.campo, anterior) !== e.valor,
    "Esse dado já está na ficha.",
  );
  const { data } = await createAdminClient()
    .from("contact_field_proposals")
    .select("id")
    .eq("organization_id", c.org)
    .eq("contact_id", e.alvo.id)
    .eq("campo", e.campo)
    .eq("status", "pending")
    .limit(1)
    .throwOnError();
  exigir(!data.length, "Já existe uma sugestão pendente para esse campo. Confira a ficha.");
}
async function etapaRetomada(c: ContextoPlano, id: string, etapa: string | null) {
  const n = await lerNegocio(c, id);
  exigir(["won", "lost"].includes(n.status), "Só é possível retomar um negócio ganho ou perdido.");
  const { data: abertas } = await c.db
    .from("crm_leads")
    .select("id")
    .eq("organization_id", c.org)
    .eq("retomado_de_lead_id", id)
    .eq("status", "open")
    .limit(1)
    .throwOnError();
  exigir(!abertas.length, "Já existe uma retomada aberta. Confira o funil.");
  let q = c.db
    .from("crm_stages")
    .select("id,name")
    .eq("organization_id", c.org)
    .eq("pipeline_id", n.pipeline_id)
    .eq("is_archived", false)
    .eq("is_won", false)
    .eq("is_lost", false);
  if (etapa) q = q.ilike("name", termo(etapa));
  const { data } = await q
    .order("position")
    .limit(etapa ? 2 : 1)
    .throwOnError();
  const s = unico(data, "Indique uma única etapa aberta do mesmo funil.");
  return { id: s.id, nome: s.name };
}
async function destinoFechamento(
  c: ContextoPlano,
  id: string,
  resultado: "won" | "lost",
  motivo: string | null,
) {
  exigir(resultado === "won" || motivo, "Qual foi o motivo da perda?");
  const r = await preparaEncerramentoDemanda(c.db, autoria(c, c.requestId), {
    leadId: id,
    desfecho: resultado,
    motivo,
    travaOtimista: true,
  });
  exigir(!r.jaEstava, "O negócio já foi encerrado.");
  return { id: r.etapa.id, nome: r.etapa.name };
}
export async function revisarRegistro(c: ContextoPlano, p: PassoRegistro) {
  const e = p.efeito;
  if (e.acao === "apagar_tarefa") {
    const { alvo } = await relerTarefa(c, e.alvo.id);
    exigir(hashDoCorpo(alvo) === hashDoCorpo(e.alvo));
    return;
  }
  const motivos = await validarAlvo(c, e.alvo);
  if (e.acao === "marcar") return;
  if (e.acao === "propor_dado") {
    exigir(e.alvo.origem === "contato");
    return conferirSugestao(c, e);
  }
  exigir(e.alvo.origem === "negocio");
  if (e.acao === "participante") {
    exigir(
      e.contato.origem === "contato" && e.contato.id !== e.alvo.ficha,
      "O contato principal já participa do negócio.",
    );
    await validarAlvo(c, e.contato);
    const v = await vinculo(c, e.alvo.id, e.contato.id);
    exigir(v?.id === e.anterior?.id && v?.papel === e.anterior?.papel);
    exigir(
      e.modo === "desligar" ? v && e.papel === null : !v || v.papel !== e.papel,
      "Confira o vínculo e a função dessa pessoa no negócio.",
    );
    return;
  }
  if (e.acao === "encerrar_negocio" && e.resultado === "lost")
    exigir(motivos?.includes(e.motivo ?? ""), "Confira novamente o motivo da perda no funil.");
  const d =
    e.acao === "retomar_negocio"
      ? await etapaRetomada(c, e.alvo.id, e.destino.nome)
      : await destinoFechamento(c, e.alvo.id, e.resultado, e.motivo);
  exigir(d.id === e.destino.id && d.nome === e.destino.nome);
}
function mudarMarcas(alvo: AlvoRegistro, q: Extract<AjusteRegistro, { acao: "marcar" }>): Efeito {
  const antes = normalizarTags(alvo.marcadores);
  const adicionar = q.adicionar.map((x) => conversationTagSchema.parse(x)),
    remover = q.remover.map((x) => conversationTagSchema.parse(x));
  exigir(
    adicionar.every((x) => !remover.includes(x) && !antes.includes(x)) &&
      remover.every((x) => antes.includes(x)) &&
      adicionar.length + remover.length > 0,
    "Confira os marcadores atuais e indique apenas as mudanças.",
  );
  const depois = conversationTagsSchema.parse(
    [...antes, ...adicionar].filter((x) => !remover.includes(x)),
  );
  return { acao: q.acao, alvo, adicionar, remover, depois };
}
async function montar(
  c: ContextoPlano,
  q: AjusteRegistro,
  refs: RegistrosConsultados,
  tarefas: TarefasConsultadas,
  mensagem: string,
): Promise<Efeito> {
  const { acao } = q;
  if (acao === "apagar_tarefa") {
    const alvo = tarefas.get(q.referencia);
    exigir(alvo, ausente);
    return { acao, alvo };
  }
  const alvo = refs.get(q.referencia);
  exigir(alvo, ausente);
  if (acao === "marcar") return mudarMarcas(alvo, q);
  if (acao === "propor_dado") {
    exigir(mensagem.includes(q.valor), "Informe na mensagem o dado exato recebido do cliente.");
    return { acao, alvo, campo: q.campo, valor: normalizarDadoProposto(q.campo, q.valor) };
  }
  exigir(alvo.origem === "negocio", ausente);
  if (acao === "participante") {
    const contato = refs.get(q.contato);
    exigir(contato?.origem === "contato", ausente);
    return {
      acao,
      alvo,
      contato,
      modo: q.modo,
      papel: q.papel,
      anterior: await vinculo(c, alvo.id, contato.id),
    };
  }
  if (acao === "retomar_negocio")
    return { acao, alvo, destino: await etapaRetomada(c, alvo.id, q.etapa) };
  exigir(alvo.situacao === "open", "O negócio precisa estar aberto.");
  const motivo =
    q.resultado === "lost" ? motivoDePerda(await validarAlvo(c, alvo), q.motivo) : q.motivo;
  return {
    acao,
    alvo,
    resultado: q.resultado,
    motivo,
    destino: await destinoFechamento(c, alvo.id, q.resultado, motivo),
  };
}
export async function proporRegistro(
  c: ContextoPlano,
  q: AjusteRegistro,
  refs: RegistrosConsultados,
  tarefas: TarefasConsultadas,
  mensagem: string,
) {
  const passo: PassoRegistro = {
    tipo: "registro_comercial",
    operacao: randomUUID(),
    efeito: await montar(c, q, refs, tarefas, mensagem),
  };
  await revisarRegistro(c, passo);
  return montarRevisao({
    id: randomUUID(),
    org: c.org,
    usuario: c.usuario,
    via_catalogo: true,
    publico: null,
    fuso: "UTC",
    vence: new Date(Date.now() + 300000).toISOString(),
    passos: [passo],
    conferidos: [],
  });
}

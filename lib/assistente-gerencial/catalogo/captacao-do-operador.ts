import "server-only";
import { randomUUID } from "node:crypto";
import { resolverRecorte } from "./funil-da-rotina";
import { acesso, Impedimento, mudou, termo, unico, type ContextoPlano } from "./preparar-plano";
import type { Captacao, OperacaoRevisada, PedidoDeOperacao } from "./operacao-revisada-schema";

type Pedido = Extract<PedidoDeOperacao, { acao: Captacao["acao"] }>;
type Referencias = ReadonlyMap<string, { id: string; versao: string }>;

async function buscar(c: ContextoPlano, nome: string) {
  await acesso(c, "webhook_sources");
  const { data } = await c.db
    .from("webhook_sources")
    .select(
      "id,name,kind,is_active,updated_at,authorize_ai_on_capture,default_pipeline_id,default_stage_id",
    )
    .eq("organization_id", c.org)
    .ilike("name", termo(nome))
    .limit(2)
    .throwOnError();
  return data;
}
type Fonte = Awaited<ReturnType<typeof buscar>>[number];
async function destinoAtual(c: ContextoPlano, x: Fonte) {
  await acesso(c, "pipelines");
  await acesso(c, "pipeline_stages");
  const [f, e] = await Promise.all([
    c.db
      .from("crm_pipelines")
      .select("name,is_archived")
      .eq("organization_id", c.org)
      .eq("id", x.default_pipeline_id)
      .maybeSingle()
      .throwOnError(),
    c.db
      .from("crm_stages")
      .select("name,is_archived")
      .eq("organization_id", c.org)
      .eq("pipeline_id", x.default_pipeline_id)
      .eq("id", x.default_stage_id)
      .maybeSingle()
      .throwOnError(),
  ]);
  if (!f.data || !e.data)
    throw new Impedimento("Não consegui conferir o destino atual da entrada.");
  return {
    funil: f.data.name,
    etapa: e.data.name,
    arquivado: f.data.is_archived || e.data.is_archived,
  };
}
export async function consultarDestino(
  c: ContextoPlano,
  nome: string,
  guardar: (x: { id: string; versao: string }) => string,
) {
  const lista = await buscar(c, nome);
  if (!lista.length) return { encontrada: false };
  const x = unico(lista, "Há entradas com o mesmo nome. Confira os nomes na tela de entradas.");
  const destino = await destinoAtual(c, x);
  return {
    encontrada: true,
    entrada: guardar({ id: x.id, versao: x.updated_at }),
    nome: x.name,
    ativa: x.is_active,
    tipo: x.kind,
    autoriza_ia: x.authorize_ai_on_capture,
    destino,
  };
}
async function resolver(c: ContextoPlano, funil: string, etapa: string) {
  const d = await resolverRecorte(c, { funil, etapa });
  if (!d.etapa) throw new Impedimento(mudou);
  return { funil: d.funil, etapa: d.etapa };
}
function pausada(x: Fonte) {
  if (x.kind !== "lead_capture")
    throw new Impedimento("Escolha uma entrada de captação de contatos.");
  if (x.is_active)
    throw new Impedimento("A entrada está ativa. Revise a pausa antes de trocar o destino.");
}
function livre(lista: Fonte[]) {
  if (lista.length)
    throw new Impedimento(
      "Já existe uma entrada com esse nome. Confira o destino antes de continuar.",
    );
}
export async function prepararCaptacao(
  c: ContextoPlano,
  q: Pedido,
  refs: Referencias,
): Promise<OperacaoRevisada> {
  const lista = await buscar(c, q.nome);
  const destino = await resolver(c, q.funil, q.etapa);
  const base = { tipo: "operacao_revisada" as const, operacao: randomUUID() };
  if (q.acao === "criar_entrada") {
    livre(lista);
    return {
      ...base,
      id: randomUUID(),
      versao: "nova",
      efeito: { acao: q.acao, nome: q.nome, destino, anterior: null },
    };
  }
  const ref = refs.get(q.entrada);
  if (!ref) throw new Impedimento("Consulte o destino da entrada antes de alterar.");
  const x = unico(lista, mudou);
  if (ref.id !== x.id || ref.versao !== x.updated_at) throw new Impedimento(mudou);
  pausada(x);
  if (x.default_stage_id === destino.etapa.id && x.default_pipeline_id === destino.funil.id)
    throw new Impedimento("A entrada já aponta para essa etapa.");
  const d = await destinoAtual(c, x);
  return {
    ...base,
    id: x.id,
    versao: x.updated_at,
    efeito: {
      acao: q.acao,
      nome: x.name,
      destino,
      anterior: {
        funil: x.default_pipeline_id,
        etapa: x.default_stage_id,
        nome_funil: d.funil,
        nome_etapa: d.etapa,
        autoriza_ia: x.authorize_ai_on_capture,
      },
    },
  };
}
export async function conferirCaptacao(
  c: ContextoPlano,
  p: OperacaoRevisada,
  e: Captacao,
  feito: boolean,
) {
  const nova = e.acao === "criar_entrada";
  if (nova !== (e.anterior === null) || nova !== (p.versao === "nova"))
    throw new Impedimento(mudou);
  const lista = await buscar(c, e.nome);
  const { funil, etapa } = e.destino;
  const d = await resolver(c, funil.nome, etapa.nome);
  if (
    d.funil.id !== funil.id ||
    d.etapa.id !== etapa.id ||
    d.funil.nome !== funil.nome ||
    d.etapa.nome !== etapa.nome ||
    (!feito && (d.funil.versao !== funil.versao || d.etapa.versao !== etapa.versao))
  )
    throw new Impedimento(mudou);
  if (!feito && nova) return livre(lista);
  const x = unico(lista, mudou);
  pausada(x);
  if (
    x.id !== p.id ||
    x.name !== e.nome ||
    x.authorize_ai_on_capture !== (e.anterior?.autoriza_ia ?? false) ||
    (x.updated_at === p.versao) === feito
  )
    throw new Impedimento(mudou);
  if (feito) {
    if (x.default_pipeline_id !== funil.id || x.default_stage_id !== etapa.id)
      throw new Impedimento(mudou);
  } else {
    const a = e.anterior;
    if (!a || x.default_pipeline_id !== a.funil || x.default_stage_id !== a.etapa)
      throw new Impedimento(mudou);
    const atual = await destinoAtual(c, x);
    if (atual.funil !== a.nome_funil || atual.etapa !== a.nome_etapa) throw new Impedimento(mudou);
  }
}

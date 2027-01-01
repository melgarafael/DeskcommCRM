import type { SupabaseClient } from "@supabase/supabase-js";

import { STATUS_VIVOS } from "@/lib/followup/inscricao-viva";
import { STATUS_ENCERRADOS_LISTA } from "@/lib/inbox/comando-da-conversa";
import { carregarFunilDaOrganizacao } from "@/lib/metrics/funil-da-organizacao";
import { contarFechados, lerFechados } from "@/lib/metrics/negocios-fechados";
import { taxaDoFunil } from "@/lib/metrics/taxa-do-funil";
import { esperaUmaPessoa, type ConversaParaEspera } from "@/lib/operacao/regras";
import { buscaEmLotes } from "@/lib/supabase/em-lotes";
import { lerPaginado } from "@/lib/supabase/pagina";
import { SITUACOES_ABERTAS_DA_TAREFA } from "@/lib/tarefas/tipos";

import { ler, RecusaDaAnalise, semPessoal } from "../analise/banco";
import type { ChaveDeMetrica, RetratoDeMetrica } from "../contratos";
import { conversasAoAlcance, contatosAoAlcance, negociosAoAlcance, type Recorte } from "../ferramentas/alcance";
import { DEFINICAO, RESSALVA, type Ressalva } from "./definicoes";
import { reguaDaEspera } from "./espera";

export interface PedidoDeMetrica {
  metrica: ChaveDeMetrica;
  /** `[de, ate)`, já no fuso da empresa. */
  de: string;
  ate: string;
  fuso: string;
  pipelineId?: string | null;
  /** Onde a conta não separa canal ou funil, o retrato avisa que é da empresa inteira. */
  canalId?: string | null;
  agora: Date;
}
export type RetratoCalculado = Omit<RetratoDeMetrica, "id">;
interface Medida {
  valor: number | null;
  numerador: number | null;
  denominador: number | null;
  conversas?: number | null;
  ressalvas: Ressalva[];
}

const SEM_FUNIL: ReadonlySet<ChaveDeMetrica> = new Set(["espera_por_resposta_p90"]);
const SEM_CANAL: ReadonlySet<ChaveDeMetrica> = new Set(["espera_por_resposta_p90", "negocios_criados", "conversao_dos_criados"]);
/** O funil destes é o do próprio negócio, sem passar pelo contato. */
const DO_NEGOCIO: ReadonlySet<ChaveDeMetrica> = new Set([
  "negocios_criados", "ganhos_no_periodo", "perdidos_no_periodo", "conversao_dos_criados", "taxa_de_fechamento", "negocios_sem_proximo_passo",
]);
const DO_MOMENTO: ReadonlySet<ChaveDeMetrica> = new Set(["clientes_aguardando", "negocios_sem_proximo_passo"]);
const PAGINAS = 21;

const contagem = (n: number, ressalvas: Ressalva[] = [], denominador: number | null = null): Medida => ({
  valor: n, numerador: n, denominador, ressalvas,
});
const naoMedido = (...ressalvas: Ressalva[]): Medida => ({ valor: null, numerador: null, denominador: null, ressalvas });
const proporcao = (numerador: number, denominador: number, ...ressalvas: Ressalva[]): Medida =>
  denominador === 0
    ? { valor: null, numerador, denominador, ressalvas: ["sem_base", ...ressalvas] }
    : { valor: numerador / denominador, numerador, denominador, ressalvas };

/** O número oficial, pela mesma conta da tela. Erro de leitura sobe: nunca vira zero. */
export async function calcularMetrica(admin: SupabaseClient, orgId: string, pedido: PedidoDeMetrica): Promise<RetratoCalculado> {
  const { metrica, de, ate, fuso, agora } = pedido;
  const medida = await medir(admin, orgId, pedido);
  const ressalvas = [...medida.ressalvas];
  if (DO_MOMENTO.has(metrica)) ressalvas.unshift("retrato_do_momento");
  else if (Date.parse(ate) > agora.getTime()) ressalvas.push("periodo_em_andamento");
  const { pipelineId, canalId } = pedido;
  if ((pipelineId && !SEM_FUNIL.has(metrica) && !DO_NEGOCIO.has(metrica)) || (canalId && !SEM_CANAL.has(metrica))) ressalvas.push("so_do_recorte");
  if (pipelineId && SEM_FUNIL.has(metrica)) ressalvas.push("nao_separa_funil");
  if (canalId && SEM_CANAL.has(metrica)) ressalvas.push("nao_separa_canal");
  return {
    metrica, valor: medida.valor, numerador: medida.numerador, denominador: medida.denominador,
    ...(medida.conversas === undefined ? {} : { conversas: medida.conversas }),
    unidade: DEFINICAO[metrica].unidade, definicao: DEFINICAO[metrica].texto, de, ate, fuso, calculado_em: agora.toISOString(),
    ressalvas: ressalvas.map((r) => RESSALVA[r]),
  };
}

async function medir(admin: SupabaseClient, orgId: string, pedido: PedidoDeMetrica): Promise<Medida> {
  const { metrica, de, ate, pipelineId, agora } = pedido;
  const recorte: Recorte = { pipeline_id: pipelineId ?? null, canal_id: pedido.canalId ?? null };
  // O que a tela mostra a um gerente: a política do banco esconde dele o contato pessoal de outra pessoa.
  const db = semPessoal(admin);
  switch (metrica) {
    case "atendimentos":
      return atendimentos(admin, orgId, de, ate, recorte);
    case "passados_para_pessoa":
      return passagens(admin, orgId, de, ate, recorte);
    case "negocios_criados":
    case "conversao_dos_criados": {
      const funil = await carregarFunilDaOrganizacao(db, {
        organizationId: orgId, de, ate, clienteDeServico: true, ...(pipelineId ? { pipelineId } : {}),
      });
      if (!funil.ok) {
        if (funil.motivo === "funil_nao_encontrado") throw new RecusaDaAnalise("funil_nao_encontrado", "Este funil não existe nesta empresa.");
        throw new Error(`funil: ${funil.erro}`);
      }
      const lidos = funil.criadosNaJanela;
      if (lidos.truncado) return naoMedido("leitura_cortada");
      if (metrica === "negocios_criados") return contagem(lidos.criados);
      return { ...proporcao(lidos.ganhos, lidos.criados, "recente_tende_a_menor"), valor: taxaDoFunil(lidos) };
    }
    case "ganhos_no_periodo":
    case "perdidos_no_periodo":
    case "taxa_de_fechamento": {
      const { linhas, truncado, erro } = await lerFechados(db, { orgId, de, ate, pipelineId });
      if (erro) throw new Error(`negócios fechados: ${erro}`);
      if (truncado) return naoMedido("leitura_cortada");
      const doCanal = recorte.canal_id ? await negociosAoAlcance({ admin, orgId }, linhas.map((l) => l.id), recorte) : null;
      const { ganhos, perdidos } = contarFechados(doCanal ? linhas.filter((l) => doCanal.has(l.id)) : linhas);
      if (metrica === "ganhos_no_periodo") return contagem(ganhos);
      if (metrica === "perdidos_no_periodo") return contagem(perdidos);
      return proporcao(ganhos, ganhos + perdidos);
    }
    case "espera_por_resposta_p90": {
      const atrito = await ler<{ cliente?: { espera_resposta_p90_s?: number | null; esperas_medidas?: number | null } } | null>(
        "espera por resposta", admin.rpc("fn_atrito_metrics", { p_org: orgId, p_from: de, p_to: ate }),
      );
      const medidas = atrito?.cliente?.esperas_medidas ?? 0;
      const p90 = atrito?.cliente?.espera_resposta_p90_s ?? null;
      const pessoais: Ressalva[] = (await conversasPessoais(admin, orgId)).size > 0 ? ["com_pessoais"] : [];
      if (medidas === 0 || p90 === null) return { ...naoMedido("sem_base"), denominador: medidas };
      return { valor: p90, numerador: null, denominador: medidas, ressalvas: ["sem_resposta_fora", ...pessoais] };
    }
    case "clientes_aguardando": {
      const [esperando, regua] = await Promise.all([conversasEsperando(admin, orgId, agora), reguaDaEspera(admin, orgId, agora)]);
      const longas = esperando.filter(regua.longa).map((c) => c.id);
      return contagem((await noRecorte(admin, orgId, longas, recorte)).size, regua.so_no_horario ? ["so_no_horario"] : []);
    }
    case "negocios_sem_proximo_passo":
      return semProximoPasso(admin, orgId, recorte, agora);
    case "faltas_na_agenda":
      return faltas(admin, orgId, de, ate, recorte);
    case "responderam_no_grupo":
    case "agendaram_no_grupo":
    case "descadastros_no_grupo":
      throw new RecusaDaAnalise(
        "metrica_so_da_avaliacao", "Este número é de um grupo: ele é medido sozinho depois que a mudança for aplicada.",
      );
  }
}

/** As conversas de contato pessoal: poucas, e fora de toda conta que dá para refazer linha a linha. */
async function conversasPessoais(admin: SupabaseClient, orgId: string): Promise<Set<string>> {
  const { linhas, erro } = await lerPaginado<{ id: string }>(
    (inicio, fim, contar) =>
      admin
        .from("conversations").select("id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).eq("contato_pessoal", true).order("id").range(inicio, fim),
    PAGINAS,
  );
  if (erro) throw new Error(`conversas pessoais: ${erro}`);
  return new Set(linhas.map((l) => l.id));
}

/** Sem limite, a conta é a da tela, sem conferir contato por contato. */
const noRecorte = async (admin: SupabaseClient, orgId: string, conversas: string[], recorte: Recorte): Promise<Set<string>> =>
  recorte.pipeline_id || recorte.canal_id ? conversasAoAlcance({ admin, orgId }, conversas, recorte) : new Set(conversas);

async function atendimentos(admin: SupabaseClient, orgId: string, de: string, ate: string, recorte: Recorte): Promise<Medida> {
  const { linhas, truncado, erro } = await lerPaginado<{ conversation_id: string }>(
    (inicio, fim, contar) =>
      admin
        .rpc(
          "fn_operacao_conversas_com_entrada", { p_org: orgId, p_inicio: de, p_fim: ate, p_limite: 20_000 },
          { count: contar ? "exact" : undefined },
        )
        .order("primeira_entrada").order("conversation_id").range(inicio, fim),
    PAGINAS,
  );
  if (erro) throw new Error(`atendimentos: ${erro}`);
  if (truncado || linhas.length >= 20_000) return naoMedido("leitura_cortada");
  const pessoais = await conversasPessoais(admin, orgId);
  const contadas = linhas.map((l) => l.conversation_id).filter((id) => !pessoais.has(id));
  return contagem((await noRecorte(admin, orgId, contadas, recorte)).size, contadas.length < linhas.length ? ["sem_pessoais"] : []);
}

async function passagens(admin: SupabaseClient, orgId: string, de: string, ate: string, recorte: Recorte): Promise<Medida> {
  const oficial = await ler<{ total: number; registro_desde: string | null }>(
    "passagens", admin.rpc("fn_passagens_para_pessoa", { p_org: orgId, p_desde: de, p_ate: ate }),
  );
  const desde = oficial.registro_desde === null ? null : Date.parse(oficial.registro_desde);
  if (desde !== null && desde >= Date.parse(ate)) return naoMedido("registro_nao_existia");
  const base = await atendimentos(admin, orgId, de, ate, recorte);
  const comecou: Ressalva[] = desde !== null && desde > Date.parse(de) ? ["registro_comecou_depois"] : [];
  const { linhas, truncado, erro } = await lerPaginado<{ conversation_id: string }>(
    (inicio, fim, contar) =>
      admin
        .from("passagens_de_atendimento").select("conversation_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).gte("criado_em", de).lt("criado_em", ate).order("criado_em").order("id").range(inicio, fim),
    PAGINAS,
  );
  if (erro) throw new Error(`passagens: ${erro}`);
  const diferentes = (contadas: typeof linhas) => new Set(contadas.map((l) => l.conversation_id)).size;
  if (recorte.pipeline_id || recorte.canal_id) {
    if (truncado) return naoMedido("leitura_cortada");
    const dentro = await noRecorte(admin, orgId, linhas.map((l) => l.conversation_id), recorte);
    const contadas = linhas.filter((l) => dentro.has(l.conversation_id));
    return { ...contagem(contadas.length, comecou, base.valor), conversas: diferentes(contadas) };
  }
  const fora = await conversasPessoais(admin, orgId);
  const pessoais = await buscaEmLotes<{ id: string }>([...fora], (lote) =>
    admin
      .from("passagens_de_atendimento").select("id")
      .eq("organization_id", orgId).in("conversation_id", lote).gte("criado_em", de).lt("criado_em", ate),
  );
  if (pessoais.error) throw new Error(`passagens pessoais: ${pessoais.error.message}`);
  return {
    ...contagem(oficial.total - pessoais.data.length, pessoais.data.length > 0 ? [...comecou, "sem_pessoais"] : comecou, base.valor),
    conversas: truncado ? null : diferentes(linhas.filter((l) => !fora.has(l.conversation_id))),
  };
}

interface Esperando extends ConversaParaEspera {
  id: string;
  contact_id: string;
  channel_session_id: string;
}

/** A regra da seção "Aguardando" da Operação do dia, sem o teto de linhas da tela. */
export async function conversasEsperando(admin: SupabaseClient, orgId: string, agora: Date): Promise<Esperando[]> {
  const { linhas, truncado, erro } = await lerPaginado<Esperando>(
    (inicio, fim, contar) =>
      semPessoal(admin)
        .from("conversations")
        .select(
          "id, contact_id, channel_session_id, status, comando_da_conversa, is_group, last_inbound_at, last_outbound_at, awaiting_since, bot_silenced_until, assigned_to_user_id",
          contar ? { count: "exact" } : undefined,
        )
        .eq("organization_id", orgId).eq("is_group", false)
        .in("comando_da_conversa", ["aguardando", "ninguem", "humano"])
        .not("status", "in", `(${STATUS_ENCERRADOS_LISTA.join(",")})`)
        .order("awaiting_since", { ascending: true, nullsFirst: false }).order("id")
        .range(inicio, fim).returns<Esperando[]>(),
    PAGINAS,
  );
  if (erro || truncado) throw new Error(`clientes aguardando: ${erro ?? "leitura cortada"}`);
  return linhas.filter((c) => esperaUmaPessoa(c, agora));
}

interface NegocioComContato {
  id: string;
  contact_id: string | null;
}
/** Diz se o negócio tem tarefa aberta, horário marcado ou sequência em andamento; `null` = leitura cortada, não dá para dizer. */
export async function quemTemProximoPasso(admin: SupabaseClient, orgId: string, agora: Date): Promise<((l: NegocioComContato) => boolean) | null> {
  const db = semPessoal(admin);
  const tarefas = await lerPaginado<{ lead_id: string }>(
    (inicio, fim, contar) =>
      db
        .from("crm_tasks").select("lead_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).in("status", [...SITUACOES_ABERTAS_DA_TAREFA]).not("lead_id", "is", null)
        .order("id").range(inicio, fim).returns<{ lead_id: string }[]>(),
    PAGINAS,
  );
  const horarios = await lerPaginado<{ contact_id: string }>(
    (inicio, fim, contar) =>
      admin
        .from("calendar_appointments").select("contact_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).in("status", ["pending", "confirmed"]).gt("starts_at", agora.toISOString()).not("contact_id", "is", null)
        .order("id").range(inicio, fim).returns<{ contact_id: string }[]>(),
    PAGINAS,
  );
  const retornos = await lerPaginado<{ contact_id: string }>(
    (inicio, fim, contar) =>
      db
        .from("followup_enrollments").select("contact_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", orgId).in("status", [...STATUS_VIVOS]).order("id").range(inicio, fim),
    PAGINAS,
  );
  for (const [nome, r] of Object.entries({ tarefas, horarios, retornos })) if (r.erro) throw new Error(`${nome}: ${r.erro}`);
  if (tarefas.truncado || horarios.truncado || retornos.truncado) return null;
  const comTarefa = new Set(tarefas.linhas.map((l) => l.lead_id));
  const comPasso = new Set([...horarios.linhas, ...retornos.linhas].map((l) => l.contact_id));
  return (l) => comTarefa.has(l.id) || (l.contact_id !== null && comPasso.has(l.contact_id));
}

async function semProximoPasso(admin: SupabaseClient, orgId: string, recorte: Recorte, agora: Date): Promise<Medida> {
  const abertos = await lerPaginado<NegocioComContato>((inicio, fim, contar) => {
    let consulta = semPessoal(admin)
      .from("crm_leads").select("id, contact_id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).eq("status", "open").is("nao_comercial_em", null);
    if (recorte.pipeline_id) consulta = consulta.eq("pipeline_id", recorte.pipeline_id);
    return consulta.order("id").range(inicio, fim);
  }, PAGINAS);
  if (abertos.erro) throw new Error(`abertos: ${abertos.erro}`);
  const temPasso = await quemTemProximoPasso(admin, orgId, agora);
  if (abertos.truncado || !temPasso) return naoMedido("leitura_cortada");
  const doCanal = recorte.canal_id ? await negociosAoAlcance({ admin, orgId }, abertos.linhas.map((l) => l.id), recorte) : null;
  const contados = doCanal ? abertos.linhas.filter((l) => doCanal.has(l.id)) : abertos.linhas;
  return contagem(contados.filter((l) => !temPasso(l)).length, [], contados.length);
}

async function faltas(admin: SupabaseClient, orgId: string, de: string, ate: string, recorte: Recorte): Promise<Medida> {
  const { linhas, truncado, erro } = await lerPaginado<{ status: string; contact_id: string | null }>((inicio, fim, contar) =>
    admin
      .from("calendar_appointments").select("status, contact_id", contar ? { count: "exact" } : undefined)
      .eq("organization_id", orgId).in("status", ["completed", "no_show"]).gte("starts_at", de).lt("starts_at", ate)
      .order("starts_at").order("id").range(inicio, fim),
  );
  if (erro) throw new Error(`faltas: ${erro}`);
  if (truncado) return naoMedido("leitura_cortada");
  const pessoais = await buscaEmLotes<{ id: string }>([...new Set(linhas.flatMap((l) => l.contact_id ?? []))], (lote) =>
    admin.from("contacts").select("id").eq("organization_id", orgId).eq("is_personal", true).in("id", lote),
  );
  if (pessoais.error) throw new Error(`contatos pessoais: ${pessoais.error.message}`);
  const fora = new Set(pessoais.data.map((c) => c.id));
  const dentro =
    recorte.pipeline_id || recorte.canal_id ? await contatosAoAlcance({ admin, orgId }, linhas.flatMap((l) => l.contact_id ?? []), recorte) : null;
  const contados = linhas.filter((l) => (dentro ? l.contact_id !== null && dentro.has(l.contact_id) : !l.contact_id || !fora.has(l.contact_id)));
  if (contados.length === 0) return { ...naoMedido("sem_base"), denominador: 0 };
  return contagem(contados.filter((l) => l.status === "no_show").length, ["sem_desfecho"], contados.length);
}

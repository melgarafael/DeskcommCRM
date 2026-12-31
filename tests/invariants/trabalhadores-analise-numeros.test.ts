import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { janelaDoRelatorio } from "@/lib/relatorios/janela";
import { montarPainelDeVendas, type NegocioDoPainel } from "@/lib/relatorios/painel-de-vendas";
import { carregarFunilDaOrganizacao } from "@/lib/metrics/funil-da-organizacao";
import { montarOperacaoDoDia } from "@/lib/operacao/operacao-do-dia";
import { lerConfiguracao } from "@/lib/operacao/regras";
import { RecusaDaAnalise, semPessoal } from "@/lib/trabalhadores/analise/banco";
import { agendarAvaliacoes, avaliar } from "@/lib/trabalhadores/avaliacao/agendar";
import { listarAvaliacoes } from "@/lib/trabalhadores/avaliacao/consulta";
import { andarAvaliacoes } from "@/lib/trabalhadores/avaliacao/medir";
import type { ChaveDeMetrica, EventoDeRotina } from "@/lib/trabalhadores/contratos";
import { DETECTORES } from "@/lib/trabalhadores/detectores";
import { calcularMetrica } from "@/lib/trabalhadores/metricas/calcular";
import { RESSALVA } from "@/lib/trabalhadores/metricas/definicoes";
import { medir } from "@/lib/trabalhadores/metricas/medir";
import { analisar, db, encher, falar, gravar, type Pessoa, publicarVersao, responder, semGatilhos } from "@/tests/support/analise-apoio";

import { abrirEmpresa, criar, type Empresa, instalar, linhas, membro, pessoa, pool, valor } from "./trabalhadores-apoio";

/** Métricas, avaliação depois da mudança e detectores do módulo Trabalhadores. Relógio sempre explícito. */
const SP = "America/Sao_Paulo";
/** 18/03/2026 é quarta-feira. */
const DIA = "2026-03-18";
const JANELA = { de: "2026-03-18T03:00:00.000Z", ate: "2026-03-19T03:00:00.000Z" };
const NO_DIA = "2026-03-18T18:00:00.000Z";

const medirNoDia = (e: Empresa, metrica: ChaveDeMetrica, mais: Record<string, unknown> = {}) =>
  calcularMetrica(db, e.org, { metrica, ...JANELA, fuso: SP, agora: new Date(NO_DIA), ...mais });
const fechar = (negocio: string, status: "won" | "lost", em: string, motivo: string | null = status === "lost" ? "price" : null) =>
  pool.query("update public.crm_leads set status = $2, closed_at = $3, lost_reason = $4 where id = $1", [negocio, status, em, motivo]);
const passar = (e: Empresa, p: Pessoa, em: string, motivo = "requested_human") =>
  gravar("passagens_de_atendimento", {
    organization_id: e.org, contact_id: p.contato, conversation_id: p.conversa, motor: "engine", origem: "ferramenta_do_modelo",
    motivo_codigo: motivo, body: "Passagem fictícia", criado_em: em,
  });
const horario = (e: Empresa, p: Pessoa, em: string, colunas: Record<string, unknown> = {}) =>
  gravar("calendar_appointments", {
    organization_id: e.org, contact_id: p.contato, title: "Horário fictício", starts_at: em,
    ends_at: new Date(Date.parse(em) + 3_600_000).toISOString(), ...colunas,
  });
const tornarPessoal = (p: Pessoa) => pool.query("update public.contacts set is_personal = true where id = $1", [p.contato]);

beforeAll(async () => {
  await instalar();
});
afterAll(async () => {
  await pool.end();
});

describe("métricas iguais às das telas", () => {
  it("atendimentos e quem espera batem com a Operação do dia; negócios batem com Painel e Funil", async () => {
    const e = await abrirEmpresa();
    const outra = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 6 }, () => pessoa(e.org)));
    const [a, b, c, d, oculta, ontem] = gente as [Pessoa, Pessoa, Pessoa, Pessoa, Pessoa, Pessoa];
    for (const p of [a, b, c, oculta]) await falar(e, p, "2026-03-18T12:00:00Z");
    // 23h59 do dia anterior e 00h do seguinte, no fuso da empresa.
    await falar(e, ontem, "2026-03-18T02:59:00Z");
    await falar(e, d, "2026-03-19T03:00:00Z");
    const alheio = await pessoa(outra.org);
    await falar(outra, alheio, "2026-03-18T12:00:00Z");
    await fechar(a.negocio, "won", "2026-03-18T15:00:00Z");
    await fechar(b.negocio, "lost", "2026-03-18T15:00:00Z");
    await fechar(c.negocio, "lost", "2026-03-18T15:00:00Z", "moved_to_another_pipeline");
    await fechar(oculta.negocio, "won", "2026-03-18T15:00:00Z");
    await fechar(ontem.negocio, "won", "2026-03-18T02:59:00Z");
    await fechar(alheio.negocio, "won", "2026-03-18T15:00:00Z");
    await pool.query("update public.crm_leads set created_at = '2026-03-18T10:00:00Z' where organization_id = $1", [e.org]);
    // `c` já foi respondida; `oculta` espera, mas é contato pessoal.
    await pool.query("update public.conversations set last_inbound_at = '2026-03-18T12:00:00Z' where id = any($1)", [[a, b, c, oculta].map((p) => p.conversa)]);
    await pool.query("update public.conversations set last_outbound_at = '2026-03-18T12:30:00Z' where id = $1", [c.conversa]);
    await tornarPessoal(oculta);

    const tela = semPessoal(db);
    const operacao = await montarOperacaoDoDia({
      db: tela, admin: db, orgId: e.org, userId: null, dia: DIA, fuso: SP, config: lerConfiguracao(null), agora: new Date(NO_DIA),
    });
    expect((await medirNoDia(e, "clientes_aguardando")).valor).toBe(operacao.aguardando.length);
    expect(operacao.aguardando).toHaveLength(2);
    // A função da Operação do dia conta sem olhar a marca; o retrato tira o contato pessoal e avisa.
    const atendimentos = await medirNoDia(e, "atendimentos");
    expect(atendimentos.valor).toBe(operacao.contadores.com_entrada.total - 1);
    expect(atendimentos.ressalvas).toContain(RESSALVA.sem_pessoais);

    const { data } = await tela
      .from("crm_leads").select("id, status, closed_at, value_cents, currency, pipeline_id, tags, contact_id, title, owner_user_id, lost_reason")
      .eq("organization_id", e.org).in("status", ["won", "lost"]);
    const painel = montarPainelDeVendas({
      negocios: data as unknown as NegocioDoPainel[], janela: janelaDoRelatorio(DIA, DIA, SP), moedaDaOrganizacao: "BRL",
    });
    const [ganhos, perdidos, taxa] = await Promise.all(
      (["ganhos_no_periodo", "perdidos_no_periodo", "taxa_de_fechamento"] as const).map((m) => medirNoDia(e, m)),
    );
    expect([ganhos!.valor, perdidos!.valor, taxa!.valor]).toEqual([painel.negocios_ganhos, painel.perdidos, painel.conversao]);
    expect([ganhos!.valor, perdidos!.valor, taxa!.valor]).toEqual([1, 1, 0.5]);

    const funil = await carregarFunilDaOrganizacao(tela, { organizationId: e.org, ...JANELA, clienteDeServico: true });
    if (!funil.ok) throw new Error("funil");
    const criados = await medirNoDia(e, "negocios_criados");
    const conversao = await medirNoDia(e, "conversao_dos_criados");
    expect(criados.valor).toBe(funil.criadosNaJanela.criados);
    expect([conversao.numerador, conversao.denominador]).toEqual([funil.criadosNaJanela.ganhos, funil.criadosNaJanela.criados]);
  });

  it("dois canais e dois funis: cada número conta só o que é do recorte", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    const funil = (p: Pessoa) => valor<string>("select pipeline_id from public.crm_leads where id = $1", [p.negocio]);
    for (const p of [a, b]) {
      await falar(e, p, "2026-03-18T12:00:00Z");
      await fechar(p.negocio, "won", "2026-03-18T15:00:00Z");
      await horario(e, p, "2026-03-18T12:00:00Z", { status: "no_show" });
      await pool.query("update public.conversations set last_inbound_at = '2026-03-18T12:00:00Z' where id = $1", [p.conversa]);
    }
    await passar(e, a, "2026-03-18T14:00:00Z");
    for (const m of ["atendimentos", "ganhos_no_periodo", "clientes_aguardando"] as const) {
      expect([m, (await medirNoDia(e, m)).valor]).toEqual([m, 2]);
      for (const recorte of [{ canalId: a.canal }, { pipelineId: await funil(a) }, { canalId: a.canal, pipelineId: await funil(a) }]) {
        expect([m, recorte, (await medirNoDia(e, m, recorte)).valor]).toEqual([m, recorte, 1]);
      }
      expect([m, (await medirNoDia(e, m, { canalId: a.canal, pipelineId: await funil(b) })).valor]).toEqual([m, 0]);
    }
    for (const [p, passadas] of [[a, 1], [b, 0]] as const) {
      for (const recorte of [{ canalId: p.canal }, { pipelineId: await funil(p) }]) {
        const r = await medirNoDia(e, "passados_para_pessoa", recorte);
        expect([r.valor, r.denominador]).toEqual([passadas, 1]);
        expect(r.ressalvas).toContain(RESSALVA.so_do_recorte);
        expect(await medirNoDia(e, "faltas_na_agenda", recorte)).toMatchObject({ numerador: 1, denominador: 1 });
      }
    }
  });

  it("espera longa: a da empresa, a do canal, e só o horário de atendimento quando a empresa escolhe", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b]) await pool.query("update public.conversations set last_inbound_at = '2026-03-18T17:20:00Z' where id = $1", [p.conversa]);
    const configurar = (v: Record<string, unknown>) =>
      pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores}', (settings -> 'trabalhadores') || $2::jsonb) where id = $1", [e.org, JSON.stringify(v)]);
    const esperando = async () => (await medirNoDia(e, "clientes_aguardando")).valor;
    // 40 minutos: ainda não é uma espera longa com o padrão de 60.
    expect(await esperando()).toBe(0);
    await configurar({ espera_longa_por_canal: { [a.canal]: 30 } });
    expect(await esperando()).toBe(1);
    await configurar({ espera_longa_minutos: 20 });
    expect(await esperando()).toBe(2);
    // A fila abre às 14h45: às 15h passaram 15 minutos de atendimento.
    await gravar("attendant_sectors", {
      organization_id: e.org, name: "Fila fictícia", schedule: JSON.stringify({ timezone: SP, windows: [{ dow: 3, start: "14:45", end: "18:00" }] }),
    });
    expect(await esperando()).toBe(2);
    await configurar({ espera_so_no_horario: true });
    const noHorario = await medirNoDia(e, "clientes_aguardando");
    expect([noHorario.valor, noHorario.ressalvas.includes(RESSALVA.so_no_horario)]).toEqual([0, true]);
    await configurar({ espera_longa_minutos: 15 });
    expect(await esperando()).toBe(1);
  });

  it("só no horário: vale a jornada de quem é da equipe, de plantão ou não, menos a de quem recebe a qualquer hora", async () => {
    const e = await abrirEmpresa();
    const p = await pessoa(e.org);
    // 17h55 no horário da empresa, medido às 20h: 5 minutos dentro da jornada de 9h às 18h.
    await pool.query("update public.conversations set last_inbound_at = '2026-03-18T20:55:00Z' where id = $1", [p.conversa]);
    await pool.query(
      `update public.organizations set settings = jsonb_set(settings, '{trabalhadores}', (settings -> 'trabalhadores') || '{"espera_so_no_horario": true}') where id = $1`,
      [e.org],
    );
    const esperando = async () => (await medirNoDia(e, "clientes_aguardando", { agora: new Date("2026-03-18T23:00:00Z") })).valor;
    const colega = await membro(e.org, "agent");
    expect(await esperando()).toBe(1);
    await gravar("attendant_availability", {
      organization_id: e.org, user_id: colega, is_available: true,
      schedule: JSON.stringify({ timezone: SP, windows: [{ dow: 3, start: "09:00", end: "18:00" }] }),
    });
    const mudar = (coluna: string, v: boolean) =>
      pool.query(`update public.attendant_availability set ${coluna} = $2 where user_id = $1`, [colega, v]);
    expect(await esperando()).toBe(0);
    await mudar("is_available", false);
    expect(await esperando()).toBe(0);
    await mudar("online_any_time", true);
    expect(await esperando()).toBe(1);
    await mudar("online_any_time", false);
    expect(await esperando()).toBe(0);
    await pool.query("update public.user_organizations set revoked_at = now() where user_id = $1", [colega]);
    expect(await esperando()).toBe(1);
  });

  it("sem dado é não medido, nunca zero; e zero de verdade é zero", async () => {
    const e = await abrirEmpresa();
    for (const m of ["taxa_de_fechamento", "conversao_dos_criados", "espera_por_resposta_p90", "faltas_na_agenda"] as const) {
      const r = await medirNoDia(e, m);
      expect([m, r.valor]).toEqual([m, null]);
      expect(r.ressalvas).toContain(RESSALVA.sem_base);
    }
    for (const m of ["atendimentos", "ganhos_no_periodo", "negocios_criados", "clientes_aguardando"] as const) {
      expect([m, (await medirNoDia(e, m)).valor]).toEqual([m, 0]);
    }
    await expect(medirNoDia(e, "responderam_no_grupo")).rejects.toBeInstanceOf(RecusaDaAnalise);
  });

  it("falha de leitura sobe, e leitura cortada não vira número", async () => {
    const e = await abrirEmpresa();
    const quebrado = { ...db, rpc: () => Promise.resolve({ data: null, error: { message: "fora" } }), from: db.from } as unknown as typeof db;
    await expect(calcularMetrica(quebrado, e.org, { metrica: "passados_para_pessoa", ...JANELA, fuso: SP, agora: new Date(NO_DIA) })).rejects.toThrow("fora");
    const p = await pessoa(e.org);
    await pool.query(
      `insert into public.crm_leads (organization_id, pipeline_id, stage_id, contact_id, title, status, closed_at)
       select organization_id, pipeline_id, stage_id, contact_id, 'Negócio', 'won', '2026-03-18T15:00:00Z' from public.crm_leads, generate_series(1, 5001)
        where id = $1`, [p.negocio],
    );
    expect(await medirNoDia(e, "ganhos_no_periodo")).toMatchObject({ valor: null, ressalvas: expect.arrayContaining([RESSALVA.leitura_cortada]) });
  }, 60_000);

  it("passagens têm os atendimentos por denominador e avisam quando o registro começou depois", async () => {
    const e = await abrirEmpresa();
    const [a, b, oculta] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b, oculta]) {
      await falar(e, p, "2026-03-18T12:00:00Z");
      await passar(e, p, "2026-03-18T13:00:00Z");
    }
    await passar(e, a, "2026-03-18T14:00:00Z");
    await tornarPessoal(oculta);
    expect(await medirNoDia(e, "passados_para_pessoa")).toMatchObject({ valor: 3, numerador: 3, denominador: 2, conversas: 2 });
    const antigo = { de: "2026-03-01T03:00:00.000Z", ate: "2026-03-02T03:00:00.000Z" };
    await gravar("crm_lead_activities", {
      organization_id: e.org, lead_id: a.negocio, source_module: "ia", type: "handoff_triggered", performed_at: "2026-03-01T12:00:00Z",
    });
    expect(await medirNoDia(e, "passados_para_pessoa", antigo)).toMatchObject({ valor: null, ressalvas: [RESSALVA.registro_nao_existia] });
  });

  it("negócio sem próximo passo e faltas contam o que devem", async () => {
    const e = await abrirEmpresa();
    const [solto, comTarefa, comHorario, oculto] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    await gravar("crm_tasks", { organization_id: e.org, title: "Ligar", lead_id: comTarefa.negocio });
    await horario(e, comHorario, "2026-03-25T12:00:00Z");
    await tornarPessoal(oculto);
    expect(await medirNoDia(e, "negocios_sem_proximo_passo")).toMatchObject({ valor: 1, denominador: 3 });
    await horario(e, solto, "2026-03-18T12:00:00Z", { status: "no_show" });
    await horario(e, solto, "2026-03-18T14:00:00Z", { status: "completed" });
    await horario(e, solto, "2026-03-18T16:00:00Z");
    await horario(e, oculto, "2026-03-18T12:00:00Z", { status: "no_show" });
    expect(await medirNoDia(e, "faltas_na_agenda")).toMatchObject({ valor: 1, denominador: 2 });
  });

  it("o dia é o da empresa, e o retrato fica guardado na tarefa", async () => {
    const tarde = "2026-03-18T14:00:00Z"; // 18/03 em São Paulo, já 19/03 em Auckland
    const valores: (number | null)[] = [];
    for (const fuso of [SP, "Pacific/Auckland"]) {
      const e = await abrirEmpresa(fuso);
      await falar(e, await pessoa(e.org), tarde);
      const ctx = await analisar(e, "2026-03-20T15:00:00Z", {});
      const r = await medir(ctx, { metrica: "atendimentos", de: DIA, ate: DIA });
      valores.push(r.valor);
      expect(await linhas("select valor::int, fuso from public.trabalhadores_metricas where id = $1", [r.id])).toEqual([{ valor: r.valor, fuso }]);
    }
    expect(valores).toEqual([1, 0]);
  });
});

/** Proposta aplicada a estes negócios, na hora dada. */
async function aplicada(e: Empresa, tarefaId: string, gente: Pessoa[], em: string, colunas: Record<string, unknown> = {}): Promise<string> {
  const proposta = await gravar("trabalhadores_propostas", {
    organization_id: e.org, tarefa_id: tarefaId, operacao: "negocios.inscrever", titulo: "Proposta fictícia", conteudo: "{}", impressao: "x",
    situacao: "aplicada", ...colunas,
  });
  for (const [i, p] of gente.entries()) {
    await gravar("trabalhadores_itens", {
      organization_id: e.org, proposta_id: proposta, ordem: i + 1, alvo_tipo: "negocio", alvo_id: p.negocio, acao: "inscrever", situacao: "aplicado", aplicado_em: em,
    });
  }
  return proposta;
}

describe("avaliação depois da mudança", () => {
  /** A tarefa que só espera a medição: quem sai do cadastro apaga o texto dela, e a medição segue. */
  async function acompanhando(e: Empresa): Promise<string> {
    const tarefa = await criar(e);
    await pool.query("update public.trabalhadores_execucoes set situacao = 'concluida', terminada_em = now() where tarefa_id = $1", [tarefa]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'acompanhando' where id = $1", [tarefa]);
    return tarefa;
  }
  const APLICADA = "2026-03-10T12:00:00Z";
  const descadastrar = (quem: Pessoa[]) =>
    pool.query("update public.contacts set is_blocked = true, blocked_at = '2026-03-11T12:00:00Z' where id = any($1)", [quem.map((p) => p.contato)]);
  const avisosDe = (e: Empresa) => valor("select count(*)::int from public.agent_inbox_items where organization_id = $1", [e.org]);

  /** Dez conversas em cada período, com estas passagens, e uma mudança de agente por achado, já aplicada e medida. */
  async function mudancaDeAgente(e: Empresa, antes: number, depois: number, achadosDe: { categoria: string; situacao: string; reversivel?: boolean }[], { vezesDepois = 1, antesDoRegistro = false } = {}) {
    for (const [i, p] of (await Promise.all(Array.from({ length: 10 }, () => pessoa(e.org)))).entries()) {
      await falar(e, p, "2026-03-08T12:00:00Z");
      await falar(e, p, "2026-03-12T12:00:00Z");
      if (i < antes) await passar(e, p, "2026-03-08T13:00:00Z");
      for (let vez = 0; i < depois && vez < vezesDepois; vez += 1) await passar(e, p, "2026-03-12T13:00:00Z");
      if (i === 0 && antesDoRegistro) {
        await gravar("crm_lead_activities", {
          organization_id: e.org, lead_id: p.negocio, source_module: "ia", type: "handoff_triggered", performed_at: "2026-03-05T12:00:00Z",
        });
      }
    }
    const tarefa = await criar(e);
    const relatorio = await gravar("trabalhadores_relatorios", {
      organization_id: e.org, execucao_id: await valor("select id from public.trabalhadores_execucoes where tarefa_id = $1", [tarefa]),
      periodo_inicio: "2026-03-01", periodo_fim: "2026-03-10", conversas_no_periodo: 0, conversas_lidas: 0,
    });
    const propostas: string[] = [];
    for (const [i, { categoria, situacao, reversivel = true }] of achadosDe.entries()) {
      const achado_id = await gravar("trabalhadores_achados", {
        organization_id: e.org, relatorio_id: relatorio, ordem: i + 1, categoria, titulo: "Achado fictício", explicacao: "Explicação fictícia", situacao,
      });
      const proposta = await gravar("trabalhadores_propostas", {
        organization_id: e.org, tarefa_id: tarefa, operacao: "agente.alterar", titulo: "Mudança", conteudo: "{}", impressao: "x", situacao: "aplicada", reversivel, achado_id,
      });
      propostas.push(proposta);
      await gravar("trabalhadores_itens", {
        organization_id: e.org, proposta_id: proposta, ordem: 1, alvo_tipo: "agente", acao: "alterar", situacao: "aplicado", aplicado_em: APLICADA,
      });
      expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(1);
    }
    await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-17T12:00:00Z") });
    const situacoes = (await linhas<{ situacao: string }>(
      "select situacao from public.trabalhadores_achados where relatorio_id = $1 order by ordem", [relatorio])).map((a) => a.situacao);
    return { tarefa, propostas, situacoes };
  }
  const medidas = (tarefaId: string) =>
    linhas<{ indicador: string; situacao: string; grupo_total: number; numerador: number | null; denominador: number | null; grau: string; recomendacao: string | null; ressalvas: string[] }>(
      `select indicador, situacao, grupo_total, (resultado->>'numerador')::int as numerador, (resultado->>'denominador')::int as denominador, grau, recomendacao, ressalvas
         from public.trabalhadores_avaliacoes where tarefa_id = $1 and situacao <> 'cancelada' order by indicador`, [tarefaId]);

  it("congela o grupo na aplicação: 48 horas para responder, 7 dias para marcar, e quem entrou depois não conta", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 12 }, () => pessoa(e.org)));
    const tarefa = await acompanhando(e);
    const proposta = await aplicada(e, tarefa, gente, APLICADA);
    expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(3);
    expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(0);

    await falar(e, gente[0]!, "2026-03-10T11:59:00Z"); // antes
    await falar(e, gente[1]!, "2026-03-12T11:59:00Z"); // dentro
    await falar(e, gente[2]!, "2026-03-12T12:01:00Z"); // depois do prazo
    await responder(e, gente[3]!, "2026-03-11T12:00:00Z"); // nossa, não dela
    await horario(e, gente[4]!, "2026-04-20T12:00:00Z", { created_at: "2026-03-15T12:00:00Z" });
    await horario(e, gente[5]!, "2026-04-21T12:00:00Z", { created_at: "2026-03-15T12:00:00Z", source: "google_sync" });
    await descadastrar(gente.slice(6, 9));
    const novata = await pessoa(e.org);
    await falar(e, novata, "2026-03-11T12:00:00Z");
    await gravar("trabalhadores_itens", {
      organization_id: e.org, proposta_id: proposta, ordem: 99, alvo_tipo: "negocio", alvo_id: novata.negocio, acao: "x", situacao: "aplicado", aplicado_em: APLICADA,
    });
    // Saiu do cadastro: não vira "não respondeu".
    await tornarPessoal(gente[11]!);

    expect(await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-12T11:00:00Z") })).toBe(0);
    // Empresa parada não entra na consulta, e volta a ser medida quando reabre.
    await pool.query("update public.organizations set status = 'suspended' where id = $1", [e.org]);
    expect(await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") })).toBe(0);
    await pool.query("update public.organizations set status = 'active' where id = $1", [e.org]);
    // Duas voltas do relógio ao mesmo tempo: cada avaliação é medida e entregue uma vez.
    const voltas = await Promise.all([1, 2].map(() => andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") })));
    expect(voltas[0]! + voltas[1]!).toBe(3);
    expect(await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T13:00:00Z") })).toBe(0);
    const feitas = await medidas(tarefa);
    expect(feitas.map((m) => [m.indicador, m.grupo_total, m.numerador, m.denominador, m.grau, m.recomendacao])).toEqual([
      ["agendaram_no_grupo", 12, 1, 11, "observado", null],
      ["descadastros_no_grupo", 12, 3, 11, "observado", "ajustar"],
      ["responderam_no_grupo", 12, 1, 11, "observado", null],
    ]);
    for (const m of feitas) expect(m.ressalvas).toEqual(expect.arrayContaining([RESSALVA.sem_causa, RESSALVA.grupo_encolheu]));
    expect(await valor("select count(*)::int from public.trabalhadores_eventos where tarefa_id = $1 and tipo = 'avaliacao_medida'", [tarefa])).toBe(3);
    // Só o descadastro alto chama a pessoa, e uma vez, mesmo com as duas voltas juntas.
    expect(await valor("select count(*)::int from public.agent_inbox_items where organization_id = $1 and ref_id = $2", [e.org, proposta])).toBe(1);
    const outra = await abrirEmpresa();
    expect((await listarAvaliacoes(db, outra.org, {})).data).toEqual([]);
    expect((await listarAvaliacoes(db, e.org, { tarefa_id: tarefa })).data).toHaveLength(3);
  });

  it("duas tarefas do mesmo pedido, ao mesmo tempo ou não: uma medição por mudança e indicador", async () => {
    const e = await abrirEmpresa();
    const gente = [await pessoa(e.org)];
    const ctx = await analisar(e, APLICADA, {});
    const irma = { ...ctx, execucaoId: ctx.execucaoId, tarefaId: await criar(e, { tarefa_mae_id: ctx.tarefaId }) };
    const proposta = await aplicada(e, ctx.tarefaId, gente, APLICADA);
    const pedido = { proposta_id: proposta, indicador: "responderam_no_grupo" as const, dias: 2 };
    const juntas = await Promise.all([avaliar(ctx, pedido), avaliar(irma, pedido), avaliar(ctx, pedido), avaliar(irma, pedido)]);
    expect(new Set([...juntas, await avaliar(irma, pedido)].map((r) => r.avaliacao_id)).size).toBe(1);
    expect(await valor("select count(*)::int from public.trabalhadores_avaliacoes where proposta_id = $1", [proposta])).toBe(1);
  });

  it("mudança sem grupo compara antes e depois; piora afirmada pede para desfazer só se der", async () => {
    const e = await abrirEmpresa();
    // O segundo já estava resolvido, por outra medição.
    const { tarefa, propostas, situacoes } = await mudancaDeAgente(e, 1, 10, [
      { categoria: "transferencia_evitavel", situacao: "em_correcao" },
      { categoria: "transferencia_evitavel", situacao: "resolvido", reversivel: false },
    ]);
    expect((await medidas(tarefa)).map((m) => [m.indicador, m.numerador, m.denominador, m.grau, m.recomendacao]).sort()).toEqual([
      ["passados_para_pessoa", 10, 10, "comparado", "ajustar"], ["passados_para_pessoa", 10, 10, "comparado", "reverter"],
    ]);
    expect(await valor("select count(*)::int from public.trabalhadores_entregas where tarefa_id = $1 and tipo = 'avaliacao'", [tarefa])).toBe(2);
    // Piorou: o achado volta para a lista, e uma pessoa é chamada, uma vez por mudança.
    expect(situacoes).toEqual(["novo", "novo"]);
    const avisos = await linhas<{ ref_id: string; status: string; body: string }>(
      "select ref_id, status, body from public.agent_inbox_items where organization_id = $1 and ref_kind = 'trabalhadores_proposta'", [e.org]);
    expect(avisos.map((a) => [a.ref_id, a.status, /desfazer|ajustar/.exec(a.body)?.[0]]).sort()).toEqual(
      [[propostas[0], "open", "desfazer"], [propostas[1], "open", "ajustar"]].sort());
    // O índice único segura o segundo aberto; com o primeiro resolvido, cabe outro.
    const avisar = () => pool.query(
      `insert into public.agent_inbox_items (organization_id, kind, severity, ref_kind, ref_id, title)
       values ($1, 'other', 'warn', 'trabalhadores_proposta', $2, 'Aviso fictício')`, [e.org, propostas[0]]);
    await expect(avisar()).rejects.toMatchObject({ code: "23505" });
    await pool.query("update public.agent_inbox_items set status = 'resolved', resolved_at = now() where ref_id = $1", [propostas[0]]);
    await avisar();
  });

  it("diferença que cabe no acaso não chama ninguém nem mexe no achado", async () => {
    const e = await abrirEmpresa();
    const { tarefa, situacoes } = await mudancaDeAgente(e, 2, 5, [
      { categoria: "transferencia_evitavel", situacao: "em_correcao" }, { categoria: "transferencia_evitavel", situacao: "resolvido" },
    ]);
    for (const m of await medidas(tarefa)) {
      expect(m).toMatchObject({ situacao: "medida", numerador: 5, denominador: 10, grau: "insuficiente", recomendacao: "esperar" });
      expect(m.ressalvas).toContain(RESSALVA.pode_ser_acaso);
    }
    expect(situacoes).toEqual(["em_correcao", "resolvido"]);
    expect(await avisosDe(e)).toBe(0);
  });

  it("passagens repetidas de poucas conversas não chamam ninguém, e o número oficial continua inteiro", async () => {
    const e = await abrirEmpresa();
    const { tarefa, situacoes } = await mudancaDeAgente(e, 2, 3, [{ categoria: "transferencia_evitavel", situacao: "em_correcao" }], { vezesDepois: 5 });
    expect(await medidas(tarefa)).toMatchObject([{ numerador: 15, denominador: 10, grau: "insuficiente", recomendacao: "esperar" }]);
    expect(await linhas("select referencia->'conversas' as antes, resultado->'conversas' as depois from public.trabalhadores_avaliacoes where tarefa_id = $1", [tarefa]))
      .toEqual([{ antes: 2, depois: 3 }]);
    expect([situacoes, await avisosDe(e)]).toEqual([["em_correcao"], 0]);
  });

  it("registro que começou no meio do período anterior: mostra o número e não conclui", async () => {
    const e = await abrirEmpresa();
    const { tarefa, situacoes } = await mudancaDeAgente(e, 1, 10, [{ categoria: "transferencia_evitavel", situacao: "em_correcao" }], { antesDoRegistro: true });
    const [m] = await medidas(tarefa);
    expect(m).toMatchObject({ situacao: "medida", numerador: 10, grau: "observado", recomendacao: null });
    expect(m!.ressalvas).toContain(RESSALVA.registro_comecou_depois);
    expect([situacoes, await avisosDe(e)]).toEqual([["em_correcao"], 0]);
  });

  it("o que é do momento, e a contagem fora de semanas inteiras, só mostram o número", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 12 }, () => pessoa(e.org)));
    for (const p of gente) await falar(e, p, "2026-03-08T12:00:00Z");
    const pedir = async (indicador: ChaveDeMetrica, dias: number) => {
      const ctx = await analisar(e, APLICADA, {});
      await avaliar(ctx, { indicador, dias });
      return ctx.tarefaId;
    };
    const tarefas = [await pedir("atendimentos", 3), await pedir("atendimentos", 7), await pedir("negocios_sem_proximo_passo", 7)];
    await falar(e, gente[0]!, "2026-03-12T12:00:00Z");
    for (const p of gente) await gravar("crm_tasks", { organization_id: e.org, title: "Ligar", lead_id: p.negocio });
    await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-17T12:00:00Z") });
    const feitas = (await Promise.all(tarefas.map(medidas))).flat();
    expect(feitas.map((m) => [m.indicador, m.numerador, m.grau, m.recomendacao, m.ressalvas.includes(RESSALVA.sem_teste)])).toEqual([
      ["atendimentos", 1, "observado", null, true],
      ["atendimentos", 1, "comparado", null, false],
      ["negocios_sem_proximo_passo", 0, "observado", null, true],
    ]);
  });

  it("mudança que não entrou não se mede, e o pedido adiantado não ocupa o lugar da medição da aprovada", async () => {
    const e = await abrirEmpresa();
    const ctx = await analisar(e, APLICADA, {});
    const pedido = { indicador: "passados_para_pessoa" as const, dias: 7 };
    const proposta = await aplicada(e, ctx.tarefaId, [], APLICADA, { operacao: "agente.alterar", situacao: "em_revisao" });
    const medicoes = () => linhas("select situacao from public.trabalhadores_avaliacoes where proposta_id = $1", [proposta]);
    const mudarPara = (situacao: string) => semGatilhos("update public.trabalhadores_propostas set situacao = $2 where id = $1", [proposta, situacao]);
    // Em parte também é o estado de quem só tem item recusado ou em dúvida.
    const item = await gravar("trabalhadores_itens", {
      organization_id: e.org, proposta_id: proposta, ordem: 1, alvo_tipo: "agente", acao: "alterar", situacao: "incerto",
    });
    const itemPara = (situacao: string) =>
      semGatilhos("update public.trabalhadores_itens set situacao = $2, aplicado_em = $3 where id = $1", [item, situacao, APLICADA]);
    for (const situacao of ["em_revisao", "rejeitada", "aprovada", "aplicando", "aplicada_em_parte"]) {
      await mudarPara(situacao);
      await expect(avaliar(ctx, { proposta_id: proposta, ...pedido })).rejects.toMatchObject({ codigo: "proposta_nao_aplicada" });
    }
    expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(0);
    expect(await medicoes()).toEqual([]);
    // Medição que já estava marcada quando a mudança deixou de valer, por inteiro ou por não restar item aplicado.
    const canceladas = [];
    for (const deixarDeValer of [() => mudarPara("rejeitada"), () => itemPara("recusado")]) {
      await mudarPara("aplicada_em_parte");
      await itemPara("aplicado");
      expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(1);
      expect(await medicoes()).toHaveLength(canceladas.length + 1);
      await deixarDeValer();
      expect(await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") })).toBe(0);
      canceladas.push({ situacao: "cancelada" });
      expect(await medicoes()).toEqual(canceladas);
    }
  });

  it("pedido com outro prazo não ocupa o lugar da medição que o sistema marca sozinho", async () => {
    const e = await abrirEmpresa();
    const ctx = await analisar(e, APLICADA, {});
    const proposta = await aplicada(e, ctx.tarefaId, [await pessoa(e.org)], APLICADA);
    const pedir = (indicador: ChaveDeMetrica, dias: number) => avaliar(ctx, { proposta_id: proposta, indicador, dias });
    const pedida = await pedir("responderam_no_grupo", 90);
    expect(new Date(pedida.medir_em).toISOString()).toBe("2026-03-12T12:00:00.000Z");
    expect(await agendarAvaliacoes(db, e.org, proposta)).toBe(2);
    // O que o sistema não marca sozinho segue o prazo pedido.
    expect(new Date((await pedir("atendimentos", 14)).medir_em).toISOString()).toBe("2026-03-24T12:00:00.000Z");
  });

  it("lote desfeito em parte: quem teve a mudança desfeita sai da conta", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 14 }, () => pessoa(e.org)));
    const tarefa = await acompanhando(e);
    const proposta = await aplicada(e, tarefa, gente, APLICADA);
    await agendarAvaliacoes(db, e.org, proposta);
    const desfeitos = gente.slice(0, 3);
    await descadastrar(desfeitos);
    await semGatilhos("update public.trabalhadores_itens set situacao = 'revertido' where proposta_id = $1 and alvo_id = any($2)", [proposta, desfeitos.map((p) => p.negocio)]);
    await semGatilhos("update public.trabalhadores_propostas set situacao = 'aplicada_em_parte' where id = $1", [proposta]);
    await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") });
    const m = (await medidas(tarefa)).find((x) => x.indicador === "descadastros_no_grupo");
    expect(m).toMatchObject({ situacao: "medida", grupo_total: 14, numerador: 0, denominador: 11, recomendacao: null });
    expect(m!.ressalvas).toContain(RESSALVA.grupo_encolheu);
    expect(await avisosDe(e)).toBe(0);
  });

  it("achado nunca se resolve sozinho, nem quando as passagens melhoram", async () => {
    const achados = [
      { categoria: "transferencia_evitavel", situacao: "em_correcao" }, { categoria: "pergunta_sem_resposta", situacao: "em_correcao" },
    ];
    const [melhor, igual] = [await abrirEmpresa(), await abrirEmpresa()];
    const melhorou = await mudancaDeAgente(melhor, 10, 1, achados);
    const ficouIgual = await mudancaDeAgente(igual, 5, 5, achados);
    for (const { tarefa } of [melhorou, ficouIgual]) {
      expect((await medidas(tarefa)).map((m) => [m.grau, m.recomendacao])).toEqual([["comparado", "manter"], ["comparado", "manter"]]);
    }
    expect(melhorou.situacoes).toEqual(["em_correcao", "em_correcao"]);
    expect(ficouIgual.situacoes).toEqual(["em_correcao", "em_correcao"]);
    expect([await avisosDe(melhor), await avisosDe(igual)]).toEqual([0, 0]);
  });

  it("um descadastro e nenhuma resposta num grupo pequeno: esperar, e ninguém é chamado", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 12 }, () => pessoa(e.org)));
    const tarefa = await acompanhando(e);
    await agendarAvaliacoes(db, e.org, await aplicada(e, tarefa, gente, APLICADA));
    await descadastrar(gente.slice(0, 1));
    await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") });
    const feitas = await medidas(tarefa);
    expect(feitas.map((m) => [m.indicador, m.numerador, m.grau, m.recomendacao])).toEqual([
      ["agendaram_no_grupo", 0, "insuficiente", "esperar"], ["descadastros_no_grupo", 1, "insuficiente", "esperar"],
      ["responderam_no_grupo", 0, "insuficiente", "esperar"],
    ]);
    for (const m of feitas) expect(m.ressalvas).toContain(RESSALVA.pode_ser_acaso);
    expect(await avisosDe(e)).toBe(0);
  });

  it("empresa que desligou o módulo: a medição continua, e ninguém é chamado para uma tela que não existe", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 12 }, () => pessoa(e.org)));
    const tarefa = await acompanhando(e);
    await agendarAvaliacoes(db, e.org, await aplicada(e, tarefa, gente, APLICADA));
    await descadastrar(gente.slice(0, 3));
    await pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,ativa}', 'false') where id = $1", [e.org]);
    await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") });
    expect((await medidas(tarefa)).find((m) => m.indicador === "descadastros_no_grupo")).toMatchObject({ situacao: "medida", recomendacao: "ajustar" });
    expect(await valor("select count(*)::int from public.agent_inbox_items where organization_id = $1", [e.org])).toBe(0);
  });

  it("grupo pequeno não conclui, grupo que sumiu fica sem dado, desfeita não mede", async () => {
    const e = await abrirEmpresa();
    const [a, b, c] = [await pessoa(e.org), await pessoa(e.org), await pessoa(e.org)];
    const mede = async (p: Pessoa, depois: (proposta: string) => Promise<unknown>) => {
      const tarefa = await acompanhando(e);
      const proposta = await aplicada(e, tarefa, [p], APLICADA, { operacao: "negocios.mover" });
      await agendarAvaliacoes(db, e.org, proposta);
      await depois(proposta);
      await andarAvaliacoes(db, [], "r", { agora: new Date("2026-03-18T12:00:00Z") });
      return (await medidas(tarefa)).map((m) => [m.situacao, m.grau, m.recomendacao]);
    };
    expect(await mede(a, async () => {})).toEqual([["medida", "insuficiente", null], ["medida", "insuficiente", null]]);
    expect(await mede(b, () => tornarPessoal(b))).toEqual([["sem_dado", "insuficiente", "esperar"], ["sem_dado", "insuficiente", "esperar"]]);
    expect(await mede(c, (id) => pool.query("update public.trabalhadores_propostas set situacao = 'revertida' where id = $1", [id]))).toEqual([]);
    expect(await valor("select count(*)::int from public.agent_inbox_items where organization_id = $1", [e.org])).toBe(0);
  });

  it("a que falha não segura a fila, e depois de dias falhando é encerrada sem dado", async () => {
    const [quebrada, boa] = [await abrirEmpresa(), await abrirEmpresa()];
    const pedir = async (e: Empresa, dias: number) => {
      const ctx = await analisar(e, "2026-02-01T12:00:00Z", {});
      return (await avaliar(ctx, { indicador: "atendimentos", dias })).avaliacao_id;
    };
    const presas = [await pedir(quebrada, 1), await pedir(quebrada, 2)];
    const saudavel = await pedir(boa, 3);
    const comFalha = {
      from: db.from.bind(db),
      rpc: (nome: string, args: Record<string, unknown>, o?: never) => {
        if (args.p_org === quebrada.org) throw new Error("leitura fora do ar");
        return db.rpc(nome, args, o);
      },
    } as unknown as typeof db;
    const de = (ids: string[]) =>
      linhas("select situacao, grau, recomendacao, ressalvas from public.trabalhadores_avaliacoes where id = any($1)", [ids]);

    expect(await andarAvaliacoes(comFalha, [], "r", { agora: new Date("2026-02-04T12:00:00Z"), limite: 1 })).toBe(1);
    expect(await de([saudavel])).toMatchObject([{ situacao: "medida" }]);
    // O dia marcado passou há pouco: ainda tenta de novo.
    expect(await de(presas.slice(1))).toMatchObject([{ situacao: "agendada" }]);
    expect(await andarAvaliacoes(comFalha, [], "r", { agora: new Date("2026-02-08T12:00:00Z"), limite: 1 })).toBe(0);
    const fim = { situacao: "sem_dado", grau: "insuficiente", recomendacao: null, ressalvas: [RESSALVA.nao_deu_para_medir] };
    expect(await de(presas)).toEqual([fim, fim]);
  });

  it("sem o canal da tarefa, a medição não vira a da empresa: termina sem dado, e o grupo ainda se mede", async () => {
    const e = await abrirEmpresa();
    const [p, canal] = [await pessoa(e.org), randomUUID()];
    await pool.query("insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted) values ($1, $2, $3, '\\x00')", [canal, e.org, canal]);
    const ctx = await analisar(e, "2026-02-01T12:00:00Z", { canal_id: canal });
    const { avaliacao_id } = await avaliar(ctx, { indicador: "atendimentos", dias: 1 });
    await pool.query("delete from public.channel_sessions where id = $1", [canal]);
    expect(await andarAvaliacoes(db, [], "r", { agora: new Date("2026-02-02T13:00:00Z") })).toBe(0);
    expect(await linhas("select situacao, resultado from public.trabalhadores_avaliacoes where id = $1", [avaliacao_id])).toEqual([{ situacao: "sem_dado", resultado: null }]);

    const agente = await aplicada(e, ctx.tarefaId, [p], APLICADA, { operacao: "agente.alterar" });
    expect(await agendarAvaliacoes(db, e.org, agente)).toBe(0);
    expect(await agendarAvaliacoes(db, e.org, await aplicada(e, ctx.tarefaId, [p], APLICADA))).toBe(3);
  });

  it("a ferramenta recusa grupo que não existe e proposta de outra tarefa", async () => {
    const e = await abrirEmpresa();
    const ctx = await analisar(e, "2026-03-20T15:00:00Z", {});
    await expect(avaliar(ctx, { indicador: "responderam_no_grupo", dias: 2 })).rejects.toMatchObject({ codigo: "sem_grupo" });
    const alheia = await aplicada(e, await criar(e), [await pessoa(e.org)], APLICADA);
    await expect(avaliar(ctx, { proposta_id: alheia, indicador: "responderam_no_grupo", dias: 2 })).rejects.toMatchObject({ codigo: "proposta_inexistente" });
    // Só mudou o rascunho de agente nunca publicado: não há atendimento a medir. A que foi ao ar segue medida.
    const alguem = await pessoa(e.org);
    const mudanca = (versao_publicada: string | null) =>
      aplicada(e, ctx.tarefaId, [alguem], APLICADA, { operacao: "agente.alterar", base: JSON.stringify({ versao_publicada }) });
    const noRascunho = await mudanca(null);
    await expect(avaliar(ctx, { proposta_id: noRascunho, indicador: "clientes_aguardando", dias: 2 })).rejects.toMatchObject({ codigo: "so_no_rascunho" });
    expect(await agendarAvaliacoes(db, e.org, noRascunho)).toBe(0);
    expect(await linhas("select 1 from public.trabalhadores_avaliacoes where proposta_id = $1", [noRascunho])).toEqual([]);
    await expect(avaliar(ctx, { proposta_id: await mudanca(randomUUID()), indicador: "clientes_aguardando", dias: 2 })).resolves.toHaveProperty("avaliacao_id");
    const r = await avaliar(ctx, { indicador: "clientes_aguardando", dias: 3 });
    expect(r).toMatchObject({ grupo_total: 0, medir_em: expect.stringContaining("2026-03-23T15:00:00") });
    expect((await avaliar(ctx, { indicador: "clientes_aguardando", dias: 3 })).avaliacao_id).toBe(r.avaliacao_id);
  });
});

describe("detectores", () => {
  const AGORA = "2026-03-18T18:00:00.000Z";
  async function rotina(e: Empresa, evento: EventoDeRotina, parametros: Record<string, unknown> = {}, max_alvos = 20) {
    const id = await gravar("trabalhadores_rotinas", {
      organization_id: e.org, trabalhador_id: e.trabalhador, titulo: "Rotina fictícia", pedido: "Cuide disto", criada_por: e.autor,
      gatilho: "evento", evento, parametros: JSON.stringify(parametros), max_alvos, created_at: "2026-03-17T12:00:00Z",
    });
    const detectar = (agora = AGORA) =>
      DETECTORES[evento]({ admin: db, orgId: e.org, rotinaId: id, parametros: parametros as Record<string, number>, limite: max_alvos, agora: new Date(agora) });
    /** Uma volta do relógio: detecta e dispara pela função do banco. */
    const volta = async (agora = AGORA) => {
      const achados = await detectar(agora);
      for (const d of achados) {
        await pool.query("select public.fn_trabalhadores_disparar($1, $2, $3, $4, $5)", [e.org, id, d.chave, JSON.stringify(d.vinculos), d.quantidade]);
      }
      return achados.map((d) => d.vinculos[0]?.alvo_id ?? null);
    };
    const encerrarTarefa = () => pool.query("update public.trabalhadores_tarefas set situacao = 'concluida' where rotina_id = $1", [id]);
    return { id, detectar, volta, encerrarTarefa };
  }
  const parado = (p: Pessoa, em: string) =>
    pool.query("update public.crm_leads set created_at = '2026-01-01', last_activity_at = $2 where id = $1", [p.negocio, em]);

  it("negócio parado dispara uma vez por parada, não pelo efeito do próprio trabalhador, e só o elegível", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 4 }, () => pessoa(e.org)));
    const [a, recente, oculto, movido] = gente as [Pessoa, Pessoa, Pessoa, Pessoa];
    await parado(a, "2026-03-10T12:00:00Z");
    await parado(recente, "2026-03-16T12:00:00Z");
    await parado(oculto, "2026-03-10T12:00:00Z");
    await parado(movido, "2026-03-10T12:00:00Z");
    await tornarPessoal(oculto);
    await aplicada(e, await criar(e), [movido], "2026-03-10T12:00:10Z", { operacao: "negocios.mover" });
    const r = await rotina(e, "negocio_parado", { dias: 5 });
    expect(await r.volta()).toEqual([a.negocio]);
    expect(await r.volta()).toEqual([]);
    await r.encerrarTarefa();
    expect(await r.volta()).toEqual([]);
    expect(await linhas("select situacao, quantidade from public.trabalhadores_disparos where rotina_id = $1", [r.id])).toEqual([{ situacao: "criou", quantidade: 1 }]);
    // Alguém mexeu e parou de novo: é outro fato.
    await parado(a, "2026-03-19T12:00:00Z");
    expect(await r.volta("2026-03-25T12:00:00Z")).toEqual(expect.arrayContaining([a.negocio]));
  });

  it("o que não cabe na tarefa fica para a próxima, e tarefa em andamento não recebe alvo", async () => {
    const e = await abrirEmpresa();
    const gente = await Promise.all(Array.from({ length: 3 }, () => pessoa(e.org)));
    for (const p of gente) await parado(p, "2026-03-10T12:00:00Z");
    const r = await rotina(e, "negocio_parado", { dias: 5 }, 2);
    const primeiros = await r.volta();
    expect(primeiros).toHaveLength(2);
    expect(await r.volta()).toEqual([]);
    await pool.query("update public.trabalhadores_tarefas set situacao = 'em_execucao' where rotina_id = $1", [r.id]);
    expect(await r.volta()).toEqual([]);
    await r.encerrarTarefa();
    expect(new Set([...primeiros, ...(await r.volta())])).toEqual(new Set(gente.map((p) => p.negocio)));
  });

  it("cliente aguardando segue a espera: nova espera, novo disparo", async () => {
    const e = await abrirEmpresa();
    const [p, oculto] = [await pessoa(e.org), await pessoa(e.org)];
    const espera = (x: Pessoa, em: string, resposta: string | null = null) =>
      pool.query("update public.conversations set last_inbound_at = $2, last_outbound_at = $3, awaiting_since = $2 where id = $1", [x.conversa, em, resposta]);
    await espera(p, "2026-03-18T16:00:00Z");
    await espera(oculto, "2026-03-18T16:00:00Z");
    await tornarPessoal(oculto);
    const r = await rotina(e, "cliente_aguardando", { minutos: 60 });
    expect(await r.volta("2026-03-18T16:59:00Z")).toEqual([]);
    expect(await r.volta()).toEqual([p.conversa]);
    expect(await r.volta()).toEqual([]);
    await r.encerrarTarefa();
    await espera(p, "2026-03-18T19:00:00Z", "2026-03-18T18:30:00Z");
    expect(await r.volta("2026-03-18T20:01:00Z")).toEqual([p.conversa]);
  });

  it("cliente aguardando sem número próprio segue a espera longa da empresa e do canal", async () => {
    const e = await abrirEmpresa();
    const [a, b] = [await pessoa(e.org), await pessoa(e.org)];
    for (const p of [a, b]) await pool.query("update public.conversations set last_inbound_at = '2026-03-18T17:20:00Z' where id = $1", [p.conversa]);
    const r = await rotina(e, "cliente_aguardando");
    expect(await r.detectar()).toEqual([]);
    await pool.query("update public.organizations set settings = jsonb_set(settings, '{trabalhadores,espera_longa_por_canal}', $2::jsonb) where id = $1", [e.org, JSON.stringify({ [a.canal]: 30 })]);
    expect(await r.volta()).toEqual([a.conversa]);
  });

  it.each(["canal_id", "pipeline_id"] as const)("limitada por %s, a rotina só acha o que é dela, e o de fora não ocupa vaga", async (limite) => {
    const e = await abrirEmpresa();
    const [fora, dentro] = [await pessoa(e.org), await pessoa(e.org)];
    const alvo = limite === "canal_id" ? dentro.canal : await valor<string>("select pipeline_id from public.crm_leads where id = $1", [dentro.negocio]);
    await parado(fora, "2026-03-01T12:00:00Z");
    await parado(dentro, "2026-03-10T12:00:00Z");
    for (const p of [fora, dentro]) {
      await pool.query("update public.conversations set last_inbound_at = '2026-03-18T12:00:00Z' where id = $1", [p.conversa]);
      await horario(e, p, "2026-03-18T12:00:00Z", { status: "no_show", updated_at: "2026-03-18T13:00:00Z" });
    }
    for (const [evento, parametros, achado] of [
      ["negocio_parado", { dias: 5 }, dentro.negocio], ["cliente_aguardando", {}, dentro.conversa], ["falta_na_agenda", {}, dentro.contato],
    ] as const) {
      const r = await rotina(e, evento, { ...parametros, [limite]: alvo }, 1);
      expect([evento, (await r.detectar()).map((d) => d.vinculos[0]?.alvo_id)]).toEqual([evento, [achado]]);
    }
  });

  it("falta, versão publicada e resposta fora do conhecimento: só o que aconteceu depois da rotina, uma vez", async () => {
    const e = await abrirEmpresa();
    const outra = await abrirEmpresa();
    const [p, oculto, alheio] = [await pessoa(e.org), await pessoa(e.org), await pessoa(outra.org)];
    const falta = await rotina(e, "falta_na_agenda");
    for (const [empresa, x] of [[e, p], [e, oculto], [outra, alheio]] as const) {
      await horario(empresa, x, "2026-03-18T12:00:00Z", { status: "no_show", updated_at: "2026-03-18T13:00:00Z" });
    }
    await horario(e, p, "2026-03-16T12:00:00Z", { status: "no_show", updated_at: "2026-03-16T13:00:00Z" });
    await tornarPessoal(oculto);
    expect(await falta.volta()).toEqual([p.contato]);
    expect(await falta.volta()).toEqual([]);

    const fora = await rotina(e, "resposta_fora_do_conhecimento");
    await passar(e, p, "2026-03-18T14:00:00Z", "low_confidence");
    await passar(e, p, "2026-03-18T15:00:00Z", "low_confidence");
    await passar(e, p, "2026-03-18T15:30:00Z", "requested_human");
    await passar(e, oculto, "2026-03-18T14:00:00Z", "low_confidence");
    expect(await fora.volta()).toEqual([p.conversa]);
    await fora.encerrarTarefa();
    // 22h e 1h UTC do dia 19 são o mesmo dia 18 em São Paulo; 4h UTC já é o dia 19.
    await passar(e, p, "2026-03-19T01:00:00Z", "low_confidence");
    expect(await fora.volta("2026-03-19T01:05:00Z")).toEqual([]);
    await passar(e, p, "2026-03-19T04:00:00Z", "low_confidence");
    expect(await fora.volta("2026-03-19T04:05:00Z")).toEqual([p.conversa]);
  });

  it("busca da IA que não achou nada também conta como resposta fora do conhecimento; a que achou, não", async () => {
    const e = await abrirEmpresa();
    const r = await rotina(e, "resposta_fora_do_conhecimento");
    const [semNada, comResultado] = [await pessoa(e.org), await pessoa(e.org)];
    for (const [p, hits] of [[semNada, 0], [comResultado, 2]] as const) {
      const job = await valor<string>("select gen_random_uuid()");
      await gravar("agent_turn_traces", { organization_id: e.org, job_id: job, conversation_id: p.conversa, status: "completed" });
      await gravar("knowledge_searches", { organization_id: e.org, job_id: job, hits, threshold: 0.5, created_at: "2026-03-18T14:00:00Z" });
    }
    expect(await r.volta()).toEqual([semNada.conversa]);
    expect(await r.volta()).toEqual([]);
  });

  it("orçamento sem resposta exige o módulo ligado e silêncio do cliente", async () => {
    const e = await abrirEmpresa();
    const [calado, respondeu] = [await pessoa(e.org), await pessoa(e.org)];
    const r = await rotina(e, "orcamento_sem_resposta", { dias: 3 });
    expect(await r.volta()).toEqual([]);
    await pool.query("insert into public.platform_config (chave, valor) values ('MODULO_PROPOSTAS', 'ligado') on conflict (chave) do update set valor = excluded.valor");
    for (const p of [calado, respondeu]) {
      await gravar("crm_proposals", {
        organization_id: e.org, lead_id: p.negocio, contact_id: p.contato, status: "enviada", titulo: "Orçamento fictício", sent_at: "2026-03-14T12:00:00Z",
      });
    }
    await pool.query("update public.conversations set last_inbound_at = '2026-03-15T12:00:00Z' where id = $1", [respondeu.conversa]);
    expect(await r.volta()).toEqual([calado.negocio]);
    expect(await r.volta()).toEqual([]);
  });

  it("a semana só dispara com base suficiente, no sentido certo e uma vez", async () => {
    const e = await abrirEmpresa();
    // Semana de 9 a 15 de março contra a de 2 a 8, no fuso da empresa.
    await encher(e, 20, "2026-03-04T12:00:00Z");
    const gente = await linhas<Pessoa>("select id as conversa, contact_id as contato, channel_session_id as canal from public.conversations where organization_id = $1", [e.org]);
    const r = await rotina(e, "aumento_de_transferencias", { percentual: 20 });
    for (const [i, p] of gente.entries()) {
      if (i < 4) await passar(e, p, "2026-03-05T12:00:00Z");
      if (i < 10) await passar(e, p, "2026-03-12T12:00:00Z");
      if (i < 19) await falar(e, p, "2026-03-12T11:00:00Z");
    }
    expect(await r.volta()).toEqual([]); // 19 atendimentos: base pequena
    await falar(e, gente[19]!, "2026-03-12T11:00:00Z");
    expect(await r.volta("2026-03-18T19:30:00.000Z")).toEqual([null]);
    expect(await r.volta("2026-03-18T20:30:00.000Z")).toEqual([]);
  });

  it("queda de conversão dispara quando a semana fecha pior, e não quando fecha melhor", async () => {
    // Na semana anterior todos ganharam; nesta, metade. E o contrário na outra empresa.
    for (const [antes, depois, esperado] of [[10, 5, [null]], [5, 10, []]] as const) {
      const e = await abrirEmpresa();
      const gente = await Promise.all(Array.from({ length: 20 }, () => pessoa(e.org)));
      for (const [i, p] of gente.entries()) {
        const daAnterior = i < 10;
        await fechar(p.negocio, i % 10 < (daAnterior ? antes : depois) ? "won" : "lost", daAnterior ? "2026-03-05T12:00:00Z" : "2026-03-12T12:00:00Z");
      }
      const r = await rotina(e, "queda_de_conversao", { percentual: 20 });
      expect(await r.volta()).toEqual(esperado);
      expect(await r.volta()).toEqual([]);
    }
  });

  it("versão publicada por proposta de trabalhador não dispara a rotina de versão", async () => {
    const e = await abrirEmpresa();
    const r = await rotina(e, "versao_publicada");
    const deGente = await publicarVersao(e, "2026-03-18T12:00:00Z");
    const nossa = await publicarVersao(e, "2026-03-18T12:00:00Z");
    const proposta = await aplicada(e, await criar(e), [], AGORA, { operacao: "agente.alterar" });
    await gravar("trabalhadores_itens", {
      organization_id: e.org, proposta_id: proposta, ordem: 1, alvo_tipo: "agente", alvo_id: nossa.agente, acao: "alterar", situacao: "aplicado",
      aplicado_em: "2026-03-18T12:00:20Z", recibo: JSON.stringify({ alvo_tipo: "agente", alvo_id: nossa.agente, detalhe: { versao_id: nossa.versao } }),
    });
    expect((await r.detectar()).map((d) => d.vinculos)).toEqual([[{ tipo: "versao_de_agente", alvo_id: deGente.versao }]]);
  });

  it("rascunho ajustado por trabalhador e publicado por uma pessoa dispara a rotina, mesmo logo depois", async () => {
    const e = await abrirEmpresa();
    const r = await rotina(e, "versao_publicada");
    const v = await publicarVersao(e, "2026-03-18T12:00:00Z");
    const proposta = await aplicada(e, await criar(e), [], AGORA, { operacao: "agente.alterar" });
    await gravar("trabalhadores_itens", {
      organization_id: e.org, proposta_id: proposta, ordem: 1, alvo_tipo: "agente", alvo_id: v.agente, acao: "alterar", situacao: "aplicado",
      aplicado_em: "2026-03-18T11:59:00Z", recibo: JSON.stringify({ alvo_tipo: "agente", alvo_id: v.agente, detalhe: { rascunho_id: v.versao } }),
    });
    expect((await r.detectar()).map((d) => d.vinculos)).toEqual([[{ tipo: "versao_de_agente", alvo_id: v.versao }]]);
  });
});

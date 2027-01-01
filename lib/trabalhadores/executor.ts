import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { audit } from "@/lib/audit";
import { logger } from "@/lib/logger";

import {
  MODALIDADES,
  PROGRAMAS,
  type encerrarSchema,
  type Modalidade,
  type MotivoDeEncerramento,
  type Programa,
  type sinalSchema,
  type TrabalhoDoExecutor,
  type UsoDoExecutor,
} from "./contratos";
import { instrucoesDoTrabalho, pedidoDoTrabalho, type Trabalho } from "./executor-instrucoes";
import { acertarPendente } from "./executor-repasse";
import { chamar, ler } from "./modulo";
import { fusoDaEmpresa } from "./modulo-configuracao";
import { ferramentasDaExecucao } from "./perfis";
import { emitirTokenDaExecucao, ErroDoToken } from "./token";

export const reivindicarSchema = z.strictObject({ programa: z.enum(PROGRAMAS), modalidade: z.enum(MODALIDADES) });

/** Quando ninguém escolheu o modelo. Com chave o gasto é cobrado, então o padrão é explícito e tem preço. */
export const MODELO_PADRAO: Record<Exclude<Programa, "simulado">, string> = {
  claude_code: "claude-sonnet-5-6",
  codex: "gpt-6.1-terra",
};

interface Reivindicado extends Trabalho {
  organization_id: string;
  execucao_id: string;
  tarefa_id: string;
  posse_id: string;
  prazo_em: string;
  programa: Programa;
  modalidade: Modalidade;
  modelo: string | null;
  conta_id: string | null;
  autor: string;
  papel: "manager" | "admin";
  ferramentas_da_equipe: string[] | null;
  ferramentas_da_tarefa: string[] | null;
}

/** `teto_de_acessos`: quem conclui é o servidor, e a pessoa resolve liberando um acesso em Integrações. */
type Motivo = MotivoDeEncerramento | "teto_de_acessos" | null;

const encerrar = (admin: SupabaseClient, e: { execucao_id: string; posse_id: string }, motivo: Motivo, uso: UsoDoExecutor | null = null) =>
  chamar<string>(admin, "fn_trabalhadores_encerrar", { p_execucao: e.execucao_id, p_posse: e.posse_id, p_motivo: motivo, p_uso: uso });

/** Turno de cliente parado há mais de um minuto é fila; há mais de meia hora é outro defeito, e não segura os trabalhadores. */
const ATRASO_MINIMO_MS = 60_000;
const ATRASO_MAXIMO_MS = 30 * 60_000;

/** O servidor é o mesmo do atendimento: com cliente esperando resposta, trabalho novo não começa. */
async function atendimentoOcupado(admin: SupabaseClient): Promise<boolean> {
  const agora = Date.now();
  const atrasados = await ler<unknown[]>(
    admin
      .from("job_queue")
      .select("id")
      .eq("status", "pending")
      .eq("kind", "inbound_turn")
      .lte("run_after", new Date(agora - ATRASO_MINIMO_MS).toISOString())
      .gte("run_after", new Date(agora - ATRASO_MAXIMO_MS).toISOString())
      .limit(1),
    "job_queue",
  );
  return atrasados.length > 0;
}

/** Login de uma pessoa só trabalha para ela. Conferido aqui porque o trabalhador pode ter mudado depois do pedido. */
async function contaDoAutor(admin: SupabaseClient, r: Reivindicado): Promise<{ resumo: string | null } | null> {
  if (r.modalidade !== "conta") return { resumo: null };
  const conta = await ler<{ titular: string; resumo: string | null } | null>(
    admin
      .from("trabalhadores_contas")
      .select("titular, resumo")
      .eq("organization_id", r.organization_id)
      .eq("id", r.conta_id)
      .maybeSingle(),
    "trabalhadores_contas",
  );
  return conta?.titular === r.autor ? conta : null;
}

/** O que já nasceu sem poder rodar não pode prender a vaga: cada recusa encerra e tenta o próximo. */
const TENTATIVAS = 5;

export async function reivindicar(
  admin: SupabaseClient,
  { programa, modalidade }: z.output<typeof reivindicarSchema>,
  requestId: string,
): Promise<TrabalhoDoExecutor | null> {
  if (await atendimentoOcupado(admin)) {
    await chamar(admin, "fn_trabalhadores_atendimento_primeiro", { p_programa: programa, p_modalidade: modalidade });
    return null;
  }
  for (let i = 0; i < TENTATIVAS; i += 1) {
    const r = await chamar<Reivindicado | null>(admin, "fn_trabalhadores_reivindicar", {
      p_programa: programa,
      p_modalidade: modalidade,
    });
    if (!r) return null;
    try {
      const trabalho = await preparar(admin, r, requestId);
      if (trabalho) return trabalho;
    } catch (erro) {
      // A vaga é uma só na instalação: erro nosso não pode deixá-la presa até o prazo.
      await encerrar(admin, r, "executor_caiu");
      throw erro;
    }
  }
  return null;
}

async function preparar(admin: SupabaseClient, r: Reivindicado, requestId: string): Promise<TrabalhoDoExecutor | null> {
  const orgId = r.organization_id;
  const conta = await contaDoAutor(admin, r);
  if (!conta) {
    await encerrar(admin, r, "sem_permissao");
    return null;
  }
  let modelo = r.modelo;
  if (r.modalidade === "chave" && !modelo && r.programa !== "simulado") {
    modelo = MODELO_PADRAO[r.programa];
    await ler(
      admin
        .from("trabalhadores_execucoes")
        .update({ modelo })
        .eq("organization_id", orgId)
        .eq("id", r.execucao_id)
        .eq("posse_id", r.posse_id),
      "trabalhadores_execucoes",
    );
  }
  let acesso: Awaited<ReturnType<typeof emitirTokenDaExecucao>>;
  try {
    acesso = await emitirTokenDaExecucao(admin as Parameters<typeof emitirTokenDaExecucao>[0], {
      orgId,
      execucaoId: r.execucao_id,
      posseId: r.posse_id,
      autor: r.autor,
      papel: r.papel,
      prazoEm: r.prazo_em,
      funcoes: r.funcoes,
      autonomia: r.autonomia,
      ferramentas: ferramentasDaExecucao(r.funcoes, r.ferramentas_da_equipe, r.ferramentas_da_tarefa),
    });
  } catch (erro) {
    if (!(erro instanceof ErroDoToken)) throw erro;
    logger.warn("[trabalhadores.executor] a execução ficou sem acesso", {
      request_id: requestId,
      organization_id: orgId,
      execucao_id: r.execucao_id,
      motivo: erro.codigo,
    });
    // Com a posse perdida, o acesso já foi revogado por quem o emitiu e este encerramento não muda nada.
    await encerrar(admin, r, erro.codigo === "teto_de_acessos" ? "teto_de_acessos" : "sem_permissao");
    return null;
  }
  auditar("trabalhadores.run_started", orgId, r.execucao_id, requestId, { programa: r.programa, modalidade: r.modalidade, tentativa: r.tentativa });
  return {
    protocolo: 1,
    execucao_id: r.execucao_id,
    posse_id: r.posse_id,
    tentativa: r.tentativa,
    prazo_em: r.prazo_em,
    programa: r.programa,
    modalidade: r.modalidade,
    modelo,
    token: acesso.token,
    instrucoes: instrucoesDoTrabalho(r),
    pedido: pedidoDoTrabalho(r, await fusoDaEmpresa(admin, orgId)),
    ferramentas: acesso.ferramentas,
    ponto: r.ponto,
    conta_resumo: conta.resumo,
  };
}

/**
 * O consumo que vale. Com chave, quem conta é o repasse do servidor; com a conta da pessoa não existe
 * cobrança, e o custo que o programa estima não é gasto.
 */
async function usoQueVale(
  admin: SupabaseClient,
  e: { execucao_id: string; posse_id: string; uso?: UsoDoExecutor },
): Promise<{ orgId: string; tarefaId: string; uso: UsoDoExecutor | null } | null> {
  const linha = await ler<{ organization_id: string; tarefa_id: string; modalidade: Modalidade } | null>(
    admin.from("trabalhadores_execucoes").select("organization_id, tarefa_id, modalidade").eq("id", e.execucao_id).eq("posse_id", e.posse_id).maybeSingle(),
    "trabalhadores_execucoes",
  );
  if (!linha) return null;
  const uso = !e.uso || linha.modalidade === "chave" ? null : { ...e.uso, custo_microdolares: null };
  return { orgId: linha.organization_id, tarefaId: linha.tarefa_id, uso };
}

export async function receberSinal(admin: SupabaseClient, e: z.output<typeof sinalSchema>): Promise<"continue" | "pare"> {
  const dela = await usoQueVale(admin, e);
  if (!dela) return "pare";
  return chamar(admin, "fn_trabalhadores_sinal", { p_execucao: e.execucao_id, p_posse: e.posse_id, p_uso: dela.uso });
}

/** A fila desiste em sete dias: uma volta mais longe que isto, ou no passado, vale como hora desconhecida. */
const LIMITE_MAIS_LONGO_MS = 6 * 86_400_000;

/** Antes de encerrar: é por esta hora que o banco decide se a tarefa espera. Só a posse atual, e só enquanto ela roda. */
async function segurarConta(admin: SupabaseClient, orgId: string, e: { execucao_id: string; posse_id: string }, ate: string): Promise<void> {
  const falta = Date.parse(ate) - Date.now();
  if (falta <= 0 || falta > LIMITE_MAIS_LONGO_MS) return;
  const rodando = await ler<{ conta_id: string | null } | null>(
    admin
      .from("trabalhadores_execucoes").select("conta_id")
      .eq("organization_id", orgId).eq("id", e.execucao_id).eq("posse_id", e.posse_id).eq("modalidade", "conta").eq("situacao", "rodando")
      .maybeSingle(),
    "trabalhadores_execucoes",
  );
  if (!rodando?.conta_id) return;
  await ler(
    admin.from("trabalhadores_contas").update({ limite_ate: ate }).eq("organization_id", orgId).eq("id", rodando.conta_id),
    "trabalhadores_contas",
  );
}

/** Uma vez por execução: quando a resposta se perde na rede, o porteiro repete o encerramento. */
async function guardarCausa(
  admin: SupabaseClient,
  dela: { orgId: string; tarefaId: string },
  e: z.output<typeof encerrarSchema>,
): Promise<void> {
  // Quem diz por que terminou é o que ficou gravado: o prazo pode ter vencido antes de o aviso chegar.
  const { motivo_falha } = await ler<{ motivo_falha: string | null }>(
    admin.from("trabalhadores_execucoes").select("motivo_falha").eq("organization_id", dela.orgId).eq("id", e.execucao_id).single(),
    "trabalhadores_execucoes",
  );
  if (motivo_falha !== "erro_do_programa") return;
  const guardadas = await ler<unknown[]>(
    admin.from("trabalhadores_eventos").select("id").eq("organization_id", dela.orgId).eq("execucao_id", e.execucao_id).eq("tipo", "aviso").limit(1),
    "trabalhadores_eventos",
  );
  if (guardadas.length > 0) return;
  await chamar(admin, "fn_trabalhadores_evento", {
    p_org: dela.orgId, p_tarefa: dela.tarefaId, p_execucao: e.execucao_id, p_tipo: "aviso", p_ator: "servidor", p_ator_id: null,
    p_dados: { motivo: e.causa, numero: e.numero },
  });
}

export async function receberFim(admin: SupabaseClient, e: z.output<typeof encerrarSchema>, requestId: string): Promise<string> {
  const dela = await usoQueVale(admin, e);
  if (!dela) return "posse_perdida";
  await acertarPendente(e.execucao_id).catch((erro: unknown) =>
    logger.error("[trabalhadores.executor] a execução termina com o consumo reservado", {
      request_id: requestId, execucao_id: e.execucao_id, error: erro instanceof Error ? erro.message.slice(0, 300) : "desconhecido",
    }),
  );
  if (e.motivo === "limite_do_plano" && e.limite_ate) await segurarConta(admin, dela.orgId, e, e.limite_ate);
  const situacao = await encerrar(admin, e, e.motivo, dela.uso);
  if (situacao === "falhou" && e.motivo === "erro_do_programa" && e.causa) {
    // A execução já terminou: sem a causa, a tela mostra o motivo genérico.
    await guardarCausa(admin, dela, e).catch((erro: unknown) =>
      logger.error("[trabalhadores.executor] a causa da falha não foi guardada", {
        request_id: requestId, execucao_id: e.execucao_id, error: erro instanceof Error ? erro.message.slice(0, 300) : "desconhecido",
      }),
    );
  }
  auditar("trabalhadores.run_finished", dela.orgId, e.execucao_id, requestId, { situacao, motivo: e.motivo, causa: e.causa, numero: e.numero });
  return situacao;
}

function auditar(
  action: "trabalhadores.run_started" | "trabalhadores.run_finished",
  organizationId: string,
  execucaoId: string,
  requestId: string,
  metadata: Record<string, unknown>,
): void {
  void audit({ action, organizationId, bypassedRls: true, resourceType: "trabalhadores_execucao", resourceId: execucaoId, requestId, metadata });
}

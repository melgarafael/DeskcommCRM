import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import { conferirCodigo } from "./contas-codigo";
import type { EstadoDoExecutor, Modalidade, Programa, SituacaoDaConta } from "./contratos";
import { chamar, ErroDeTrabalhador, ler } from "./modulo";
import type { ConectarConta, ContaConectada, ContasEExecutor, EstadoDoPrograma, FaltaParaComecar } from "./respostas";
import { referencia } from "./tarefas";

/** O executor avisa a cada minuto: três avisos perdidos é servidor fora. */
const SILENCIO_MS = 3 * 60_000;

/** O servidor é de todas as empresas, o login não: sem ligação com esta, a situação e a validade dele não saem. */
export async function estadoDosExecutores(admin: SupabaseClient, orgId: string, agora = new Date()): Promise<EstadoDoPrograma[]> {
  const [linhas, contas] = await Promise.all([
    ler<Array<Omit<EstadoDoPrograma, "respondendo"> & { conta_sessao: string | null }>>(
      admin
        .from("trabalhadores_executores")
        .select("programa, modalidade, saudavel, visto_em, versao_do_programa, conta, conta_valida_ate, conta_sessao")
        .order("programa", { ascending: true }),
      "trabalhadores_executores",
    ),
    contasDaEmpresa(admin, orgId),
  ]);
  return linhas.map(({ conta_sessao, ...l }) => {
    const dela = contas.filter((c) => c.programa === l.programa && c.modalidade === l.modalidade);
    return {
      ...l,
      // Ligada numa entrada que não é mais a do servidor: nada roda nela até a pessoa pôr o código de novo.
      ...(dela.some((c) => c.sessao === conta_sessao) ? {} : { conta: dela.length > 0 ? ("vencida" as const) : null, conta_valida_ate: null }),
      respondendo: l.visto_em !== null && agora.getTime() - Date.parse(l.visto_em) < SILENCIO_MS,
    };
  });
}

export interface LinhaDeConta {
  id: string;
  titular: string;
  programa: Programa;
  modalidade: Modalidade;
  credential_id: string | null;
  situacao: SituacaoDaConta;
  conectada_em: string | null;
  valida_ate: string | null;
  situacao_em: string;
  sessao: string | null;
  limite_ate: string | null;
}

/** As que valem para alguma coisa: desconectada é histórico, e reaparece quando a pessoa conecta de novo. */
export function contasDaEmpresa(admin: SupabaseClient, orgId: string): Promise<LinhaDeConta[]> {
  return ler<LinhaDeConta[]>(
    admin
      .from("trabalhadores_contas")
      .select("id, titular, programa, modalidade, credential_id, situacao, conectada_em, valida_ate, situacao_em, sessao, limite_ate")
      .eq("organization_id", orgId)
      .neq("situacao", "desconectada")
      .order("conectada_em", { ascending: true }),
    "trabalhadores_contas",
  );
}

/** `ate`: quando a conta de `titular` volta. Só serve à tarefa pedida por ele: a de outra pessoa não roda nela. */
type Falta = { falta: FaltaParaComecar; ate: string | null; titular: string | null };

/**
 * O que falta para cada trabalhador pegar uma tarefa da fila; quem não aparece no mapa está pronto. As condições
 * são as de `fn_trabalhadores_reivindicar`, que não diz nada de quem ela deixa de fora.
 */
export async function oQueFaltaParaComecar(admin: SupabaseClient, orgId: string, trabalhadores: string[]): Promise<Map<string, Falta>> {
  const faltas = new Map<string, Falta>();
  if (trabalhadores.length === 0) return faltas;
  const [equipe, contas, executores] = await Promise.all([
    ler<Array<{ id: string; situacao: string; arquivado_em: string | null; programa: Programa; modalidade: Modalidade; conta_id: string | null }>>(
      admin.from("trabalhadores_equipe").select("id, situacao, arquivado_em, programa, modalidade, conta_id").eq("organization_id", orgId).in("id", trabalhadores),
      "trabalhadores_equipe",
    ),
    contasDaEmpresa(admin, orgId),
    estadoDosExecutores(admin, orgId),
  ]);
  for (const q of equipe) {
    const programa = executores.find((e) => e.programa === q.programa && e.modalidade === q.modalidade);
    const dele = contas.filter(
      (c) => c.programa === q.programa && c.modalidade === q.modalidade && (q.conta_id === null || c.id === q.conta_id || c.modalidade === "conta"),
    );
    const noLimite = (c: LinhaDeConta) => c.limite_ate !== null && Date.parse(c.limite_ate) > Date.now();
    const limitada = dele.find((c) => c.situacao === "limite_atingido" || (c.situacao === "conectada" && noLimite(c)));
    const pronta = dele.some(
      (c) =>
        c.situacao === "conectada" &&
        !noLimite(c) &&
        (c.valida_ate === null || Date.parse(c.valida_ate) > Date.now()) &&
        // Na conta, a entrada do servidor também precisa ser a que a pessoa ligou.
        (c.modalidade === "conta" ? programa?.conta === "conectada" : c.credential_id !== null),
    );
    const falta: FaltaParaComecar | null = q.arquivado_em
      ? "sem_trabalhador"
      : q.situacao !== "ativo"
        ? "trabalhador_pausado"
        : !programa?.respondendo || !programa.saudavel
          ? "programa_parado"
          : q.modalidade === "simulada" || pronta
            ? null
            : limitada
              ? "limite_da_conta"
              : "sem_conta";
    if (falta) faltas.set(q.id, { falta, ate: falta === "limite_da_conta" && limitada && noLimite(limitada) ? limitada.limite_ate : null, titular: limitada?.titular ?? null });
  }
  return faltas;
}

const PROGRAMA_DA_CHAVE = { anthropic: "claude_code", openai: "codex" } as const satisfies Record<string, Programa>;
export type FornecedorDaChave = keyof typeof PROGRAMA_DA_CHAVE;

/** Só chave do endereço oficial, ativa e já conferida: o repasse não conhece outro destino. */
function chavesUtilizaveis(admin: SupabaseClient, orgId: string): Promise<Array<{ id: string; provider: FornecedorDaChave; label: string }>> {
  return ler(
    admin
      .from("ai_provider_credentials")
      .select("id, provider, label")
      .eq("organization_id", orgId)
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .in("provider", Object.keys(PROGRAMA_DA_CHAVE))
      .order("created_at", { ascending: true }),
    "ai_provider_credentials",
  );
}

export async function contasEExecutor(admin: SupabaseClient, orgId: string, eu: string, administro: boolean): Promise<ContasEExecutor> {
  const [contas, executores, chaves, equipe] = await Promise.all([
    contasDaEmpresa(admin, orgId),
    estadoDosExecutores(admin, orgId),
    chavesUtilizaveis(admin, orgId),
    ler<Array<{ programa: Programa; modalidade: Modalidade; conta_id: string | null }>>(
      admin.from("trabalhadores_equipe").select("programa, modalidade, conta_id").eq("organization_id", orgId).is("arquivado_em", null),
      "trabalhadores_equipe",
    ),
  ]);
  const pessoas = await nomesDosAtendentesCom(admin, orgId, contas.map((c) => c.titular));
  return {
    contas: contas.map(
      ({ titular, situacao_em: _em, sessao: _sessao, credential_id: _chave, limite_ate: _limite, ...c }): ContaConectada => ({
        ...c,
        titular: referencia(titular, pessoas)!,
        minha: titular === eu,
        posso_desconectar: administro || titular === eu,
        // A conta é uma só por programa: quem a usa para com ela, mesmo escolhido na conta de outra pessoa.
        trabalhadores: equipe.filter(
          (q) =>
            q.conta_id === c.id || ((q.conta_id === null || c.modalidade === "conta") && q.programa === c.programa && q.modalidade === c.modalidade),
        ).length,
      }),
    ),
    executores,
    chaves: chaves.map((c) => ({ id: c.id, fornecedor: c.provider, rotulo: c.label })),
  };
}

/**
 * A entrada na conta é de quem a ligou primeiro, para sempre: para outra pessoa usar o programa, ela entra
 * no servidor com a conta dela. A ligação que era de uma entrada anterior não vale mais nada, e sai do caminho.
 */
async function assumirLogin(admin: SupabaseClient, orgId: string, titular: string, programa: Programa, sessao: string, requestId: string): Promise<void> {
  await ler(
    admin
      .from("trabalhadores_executores")
      .update({ conta_dono: titular })
      .eq("programa", programa)
      .eq("modalidade", "conta")
      .eq("conta_sessao", sessao)
      .is("conta_dono", null),
    "trabalhadores_executores",
  );
  const agora = await ler<{ conta_dono: string | null } | null>(
    admin
      .from("trabalhadores_executores")
      .select("conta_dono")
      .eq("programa", programa)
      .eq("modalidade", "conta")
      .eq("conta_sessao", sessao)
      .maybeSingle(),
    "trabalhadores_executores",
  );
  if (agora?.conta_dono !== titular) throw new ErroDeTrabalhador("conta_ja_ligada");
  const ligada = await contaLigada(admin, programa);
  if (!ligada || ligada.sessao === sessao || (ligada.organization_id === orgId && ligada.titular === titular)) return;
  await soltarConta(admin, ligada, "cancelada_pela_pessoa");
  auditarSaida(ligada, "outra_entrada", requestId);
}

export async function conectarConta(admin: SupabaseClient, orgId: string, titular: string, pedido: ConectarConta, requestId: string): Promise<string> {
  const { programa, modalidade } = pedido;
  if ((programa === "simulado") !== (modalidade === "simulada")) throw new ErroDeTrabalhador("combinacao_invalida");
  let resumo: string | null = null;
  let valida_ate: string | null = null;
  let sessao: string | null = null;
  if (modalidade === "chave") {
    const chave = (await chavesUtilizaveis(admin, orgId)).find((c) => c.id === pedido.credential_id);
    if (!chave || PROGRAMA_DA_CHAVE[chave.provider] !== programa) throw new ErroDeTrabalhador("chave_indisponivel");
  } else {
    const no_servidor = await ler<{
      conta: SituacaoDaConta | null;
      conta_resumo: string | null;
      conta_sessao: string | null;
      conta_valida_ate: string | null;
      visto_em: string | null;
    } | null>(
      admin
        .from("trabalhadores_executores")
        .select("conta, conta_resumo, conta_sessao, conta_valida_ate, visto_em")
        .eq("programa", programa)
        .eq("modalidade", modalidade)
        .maybeSingle(),
      "trabalhadores_executores",
    );
    sessao = no_servidor?.conta_sessao ?? null;
    // Antes de qualquer outra resposta: sem o código, ela não diz nem se há alguém conectado lá.
    if (modalidade === "conta") await conferirCodigo(orgId, titular, programa, pedido.codigo, sessao);
    const respondendo = no_servidor?.visto_em && Date.now() - Date.parse(no_servidor.visto_em) < SILENCIO_MS;
    // O Codex só diz de quem é o login depois do primeiro trabalho: até lá o resumo fica vazio.
    if (!respondendo || (modalidade === "conta" && no_servidor.conta !== "conectada")) {
      throw new ErroDeTrabalhador("conta_sem_login");
    }
    resumo = no_servidor.conta_resumo;
    valida_ate = no_servidor.conta_valida_ate;
    if (sessao) await assumirLogin(admin, orgId, titular, programa, sessao, requestId);
  }
  const agora = new Date().toISOString();
  const { data, error } = await admin
    .from("trabalhadores_contas")
    .upsert(
      {
        organization_id: orgId,
        titular,
        programa,
        modalidade,
        credential_id: pedido.credential_id ?? null,
        situacao: "conectada",
        resumo,
        sessao,
        limite_ate: null,
        conectada_em: agora,
        valida_ate,
        situacao_em: agora,
      },
      { onConflict: "organization_id,titular,programa,modalidade" },
    )
    .select("id")
    .single();
  // O login do servidor é um só: já está ligado a outra pessoa ou empresa.
  if (error?.code === "23505") throw new ErroDeTrabalhador("conta_ja_ligada");
  if (error) throw new Error(`trabalhadores_contas: ${error.message}`);
  return data.id as string;
}

type ContaLigada = Pick<LinhaDeConta, "id" | "titular" | "programa" | "modalidade" | "situacao" | "valida_ate" | "sessao"> & {
  organization_id: string;
  resumo: string | null;
};
const COLUNAS_DA_LIGADA = "organization_id, id, titular, programa, modalidade, situacao, valida_ate, sessao, resumo";

/** Sem empresa no filtro de propósito: o login é da instalação, e o índice só deixa uma ligação por programa. */
const contaLigada = (admin: SupabaseClient, programa: Programa): Promise<ContaLigada | null> =>
  ler(
    admin
      .from("trabalhadores_contas")
      .select(COLUNAS_DA_LIGADA)
      .eq("programa", programa)
      .eq("modalidade", "conta")
      .neq("situacao", "desconectada")
      .maybeSingle(),
    "trabalhadores_contas",
  );

/** O que estiver rodando com a conta para no próximo sinal. */
async function soltarConta(admin: SupabaseClient, c: ContaLigada, motivo: "cancelada_pela_pessoa" | "autor_sem_acesso"): Promise<void> {
  await ler(
    admin
      .from("trabalhadores_contas")
      .update({ situacao: "desconectada", credential_id: null, situacao_em: new Date().toISOString() })
      .eq("organization_id", c.organization_id)
      .eq("id", c.id),
    "trabalhadores_contas",
  );
  await ler(
    admin
      .from("trabalhadores_execucoes")
      .update({ situacao: "parando", motivo_falha: motivo })
      .eq("organization_id", c.organization_id)
      .eq("conta_id", c.id)
      .eq("situacao", "rodando"),
    "trabalhadores_execucoes",
  );
}

/** Quando quem desliga é o servidor. */
function auditarSaida(c: ContaLigada, motivo: "outra_entrada" | "perdeu_o_acesso", requestId: string): void {
  void audit({
    action: "trabalhadores.account_disconnected",
    organizationId: c.organization_id,
    bypassedRls: true,
    resourceType: "trabalhadores_conta",
    resourceId: c.id,
    requestId,
    metadata: { programa: c.programa, modalidade: c.modalidade, titular: c.titular, motivo },
  });
}

/** O titular, ou quem administra a empresa. Conectar em nome de outra pessoa não existe. */
export async function desconectarConta(
  admin: SupabaseClient,
  orgId: string,
  quem: { id: string; administra: boolean },
  id: string,
): Promise<{ programa: Programa; modalidade: Modalidade; titular: string; de_colega: boolean }> {
  const conta = await ler<ContaLigada | null>(
    admin.from("trabalhadores_contas").select(COLUNAS_DA_LIGADA).eq("organization_id", orgId).eq("id", id).maybeSingle(),
    "trabalhadores_contas",
  );
  if (!conta || (conta.titular !== quem.id && !quem.administra)) throw new ErroDeTrabalhador("nao_encontrado");
  await soltarConta(admin, conta, "cancelada_pela_pessoa");
  return { programa: conta.programa, modalidade: conta.modalidade, titular: conta.titular, de_colega: conta.titular !== quem.id };
}

/** Passo do relógio: quem perdeu o acesso à empresa perde a ligação. A chave de API é da empresa, e fica. */
export async function soltarContasSemAcesso(admin: SupabaseClient, requestId: string): Promise<number> {
  const ligadas = await ler<ContaLigada[]>(
    admin.from("trabalhadores_contas").select(COLUNAS_DA_LIGADA).eq("modalidade", "conta").neq("situacao", "desconectada"),
    "trabalhadores_contas",
  );
  let soltas = 0;
  for (const c of ligadas) {
    if (await chamar<boolean>(admin, "fn_trabalhadores_autor_vale", { p_org: c.organization_id, p_autor: c.titular })) continue;
    await soltarConta(admin, c, "autor_sem_acesso");
    auditarSaida(c, "perdeu_o_acesso", requestId);
    soltas += 1;
  }
  return soltas;
}

/**
 * O aviso do executor. A ligação só vale para a entrada que a pessoa confirmou com o código: saiu, venceu,
 * alguém entrou de novo, com qualquer conta, ou o servidor não diz qual é a entrada, ela espera. Conta diferente na mesma
 * entrada acaba com ela.
 */
export async function receberEstado(admin: SupabaseClient, e: EstadoDoExecutor): Promise<void> {
  const agora = new Date().toISOString();
  const { conta_sessao, ...aviso } = e;
  const [ligada, antes] =
    e.modalidade === "conta"
      ? await Promise.all([
          contaLigada(admin, e.programa),
          ler<{ conta_sessao: string | null } | null>(
            admin.from("trabalhadores_executores").select("conta_sessao").eq("programa", e.programa).eq("modalidade", "conta").maybeSingle(),
            "trabalhadores_executores",
          ),
        ])
      : [null, null];
  // Quem já usava a conta antes de existir a marca: o login que está lá é dessa pessoa, e só ela pode confirmar.
  const dono = !antes?.conta_sessao && ligada && !ligada.sessao ? ligada.titular : null;
  await ler(
    admin.from("trabalhadores_executores").upsert(
      // Sem login não há marca nova: a última fica, para a mesma entrada não trocar de dono.
      { ...aviso, visto_em: agora, ...(conta_sessao && conta_sessao !== antes?.conta_sessao ? { conta_sessao, conta_dono: dono } : {}) },
      { onConflict: "programa,modalidade" },
    ),
    "trabalhadores_executores",
  );
  if (!ligada) return;
  const mesmaEntrada = conta_sessao !== null && conta_sessao === ligada.sessao;
  const trocou = mesmaEntrada && e.conta_resumo !== null && ligada.resumo !== null && e.conta_resumo !== ligada.resumo;
  const situacao = trocou ? "desconectada" : !mesmaEntrada || e.conta === null || e.conta === "desconectada" ? "vencida" : e.conta;
  const daEntrada = mesmaEntrada && !trocou ? { resumo: ligada.resumo ?? e.conta_resumo, valida_ate: e.conta_valida_ate } : { resumo: ligada.resumo, valida_ate: ligada.valida_ate };
  if (situacao === ligada.situacao && daEntrada.valida_ate === ligada.valida_ate && daEntrada.resumo === ligada.resumo) return;
  await ler(
    admin
      .from("trabalhadores_contas")
      .update({ situacao, ...daEntrada, ...(situacao === ligada.situacao ? {} : { situacao_em: agora }) })
      .eq("organization_id", ligada.organization_id)
      .eq("id", ligada.id),
    "trabalhadores_contas",
  );
}

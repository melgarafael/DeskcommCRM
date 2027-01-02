/**
 * O cenário das specs dos Trabalhadores de IA: uma empresa fictícia só da spec e um executor de teste.
 *
 * O executor fala o protocolo de verdade (`/api/v1/trabalhadores/executor/*` e as ferramentas em
 * `/api/mcp`, com o token de cada execução). Só a parte que pensaria é roteirizada: nenhum fornecedor
 * de IA é chamado. A empresa nasce no banco porque cadastro de empresa não é o assunto destas specs.
 * `scripts/demonstracao-trabalhadores.ts` usa as mesmas peças para deixar um ambiente aberto.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";

import type { Autonomia, Funcao, TrabalhoDoExecutor } from "@/lib/trabalhadores/contratos";

import { carregarEnvLocal } from "../../../scripts/lib/env-de-teste";
import { expect, type Page } from "./test";

const env = carregarEnvLocal();
export const banco = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { autoRefreshToken: false, persistSession: false },
});
export const APP = env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3001";

type Linha = Record<string, unknown>;

/** Escreve e devolve as linhas; erro do banco para a spec na hora, com o nome da tabela. */
export async function gravar(tabela: string, linhas: Linha | Linha[]): Promise<Linha[]> {
  const { data, error } = await banco.from(tabela).insert(linhas).select();
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return data as Linha[];
}
export async function lerLinhas(tabela: string, org: string, colunas = "*", filtro: Linha = {}): Promise<Linha[]> {
  const { data, error } = await banco.from(tabela).select(colunas).eq("organization_id", org).match(filtro).limit(1000);
  if (error) throw new Error(`${tabela}: ${error.message}`);
  return data as unknown as Linha[];
}

export interface Cenario {
  org: string;
  usuario: string;
  email: string;
  senha: string;
}

async function criarUsuario(nome: string, sufixo: string) {
  const senha = `Local-${randomUUID()}!`;
  const email = `trabalhadores-${sufixo}@invariant.test`;
  const { data, error } = await banco.auth.admin.createUser({
    email,
    password: senha,
    email_confirm: true,
    user_metadata: { full_name: nome },
  });
  if (error || !data.user) throw error ?? new Error("usuário não criado");
  return { usuario: data.user.id, email, senha };
}

/** Outra pessoa da mesma empresa, para entrar no lugar de quem administra. */
export async function abrirPessoa(c: Cenario, papel: "manager" | "agent", nome: string): Promise<Cenario> {
  const pessoa = await criarUsuario(nome, `${papel}-${randomUUID().slice(0, 8)}`);
  await gravar("user_organizations", { organization_id: c.org, user_id: pessoa.usuario, role: papel, accepted_at: new Date().toISOString() });
  return { ...pessoa, org: c.org };
}

/** Instala o módulo, se a instalação ainda não o tem, e abre uma empresa vazia com um administrador. */
export async function abrirCenario(nome: string, sufixo = randomUUID().slice(0, 8), ativa = true): Promise<Cenario> {
  const org = randomUUID();
  const { usuario, email, senha } = await criarUsuario("Marina Prado", sufixo);
  await gravar("organizations", {
    id: org,
    slug: `trabalhadores-${sufixo}`,
    legal_name: nome,
    display_name: nome,
    timezone: "America/Sao_Paulo",
    locale: "pt-BR",
    onboarded_at: new Date().toISOString(),
    settings: { trabalhadores: { ativa } },
  });
  await gravar("user_organizations", {
    organization_id: org,
    user_id: usuario,
    role: "admin",
    accepted_at: new Date().toISOString(),
  });
  const { data: instalado } = await banco.from("modulos_instalados").select("estado").eq("modulo", "trabalhadores").maybeSingle();
  if (instalado?.estado !== "ativo") {
    // Instalar é ato do dono do servidor; a tela dele tem spec própria (`/admin/modulos`).
    const { error: semDono } = await banco
      .from("platform_admins")
      .insert({ user_id: usuario, granted_by: usuario, scope: "full", mfa_required: false, reason: "Spec dos trabalhadores" });
    if (semDono) throw new Error(`platform_admins: ${semDono.message}`);
    const { error: recusa } = await banco.rpc("fn_modulo_instalar", {
      p_actor: usuario,
      p_operation: randomUUID(),
      p_modulo: "trabalhadores",
    });
    await banco.from("platform_admins").delete().eq("user_id", usuario);
    if (recusa) throw new Error(`fn_modulo_instalar: ${recusa.message}`);
    // As tabelas nasceram agora: a API as enxerga quando recarregar o esquema.
    await expect
      .poll(async () => (await banco.from("trabalhadores_equipe").select("id").limit(1)).error, { timeout: 30_000 })
      .toBeNull();
  }
  return { org, usuario, email, senha };
}

export async function fecharCenario(c: Cenario | undefined): Promise<void> {
  if (!c) return;
  // A vaga de execução é uma só na instalação: nada desta empresa pode ficar segurando a fila das outras.
  const pessoas = await lerLinhas("user_organizations", c.org, "user_id");
  await banco.from("organizations").delete().eq("id", c.org);
  for (const { user_id } of pessoas) await banco.auth.admin.deleteUser(user_id as string);
}

export async function entrar(page: Page, c: Cenario): Promise<void> {
  await page.goto("/login");
  await page.locator("#email").fill(c.email);
  await page.locator("#password").fill(c.senha);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.waitForURL(/\/app(\/|$)/, { timeout: 60_000 });
}

export async function fotografar(page: Page, nome: string): Promise<void> {
  const pasta = path.join(process.cwd(), "evidence", "trabalhadores");
  mkdirSync(pasta, { recursive: true });
  await page.screenshot({ path: path.join(pasta, `${nome}.png`), fullPage: true });
}

export async function contratar(
  c: Cenario,
  nome: string,
  funcoes: Funcao[],
  // Sem dizer, a mesma dos modelos prontos.
  autonomia: Autonomia = funcoes.includes("analista") && funcoes.length === 1 ? 1 : 2,
): Promise<string> {
  const [linha] = await gravar("trabalhadores_equipe", {
    organization_id: c.org,
    nome,
    funcoes,
    programa: "simulado",
    modalidade: "simulada",
    autonomia,
    limite_por_dia: 24,
  });
  return linha!.id as string;
}

// ── Dados fictícios ──────────────────────────────────────────────────────────

const minutosAtras = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

export async function abrirCanal(c: Cenario): Promise<string> {
  const id = randomUUID();
  await gravar("channel_sessions", {
    id,
    organization_id: c.org,
    waha_session_name: `trabalhadores-${id}`,
    status: "WORKING",
    webhook_secret_encrypted: "\\x00",
  });
  return id;
}

export interface Fala {
  de: "cliente" | "ia";
  texto: string;
  /** Há quantos minutos. */
  ha: number;
}

export async function abrirConversa(c: Cenario, canal: string, nome: string, falas: Fala[], contato: Linha = {}) {
  const [pessoa, conversa] = [randomUUID(), randomUUID()];
  await gravar("contacts", { id: pessoa, organization_id: c.org, display_name: nome, ...contato });
  await gravar("conversations", { id: conversa, organization_id: c.org, contact_id: pessoa, channel_session_id: canal });
  if (falas.length > 0) {
    await gravar(
      "messages",
      falas.map((f) => ({
        organization_id: c.org,
        conversation_id: conversa,
        channel_session_id: canal,
        contact_id: pessoa,
        type: "text",
        direction: f.de === "cliente" ? "inbound" : "outbound",
        status: "delivered",
        body: f.texto,
        sent_via: f.de === "cliente" ? "external_device" : "ai",
        sent_at: minutosAtras(f.ha),
        created_at: minutosAtras(f.ha),
      })),
    );
  }
  return { pessoa, conversa };
}

/** Outro fornecedor no lugar do padrão, com a chave já cifrada: o de `fixtures/ia-falsa.ts`. */
export interface FornecedorDeIa {
  provider: string;
  model: string;
  chave: Linha;
}

/** Chave de IA só no formato: nenhuma chamada sai com ela, porque quem pensa nestas specs é o roteiro. */
export async function cadastrarChave(c: Cenario, ia?: FornecedorDeIa): Promise<string> {
  const [linha] = await gravar("ai_provider_credentials", {
    organization_id: c.org,
    provider: ia?.provider ?? "anthropic",
    label: "Chave fictícia",
    api_key_encrypted: "\\x00",
    api_key_iv: "\\x00",
    api_key_tag: "\\x00",
    api_key_last4: "0000",
    ...ia?.chave,
    validated_at: new Date().toISOString(),
  });
  return linha!.id as string;
}

/** Um material já preparado, com um trecho. O vetor é inventado: serve para ler e ligar, não para medir a busca. */
export async function cadastrarMaterial(c: Pick<Cenario, "org">, nome: string, pergunta: string, resposta: string): Promise<string> {
  const [fonte] = await gravar("ai_knowledge_sources", { organization_id: c.org, source_type: "faq", name: nome, chunks_count: 1, last_index_status: "success" });
  const id = fonte!.id as string;
  await gravar("ai_faq_items", { organization_id: c.org, knowledge_source_id: id, question: pergunta, answer: resposta });
  const [versao] = await gravar("ai_knowledge_versions", { organization_id: c.org, knowledge_source_id: id, version_number: 1, status: "ready", total_chunks: 1 });
  const content = `${pergunta}\n${resposta}`;
  await gravar("ai_chunks", {
    organization_id: c.org, knowledge_source_id: id, kb_version_id: versao!.id, position: 0, content, content_hash: id, token_count: 12,
    embedding: JSON.stringify(Array(1536).fill(0.1)),
  });
  const { error } = await banco.from("ai_knowledge_sources").update({ active_kb_version_id: versao!.id }).eq("id", id);
  if (error) throw new Error(`ai_knowledge_sources: ${error.message}`);
  return id;
}

async function modeloDoCatalogo(): Promise<string> {
  const { data, error: semModelo } = await banco
    .from("ai_models")
    .select("model_id")
    .eq("provider", "anthropic")
    .eq("supports_tools", true)
    .is("deprecated_at", null)
    .order("model_id")
    .limit(1)
    .single();
  if (semModelo) throw new Error(`ai_models: ${semModelo.message}`);
  return data.model_id;
}

/** Um agente já no ar, com a primeira versão publicada. */
export async function publicarAgente(c: Cenario, canal: string, nome: string, instrucoes: string, ia?: FornecedorDeIa) {
  const [agente, versao] = [randomUUID(), randomUUID()];
  const chave = await cadastrarChave(c, ia);
  if (ia) {
    // Numa instalação, quem traz o catálogo deste fornecedor é a rede. Publicar confere que o modelo existe.
    const { provider, model } = ia;
    const { count } = await banco.from("ai_models").select("id", { count: "exact", head: true }).match({ provider, model_id: model });
    if (!count) await gravar("ai_models", { provider, model_id: model, display_name: "Modelo de mentira" });
  }
  await gravar("ai_agents", { id: agente, organization_id: c.org, name: nome, system_prompt: instrucoes });
  await gravar("ai_agent_versions", {
    id: versao,
    organization_id: c.org,
    agent_id: agente,
    version_number: 1,
    system_prompt: instrucoes,
    provider: ia?.provider ?? "anthropic",
    model: ia?.model ?? (await modeloDoCatalogo()),
    credential_id: chave,
    channel_session_id: canal,
    status: "draft",
    created_by: c.usuario,
  });
  const { error } = await banco.rpc("fn_publish_ai_agent_version", {
    p_org_id: c.org,
    p_agent_id: agente,
    p_version_id: versao,
    p_platform_credential_verified: true,
    p_expected_provenance: null,
  });
  if (error) throw new Error(`fn_publish_ai_agent_version: ${error.message}`);
  return { agente, versao };
}

/** O teste lado a lado já pronto, com respostas inventadas: o de verdade chama o modelo de IA da empresa. */
export async function guardarEnsaio(
  c: Pick<Cenario, "org" | "usuario">,
  de: { proposta: string; tarefa: string; agente: string; versao: string; pergunta: string },
): Promise<void> {
  const [ensaio] = await gravar("trabalhadores_ensaios", {
    organization_id: c.org,
    proposta_id: de.proposta,
    tarefa_id: de.tarefa,
    agent_id: de.agente,
    versao_atual_id: de.versao,
    situacao: "concluido",
    placar: { casos: 2, melhor: 1, igual: 1, pior: 0, sem_veredito: 0 },
    autor: c.usuario,
  });
  const resposta = (texto: string) => ({
    situacao: "pronta", desde: new Date().toISOString(), texto, acoes: [], bloqueada: false, passou: false, codigo: null,
    custo_microdolares: null, tokens: 0,
  });
  await gravar("trabalhadores_ensaio_casos", [
    {
      organization_id: c.org, ensaio_id: ensaio!.id, ordem: 1, reservado: true, pergunta: de.pergunta,
      esperado: "Dizer que parcela em até seis vezes.",
      atual: resposta("Vou verificar com a equipe."), candidata: resposta("Sim! Em até seis vezes sem juros."),
      veredito: { resultado: "melhor", motivo: "mais_correta", custo_microdolares: null },
    },
    {
      organization_id: c.org, ensaio_id: ensaio!.id, ordem: 2, reservado: false, pergunta: "Vocês abrem no domingo?", esperado: null,
      atual: resposta("Abrimos das nove às treze."), candidata: resposta("Abrimos das nove às treze."),
      veredito: { resultado: "igual", motivo: "equivalente", custo_microdolares: null },
    },
  ]);
}

/** O texto que o agente usa agora com os clientes. */
export async function instrucoesNoAr(c: Cenario, agente: string): Promise<string> {
  const [a] = await lerLinhas("ai_agents", c.org, "published_version_id", { id: agente });
  const [v] = await lerLinhas("ai_agent_versions", c.org, "system_prompt", { id: a!.published_version_id });
  return v!.system_prompt as string;
}

// ── O executor ───────────────────────────────────────────────────────────────

/** Uma execução aberta: chama as ferramentas com o token dela. */
export class Execucao {
  constructor(readonly trabalho: TrabalhoDoExecutor) {}

  async usar<T = Linha>(ferramenta: string, argumentos: Linha = {}): Promise<T> {
    const r = await fetch(`${APP}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${this.trabalho.token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: ferramenta, arguments: argumentos },
      }),
    });
    const corpo = await r.text();
    if (!r.ok) throw new Error(`${ferramenta}: HTTP ${r.status} ${corpo.slice(0, 300)}`);
    // O transporte responde JSON ou SSE; no SSE a carga vem na linha `data:`.
    const dados = corpo.split("\n").find((l) => l.startsWith("data:"));
    const json = JSON.parse(dados ? dados.slice(5) : corpo);
    const texto = json.result?.content?.[0]?.text;
    // O teto por minuto vale para o trabalhador também. O servidor segura a chamada, e quando desiste manda repetir a mesma.
    if (json.result?.isError && texto?.startsWith("limite_por_minuto")) return this.usar<T>(ferramenta, argumentos);
    // O teto de uma ferramenta não segura: ele espera o que a recusa manda e repete.
    const espera = json.result?.isError && /Teto de chamadas do MCP.*em (\d+)s/.exec(texto ?? "")?.[1];
    if (espera) {
      await new Promise((pronto) => setTimeout(pronto, Number(espera) * 1000));
      return this.usar<T>(ferramenta, argumentos);
    }
    if (json.error || json.result?.isError) throw new Error(`${ferramenta}: ${texto ?? JSON.stringify(json.error)}`);
    return JSON.parse(texto) as T;
  }
}

export async function doExecutor<T>(rota: string, corpo: Linha): Promise<T> {
  const segredo = env.TRABALHADORES_SECRET ?? process.env.TRABALHADORES_SECRET ?? "";
  if (segredo.length < 32) {
    throw new Error("Falta TRABALHADORES_SECRET (32 letras ou mais) no .env.e2e: sem ele as rotas do executor não existem.");
  }
  const r = await fetch(`${APP}/api/v1/trabalhadores/executor/${rota}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${segredo}`,
      "x-trabalhadores-protocolo": "1",
    },
    body: JSON.stringify(corpo),
  });
  const json = await r.json();
  if (!r.ok) throw new Error(`executor/${rota}: HTTP ${r.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json.data as T;
}

/** O programa avisa que está de pé, como o executor faz a cada volta. */
export const darSinalDeVida = () =>
  doExecutor("estado", {
    programa: "simulado",
    modalidade: "simulada",
    versao_do_programa: "teste",
    versao_do_executor: "teste",
    saudavel: true,
    conta: null,
    conta_valida_ate: null,
    conta_resumo: null,
  });

/** A próxima da fila, ou nada se ninguém espera. */
export const reivindicar = async () =>
  (await doExecutor<{ trabalho: TrabalhoDoExecutor | null }>("reivindicar", { programa: "simulado", modalidade: "simulada" })).trabalho;

/** Segue o roteiro e encerra. Roteiro que falha encerra como falha, sem prender a vaga. */
export async function cumprir(trabalho: TrabalhoDoExecutor, roteiro: (e: Execucao) => Promise<void>): Promise<void> {
  const { execucao_id, posse_id } = trabalho;
  try {
    await roteiro(new Execucao(trabalho));
  } catch (erro) {
    await doExecutor("encerrar", { execucao_id, posse_id, motivo: "erro_do_programa" });
    throw erro;
  }
  await doExecutor("sinal", { execucao_id, posse_id });
  await doExecutor("encerrar", { execucao_id, posse_id, motivo: null });
}

/** Espera a próxima da fila e a cumpre. */
export async function trabalhar(roteiro: (e: Execucao) => Promise<void>): Promise<void> {
  await darSinalDeVida();
  let trabalho: TrabalhoDoExecutor | null = null;
  await expect
    .poll(async () => (trabalho = await reivindicar()) !== null, { message: "a fila não entregou a tarefa ao executor", timeout: 30_000 })
    .toBe(true);
  await cumprir(trabalho!, roteiro);
}

/** O relógio do servidor, que em produção bate uma vez por minuto. */
export async function baterRelogio(app = APP, relogio = "trabalhadores-relogio"): Promise<void> {
  const r = await fetch(`${app}/api/v1/cron/${relogio}`, {
    method: "POST",
    headers: { authorization: `Bearer ${env.INTERNAL_SECRET ?? ""}` },
  });
  if (!r.ok) throw new Error(`${relogio}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

// ── Pela tela ────────────────────────────────────────────────────────────────

export interface PedidoNaTela {
  pedido: string;
  tipo?: "Investigar" | "Preparar mudanças";
  leitura?: "rapida" | "completa" | "continua";
}

/** Cria a tarefa como uma pessoa faria e devolve o id dela. */
export async function pedirPelaTela(page: Page, p: PedidoNaTela): Promise<string> {
  await page.goto("/app/trabalhadores/nova");
  const tela = page.getByRole("main");
  await tela.getByLabel("O que você quer que a equipe faça?").fill(p.pedido);
  await tela.getByRole("radio", { name: p.tipo ?? "Investigar" }).check();
  if (p.leitura) await tela.getByLabel("Leitura").selectOption(p.leitura);
  await tela.getByRole("button", { name: "Criar tarefa" }).click();
  await page.waitForURL(/\/app\/trabalhadores\/tarefas\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  return page.url().split("/").at(-1)!;
}

/** Abre a proposta que a tarefa preparou, pelo link que a pessoa clicaria. */
export async function abrirProposta(page: Page, propostaId: string): Promise<void> {
  await page.goto("/app/trabalhadores/aprovacoes");
  await page.getByRole("main").locator(`a[href="/app/trabalhadores/propostas/${propostaId}"]`).click();
  await page.waitForURL(new RegExp(`/propostas/${propostaId}$`));
}

// ── Roteiros ─────────────────────────────────────────────────────────────────

interface MensagemLida {
  id: string;
  de: string;
  texto?: string;
}
export interface Leitura {
  conversation_id: string;
  mensagens: MensagemLida[];
}

/** O texto do cliente chega marcado como dado de fora: procurar por ele olha a resposta inteira. */
export const disse = (m: unknown, trecho: string) => JSON.stringify(m).includes(trecho);

/** Lê, uma por uma e até o fim, todas as conversas que o servidor separou para esta tarefa. */
export async function lerTudo(e: Execucao): Promise<Leitura[]> {
  return (await lerComRetorno(e)).lidas;
}
/** O mesmo, com os achados que alguém pediu para vigiar, que a entrega precisa responder. */
async function lerComRetorno(e: Execucao): Promise<{ lidas: Leitura[]; monitorados: string[] }> {
  const lidas: Leitura[] = [];
  let monitorados: string[] | undefined;
  for (;;) {
    const lote = await e.usar<{ conversas: { conversation_id: string }[]; em_monitoramento?: { achados: { id: string }[] } }>("trabalho_conversas_proximas");
    // Só vêm no primeiro lote.
    monitorados ??= (lote.em_monitoramento?.achados ?? []).map((a) => a.id);
    if (lote.conversas.length === 0) return { lidas, monitorados };
    for (const { conversation_id } of lote.conversas) {
      const mensagens: MensagemLida[] = [];
      for (let terminou = false; !terminou; ) {
        const pagina = await e.usar<{ mensagens: MensagemLida[]; terminou: boolean }>("trabalho_ler_conversa", { conversation_id });
        mensagens.push(...pagina.mensagens);
        terminou = pagina.terminou;
      }
      lidas.push({ conversation_id, mensagens });
    }
    await e.usar("trabalho_guardar_ponto", { ponto: { lidas: lidas.length } });
  }
}

/**
 * Lê, mede e entrega. O achado cita a primeira conversa que terminou com o cliente dizendo `trecho`, sem resposta, e é ele que
 * traz de volta o que estava em monitoramento. Sem achado, nada apareceu.
 */
export async function analisar(e: Execucao, titulo: string, trecho: string): Promise<Leitura[]> {
  const { lidas, monitorados } = await lerComRetorno(e);
  const { id: metrica } = await e.usar<{ id: string }>("trabalho_metrica", { metrica: "atendimentos" });
  const prova = lidas.flatMap((l) =>
    l.mensagens.slice(-1).filter((m) => disse(m, trecho)).map((m) => ({ conversation_id: l.conversation_id, message_id: m.id })),
  )[0];
  await e.usar("trabalho_entregar_analise", {
    titulo,
    resumo: `Clientes escreveram em {{metrica:${metrica}}} conversas.${prova ? " O parcelamento é a dúvida que ficou sem resposta." : ""}`,
    metricas: [metrica],
    achados: prova
      ? [
          {
            categoria: "pergunta_sem_resposta",
            titulo: "Parcelamento sem resposta",
            explicacao: "O cliente perguntou se dá para parcelar e ninguém respondeu.",
            provas: [prova],
            monitorados_que_apareceram: monitorados,
          },
        ]
      : [],
    monitorados_que_nao_apareceram: prova ? [] : monitorados,
  });
  return lidas;
}

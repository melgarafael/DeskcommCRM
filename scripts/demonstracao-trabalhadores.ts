/**
 * Demonstração dos Trabalhadores de IA, para ambiente de desenvolvimento ou teste.
 *
 *   pnpm demo:trabalhadores            cria (ou reabre) as duas empresas e fica atendendo a fila
 *   pnpm demo:trabalhadores --apagar   apaga só o que este comando criou
 *
 * As empresas, os clientes e o trabalho são inventados: quem "pensa" é um roteiro, o mesmo das specs
 * `tests/e2e/trabalhadores-*`, e nenhum fornecedor de IA é chamado. O resto é o sistema de verdade.
 */
import { randomUUID } from "node:crypto";

import { AUTONOMIA, TIPO_DE_TAREFA } from "@/components/trabalhadores/rotulos";
import { PLANTAS } from "@/lib/trabalhadores/modelos-plantas";

import type { Execucao } from "../tests/e2e/helpers/trabalhadores";
import { carregarEnvLocal, destinoEhLocal } from "./lib/env-de-teste";

const VAZIA = { sufixo: "demonstracao-vazia", nome: "Clínica Aurora (demonstração)" };
const LOJA = { sufixo: "demonstracao-loja", nome: "Loja Horizonte (demonstração)" };
const slugDe = (e: { sufixo: string }) => `trabalhadores-${e.sufixo}`;
const emailDe = (e: { sufixo: string }) => `trabalhadores-${e.sufixo}@invariant.test`;
/** Em `organizations.settings`, com o id da pessoa. Só entra quando a empresa ficou completa. */
const MARCA = "demonstracao_dos_trabalhadores";

const PERGUNTA = "Dá para parcelar em quantas vezes?";
const LICAO = "Quando perguntarem de parcelamento, diga que é em até seis vezes sem juros.";
const TAREFA = "Ligar para retomar a conversa";
const CLIENTES = 24;
const ASSISTENTE = "Assistente de melhorias da loja";

/** Por que não dá para rodar neste ambiente, ou `null`. Nada é escrito antes desta resposta. */
export function motivoParaRecusar(env: Record<string, string | undefined>): string | null {
  for (const nome of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_APP_URL"]) {
    if (!env[nome]) return `Falta ${nome}. Este comando precisa do ambiente local de teste.`;
  }
  for (const nome of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_DB_URL", "NEXT_PUBLIC_APP_URL"]) {
    // A conexão direta não é usada aqui, mas se ela aponta para fora o ambiente não é o de teste.
    if (!destinoEhLocal(env[nome] ?? "")) return `${nome} não aponta para esta máquina. A demonstração só roda com tudo local.`;
  }
  if ((env.TRABALHADORES_SECRET ?? "").length < 32) {
    return "Falta TRABALHADORES_SECRET, com 32 letras ou mais e o mesmo valor que o CRM está usando.";
  }
  return null;
}

// O auxiliar abre a conexão ao ser importado: só depois de o ambiente ser aceito.
const pecas = () => import("../tests/e2e/helpers/trabalhadores");

async function empresas(): Promise<{ id: string; slug: string; settings: Record<string, unknown> | null }[]> {
  const { banco } = await pecas();
  const { data, error } = await banco.from("organizations").select("id, slug, settings").order("slug").limit(1000);
  if (error) throw new Error(`organizations: ${error.message}`);
  return data;
}

async function criarVazia() {
  const { abrirCenario, cadastrarChave, cadastrarMaterial } = await pecas();
  const c = await abrirCenario(VAZIA.nome, VAZIA.sufixo);
  // O agente nasce com o modelo da chave que a empresa cadastrou em Provedores.
  await cadastrarChave(c);
  await cadastrarMaterial(c, "Perguntas da clínica (fictícias)", "Quanto custa a primeira consulta?", "A primeira consulta custa R$ 200 e dura 50 minutos.");
  return c;
}

/** O problema: um em cada três clientes pergunta do parcelamento e fica sem resposta. */
async function criarLoja() {
  const { abrirCanal, abrirCenario, abrirConversa, contratar, gravar, publicarAgente } = await pecas();
  const c = await abrirCenario(LOJA.nome, LOJA.sufixo);
  const canal = await abrirCanal(c);
  await publicarAgente(c, canal, "Atendente da loja", "Atenda com educação e tire dúvidas da loja.");
  const [funil] = await gravar("crm_pipelines", { organization_id: c.org, name: "Orçamentos", slug: "orcamentos" });
  const [etapa] = await gravar("crm_stages", {
    organization_id: c.org, pipeline_id: funil!.id, name: "Orçamento enviado", slug: "orcamento-enviado", position: 1,
  });
  for (let i = 1; i <= CLIENTES; i += 1) {
    const nome = `Cliente fictício ${i}`;
    const ha = 120 + i * 60;
    const { pessoa } = await abrirConversa(
      c, canal, nome,
      [
        { de: "cliente", texto: "Oi! Recebi o orçamento.", ha: ha + 2 },
        { de: "ia", texto: "Que bom! Ficou alguma dúvida?", ha: ha + 1 },
        { de: "cliente", texto: PERGUNTA, ha },
        ...(i % 3 === 0 ? [] : [{ de: "ia" as const, texto: "Em até seis vezes, sem juros.", ha: ha - 1 }]),
      ],
      // Um deles pediu para não receber mensagens: ele fica fora do lote, com o motivo na tela.
      i === CLIENTES ? { is_blocked: true } : {},
    );
    await gravar("crm_leads", {
      organization_id: c.org, pipeline_id: funil!.id, stage_id: etapa!.id, contact_id: pessoa, title: `Orçamento de ${nome}`,
    });
  }
  await contratar(c, "Analista da loja", ["analista"]);
  // Já pode aplicar sozinho dentro de uma regra. Sem regra na tarefa, ele só prepara, como os outros.
  await contratar(c, ASSISTENTE, ["treinador", "operador"], 4);
  return c;
}

/** Só as duas empresas e as duas pessoas deste comando. Também limpa o que uma criação interrompida deixou. */
export async function apagar(): Promise<void> {
  const { banco } = await pecas();
  const { error } = await banco.from("organizations").delete().in("slug", [slugDe(VAZIA), slugDe(LOJA)]);
  if (error) throw new Error(`organizations: ${error.message}`);
  const { data, error: semLista } = await banco.auth.admin.listUsers({ perPage: 1000 });
  if (semLista) throw semLista;
  for (const pessoa of data.users.filter((u) => u.email === emailDe(VAZIA) || u.email === emailDe(LOJA))) {
    const { error: ficou } = await banco.auth.admin.deleteUser(pessoa.id);
    if (ficou) throw ficou;
  }
}

/** Deixa as duas empresas prontas, sem repetir o que já existe, e devolve como entrar. */
export async function preparar(): Promise<{ nome: string; email: string; senha: string }[]> {
  const { banco } = await pecas();
  const nossas = [slugDe(VAZIA), slugDe(LOJA)];
  const antes = await empresas();
  if (antes.some((e) => !nossas.includes(e.slug))) {
    throw new Error("Já existe uma empresa que não é da demonstração neste banco. Use um banco só para isto. Nada foi mudado.");
  }
  if (nossas.some((slug) => !antes.find((e) => e.slug === slug)?.settings?.[MARCA])) {
    await apagar();
    for (const criar of [criarVazia, criarLoja]) {
      const c = await criar();
      const { error } = await banco
        .from("organizations")
        .update({ settings: { trabalhadores: { ativa: true }, [MARCA]: c.usuario } })
        .eq("id", c.org);
      if (error) throw new Error(`organizations: ${error.message}`);
    }
  }
  const depois = await empresas();
  return Promise.all(
    [VAZIA, LOJA].map(async (e) => {
      // A senha é nova a cada vez: nenhuma fica escrita em arquivo.
      const senha = `Local-${randomUUID()}!`;
      const pessoa = depois.find((o) => o.slug === slugDe(e))!.settings![MARCA] as string;
      const { error } = await banco.auth.admin.updateUserById(pessoa, { password: senha });
      if (error) throw error;
      return { nome: e.nome, email: emailDe(e), senha };
    }),
  );
}

interface Vista {
  tarefa: { id: string; tipo: string; pedido: string; mandato: { max_itens: number } | null };
  achado_de_origem: { id: string } | null;
  propostas: { id: string; situacao: string }[];
}

/** O que o trabalhador "pensa": pelo tipo do pedido e pelo que a empresa já tem, segue uma das jornadas. */
export async function roteiro(e: Execucao): Promise<void> {
  const { analisar, banco, guardarEnsaio } = await pecas();
  const pode = (ferramenta: string) => e.trabalho.ferramentas.includes(ferramenta);
  const concluir = (titulo: string, resumo: string) => e.usar("trabalho_concluir", { titulo, resumo });
  const { tarefa, achado_de_origem: achado, propostas } = await e.usar<Vista>("trabalho_ver");
  const ajuste = propostas.find((p) => p.situacao === "ajuste_pedido");
  const propor = async (operacao: string, titulo: string, justificativa: string, conteudo: unknown) => {
    const r = await e.usar<{ criada: boolean; proposta_id?: string }>("trabalho_propor", {
      operacao, titulo, justificativa, conteudo, ...(achado ? { achado_id: achado.id } : {}), ...(ajuste ? { substitui_id: ajuste.id } : {}),
    });
    if (!r.criada) await concluir("Nada a mudar", "O que esta demonstração sabe propor já está feito nesta empresa.");
    return r.proposta_id ?? null;
  };

  if (tarefa.tipo === "investigar" && pode("trabalho_entregar_analise")) {
    await analisar(e, "O que ficou sem resposta", PERGUNTA);
    return;
  }
  if (!pode("trabalho_propor") || !pode("trabalho_buscar_negocios")) {
    await concluir("Fora da demonstração", "Este trabalhador não tem um roteiro para este pedido.");
    return;
  }
  // Toda empresa nasce com um funil padrão: quem ainda não foi montada é a que não tem agente nenhum.
  const { agentes } = await e.usar<{ agentes: { id: string; published_version_id: string | null }[] }>("trabalho_ver_configuracao", { alvo: "agente" });
  if (agentes.length === 0) {
    const { materiais } = await e.usar<{ materiais: { id: string }[] }>("trabalho_ver_configuracao", { alvo: "conhecimento" });
    await propor("operacao.montar", "Operação inicial da clínica", "A empresa ainda não tem agente, agenda nem retorno.", {
      ...PLANTAS.clinica, agente: { ...PLANTAS.clinica.agente, materiais: materiais.map((m) => m.id) },
    });
    return;
  }
  if (achado || /agente|resposta/i.test(tarefa.pedido)) {
    const agente = agentes.find((a) => a.published_version_id);
    if (!agente) {
      await concluir("Falta um agente no ar", "Publique um agente antes de pedir melhorias nas respostas.");
      return;
    }
    const proposta = await propor("agente.alterar", "Ensinar parcelamento", "Clientes perguntaram e ficaram sem resposta.", {
      agent_id: agente.id,
      instrucoes: { anexar_ao_final: ajuste ? `${LICAO} Antes de fechar, confirme a forma de pagamento.` : LICAO },
    });
    if (!proposta) return;
    const { data, error } = await banco.from("trabalhadores_tarefas").select("organization_id, criada_por").eq("id", tarefa.id).single();
    if (error) throw new Error(`trabalhadores_tarefas: ${error.message}`);
    await guardarEnsaio(
      { org: data.organization_id, usuario: data.criada_por },
      { proposta, tarefa: tarefa.id, agente: agente.id, versao: agente.published_version_id!, pergunta: PERGUNTA },
    );
    return;
  }
  const { negocios } = await e.usar<{ negocios: { negocio_id: string }[] }>("trabalho_buscar_negocios", {
    situacao: "aberto", limite: tarefa.mandato?.max_itens ?? 200,
  });
  if (negocios.length === 0) {
    await concluir("Nenhum negócio aberto", "Não há negócio aberto para retomar nesta empresa.");
    return;
  }
  await propor("negocios.tarefa", "Retomar os orçamentos parados", "Nenhum deles tem próximo passo.", {
    negocio_ids: negocios.map((n) => n.negocio_id), titulo: TAREFA, prioridade: "medium",
  });
}

const COMO_USAR = `
O que experimentar:

  1. Montar a operação (${VAZIA.nome})
     Configurações > Configurar trabalhadores: conecte a conta de teste. Trabalhadores > Equipe: use o modelo
     "Montador para clínicas". Nova tarefa > Preparar mudanças: "Prepare a operação inicial da clínica."
     Abra a proposta, leia e aprove.
  2. Descobrir o problema (${LOJA.nome})
     Nova tarefa > Investigar: "O que a IA não está sabendo responder?" Abra a análise e a conversa que prova.
  3. Corrigir o agente (${LOJA.nome})
     Na análise, "Preparar correção". Na proposta, veja o teste lado a lado, aprove e depois desfaça.
  4. Aplicar um lote (${LOJA.nome})
     Nova tarefa > Preparar mudanças: "Prepare uma tarefa para cada negócio parado." Tire alguém e aprove.
  5. Deixar aplicar sozinho, com um limite (${LOJA.nome})
     Nova tarefa > ${TIPO_DE_TAREFA.executar}: "Crie uma tarefa para cada negócio parado." Em até um minuto
     depois de pronta, as tarefas da equipe aparecem sem você aprovar nada. Isso só acontece porque o
     "${ASSISTENTE}" já vem com a opção "${AUTONOMIA[4]}"
     (Equipe > Editar > Até onde ele pode ir). Sem ela, a mesma tarefa vira proposta e espera você.

As respostas são de um roteiro: outros pedidos recebem uma destas. Nenhuma IA é chamada.
Deixe este comando aberto: é ele que faz o trabalho. Ctrl+C para; --apagar remove as duas empresas.
`;

async function atenderAFila(app: string): Promise<never> {
  const { baterRelogio, cumprir, darSinalDeVida, reivindicar } = await pecas();
  let relogio = 0;
  let avisado = "";
  for (;;) {
    try {
      await darSinalDeVida();
      if (Date.now() - relogio > 60_000) {
        await baterRelogio();
        relogio = Date.now();
      }
      const trabalho = await reivindicar();
      if (trabalho) {
        console.info("Uma tarefa começou.");
        await cumprir(trabalho, roteiro);
        console.info("Pronta. Atualize a tela.");
      }
      avisado = "";
    } catch (erro) {
      const causa = erro instanceof Error ? erro.message : String(erro);
      if (causa !== avisado) console.warn(causa === "fetch failed" ? `Esperando o CRM responder em ${app}.` : `Não deu certo: ${causa}`);
      avisado = causa;
    }
    await new Promise((pronto) => setTimeout(pronto, 3000));
  }
}

async function main(): Promise<void> {
  const opcoes = process.argv.slice(2);
  if (opcoes.some((o) => o !== "--apagar")) throw new Error("Use: pnpm demo:trabalhadores, ou pnpm demo:trabalhadores --apagar");
  const env = carregarEnvLocal();
  const motivo = motivoParaRecusar(env);
  if (motivo) throw new Error(motivo);
  if (opcoes.includes("--apagar")) {
    await apagar();
    console.info("As duas empresas da demonstração foram apagadas. O módulo Trabalhadores continua instalado.");
    return;
  }
  console.info(`Preparando em ${env.NEXT_PUBLIC_SUPABASE_URL}.`);
  const entradas = await preparar();
  console.info(`\nAbra ${env.NEXT_PUBLIC_APP_URL}/login e entre com:\n`);
  for (const { nome, email, senha } of entradas) console.info(`  ${nome}\n    e-mail: ${email}\n    senha:  ${senha}\n`);
  console.info(COMO_USAR);
  await atenderAFila(env.NEXT_PUBLIC_APP_URL!);
}

if (process.argv[1]?.endsWith("demonstracao-trabalhadores.ts")) {
  main().catch((erro: unknown) => {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  });
}

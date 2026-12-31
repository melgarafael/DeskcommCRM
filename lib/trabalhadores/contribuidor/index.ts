/**
 * A ponte entre a tarefa `contribuir` e o Contribuidor, que roda à parte, no terminal do servidor.
 * O CRM não o chama e não recebe nada dele: a pessoa baixa o pedido e traz o resultado de volta.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { detectResidualPii, padroesDaIngestao } from "@/lib/ai/anonymize";
import { perfilLidoDaOrganizacao } from "@/lib/legal/perfil-do-pais";

import { chamar } from "../modulo";
import type { Recusa } from "../modulo-recusas";
import { pareceDadoPessoal, semOcultos } from "./texto";

export const RECUSAS_DO_CONTRIBUIDOR = {
  nao_encontrado: [404, "Não encontrado nesta empresa."],
  outro_tipo: [409, "Só tarefas do tipo contribuir com o sistema têm pedido e resultado."],
  texto_apagado: [409, "O texto desta tarefa já foi apagado."],
  tem_vinculo: [
    409,
    "Esta tarefa está ligada a outra tarefa ou a um registro da empresa, ou um trabalhador já a executou. Para proteger seus clientes, crie uma tarefa nova só com o pedido.",
  ],
  sem_pais: [
    409,
    "Não foi possível saber o país da empresa, e sem ele não dá para procurar documentos no texto. Confira o país em Configurações › Empresa e tente de novo.",
  ],
  tem_dado_pessoal: [
    422,
    "O texto da tarefa parece ter telefone, e-mail ou documento. Crie outra tarefa com um exemplo inventado no lugar.",
  ],
} as const satisfies Record<string, readonly [number, string]>;

/** A porta comum do módulo responde por ela. */
export class RecusaDoContribuidor extends Error implements Recusa {
  readonly status: number;
  readonly frase: string;
  constructor(readonly codigo: keyof typeof RECUSAS_DO_CONTRIBUIDOR) {
    super(`contribuidor_${codigo}`);
    this.name = "RecusaDoContribuidor";
    [this.status, this.frase] = RECUSAS_DO_CONTRIBUIDOR[codigo];
  }
}

interface Tarefa {
  titulo: string;
  pedido: string;
  objetivo: string | null;
  criterio: string | null;
  tipo: string;
  origem: string;
  tarefa_mae_id: string | null;
  redigido_em: string | null;
}

/** Só estes vínculos falam da configuração do produto. Qualquer outro, inclusive os que nascerem depois, é da empresa. */
const VINCULOS_DO_PRODUTO = new Set(["agente", "versao_de_agente", "funil", "fluxo_de_retorno", "tipo_de_agendamento"]);

async function lerContribuicao(admin: SupabaseClient, orgId: string, id: string): Promise<Tarefa> {
  const { data, error } = await admin
    .from("trabalhadores_tarefas")
    .select("titulo, pedido, objetivo, criterio, tipo, origem, tarefa_mae_id, redigido_em")
    .eq("organization_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`trabalhadores_tarefas: ${error.message}`);
  if (!data) throw new RecusaDoContribuidor("nao_encontrado");
  const tarefa = data as Tarefa;
  if (tarefa.tipo !== "contribuir") throw new RecusaDoContribuidor("outro_tipo");
  if (tarefa.redigido_em) throw new RecusaDoContribuidor("texto_apagado");
  return tarefa;
}

/** Uma pessoa a escreveu, e nada da empresa passou por ela: sem mãe, sem dependência, sem execução que tenha começado e sem vínculo de fora do produto. */
async function soDaPessoa(admin: SupabaseClient, orgId: string, id: string, tarefa: Tarefa): Promise<boolean> {
  if (tarefa.origem !== "pessoa" || tarefa.tarefa_mae_id) return false;
  const ler = async (tabela: string, coluna: string, filtro: string) => {
    const { data, error } = await admin.from(tabela).select(coluna).eq("organization_id", orgId).or(filtro);
    if (error) throw new Error(`${tabela}: ${error.message}`);
    return data as unknown as { tipo?: string; iniciada_em?: string | null }[];
  };
  const [vinculos, execucoes, dependencias] = await Promise.all([
    ler("trabalhadores_vinculos", "tipo", `tarefa_id.eq.${id}`),
    ler("trabalhadores_execucoes", "iniciada_em", `tarefa_id.eq.${id}`),
    ler("trabalhadores_dependencias", "id", `tarefa_id.eq.${id},depende_de_id.eq.${id}`),
  ]);
  // Sem início, nunca leu nada: a que está na fila, e a que o resultado trazido pela pessoa encerrou.
  const comecou = execucoes.some((e) => e.iniciada_em);
  return !comecou && !dependencias.length && vinculos.every((v) => VINCULOS_DO_PRODUTO.has(v.tipo ?? ""));
}

/** Título, pedido, objetivo e critério, e nada mais. */
export async function gerarPedido(admin: SupabaseClient, orgId: string, id: string): Promise<{ nome: string; conteudo: string }> {
  const tarefa = await lerContribuicao(admin, orgId, id);
  if (!(await soDaPessoa(admin, orgId, id, tarefa))) throw new RecusaDoContribuidor("tem_vinculo");
  const perfil = await perfilLidoDaOrganizacao(admin, orgId);
  if (!perfil) throw new RecusaDoContribuidor("sem_pais");

  const partes = [
    ["Pedido", tarefa.pedido],
    ["Objetivo", tarefa.objetivo],
    ["Como saber que deu certo", tarefa.criterio],
  ].flatMap(([titulo, texto]) => (texto?.trim() ? [`## ${titulo}\n\n${texto.trim()}`] : []));
  const conteudo = `${semOcultos([`# ${tarefa.titulo.trim()}`, ...partes].join("\n\n"))}\n`;
  if (pareceDadoPessoal(conteudo) || detectResidualPii(conteudo, padroesDaIngestao(perfil))) throw new RecusaDoContribuidor("tem_dado_pessoal");
  return { nome: `pedido-${id.slice(0, 8)}.md`, conteudo };
}

// O texto vem de um programa de IA que leu o GitHub: sem caractere que se esconde na tela.
const texto = (max: number) => z.string().max(max).transform((s) => semOcultos(s).trim());

/** O corpo inteiro cabe nisto, com folga para acento escapado em JSON. */
export const TETO_DO_RESULTADO = 1_000_000;

export const resultadoSchema = z.strictObject({
  pesquisa: texto(60_000).refine((s) => s.length >= 20, "Cole o texto de pesquisa.md."),
  minuta: texto(30_000).default(""),
  testes: texto(30_000).default(""),
});

/** Entrega, registro de quem trouxe e tarefa concluída, tudo junto no banco: se o texto foi apagado no caminho, nada fica. */
export async function registrarResultado(
  admin: SupabaseClient,
  orgId: string,
  autor: string,
  id: string,
  { pesquisa, minuta, testes }: z.infer<typeof resultadoSchema>,
): Promise<{ entrega_id: string }> {
  await lerContribuicao(admin, orgId, id);
  const entrega = await chamar<string>(admin, "fn_trabalhadores_registrar_contribuicao", {
    p_org: orgId,
    p_tarefa: id,
    p_autor: autor,
    p_resumo: minuta ? "Pesquisa e mudança preparadas. Quem envia é você." : "Só a pesquisa, sem mudança para enviar.",
    p_conteudo: { texto: [pesquisa, minuta && `# Minuta do pull request\n\n${minuta}`, testes].filter(Boolean).join("\n\n---\n\n") },
  });
  return { entrega_id: entrega };
}

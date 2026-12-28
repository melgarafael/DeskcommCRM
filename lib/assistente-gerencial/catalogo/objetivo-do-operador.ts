import "server-only";
import { pedidoDeMeta } from "./gestao-da-empresa-schema";
import { pedidosDeOperacao } from "./operacao-revisada-schema";
import type { FontesDaOportunidade } from "./oportunidade-do-operador";
import { montarProposta, propostaDoCatalogo, type ProdutosConsultados } from "./venda-do-operador";
import type { TarefasConsultadas } from "./tarefas-da-equipe";
import { ajusteDoObjetivo, operacaoDoAjuste, proporAjuste } from "./ajustes-do-objetivo";
import { configuracaoIA } from "./configuracao-de-ia-schema";
import { prepararConfiguracao } from "./configuracao-de-ia";
import { randomUUID } from "node:crypto";
import type { Ficha } from "./fichas-do-plano";
import { cadastroComercial, type PassoCadastro } from "./cadastro-comercial-schema";
import { prepararCadastro } from "./cadastro-comercial";
import { z } from "zod";
import {
  grupoDePessoas,
  grupoPorNomes,
  grupoPorCadastro,
  corrigirTratamento,
  grupoPorEtiqueta,
  passosComerciais,
  type Plano,
} from "./plano";
import { montarRevisao } from "./plano";
import { Impedimento, proporPlano, selecionar, type ContextoPlano } from "./preparar-plano";
import { catalogoDoOperador, type Operacao } from "./catalogo-do-operador";

import { pedidoDeRepasse, prepararRepasse } from "./repasse-do-operador";

const nomes = grupoPorNomes.extend({
  nomes: z.array(grupoPorNomes.shape.nomes.element).min(1).max(24),
});
export const pedidoComposto = z.strictObject({
  objetivo: z.string().trim().min(5).max(240),
  ajustes: z.array(ajusteDoObjetivo).max(12).nullable().optional(),
  comercial: z
    .strictObject({
      publico: z.discriminatedUnion("por", [
        nomes,
        grupoPorEtiqueta,
        grupoPorCadastro,
        grupoDePessoas,
      ]),
      passos: z
        .array(z.discriminatedUnion("tipo", [...passosComerciais, corrigirTratamento]))
        .max(6),
    })
    .nullable(),
  configuracoes_ia: z.array(configuracaoIA).max(12).nullable().optional(),
  propostas_do_catalogo: z.array(propostaDoCatalogo).max(8).nullable().optional(),
  cadastros: z.array(cadastroComercial).max(8).nullable(),
  atendimentos: z.array(pedidoDeRepasse).max(8).nullable(),
});
// O modelo entrega todos os públicos na mesma chamada. Os planos já assinados
// continuam usando a seleção individual de cada revisão.
export const objetivoPorGrupos = pedidoComposto.omit({ comercial: true }).extend({
  metas: z.array(pedidoDeMeta).min(1).max(8).nullable().optional(),
  operacoes: pedidosDeOperacao.shape.acoes.nullable().optional(),
  grupos_comerciais: z.array(pedidoComposto.shape.comercial.unwrap()).max(8).nullable(),
});
const grande =
  "O pedido ultrapassa o limite de uma revisão. Reduza o público ou separe os objetivos.";
function blocos<T>(itens: T[], tamanho: number) {
  const lista: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lista.push(itens.slice(i, i + tamanho));
  return lista;
}
const normal = (s: string) => s.normalize("NFKC").trim().toLocaleLowerCase("pt-BR");
function alvoDoAjuste(p: Plano["dados"]["passos"][number]) {
  switch (p.tipo) {
    case "operacao_ia":
      return [p.tipo, p.fichaId].join("/");
    case "apoio_inbox":
      return [p.tipo, "caso" in p.efeito ? p.efeito.caso : p.id].join("/");
    case "registro_comercial":
      return [p.efeito.acao === "apagar_tarefa" ? "editar_tarefa" : p.tipo, p.efeito.alvo.id].join(
        "/",
      );
    case "alteracao_amigo":
      return [p.tipo, p.conexao, p.consulta?.agenda ?? p.fichaClinica].join("/");
    case "reserva_clinica":
      return [
        p.tipo,
        p.vaga.conexao,
        p.vaga.selecao.profissional,
        p.vaga.selecao.data,
        p.vaga.hora,
      ].join("/");
    case "negocio":
      return p.existente ? "responsavel_do_negocio/" + p.existente.id : undefined;
    case "configurar_atendimento":
      return "canal" in p.efeito
        ? "canal/" + p.id
        : "resposta/" + p.efeito.escopo + "/" + normal(p.efeito.titulo);
    case "operacao_revisada":
      if (p.efeito.acao === "criar_entrada") return "entrada-nova/" + normal(p.efeito.nome);
      return (
        (p.efeito.acao === "editar_negocio" ? "responsavel_do_negocio" : "entrada") + "/" + p.id
      );
    case "desfecho":
      return "conversa/" + p.id;
    case "sugerir_campo":
      return p.tipo + "/" + p.negocio + "/" + p.campo;
    case "meta_mensal":
      return [p.tipo, p.mes, p.indicador, p.funil].join("/");
    case "diagnostico_comercial":
    case "editar_tarefa":
    case "etapa_do_funil":
    case "versao_do_agente":
    case "responsavel_do_negocio":
    case "editar_setor":
    case "responsavel_do_tipo":
    case "acao_campanha":
    case "compromisso":
    case "selecao_prospeccao":
      return p.tipo + "/" + p.id;
  }
}

export function incluirAjustesRevisados(base: Plano[], ajustes: Plano[], objetivo?: string) {
  const grupos = [...base];
  const atalhos = new Set<string>();
  const alvos = new Set(base.flatMap((g) => g.dados.passos.map(alvoDoAjuste)).filter(Boolean));
  const independente = (p: Plano["dados"]["passos"][number]) =>
    p.tipo === "meta_mensal" ||
    p.tipo === "configurar_atendimento" ||
    p.tipo === "operacao_revisada" ||
    p.tipo === "etapa_do_funil" ||
    p.tipo === "versao_do_agente" ||
    p.tipo === "responsavel_do_negocio" ||
    p.tipo === "acao_campanha" ||
    p.tipo === "compromisso" ||
    p.tipo === "operacao_ia" ||
    p.tipo === "apoio_inbox" ||
    p.tipo === "registro_comercial" ||
    p.tipo === "alteracao_amigo" ||
    p.tipo === "reserva_clinica" ||
    p.tipo === "desfecho";
  for (const revisao of ajustes) {
    for (const passo of revisao.dados.passos) {
      if (
        passo.tipo === "configurar_atendimento" &&
        passo.efeito.acao === "criar_resposta" &&
        passo.efeito.atalho
      ) {
        const atalho = normal(passo.efeito.atalho);
        if (atalhos.has(atalho))
          throw new Impedimento(
            "Duas respostas usam o mesmo atalho. Escolha um atalho para cada resposta.",
          );
        atalhos.add(atalho);
      }
      const alvo = alvoDoAjuste(passo);
      if (!alvo || alvos.has(alvo)) throw new Impedimento("Há passos repetidos. Revise o pedido.");
      alvos.add(alvo);
    }
    const anterior = grupos.at(-1);
    // Concluir uma tarefa registra atividade no negócio e pode alterar a versão do contato.
    // As edições de tarefas ficam juntas e separadas dos demais recursos.
    const tarefas = revisao.dados.passos.every((p) => p.tipo === "editar_tarefa");
    if (
      anterior &&
      tarefas === anterior.dados.passos.every((p) => p.tipo === "editar_tarefa") &&
      !revisao.dados.passos.some(independente) &&
      !anterior.dados.passos.some(independente) &&
      anterior.dados.passos.length + revisao.dados.passos.length <= 12
    ) {
      grupos[grupos.length - 1] = montarRevisao({
        ...anterior.dados,
        objetivo: objetivo ?? anterior.dados.objetivo,
        vence: new Date(
          Math.min(Date.parse(anterior.dados.vence), Date.parse(revisao.dados.vence)),
        ).toISOString(),
        passos: [...anterior.dados.passos, ...revisao.dados.passos],
      });
    } else grupos.push(montarRevisao({ ...revisao.dados, objetivo }));
  }
  if (grupos.length > 8) throw new Impedimento(grande);
  return grupos;
}

export async function prepararObjetivo(
  c: ContextoPlano,
  caminho: string,
  fuso: string | undefined,
  pedido: Omit<z.infer<typeof pedidoComposto>, "atendimentos" | "cadastros" | "comercial"> & {
    comercial:
      | z.infer<typeof pedidoComposto>["comercial"]
      | z.infer<typeof objetivoPorGrupos>["grupos_comerciais"];
    cadastros?: z.infer<typeof pedidoComposto>["cadastros"];
    atendimentos?: z.infer<typeof pedidoComposto>["atendimentos"];
  },
  tarefas?: TarefasConsultadas,
  produtos?: ProdutosConsultados,
  fontes?: FontesDaOportunidade,
) {
  const propostas = (pedido.propostas_do_catalogo ?? []).map((q) => montarProposta(q, produtos));
  const cadastros = [...(pedido.cadastros ?? []), ...propostas.map((p) => p.cadastro)];
  if (cadastros.length > 8) throw new Impedimento("Revise até oito cadastros por vez.");
  const autorizadas = new Set((await catalogoDoOperador(c)).map((o) => o.id));
  const comerciais = Array.isArray(pedido.comercial)
    ? pedido.comercial
    : pedido.comercial
      ? [pedido.comercial]
      : [];
  const necessarias: Operacao[] = [
    ...(pedido.configuracoes_ia ?? []).map((q) => q.tipo),
    ...(pedido.ajustes ?? []).map(operacaoDoAjuste),
    ...cadastros.map((q) => q.tipo),
    ...(cadastros.some((q) => q.tipo === "proposta" && q.itens.some((i) => i.codigo_produto))
      ? ["produto" as const]
      : []),
    ...comerciais.flatMap((g) =>
      g.passos.map((p) => (p.tipo === "usar_negocio" ? "negocio" : p.tipo)),
    ),
  ];
  if (comerciais.some((g) => g.publico.por === "pessoas")) necessarias.push("ficha");
  if (comerciais.some((g) => g.passos.some((p) => p.tipo === "negocio" && p.mover_se_aberto)))
    necessarias.push("mover_negocio");
  for (const atendimento of pedido.atendimentos ?? []) {
    if (atendimento.atendente) necessarias.push("repasse");
    if (atendimento.setor_destino) necessarias.push("setor_da_conversa");
    if (atendimento.nota) necessarias.push("nota_interna");
  }
  if (!necessarias.length || necessarias.some((o) => !autorizadas.has(o)))
    throw new Impedimento("Sem permissão para esta operação.");
  let grupos: Plano[] = [];
  const pessoasRevisadas = new Set<string>();
  const identificadores = new Set<string>();
  for (const comercial of comerciais) {
    if (!fuso) throw new Impedimento("Informe os contatos e confira o fuso da aba.");
    const publico = comercial.publico;
    const porFicha = publico.por === "pessoas";
    for (const op of comercial.passos) {
      if (op.tipo !== "tratamento" || !op.campo || op.campo === "display_name") continue;
      if (!(
        (publico.por === "nomes" && publico.nomes.length === 1) ||
        (publico.por === "cadastro" && op.campo !== "email")
      ))
        throw new Impedimento(
          "Para alterar telefone ou e-mail, use um único contato pelo nome exato. Em caso de homônimos, altere o e-mail pela ficha.",
        );
    }
    if (!porFicha && !comercial.passos.length)
      throw new Impedimento("O que deseja fazer com os contatos?");
    const maximo = Math.min(4, Math.floor(12 / (comercial.passos.length + Number(porFicha))));
    if (publico.por === "nomes" && new Set(publico.nomes.map(normal)).size !== publico.nomes.length)
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
    const publicos =
      publico.por === "pessoas"
        ? blocos(publico.pessoas, maximo).map((pessoas) => ({ por: "pessoas" as const, pessoas }))
        : publico.por === "cadastro"
          ? [publico]
          : publico.por === "nomes"
            ? blocos(publico.nomes, maximo).map((nomes) => ({ por: "nomes" as const, nomes }))
            : blocos(
                (await selecionar(c, publico, fuso, 24)).map((p) => p.id),
                maximo,
              ).map((selecionados) => ({ ...publico, selecionados }));
    if (grupos.length + publicos.length > 8) throw new Impedimento(grande);
    for (const publico of publicos) {
      const fichas: Ficha[] = [];
      if (publico.por === "pessoas") {
        const { prepararFicha } = await import("./fichas-do-plano");
        for (const pessoa of publico.pessoas) {
          const ficha = await prepararFicha(c, pessoa);
          for (const chave of [ficha.id, ficha.email, ficha.telefone]) {
            if (!chave) continue;
            if (identificadores.has(chave))
              throw new Impedimento("Há contatos repetidos. Revise o pedido.");
            identificadores.add(chave);
          }
          fichas.push(ficha);
        }
      }
      const r = await proporPlano(c.org, c.usuario, c.requestId, caminho, fuso, {
        ...(publico.por === "pessoas" ? { publico: null, fichas } : { publico }),
        passos: comercial.passos,
      });
      if (!r.plano) throw new Impedimento(r.erro);
      const pessoasDoGrupo = new Set(
        r.plano.dados.passos.flatMap((p) =>
          "contato" in p ? [p.contato.id] : p.tipo === "ficha" ? [p.id] : [],
        ),
      );
      for (const id of pessoasDoGrupo) {
        if (pessoasRevisadas.has(id))
          throw new Impedimento("Há passos repetidos. Revise o pedido.");
        pessoasRevisadas.add(id);
      }
      grupos.push(r.plano);
    }
  }
  if (cadastros.length) {
    const identidades = new Set<string>();
    for (const q of cadastros) {
      // Negócios distintos podem ter o mesmo título. Compare o vínculo resolvido abaixo.
      if (q.tipo === "proposta") continue;
      const chave = q.tipo + "/" + normal(q.tipo === "produto" ? q.codigo : q.nome);
      if (identidades.has(chave)) throw new Impedimento("Há passos repetidos. Revise o pedido.");
      identidades.add(chave);
    }
    const passos: PassoCadastro[] = [];
    // Produtos pedidos juntos ficam disponíveis à proposta mesmo quando ela foi mencionada antes.
    const ordenados = [...cadastros].sort(
      (a, b) => Number(a.tipo === "proposta") - Number(b.tipo === "proposta"),
    );
    for (const cadastro of ordenados) {
      const origem = propostas.find((p) => p.cadastro === cadastro);
      const modelo =
        cadastro.tipo === "proposta" && cadastro.documento?.referencia
          ? fontes?.modelos.get(cadastro.documento.referencia)
          : undefined;
      const passo = await prepararCadastro(c, cadastro, passos, !!origem, modelo);
      if (
        cadastro.tipo === "proposta" &&
        passos.some((p) => p.cadastro.tipo === "proposta" && p.vinculo === passo.vinculo)
      )
        throw new Impedimento("Reúna os itens em uma única proposta para cada negócio.");
      if (
        origem &&
        (!passo.moeda ||
          origem.moedas.size !== 1 ||
          !origem.moedas.has(passo.moeda) ||
          origem.ids.some((id, i) => id !== passo.produtos[i]))
      )
        throw new Impedimento("O catálogo mudou. Consulte os produtos de novo.");
      passos.push(passo);
    }
    const anterior = grupos.at(-1);
    if (anterior && anterior.dados.passos.length + passos.length <= 12)
      grupos[grupos.length - 1] = montarRevisao({
        ...anterior.dados,
        passos: [...anterior.dados.passos, ...passos],
      });
    else
      grupos.push(
        montarRevisao({
          id: randomUUID(),
          org: c.org,
          usuario: c.usuario,
          objetivo: pedido.objetivo,
          fuso: fuso ?? "UTC",
          publico: null,
          vence: new Date(Date.now() + 15 * 60000).toISOString(),
          passos,
          conferidos: [],
        }),
      );
  }
  const configuracoes = pedido.configuracoes_ia ?? [];
  const nomesDeConfiguracao = new Set<string>();
  // Um agente referenciado pode vir de um lote anterior. Os materiais antecedem seus vínculos.
  const ordenadas = [...configuracoes].sort(
    (a, b) => Number(a.tipo === "acervo") - Number(b.tipo === "acervo"),
  );
  for (const q of ordenadas) {
    const chave = q.tipo + "/" + normal(q.nome);
    if (nomesDeConfiguracao.has(chave))
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
    nomesDeConfiguracao.add(chave);
    const passo = await prepararConfiguracao(
      c,
      q,
      grupos.flatMap((g) => g.dados.passos),
    );
    const anterior = grupos.at(-1);
    if (anterior && anterior.dados.passos.length < 12) {
      grupos[grupos.length - 1] = montarRevisao({
        ...anterior.dados,
        passos: [...anterior.dados.passos, passo],
      });
    } else {
      grupos.push(
        montarRevisao({
          id: randomUUID(),
          org: c.org,
          usuario: c.usuario,
          objetivo: pedido.objetivo,
          fuso: fuso ?? "UTC",
          publico: null,
          vence: new Date(Date.now() + 15 * 60000).toISOString(),
          passos: [passo],
          conferidos: [],
        }),
      );
    }
  }
  const ajustes: Plano[] = [];
  for (const ajuste of pedido.ajustes ?? [])
    ajustes.push(await proporAjuste(c, ajuste, tarefas, fuso, fontes));
  grupos = incluirAjustesRevisados(grupos, ajustes, pedido.objetivo);
  const conversas = new Set<string>();
  for (const atendimento of pedido.atendimentos ?? []) {
    if (conversas.has(atendimento.conversa))
      throw new Impedimento("Há passos repetidos. Revise o pedido.");
    conversas.add(atendimento.conversa);
    grupos.push(await prepararRepasse(c, atendimento));
  }
  if (grupos.length > 8) throw new Impedimento(grande);
  return grupos.map((p) =>
    montarRevisao({ ...p.dados, objetivo: pedido.objetivo, via_catalogo: true }),
  );
}

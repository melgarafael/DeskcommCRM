import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import { createFollowupFlowSchema } from "@/lib/followup/api-schemas";
import { z } from "zod";
import { passoConfiguracaoIA } from "./configuracao-de-ia-schema";
import { passoOperacao } from "./operacao-ia-schema";
import { passoInbox } from "./apoio-inbox-schema";
import { passoRegistro } from "./registro-comercial-schema";
import { passoAmigo, passoClinico } from "./clinica-schema";
import { passoDeSetor, passoDeMeta } from "./gestao-da-empresa-schema";
import { passoDocumento, passoDiagnostico } from "./oportunidade-schema";
import { passoEditarTarefa } from "./tarefas-da-equipe-schema";
import { passoAtendimento } from "./atendimento-revisado-schema";
import { passoOperacaoRevisada } from "./operacao-revisada-schema";
import { passoEtapa, passoVersao } from "./mudancas-schema";
import { passoResponsavelDoNegocio } from "./responsavel-do-negocio-schema";
import { passoAgenda, passoResponsavel } from "./agenda-do-operador-schema";
import { passoDesfecho } from "./desfecho-schema";
import { passoCadastro, passoAcaoCampanha, passoDeProspeccao } from "./cadastro-comercial-schema";

const nome = z.string().trim().min(2).max(200);
const id = z.uuid();
const instante = z.iso.datetime({ offset: true });
export const pessoaDoPedido = z.strictObject({
  nome,
  email: z.email().max(254).nullable(),
  telefone: z
    .string()
    .regex(/^\+[1-9]\d{7,14}$/)
    .nullable(),
  se_ausente: z.enum(["perguntar", "cadastrar"]),
});
export const grupoDePessoas = z.strictObject({
  por: z.literal("pessoas"),
  pessoas: z.array(pessoaDoPedido).min(1).max(24),
});
export type PessoaDoPedido = z.infer<typeof pessoaDoPedido>;
export const grupoPorNomes = z.strictObject({
  por: z.literal("nomes"),
  nomes: z.array(nome).min(1).max(4),
});
export const grupoPorEtiqueta = z.strictObject({
  por: z.literal("etiqueta"),
  etiqueta: nome,
  dia_do_cadastro: z.iso.date().nullable(),
});
export const grupoPorCadastro = z.strictObject({
  por: z.literal("cadastro"),
  nome,
  email: z.email().max(254),
});
const grupo = z.discriminatedUnion("por", [grupoPorNomes, grupoPorEtiqueta, grupoPorCadastro]);
export const corrigirTratamento = z.strictObject({
  tipo: z.literal("tratamento"),
  campo: z.enum(["display_name", "phone_number", "email"]).optional(),
  depois: z.string().trim().min(1).max(200),
});
export const passosComerciais = [
  z.strictObject({
    tipo: z.literal("negocio"),
    funil: nome,
    etapa: nome.nullable(),
    titulo: nome,
    mover_se_aberto: z.boolean().nullable().optional(),
  }),
  z.strictObject({ tipo: z.literal("mover_negocio"), funil: nome, etapa: nome }),
  z.strictObject({ tipo: z.literal("usar_negocio"), funil: nome }),
  z.strictObject({
    tipo: z.literal("tarefa"),
    responsavel: nome.nullable().optional(),
    para_vendedor: z.boolean().nullable().optional(),
    titulo: nome,
    dia: z.iso.date(),
    hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
] as const;

const nomeDoFunilOuEtapa = z.string().trim().min(1).max(200);
const titulo = z.string().trim().min(2).max(80);
const etiqueta = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[^{}]+$/);
export const rotina = z.discriminatedUnion("recurso", [
  z.strictObject({
    recurso: z.literal("agente"),
    nome: titulo,
    instrucoes: z.string().trim().min(20).max(2000),
    fluxo: titulo.nullable(),
    funil: z.string().trim().min(1).max(200).nullable().optional(),
    ferramentas: z.array(z.string().min(1).max(120)).max(TETO_TOOLS_POR_AGENTE).optional(),
  }),
  z.strictObject({
    recurso: z.literal("fluxo"),
    nome: titulo,
    etapas: z
      .array(
        z.discriminatedUnion("acao", [
          z.strictObject({
            acao: z.literal("mensagem"),
            espera_minutos: z.number().int().min(5).max(129600),
            texto: z.string().trim().min(2).max(600),
          }),
          z.strictObject({
            acao: z.literal("lembrete"),
            espera_minutos: z.number().int().min(5).max(129600),
            texto: titulo,
            vence_em_dias: z.number().int().min(0).max(365),
          }),
        ]),
      )
      .min(1)
      .max(4),
  }),
  z.strictObject({
    recurso: z.literal("automacao"),
    nome: titulo,
    evento: z.enum([
      "lead.created",
      "lead.won",
      "lead.lost",
      "lead.stage_changed",
      "contact.phone_added",
      "contact.tag_added",
    ]),
    etiqueta: etiqueta.nullable(),
    recorte: z
      .strictObject({ funil: nomeDoFunilOuEtapa, etapa: nomeDoFunilOuEtapa.nullable() })
      .optional(),
    efeito: z.discriminatedUnion("acao", [
      z.strictObject({ acao: z.literal("etiquetar"), etiqueta }),
      z.strictObject({
        acao: z.literal("tarefa"),
        titulo,
        vence_em_dias: z.number().int().min(0).max(365),
      }),
      z.strictObject({
        acao: z.literal("tarefa_de_entrada"),
        entrada: nome.max(120),
        responsavel: nome.nullable(),
        titulo,
        vence_em_dias: z.number().int().min(0).max(365),
      }),
      z.strictObject({
        acao: z.literal("primeira_mensagem"),
        canal: nome,
        autorizacao: etiqueta,
        texto: z.string().trim().min(2).max(600),
      }),
      z.strictObject({ acao: z.literal("iniciar"), fluxo: titulo }),
    ]),
  }),
]);
export type Rotina = z.infer<typeof rotina>;
export type PedidoDeRotina = z.infer<typeof pedidoDeRotina>;
export type Rascunho = Extract<Passo, { tipo: "rascunho" }>;

const minutos = z.number().int().min(5).max(129600);
const nomeDoFluxo = createFollowupFlowSchema.shape.name;
export const alvoDoEnsaio = z.strictObject({ nome: nomeDoFluxo.nullable() });
export const pedidoDeEspera = alvoDoEnsaio.extend({
  rotulo: z.string().trim().min(1).max(60).nullable(),
  minutos_atuais: minutos.nullable(),
  novos_minutos: minutos,
});
export const pedidoDeRotina = z.strictObject({
  objetivo: z.string().trim().min(5).max(240),
  recursos: z.array(rotina).min(1).max(4),
  fluxos_existentes: z
    .array(
      z.strictObject({
        nome: nomeDoFluxo,
        ajuste: pedidoDeEspera.omit({ nome: true }).nullable(),
      }),
    )
    .max(3)
    .optional(),
});
export type AjusteDeEspera = Extract<Passo, { tipo: "espera" }>;

const nomeDoAgente = z.string().trim().min(1).max(200);
const etiquetaDaRegra = z
  .string()
  .trim()
  .min(2)
  .max(60)
  .refine(
    (v) =>
      !/[{}]/.test(v) &&
      Array.from(v).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
  );
export const nomesDaRotina = z.strictObject({
  agente: nomeDoAgente,
  regra: nomeDoAgente,
  fluxo: nomeDoAgente,
});
export const pedidoDeEtiqueta = z.strictObject({
  nome: nome.nullable(),
  somente_com_falha: z.boolean(),
  nova_etiqueta: etiquetaDaRegra,
});
export const pedidoDoAgente = z.strictObject({
  nome: nomeDoAgente.nullable(),
  operacao: z.discriminatedUnion("tipo", [
    z.strictObject({ tipo: z.literal("teste"), fala: z.string().trim().min(1).max(2000) }),
    z.strictObject({
      tipo: z.literal("instrucao"),
      trecho: z.string().min(1).max(2000).nullable(),
      texto: z.string().trim().min(1).max(2000),
    }),
  ]),
});
const passoDoAgente = z.strictObject({
  tipo: z.literal("agente"),
  id,
  nome: nomeDoAgente,
  rascunho: id,
  numero: z.number().int().positive(),
  revisao: z.string().regex(/^\d+$/),
  operacao: pedidoDoAgente.shape.operacao,
  resultado: z.union([id, z.string().regex(/^[a-f0-9]{64}$/)]),
});
export type PassoDoAgente = z.infer<typeof passoDoAgente>;
const vinculosPublicados = z.strictObject({
  total: z.number().int().nonnegative(),
  nomes: z.array(z.string()).max(6),
  hash: z.string().length(64),
});
const pessoa = z.strictObject({ id, nome: z.string(), versao: instante });
const referenciaComercial = pessoa.extend({ versao: instante.nullable() });
const alvoDaInbox = {
  id,
  pessoa: z.string(),
  ficha: id,
  setor: id.nullable(),
  dono: id.nullable(),
  versao: instante,
};
export const passo = z.discriminatedUnion("tipo", [
  passoDoAgente,
  z.strictObject({ tipo: z.literal("usar_fluxo"), id, nome: nomeDoFluxo, versao: instante }),
  z.strictObject({
    tipo: z.literal("vinculo_da_regra"),
    nomes: nomesDaRotina,
    id,
    agente: id,
    fluxo: id,
    ativa: z.literal(false),
    versao: instante,
    contexto: z.string().regex(/^[a-f0-9]{64}$/),
    resultado: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    tipo: z.literal("etiqueta_da_regra"),
    id,
    nome: z.string(),
    versao: instante,
    ativa: z.boolean(),
    entrada: z.string(),
    antes: z.string(),
    depois: etiquetaDaRegra,
  }),
  z.strictObject({
    tipo: z.literal("publicacao"),
    id,
    nome: z.string(),
    versao: instante,
    anterior: id.nullable(),
    hash: z.string().length(64),
    seguinte: z.strictObject({ id, nome: z.string(), versao: instante }).nullable(),
    regras: vinculosPublicados,
    agentes: vinculosPublicados,
    alcance: z.array(z.strictObject({ rotulo: z.string(), valor: z.string() })),
    gatilho: z.string(),
    passos: z.array(z.string()).max(10),
    total: z.number().int().nonnegative(),
  }),
  z.strictObject({
    tipo: z.literal("retomada"),
    id,
    operacao: id,
    versao: instante,
    pessoa: z.string(),
    nome: z.string(),
    contatoId: id,
    conversa: id.nullable(),
    pausa: id.nullable(),
    esperaMs: z.number().int().nonnegative(),
    estadoDeVolta: z.enum(["active", "waiting_reply"]),
  }),
  z.strictObject({
    tipo: z.literal("espera"),
    id,
    nome: nomeDoFluxo,
    versao: instante,
    no: z.string().min(1),
    rotulo: z.string().max(60),
    antes: z.number().min(5).max(129600),
    depois: minutos,
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.strictObject({
    tipo: z.literal("rascunho"),
    id,
    conteudo: rotina,
    captacao: z
      .strictObject({
        entrada: z.strictObject({ id, nome: z.string(), ativa: z.boolean() }),
        responsavel: z.strictObject({ id, nome: z.string() }).nullable(),
      })
      .optional(),
    canal_saida: z
      .strictObject({ id, nome, primeiro_contato: z.literal(true).optional() })
      .optional(),
    fluxo_id: id.nullable(),
    destino: z.strictObject({ funil: pessoa, etapa: pessoa.nullable() }).optional(),
    versao: instante.nullable(),
  }),
  z.strictObject({
    tipo: z.literal("regra"),
    id,
    nome: z.string(),
    versao: instante,
    ativa: z.boolean(),
    entrada: nome.nullable(),
    saida: nome.nullable(),
    acompanhamento: z
      .strictObject({
        id,
        nome: z.string(),
        publicacao: id,
        tipos_de_passo: z.array(z.string()).min(1).max(32),
        evento: z.enum(["lead.created", "lead.won", "lead.lost"]),
      })
      .optional(),
    pendentes: z.number().int().nonnegative().optional(),
  }),

  z.strictObject({
    tipo: z.literal("ficha"),
    id,
    nome,
    email: pessoaDoPedido.shape.email,
    telefone: pessoaDoPedido.shape.telefone,
    versao: instante.nullable(),
  }),
  passoConfiguracaoIA,
  passoCadastro,
  passoAcaoCampanha,
  passoDeSetor,
  passoDeMeta,
  passoOperacao,
  passoInbox,
  passoRegistro,
  passoAmigo,
  passoClinico,
  passoResponsavel,
  passoAgenda,
  passoDesfecho,
  passoAtendimento,
  passoOperacaoRevisada,
  passoEtapa,
  passoVersao,
  passoResponsavelDoNegocio,
  passoDocumento,
  passoDiagnostico,
  passoEditarTarefa,
  passoDeProspeccao,
  z.strictObject({
    tipo: z.literal("repasse"),
    ...alvoDaInbox,
    operacao: id,
    destino: id,
    atendente: z.string(),
    donoAnterior: z.string().nullable(),
    numero: id.nullable(),
    nomeNumero: z.string().nullable(),
    negocio: z.enum(["acompanha", "fica"]).nullable(),
  }),
  z.strictObject({
    tipo: z.literal("nota_interna"),
    ...alvoDaInbox,
    operacao: id,
    texto: z.string().min(1).max(4096),
    aposRepasse: id.nullable(),
  }),
  z.strictObject({
    tipo: z.literal("setor_da_conversa"),
    ...alvoDaInbox,
    operacao: id,
    destino: id,
    nomeSetor: z.string(),
    setorAnterior: z.string().nullable(),
    aposRepasse: id.nullable(),
  }),
  z.strictObject({
    tipo: z.literal("negocio"),
    contato: referenciaComercial,
    funil: pessoa,
    etapa: pessoa,
    titulo: z.string(),
    existente: pessoa.nullable(),
    responsavel: z.strictObject({ id, nome: z.string().nullable() }).nullable().optional(),
    origem: pessoa.optional(),
  }),
  z.strictObject({
    tipo: z.literal("tratamento"),
    contato: pessoa,
    antes: z.string().nullable(),
    campo: corrigirTratamento.shape.campo,
    depois: corrigirTratamento.shape.depois,
  }),
  z.strictObject({
    tipo: z.literal("tarefa"),
    responsavel: z.strictObject({ id, nome }).optional(),
    para_vendedor: z.literal(true).optional(),
    contato: referenciaComercial,
    titulo: nome,
    prazo: instante,
    negocio: z.number().int().nonnegative().nullable(),
  }),
]);
export const recibo = z.strictObject({
  arquivo: z.string().max(180).optional(),
  avisos: z.array(z.string()).optional(),
  retomada: z
    .object({
      estado: z.enum(["active", "waiting_reply"]),
      proxima: instante,
      avancou: z.boolean(),
    })
    .optional(),
  previa: z
    .strictObject({
      texto: z.string().max(8000).nullable(),
      bloqueada: z.boolean(),
    })
    .optional(),

  id,
  versao: instante,
});
export const dadosDoPlano = z.strictObject({
  id,
  objetivo: z.string().trim().min(5).max(240).optional(),
  org: id,
  usuario: id,
  vence: instante,
  fuso: z.string().max(80),
  via_catalogo: z.literal(true).optional(),
  publico: z
    .union([grupo, grupoPorEtiqueta.extend({ selecionados: z.array(id).min(1).max(4) })])
    .nullable(),
  passos: z.array(passo).min(1).max(12),
  conferidos: z.array(recibo).max(12),
});
export type Passo = z.infer<typeof passo>;
export type ReciboDoPasso = z.infer<typeof recibo>;
export type DadosDoPlano = z.infer<typeof dadosDoPlano>;

export type PedidoDePlano = { passos: z.infer<(typeof passosComerciais)[number]>[] };
export type Plano = { dados: DadosDoPlano };
export const montarRevisao = (dados: DadosDoPlano): Plano => ({ dados: dadosDoPlano.parse(dados) });

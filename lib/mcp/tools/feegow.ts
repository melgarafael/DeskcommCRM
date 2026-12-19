import { z } from "zod";
import { ferramentaCatalogoFeegow, permissoesCatalogoFeegow } from "@/lib/feegow/permissoes";
import { agendarNoFeegow, pedidoFeegow, telefoneDoContato } from "@/lib/feegow/agendar";
import {
  agoraNaClinica,
  agendaDeLeitura,
  conferirSelecaoFeegow,
  selecaoAgenda,
} from "@/lib/feegow/cliente";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";
import type { McpContext, McpToolDefinition } from "../types";

const periodo = z.strictObject({
  inicio: z.iso.date(),
  fim: z.iso.date(),
  selecao: selecaoAgenda.optional(),
});
const revisar = {
  error: "feegow_revisao",
  mensagem: "Não confirme. Encaminhe para a recepção verificar no Feegow antes de repetir.",
};
const outraVaga = {
  error: "feegow_vaga_indisponivel",
  mensagem: "Consulte novamente e ofereça outro horário.",
};

const filtroCatalogo = z.strictObject({
  especialidade_id: z.number().int().positive().optional(),
  profissional_id: z.number().int().positive().optional(),
});

const ferramentasCatalogo: McpToolDefinition[] = permissoesCatalogoFeegow.map(
  ([operacao, descricao]) => ({
    name: ferramentaCatalogoFeegow(operacao),
    description: `${descricao} da unidade padrão no Feegow. Para consultas particulares, informe a especialidade e o profissional quando conhecidos.`,
    inputSchema: filtroCatalogo.shape,
    category: "read",
    requiresRole: "ai_operator",
    requiresScope: "mcp:read",
    handler: async (raw, ctx) => {
      try {
        const filtros = filtroCatalogo.parse(raw);
        if (!(await feegowLigado())) return revisar;
        const db = bancoFeegow();
        const conexao = await carregarConexao(ctx.organizationId, db);
        if (!conexao?.agenda.operacoes_catalogo.includes(operacao)) {
          return {
            error: "feegow_permissao",
            mensagem: "A clínica não habilitou esta operação para o agente.",
          };
        }
        const api = await apiDaConexao(db, conexao.segredo);
        const itens = await api.catalogo(
          operacao === "planos" ? "convenios" : operacao,
          { ...conexao.agenda, ...filtros },
          filtros.especialidade_id !== undefined,
        );
        const escopo = itens.filter(
          (item) => operacao !== "locais" || item.unidade_id === conexao.agenda.unidade_id,
        );
        const escopoDoAgente = escopo.filter(
          (item) => operacao !== "profissionais" || profissionalPermitido(conexao, Number(item.id)),
        );
        return {
          itens: escopoDoAgente
            .slice(0, 100)
            .map(({ id, nome, valor_centavos, planos }) =>
              operacao === "planos"
                ? { convenio_id: id, nome, planos }
                : { id, nome, valor_centavos },
            ),
          truncado: escopoDoAgente.length > 100,
        };
      } catch {
        return revisar;
      }
    },
  }),
);

const identidadePaciente = z.strictObject({
  nascimento: z.iso.date(),
  cpf: z
    .string()
    .regex(/^\d{11}$/)
    .optional(),
});
const intervaloPaciente = identidadePaciente.extend({
  inicio: z.iso.date(),
  fim: z.iso.date(),
});
const intervaloProfissionais = periodo.omit({ selecao: true }).extend({
  especialidade_id: z.number().int().positive(),
});
const semPermissao = {
  error: "feegow_permissao",
  mensagem: "A clínica não habilitou esta operação para o agente.",
};
const foraDoProfissional = {
  error: "feegow_profissional",
  mensagem: "Consulte vagas do profissional autorizado pela clínica.",
};
const cadastroNaoIdentificado = {
  error: "feegow_paciente_nao_identificado",
  mensagem: "O cadastro do contato não pôde ser confirmado. Encaminhe para a recepção.",
};
const periodoInvalido = {
  error: "feegow_periodo_invalido",
  mensagem: "Confira a ordem e o intervalo entre as datas.",
};

/** Com profissional autorizado, a IA só lê a agenda dele. Sem autorizado, não restringe. */
export function profissionalPermitido(
  conexao: { agenda: { agente_profissional_id?: number } },
  profissionalId: number | undefined,
): boolean {
  const autorizado = conexao.agenda.agente_profissional_id;
  return autorizado === undefined || profissionalId === autorizado;
}

function periodoValido(inicio: string, fim: string, maximoDias: number) {
  return fim >= inicio && Date.parse(fim) - Date.parse(inicio) < maximoDias * 86400000;
}

type LeituraContexto = {
  db: ReturnType<typeof bancoFeegow>;
  api: Awaited<ReturnType<typeof apiDaConexao>>;
  conexao: NonNullable<Awaited<ReturnType<typeof carregarConexao>>>;
  ctx: McpContext;
};

function leituraFeegow<S extends z.ZodRawShape>(
  operacao:
    | "buscar_paciente"
    | "cadastro_paciente"
    | "medicos_paciente"
    | "consultas_paciente"
    | "profissionais_disponiveis"
    | "calendario",
  descricao: string,
  regra: z.ZodObject<S>,
  executar: (entrada: z.output<z.ZodObject<S>>, deps: LeituraContexto) => Promise<unknown>,
): McpToolDefinition {
  return {
    name: ferramentaCatalogoFeegow(operacao),
    description: descricao,
    inputSchema: regra.shape,
    category: "read",
    requiresRole: "ai_operator",
    requiresScope: "mcp:read",
    redigirParaAuditoria: () => ({}),
    handler: async (raw, ctx) => {
      try {
        const entrada = regra.parse(raw);
        if (!(await feegowLigado())) return revisar;
        const db = bancoFeegow();
        const conexao = await carregarConexao(ctx.organizationId, db);
        if (!conexao?.agenda.operacoes_catalogo.includes(operacao)) return semPermissao;
        return await executar(entrada, {
          db,
          api: await apiDaConexao(db, conexao.segredo),
          conexao,
          ctx,
        });
      } catch {
        return revisar;
      }
    },
  };
}

async function pacienteDoTurno(
  { db, api, ctx }: LeituraContexto,
  { nascimento, cpf }: z.infer<typeof identidadePaciente>,
) {
  const telefone = await telefoneDoContato(ctx, db);
  return telefone ? api.paciente(telefone, nascimento, cpf) : null;
}

const descricaoIdentidade =
  "Use a data de nascimento informada pelo próprio contato desta conversa. Se informado, o CPF complementa a busca pelo telefone do contato.";

async function lerConsultas(
  entrada: z.infer<typeof intervaloPaciente>,
  deps: LeituraContexto,
  somenteMedicos: boolean,
) {
  const { inicio, fim } = entrada;
  if (!periodoValido(inicio, fim, 62)) return periodoInvalido;
  const id = await pacienteDoTurno(deps, entrada);
  if (!id) return cadastroNaoIdentificado;
  const consultas = await deps.api.consultasDoPaciente(
    id,
    deps.conexao.agenda.unidade_id,
    inicio,
    fim,
  );
  if (!somenteMedicos) return consultas;
  const ids = new Set(consultas.itens.map((item) => item.profissional_id));
  const profissionais = await deps.api.catalogo("profissionais", deps.conexao.agenda);
  return {
    itens: profissionais
      .filter((item) => ids.has(Number(item.id)))
      .map(({ id, nome }) => ({ id, nome })),
    truncado: consultas.truncado,
  };
}

const ferramentasDeAtendimento = [
  leituraFeegow(
    "buscar_paciente",
    `Verifica se o contato tem um cadastro único no Feegow. ${descricaoIdentidade}`,
    identidadePaciente,
    async (entrada, deps) =>
      (await pacienteDoTurno(deps, entrada)) ? { encontrado: true } : cadastroNaoIdentificado,
  ),
  leituraFeegow(
    "cadastro_paciente",
    `Consulta nome e nome social do cadastro confirmado. ${descricaoIdentidade}`,
    identidadePaciente,
    async (entrada, deps) => {
      const id = await pacienteDoTurno(deps, entrada);
      if (!id) return cadastroNaoIdentificado;
      const { nome, nome_social } = await deps.api.cadastro(id);
      return { nome, nome_social };
    },
  ),
  leituraFeegow(
    "medicos_paciente",
    `Mostra profissionais ativos com consulta do paciente em um período de até 62 dias. ${descricaoIdentidade}`,
    intervaloPaciente,
    (entrada, deps) => lerConsultas(entrada, deps, true),
  ),
  leituraFeegow(
    "consultas_paciente",
    `Consulta as marcações do paciente em um período de até 62 dias. ${descricaoIdentidade}`,
    intervaloPaciente,
    (entrada, deps) => lerConsultas(entrada, deps, false),
  ),
  leituraFeegow(
    "profissionais_disponiveis",
    "Lista os profissionais com vagas por especialidade na unidade padrão. Use um intervalo de até 14 dias.",
    intervaloProfissionais,
    async ({ inicio, fim, especialidade_id }, { api, conexao }) => {
      const agora = agoraNaClinica(conexao.agenda.fuso);
      if (!periodoValido(inicio, fim, 14) || inicio < agora.slice(0, 10)) return periodoInvalido;
      const [ids, profissionais] = await Promise.all([
        api.profissionaisDisponiveis(
          conexao.agenda.unidade_id,
          especialidade_id,
          inicio,
          fim,
          agora,
        ),
        api.catalogo(
          "profissionais",
          { unidade_id: conexao.agenda.unidade_id, especialidade_id },
          true,
        ),
      ]);
      const disponiveis = new Set(ids);
      return {
        itens: profissionais
          .filter((item) => disponiveis.has(Number(item.id)))
          .filter((item) => profissionalPermitido(conexao, Number(item.id)))
          .map(({ id, nome }) => ({ id, nome })),
      };
    },
  ),
  leituraFeegow(
    "calendario",
    "Lista as datas do calendário com vagas para a seleção informada, em até 14 dias.",
    periodo.extend({ selecao: selecaoAgenda }),
    async ({ inicio, fim, selecao }, { api, conexao }) => {
      const agora = agoraNaClinica(conexao.agenda.fuso);
      if (!periodoValido(inicio, fim, 14) || inicio < agora.slice(0, 10)) return periodoInvalido;
      const agenda = {
        unidade_id: conexao.agenda.unidade_id,
        fuso: conexao.agenda.fuso,
        ...selecao,
      };
      if (!profissionalPermitido(conexao, agenda.profissional_id)) return foraDoProfissional;
      if (!(await conferirSelecaoFeegow(api, agenda))) return outraVaga;
      const vagas = await api.vagas(agenda, inicio, fim);
      return {
        datas: [
          ...new Set(
            vagas.filter((vaga) => `${vaga.data} ${vaga.horario}` > agora).map((vaga) => vaga.data),
          ),
        ],
      };
    },
  ),
];

export const feegowTools: readonly McpToolDefinition[] = [
  ...ferramentasCatalogo,
  ...ferramentasDeAtendimento,
  {
    name: "crm_feegow_consultar_vagas",
    description:
      "Consulta até 14 dias no Feegow. Informe a seleção de local, especialidade, profissional e consulta obtida dos catálogos. Use a mesma seleção para marcar.",
    inputSchema: periodo.shape,
    category: "read",
    requiresRole: "ai_operator",
    requiresScope: "mcp:read",
    handler: async (raw, ctx) => {
      try {
        const { inicio, fim, selecao } = periodo.parse(raw);
        if (!periodoValido(inicio, fim, 14))
          return {
            error: "feegow_periodo_invalido",
            mensagem: "Escolha um período de até 14 dias.",
          };
        if (!(await feegowLigado())) return revisar;
        const db = bancoFeegow();
        const conexao = await carregarConexao(ctx.organizationId, db);
        if (!conexao) return revisar;
        if (!conexao.agenda.agente_pode_consultar)
          return {
            error: "feegow_permissao",
            mensagem: "A clínica desativou a consulta de horários pelo agente.",
          };
        const agenda = z.object(agendaDeLeitura.shape).safeParse({ ...conexao.agenda, ...selecao });
        if (!agenda.success)
          return {
            error: "feegow_selecao",
            mensagem: "Selecione local, especialidade, profissional e consulta nos catálogos.",
          };
        if (!profissionalPermitido(conexao, agenda.data.profissional_id)) return foraDoProfissional;
        const agora = agoraNaClinica(conexao.agenda.fuso);
        if (inicio < agora.slice(0, 10))
          return { error: "feegow_periodo_invalido", mensagem: "Consulte a partir de hoje." };
        const api = await apiDaConexao(db, conexao.segredo);
        if (selecao && !(await conferirSelecaoFeegow(api, agenda.data))) return outraVaga;
        const vagas = await api.vagas(agenda.data, inicio, fim);
        return {
          connection_id: conexao.id,
          fuso: conexao.agenda.fuso,
          selecao,
          vagas: vagas.filter((v) => `${v.data} ${v.horario}` > agora).slice(0, 30),
        };
      } catch {
        return revisar;
      }
    },
  },
  {
    name: "crm_feegow_marcar_consulta",
    description:
      "Marca consulta particular após o paciente confirmar o horário neste atendimento. Use a seleção e a conexão retornadas pela consulta de vagas. Para a primeira consulta, peça autorização para cadastrar e informe nome completo e CPF em novo_paciente. Confirme ao paciente somente com protocolo_feegow; se encaminhado for true, aguarde a recepção.",
    inputSchema: pedidoFeegow.shape,
    category: "write",
    requiresRole: "ai_operator",
    requiresScope: "mcp:write",
    redigirParaAuditoria: () => ({}),
    handler: agendarNoFeegow,
  },
];

import { z } from "zod";
import { permissoesFeegow } from "./permissoes";
import { fusoValido } from "@/lib/tempo/fusos";

const id = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .pipe(z.coerce.number<string | number>().int().positive());
export const escolha = z.strictObject({
  data: z.iso.date(),
  horario: z.iso.time({ precision: 0 }),
});
export const agendaSchema = z.strictObject({
  unidade_id: z.number().int().nonnegative(),
  local_id: z.number().int().nonnegative(),
  profissional_id: z.number().int().positive(),
  especialidade_id: z.number().int().positive(),
  procedimento_id: z.number().int().positive(),
  valor_centavos: z.number().int().nonnegative(),
  fuso: z.string().refine(fusoValido),
});
export type AgendaFeegow = z.infer<typeof agendaSchema>;
export const configuracaoAgendaSchema = agendaSchema.pick({ unidade_id: true, fuso: true });
export const permissoesCatalogoSchema = z
  .array(z.enum(permissoesFeegow.map(([id]) => id)))
  .max(permissoesFeegow.length)
  .refine((valores) => new Set(valores).size === valores.length);

export const agendaSalvaSchema = agendaSchema
  .partial()
  .required({ unidade_id: true, fuso: true })
  .extend({
    agenda_principal: z.boolean().default(false),
    agente_profissional_id: z.number().int().positive().optional(),
    agente_pode_consultar: z.boolean().default(true),
    operacoes_catalogo: permissoesCatalogoSchema.default([]),
  });
export type AgendaSalva = z.infer<typeof agendaSalvaSchema>;
export const agendaDeLeitura = agendaSchema.omit({ valor_centavos: true });
type AgendaDeLeitura = z.infer<typeof agendaDeLeitura>;

export const selecaoAgenda = agendaSchema.pick({
  local_id: true,
  especialidade_id: true,
  profissional_id: true,
  procedimento_id: true,
});
const idConsulta = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive());
export function filtrosDaAgenda(query: URLSearchParams) {
  return z
    .object({
      local_id: z
        .string()
        .regex(/^\d+$/)
        .transform(Number)
        .pipe(z.number().int().nonnegative())
        .optional(),
      especialidade_id: idConsulta.optional(),
      profissional_id: idConsulta.optional(),
      procedimento_id: idConsulta.optional(),
    })
    .safeParse(Object.fromEntries(query));
}

const br = (iso: string) => iso.split("-").reverse().join("-");
const caminhos = {
  vagas: "appoints/available-schedule",
  pacientes: "patient/list",
  cadastro: "patient/search",
  cadastrar: "patient/create",
  marcar: "appoints/new-appoint",
  agenda: "appoints/search",
  unidades: "company/list-unity",
  locais: "company/list-local",
  profissionais: "professional/list",
  especialidades: "specialties/list",
  procedimentos: "procedures/list",
  convenios: "insurance/list",
  situacoes: "appoints/status",
} as const;

export const catalogoFeegow = z.enum([
  "unidades",
  "locais",
  "profissionais",
  "especialidades",
  "procedimentos",
  "convenios",
]);
type Categoria = z.infer<typeof catalogoFeegow>;
const camposCatalogo = {
  unidades: ["unidade_id", "nome_fantasia"],
  locais: ["id", "local"],
  profissionais: ["profissional_id", "nome"],
  especialidades: ["especialidade_id", "nome"],
  procedimentos: ["procedimento_id", "nome"],
  convenios: ["convenio_id", "nome"],
} as const satisfies Record<Categoria, readonly [string, string]>;

const esquemaUnidades = z.object({
  matriz: z.array(
    z.object({ unidade_id: z.coerce.number().int().nonnegative(), nome_fantasia: z.string() }),
  ),
  unidades: z.array(
    z.object({ unidade_id: z.coerce.number().int().nonnegative(), nome_fantasia: z.string() }),
  ),
});
export const filtroPaciente = z
  .strictObject({
    tipo: z.enum(["cpf", "telefone"]),
    valor: z
      .string()
      .max(24)
      .regex(/^[\d ().+\-]+$/)
      .transform((valor) => valor.replace(/\D/g, "")),
  })
  .refine(({ tipo, valor }) =>
    tipo === "cpf" ? valor.length === 11 : [10, 11].includes(valor.length),
  );

export class HorarioFeegowRecusado extends Error {}

export function clienteFeegow(token: string, requisitar: typeof fetch = fetch) {
  async function pedir(operacao: keyof typeof caminhos, dados: Record<string, string | number>) {
    const url = new URL(caminhos[operacao], "https://api.feegow.com/v1/api/");
    const escrita = operacao === "marcar" || operacao === "cadastrar";
    if (!escrita) for (const [k, v] of Object.entries(dados)) url.searchParams.set(k, String(v));
    const resposta = await requisitar(url, {
      method: escrita ? "POST" : "GET",
      redirect: "error",
      headers: { "x-access-token": token, "Content-Type": "application/json" },
      body: escrita ? JSON.stringify(dados) : undefined,
      signal: AbortSignal.timeout(7000),
    });
    if (operacao === "marcar" && resposta.status === 409) throw new HorarioFeegowRecusado();
    if (!resposta.ok) throw new Error("Feegow indisponível ou credencial recusada.");
    return z.object({ success: z.literal(true), content: z.unknown() }).parse(await resposta.json())
      .content;
  }

  async function gradeDeVagas(
    filtros: Record<string, string | number>,
    unidade: number,
    inicio: string,
    fim: string,
  ) {
    const raw = await pedir("vagas", {
      ...filtros,
      unidade_id: unidade,
      data_start: br(inicio),
      data_end: br(fim),
    });
    const profissional = z.object({
      local_id: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
    });
    const grade =
      z
        .object({
          profissional_id: z
            .union([z.array(profissional.nullish()), z.record(z.string(), profissional)])
            .optional(),
        })
        .parse(raw).profissional_id ?? {};
    return Object.fromEntries(Object.entries(grade));
  }

  function extrairVagas(local: unknown, inicio: string, fim: string) {
    const datas = z.record(z.iso.date(), z.array(escolha.shape.horario)).parse(local ?? {});
    return Object.entries(datas)
      .sort(([a], [b]) => a.localeCompare(b))
      .filter(([data]) => data >= inicio && data <= fim)
      .flatMap(([data, horarios]) =>
        [...new Set(horarios)].sort().map((horario) => ({ data, horario })),
      );
  }

  return {
    async unidades() {
      const lista = esquemaUnidades.parse(await pedir("unidades", {}));
      return [...lista.matriz, ...lista.unidades].map((item) => ({
        id: item.unidade_id,
        nome: item.nome_fantasia,
      }));
    },
    async buscarPacientes(filtro: z.infer<typeof filtroPaciente>) {
      const linhas = await pedir("pacientes", { [filtro.tipo]: filtro.valor, limit: 20 });
      return z.array(z.object({ patient_id: id, nome: z.string() })).parse(linhas);
    },
    async aniversariantes(data: string) {
      const mesDia = data.slice(5);
      const pacientes = z
        .array(
          z.object({
            patient_id: id,
            nome: z.string(),
            nascimento: z.string().nullish(),
          }),
        )
        .parse(await pedir("pacientes", { data_aniversario: mesDia, limit: 50 }));
      return pacientes
        .filter(
          ({ nascimento }) =>
            nascimento?.slice(5) === mesDia || nascimento?.slice(0, 5) === br(data).slice(0, 5),
        )
        .map(({ patient_id, nome }) => ({ patient_id, nome }));
    },
    async cadastro(pacienteId: number) {
      const cadastro = z
        .object({ id, nome: z.string(), nome_social: z.string().nullish() })
        .parse(await pedir("cadastro", { paciente_id: pacienteId, photo: 0 }));
      if (cadastro.id !== pacienteId) throw new Error("Cadastro divergente.");
      return cadastro;
    },
    async consultasDoPaciente(pacienteId: number, unidade: number, inicio: string, fim: string) {
      const itens = z
        .array(
          z.object({
            agendamento_id: id,
            paciente_id: id,
            data: z.string(),
            horario: escolha.shape.horario,
            profissional_id: id,
            status_id: id,
            unidade_id: z.coerce.number().int().nonnegative(),
          }),
        )
        .parse(
          await pedir("agenda", {
            paciente_id: pacienteId,
            unidade_id: unidade,
            data_start: br(inicio),
            data_end: br(fim),
            list_procedures: 1,
            start: 0,
            offset: 50,
          }),
        );
      return {
        itens: itens
          .filter((item) => item.paciente_id === pacienteId && item.unidade_id === unidade)
          .flatMap(({ data, agendamento_id, horario, profissional_id, status_id }) => {
            const dia = z.iso
              .date()
              .safeParse(data.includes("-") && data.split("-")[0]?.length === 2 ? br(data) : data);
            return dia.success && dia.data >= inicio && dia.data <= fim
              ? [{ data: dia.data, agendamento_id, horario, profissional_id, status_id }]
              : [];
          }),
        truncado: itens.length >= 50,
      };
    },
    async vagas(agenda: AgendaDeLeitura, inicio: string, fim: string) {
      const grade = await gradeDeVagas(
        {
          tipo: "P",
          procedimento_id: agenda.procedimento_id,
          profissional_id: agenda.profissional_id,
        },
        agenda.unidade_id,
        inicio,
        fim,
      );
      const locais = Object.fromEntries(
        Object.entries(grade[String(agenda.profissional_id)]?.local_id ?? {}),
      );
      return extrairVagas(locais[String(agenda.local_id)], inicio, fim);
    },
    async profissionaisDisponiveis(
      unidade: number,
      especialidade: number,
      inicio: string,
      fim: string,
      agora: string,
    ) {
      const grade = await gradeDeVagas(
        { tipo: "E", especialidade_id: especialidade },
        unidade,
        inicio,
        fim,
      );
      return Object.entries(grade).flatMap(([profissional, item]) => {
        const profissionalId = id.safeParse(profissional);
        if (!profissionalId.success) return [];
        const temVaga = Object.values(item?.local_id ?? {}).some((local) =>
          extrairVagas(local, inicio, fim).some((vaga) => `${vaga.data} ${vaga.horario}` > agora),
        );
        return temVaga ? [profissionalId.data] : [];
      });
    },
    async catalogo(
      categoria: Categoria,
      agenda: Pick<AgendaSalva, "unidade_id" | "especialidade_id" | "profissional_id">,
      filtrarProfissionais = false,
    ) {
      const filtros: Record<string, string | number> = {};
      if (categoria !== "unidades" && categoria !== "locais")
        filtros.unidade_id = agenda.unidade_id;
      if (categoria === "profissionais") {
        filtros.ativo = 1;
        if (filtrarProfissionais)
          if (agenda.especialidade_id !== undefined)
            filtros.especialidade_id = agenda.especialidade_id;
      }
      if (categoria === "procedimentos") {
        filtros.tipo_procedimento = 2;
        if (agenda.profissional_id !== undefined) filtros.profissional_id = agenda.profissional_id;
        if (agenda.especialidade_id !== undefined)
          filtros.especialidade_id = agenda.especialidade_id;
      }
      const raw = await pedir(categoria, filtros);
      const lista = z.array(z.record(z.string(), z.unknown()));
      const unidades = z.object({ matriz: lista, unidades: lista });
      const matriz = categoria === "unidades" ? unidades.parse(raw) : null;
      const dados = matriz ? [...matriz.matriz, ...matriz.unidades] : lista.parse(raw);
      const [campoId, campoNome] = camposCatalogo[categoria];
      return dados.flatMap((item) => {
        const codigo = z.union([z.number(), z.string().regex(/^\d+$/)]).safeParse(item[campoId]);
        if (!codigo.success || typeof item[campoNome] !== "string") return [];
        const unidade = item.unidade_id == null ? null : Number(item.unidade_id);
        const planos =
          categoria === "convenios"
            ? z
                .array(z.object({ plano_id: id, plano: z.string() }))
                .catch([])
                .parse(item.planos)
            : [];
        return [
          {
            id: codigo.data,
            nome: item[campoNome],
            unidade_id: unidade,
            planos,
            valor_centavos:
              categoria === "procedimentos" &&
              typeof item.valor === "number" &&
              Number.isSafeInteger(item.valor) &&
              item.valor >= 0
                ? item.valor
                : null,
          },
        ];
      });
    },
    async situacoes() {
      return z.array(z.object({ id, status: z.string() })).parse(await pedir("situacoes", {}));
    },
    async agendaGeral(unidade: number, data: string) {
      const registros = await pedir("agenda", {
        unidade_id: unidade,
        data_start: br(data),
        data_end: br(data),
        list_procedures: 1,
        start: 0,
        offset: 100,
      });
      const consultas = z
        .array(
          z.object({
            agendamento_id: id,
            data: z.string(),
            horario: escolha.shape.horario,
            status_id: id,
            unidade_id: z.coerce.number().int().nonnegative(),
          }),
        )
        .parse(registros);
      return {
        consultas: consultas
          .filter(
            (item) => item.unidade_id === unidade && (item.data === data || item.data === br(data)),
          )
          .map(({ agendamento_id, horario, status_id }) => ({ agendamento_id, horario, status_id }))
          .sort((a, b) => a.horario.localeCompare(b.horario)),
        pode_haver_mais: consultas.length >= 100,
      };
    },
    async consultas(agenda: AgendaDeLeitura, data: string) {
      const registros = await pedir("agenda", {
        profissional_id: agenda.profissional_id,
        unidade_id: agenda.unidade_id,
        data_start: br(data),
        data_end: br(data),
        limit: 100,
        offset: 0,
      });
      const consultas = z
        .array(
          z.object({
            agendamento_id: id,
            data: z.string(),
            horario: escolha.shape.horario,
            local_id: z.coerce.number().int().nonnegative(),
            profissional_id: id,
            unidade_id: z.coerce.number().int().nonnegative(),
            status_id: id,
          }),
        )
        .parse(registros);
      return {
        consultas: consultas
          .filter(
            (item) =>
              (item.data === br(data) || item.data === data) &&
              item.local_id === agenda.local_id &&
              item.unidade_id === agenda.unidade_id &&
              item.profissional_id === agenda.profissional_id,
          )
          .sort((a, b) => a.horario.localeCompare(b.horario)),
        pode_haver_mais: consultas.length >= 100,
      };
    },
    async cadastrarPaciente(nome: string, cpf: string, nascimento: string, telefone: string) {
      const raw = await pedir("cadastrar", {
        nome_completo: nome,
        cpf,
        data_nascimento: nascimento,
        celular: telefone,
      });
      return z.object({ paciente_id: id }).parse(raw).paciente_id;
    },
    async paciente(telefone: string, nascimento: string, cpf?: string) {
      const raw = await pedir("pacientes", { telefone, ...(cpf && { cpf }), limit: 50 });
      const telefoneLocal = (s: string) => s.replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
      const candidatos = z
        .array(
          z.object({
            patient_id: id,
            celular: z.string().nullable().optional(),
            nascimento: z.string().nullable().optional(),
          }),
        )
        .parse(raw);
      if (candidatos.length >= 50) return null;
      const encontrados = candidatos.filter(
        (p) =>
          p.celular &&
          telefoneLocal(p.celular) === telefone &&
          (p.nascimento === nascimento || p.nascimento === br(nascimento)),
      );
      return encontrados.length === 1 ? encontrados[0]!.patient_id : null;
    },
    async marcar(agenda: AgendaFeegow, pacienteId: number, vaga: z.infer<typeof escolha>) {
      const raw = await pedir("marcar", {
        local_id: agenda.local_id,
        paciente_id: pacienteId,
        profissional_id: agenda.profissional_id,
        especialidade_id: agenda.especialidade_id,
        procedimento_id: agenda.procedimento_id,
        data: br(vaga.data),
        horario: vaga.horario,
        valor: agenda.valor_centavos,
        plano: 0,
      });
      return z.object({ agendamento_id: id }).parse(raw).agendamento_id;
    },
  };
}

export async function conferirSelecaoFeegow(
  api: ReturnType<typeof clienteFeegow>,
  agenda: AgendaDeLeitura,
) {
  const [profissionais, procedimentos, locais] = await Promise.all([
    api.catalogo("profissionais", agenda, true),
    api.catalogo("procedimentos", agenda),
    api.catalogo("locais", agenda),
  ]);
  if (
    !locais.some(
      (item) => Number(item.id) === agenda.local_id && item.unidade_id === agenda.unidade_id,
    ) ||
    !profissionais.some((item) => Number(item.id) === agenda.profissional_id)
  )
    return undefined;
  return procedimentos.find((item) => Number(item.id) === agenda.procedimento_id);
}

export function agoraNaClinica(fuso: string) {
  const partes = new Intl.DateTimeFormat("sv-SE", {
    timeZone: fuso,
    dateStyle: "short",
    timeStyle: "medium",
  }).format(new Date());
  return partes;
}

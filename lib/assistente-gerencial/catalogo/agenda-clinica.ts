import "server-only";
import { partesNoFuso } from "@/lib/agenda/fuso";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getAmigoConfig } from "@/lib/amigo/store";
import { executeAmigo, type AmigoContext } from "@/lib/amigo/service";
import { amigoInstant } from "@/lib/amigo/projection";
import { agentMayExecute, type AgentOperation } from "@/lib/amigo/agent-permissions";
import { amigoResponseSchemas } from "@/lib/amigo/contracts";
import { apiDaConexao, bancoFeegow, carregarConexao, feegowLigado } from "@/lib/feegow/conexao";
import { agoraNaClinica } from "@/lib/feegow/cliente";
import { acesso, Impedimento, unico, parede, type ContextoPlano } from "./preparar-plano";
import { catalogoDoOperador } from "./catalogo-do-operador";
import {
  vagaClinica,
  type ConsultaClinica,
  type SelecaoClinica,
  type VagaClinica,
} from "./clinica-schema";

export type VagasClinicas = Map<string, VagaClinica>;
export const indisponivel =
  "Não foi possível conferir a agenda. Verifique a conexão e as permissões da clínica.";
const negado = "A clínica não autorizou esta operação. Confira as permissões da integração.";
export const permissoes = ["locais", "especialidades", "profissionais", "procedimentos"] as const;
type Filtro = Pick<SelecaoClinica, "especialidade"> & {
  profissional: number | null;
  local: number | null;
};
const item = z.object({
  id: z.number().int().nonnegative(),
  nome: z.string().trim().min(1).max(200),
});
type Item = z.infer<typeof item>;
function escolhido(lista: Item[], id: number | null) {
  return unico(
    lista.filter((i) => i.id === id),
    "Selecione uma opção do catálogo atual da clínica.",
  ).nome;
}

export async function portaClinica(c: ContextoPlano, provedor: SelecaoClinica["provedor"]) {
  if (!(await catalogoDoOperador(c)).some((o) => o.id === "reservar_" + provedor))
    throw new Impedimento("Sem acesso à integração clínica nesta empresa.");
  return acesso(c, provedor === "amigo" ? "amigo_operation" : "metrics");
}

export async function abrirAmigo(c: ContextoPlano) {
  const auth = await portaClinica(c, "amigo");
  const config = await getAmigoConfig(c.org);
  if (!config.active || !config.connection_id)
    throw new Impedimento("Verifique a conexão ativa do Amigo.");
  const contexto: AmigoContext = {
    organizationId: c.org,
    actor: { type: "user", id: c.usuario, role: auth.org.role },
    role: auth.org.role,
    requestId: c.requestId,
    agentExecution: true,
    expectedConnectionId: config.connection_id,
  };
  const permite = (op: AgentOperation) => agentMayExecute(config.agent_operations, op);
  return { contexto, permite, conexao: config.connection_id, fuso: config.timezone };
}
export async function abrirFeegow(c: ContextoPlano) {
  await portaClinica(c, "feegow");
  if (!(await feegowLigado())) throw new Impedimento(negado);
  const db = bancoFeegow();
  const atual = await carregarConexao(c.org, db);
  if (!atual) throw new Impedimento("Verifique a conexão ativa do Feegow.");
  return { atual, agenda: atual.agenda, api: () => apiDaConexao(db, atual.segredo) };
}

async function catalogoAmigo(origem: Awaited<ReturnType<typeof abrirAmigo>>, q: Filtro) {
  const { contexto, permite } = origem;
  if (!permite("places") || !permite("doctors") || !permite("events"))
    throw new Impedimento(negado);
  const [locais, profissionais, procedimentos] = await Promise.all([
    executeAmigo(contexto, "places", {}),
    executeAmigo(contexto, "doctors", {}),
    executeAmigo(contexto, "events", {
      ...(q.local !== null && { place_id: q.local }),
      ...(q.profissional && { user_id: q.profissional }),
    }),
  ]);
  const projetar = (linhas: { id: number; name?: string }[]) =>
    linhas.flatMap((x) => (x.name ? [item.parse({ id: x.id, nome: x.name })] : []));
  const medicos = amigoResponseSchemas.doctors.parse(profissionais.data);
  return {
    locais: projetar(amigoResponseSchemas.places.parse(locais.data)),
    profissionais: projetar(medicos),
    procedimentos: projetar(amigoResponseSchemas.events.parse(procedimentos.data)),
    especialidades: [],
    porOrdem: medicos.filter((x) => x.config_arrival_order).map((x) => x.id),
  };
}
async function catalogoFeegow(origem: Awaited<ReturnType<typeof abrirFeegow>>, q: Filtro) {
  const { agenda } = origem;
  if (!permissoes.every((p) => agenda.operacoes_catalogo.includes(p)))
    throw new Impedimento(negado);
  const api = await origem.api();
  const filtro = {
    unidade_id: agenda.unidade_id,
    especialidade_id: q.especialidade ?? undefined,
    profissional_id: agenda.agente_profissional_id ?? q.profissional ?? undefined,
  };
  if (
    q.profissional &&
    agenda.agente_profissional_id &&
    q.profissional !== agenda.agente_profissional_id
  )
    throw new Impedimento(negado);
  const [locais, especialidades, profissionais, procedimentos] = await Promise.all([
    api.catalogo("locais", filtro),
    api.catalogo("especialidades", filtro),
    api.catalogo("profissionais", filtro, true),
    api.catalogo("procedimentos", filtro),
  ]);
  const projetar = (linhas: typeof locais) =>
    linhas.map((x) => item.parse({ id: Number(x.id), nome: x.nome }));
  return {
    locais: projetar(locais.filter((l) => l.unidade_id === agenda.unidade_id)),
    especialidades: projetar(especialidades),
    profissionais: projetar(
      profissionais.filter(
        (p) => !agenda.agente_profissional_id || Number(p.id) === agenda.agente_profissional_id,
      ),
    ),
    procedimentos: projetar(procedimentos),
    precos: procedimentos,
  };
}

export function selecaoFeegow(s: SelecaoClinica) {
  if (!s.especialidade) throw new Impedimento("Escolha a especialidade do Feegow.");
  return {
    profissional_id: s.profissional,
    procedimento_id: s.procedimento,
    local_id: s.local,
    especialidade_id: s.especialidade,
  };
}
export async function grade(
  c: ContextoPlano,
  s: SelecaoClinica,
  vinculo?: { paciente: number; contato: string; conexao: string },
) {
  const origem = s.provedor === "amigo" ? await abrirAmigo(c) : await abrirFeegow(c);
  if (vinculo && vinculo.conexao !== ("agenda" in origem ? origem.atual.id : origem.conexao))
    throw new Impedimento(indisponivel);
  const fuso = "agenda" in origem ? origem.agenda.fuso : origem.fuso;
  const agora = agoraNaClinica(fuso);
  if (s.data < agora.slice(0, 10))
    throw new Impedimento("Consulte um dia a partir de hoje na clínica.");
  const cat = "agenda" in origem ? await catalogoFeegow(origem, s) : await catalogoAmigo(origem, s);
  const comum = {
    selecao: s,
    fuso,
    local: escolhido(cat.locais, s.local),
    profissional: escolhido(cat.profissionais, s.profissional),
    procedimento: escolhido(cat.procedimentos, s.procedimento),
  };
  if ("agenda" in origem && "precos" in cat) {
    const { agenda, atual } = origem;
    if (!agenda.agente_pode_consultar) throw new Impedimento(negado);
    const escolha = selecaoFeegow(s);
    const especialidade = escolhido(cat.especialidades, s.especialidade);
    const valor = cat.precos.find((p) => Number(p.id) === s.procedimento)?.valor_centavos ?? null;
    const vagas = await (
      await origem.api()
    ).vagas({ ...escolha, unidade_id: agenda.unidade_id, fuso }, s.data, s.data);
    return vagas
      .filter((v) => v.data === s.data && v.data + " " + v.horario > agora)
      .map((v) =>
        vagaClinica.parse({
          ...comum,
          hora: v.horario,
          unidade: agenda.unidade_id,
          conexao: atual.id,
          especialidade,
          valor,
        }),
      );
  }
  if (!("contexto" in origem) || !("porOrdem" in cat) || !origem.permite("doctor_dates"))
    throw new Impedimento(negado);
  if (s.especialidade !== null)
    throw new Impedimento("No Amigo escolha o profissional, local e tipo de atendimento.");
  const resposta = await executeAmigo(
    { ...origem.contexto, contactId: vinculo?.contato },
    "doctor_dates",
    {
      id: s.profissional,
      event_id: s.procedimento,
      place_id: s.local,
      date: s.data,
      ...(vinculo && { patient_id: vinculo.paciente }),
    },
  );
  const horarios = amigoResponseSchemas.doctor_dates.parse(resposta.data);
  if (horarios.some((h) => typeof h === "string"))
    throw new Impedimento("O Amigo informou apenas datas. Confira os horários na clínica.");
  if (
    cat.porOrdem.includes(s.profissional) ||
    horarios.some((h) => typeof h !== "string" && h.is_arrival_order)
  )
    throw new Impedimento(
      "Atendimento por ordem de chegada. Confira o turno no Amigo sem prometer hora exata.",
    );
  return horarios.flatMap((h) => {
    if (typeof h === "string" || h.user_id !== s.profissional || h.place_id !== s.local) return [];
    const inicio = amigoInstant(h.start_date, fuso);
    const partes = partesNoFuso(new Date(inicio), fuso);
    const hora = [partes.hora, partes.minuto].map((n) => String(n).padStart(2, "0")).join(":");
    if (Date.parse(inicio) <= Date.now() || parede(s.data, hora, fuso) !== inicio) return [];
    return [
      vagaClinica.parse({
        ...comum,
        hora,
        conexao: origem.conexao,
        unidade: s.local,
        especialidade: null,
        valor: null,
      }),
    ];
  });
}

export async function consultarClinica(
  c: ContextoPlano,
  q: ConsultaClinica,
  fontes: VagasClinicas,
) {
  const tela = "/app/integrations/" + q.provedor;
  if (q.acao === "vagas") {
    const { acao, ...s } = q;
    const horarios = await grade(c, s);
    const vagas = horarios.slice(0, 40).map((v) => {
      const referencia = randomUUID();
      fontes.set(referencia, v);
      return {
        referencia,
        hora: v.hora,
        valor_centavos: v.valor,
        fuso: v.fuso,
        unidade: v.unidade,
      };
    });
    return { tela, acao, data: s.data, vagas, truncado: horarios.length > 40, reservado: false };
  }
  const origem = q.provedor === "amigo" ? await abrirAmigo(c) : await abrirFeegow(c);
  if (q.acao === "situacao") {
    if ("agenda" in origem) {
      const { agenda, atual } = origem;
      return {
        tela,
        unidade: agenda.unidade_id,
        fuso: agenda.fuso,
        profissional: agenda.agente_profissional_id,
        consultar:
          agenda.agente_pode_consultar &&
          permissoes.every((p) => agenda.operacoes_catalogo.includes(p)),
        reservar:
          atual.podeAgendar &&
          agenda.agente_pode_consultar &&
          !!agenda.agente_profissional_id &&
          permissoes.every((p) => agenda.operacoes_catalogo.includes(p)) &&
          agenda.operacoes_catalogo.includes("buscar_paciente"),
        permissoes: agenda.operacoes_catalogo,
      };
    }
    return {
      tela,
      fuso: origem.fuso,
      consultar: ["places", "events", "doctors", "doctor_dates"].every((p) =>
        origem.permite(p as AgentOperation),
      ),
      reservar: [
        "places",
        "events",
        "doctors",
        "doctor_dates",
        "patient_get",
        "attendance_create",
      ].every((p) => origem.permite(p as AgentOperation)),
      consultar_paciente: origem.permite("patient_get"),
    };
  }
  const cat = "agenda" in origem ? await catalogoFeegow(origem, q) : await catalogoAmigo(origem, q);
  return {
    tela,
    locais: cat.locais.slice(0, 80),
    profissionais: cat.profissionais.slice(0, 80),
    procedimentos: cat.procedimentos.slice(0, 80),
    especialidades: cat.especialidades.slice(0, 80),
    truncado: [cat.locais, cat.profissionais, cat.procedimentos, cat.especialidades].some(
      (l) => l.length > 80,
    ),
  };
}

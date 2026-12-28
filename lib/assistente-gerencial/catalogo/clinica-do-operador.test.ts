// @vitest-environment node
import { integrarRevisao, dadosDoCatalogo } from "./integrar";
import { planoAssinado } from "../plano";
import type * as ProjecaoAmigo from "@/lib/amigo/projection";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { beforeEach, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { audit } from "@/lib/audit";
import { POST as conversar } from "@/app/api/v1/assistente-gerencial/conversa/route";
import { responderComIaDaEmpresa } from "../modelo";
import { avancar, revisarPendentes } from "./executar-plano";
import { planoValido } from "../assinatura-do-plano";
import { consultarClinica, type VagasClinicas } from "./agenda-clinica";
import { proporConsulta } from "./reserva-clinica";
import type { ContextoPlano } from "./preparar-plano";
import type { Plano } from "./plano";
import {
  type ConsultaClinica,
  type LeituraDaClinica,
  type PedidoAmigo,
  pedidoAmigo,
} from "./clinica-schema";
import { consultarIntegracaoClinica } from "./leituras-da-clinica";
import { proporAmigo } from "./alteracao-amigo";
import type { ConsultasAmigo } from "./paciente-da-clinica";
import { normalizeAttendance } from "@/lib/amigo/projection";

vi.mock("@/lib/env", () => ({ env: { AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64") } }));
vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("../modelo", () => ({ responderComIaDaEmpresa: vi.fn() }));
vi.mock("../limite", () => ({ limiteDeMensagens: async () => ({ allowed: true }) }));
vi.mock("../habilitado", () => ({ assistenteHabilitado: async () => true }));
vi.mock("@/lib/instalacao/modulos", async (original) => ({
  ...(await original<object>()),
  modulosLigados: async () => modulos,
}));
vi.mock("@/lib/organizacao/capacidades", async (original) => ({
  ...(await original<object>()),
  capacidadesDaOrganizacao: async () => [],
}));
vi.mock("@/lib/navigation/interface", async (original) => ({
  ...(await original<object>()),
  destinosDaInterface: () =>
    ["/app/contacts", "/app/integrations/amigo", "/app/integrations/feegow"].map((href) => ({
      href,
    })),
}));
vi.mock("@/lib/feegow/conexao", () => ({
  bancoFeegow: () => db,
  feegowLigado: async () => true,
  carregarConexao: async () => config,
  apiDaConexao: async () => api,
}));
vi.mock("@/lib/amigo/store", () => ({
  getAmigoConfig: async () => amigo(),
  loadAmigoConnection: async () => amigo(),
}));
vi.mock("@/lib/amigo/transport", () => ({
  requestAmigo: async (_: string, op: string, input: Linha) => ({
    status: "success",
    data: simular ? responderAmigo(op, input) : externo(op),
  }),
}));
vi.mock("@/lib/amigo/projection", async (original) => {
  const real = await original<typeof ProjecaoAmigo>();
  return {
    ...real,
    projectAttendance: async () => {
      if (simular) return projetar();
      const appointmentId = randomUUID();
      const a = real.normalizeAttendance(atendimento, fuso);
      banco.amigo_appointment_links!.push({
        organization_id: org,
        connection_id: conexao,
        patient_id: 9,
        attendance_id: 701,
        remote_data: a,
        appointment_id: appointmentId,
      });
      banco.calendar_appointments!.push({
        id: appointmentId,
        organization_id: org,
        authority: "amigo",
        status: "confirmed",
        starts_at: a.startsAt,
        contact_id: contato,
      });
      return { appointmentId };
    },
  };
});

const org = randomUUID(),
  usuario = randomUUID(),
  contato = randomUUID(),
  conexao = randomUUID();
const url = "http://localhost/api/v1/assistente-gerencial/plano";
const fuso = "America/Sao_Paulo",
  dia = "2099-05-08",
  horario = "09:30:00";
const atendimento = {
  id: 701,
  patient_id: 9,
  event_id: 3,
  place_id: 1,
  user_id: 2,
  start_date: dia + " 09:30",
  end_date: dia + " 10:00",
  status: "scheduled",
};
const pessoa = { contato: "Joana", paciente: "Joana" };
let modulos: string[], permitidas: string[], livre: boolean, chegada: boolean;
const amigo = () => ({
  id: conexao,
  connection_id: conexao,
  timezone: fuso,
  active: true,
  agent_operations: permitidas,
});
const enviar = vi.fn();
function externo(op: string) {
  switch (op) {
    case "places":
      return [{ id: 1, name: "Centro" }];
    case "doctors":
      return [{ id: 2, name: "Dra. Bia", config_arrival_order: chegada }];
    case "events":
      return [{ id: 3, name: "Consulta" }];
    case "doctor_dates":
      return livre ? [{ id: "a", user_id: 2, place_id: 1, start_date: dia + " 09:30" }] : [];
    case "patient_get":
      return { id: 9, name: "Joana", cpf: "privado" };
    case "patient_attendances":
      return enviar.mock.calls.length ? [atendimento] : [];
    case "attendance_create":
      enviar();
      return atendimento;
    default:
      throw Error("Operação inesperada");
  }
}
const config = {
  id: conexao,
  podeAgendar: true,
  segredo: "nao-expor",
  agenda: {
    fuso,
    unidade_id: 5,
    agente_profissional_id: 2,
    agente_pode_consultar: true,
    operacoes_catalogo: [
      "locais",
      "profissionais",
      "procedimentos",
      "especialidades",
      "buscar_paciente",
    ],
  },
};
let valor: number;
const api = {
  profissionaisDisponiveis: async () => [2, 12],
  cadastro: async () => ({ id: 9, nome: "Joana", nome_social: "Jo", cpf: "privado" }),
  consultasDoPaciente: async () => ({
    itens: [2, 12].map((profissional_id) => ({
      profissional_id,
      data: dia,
      horario,
      status_id: 7,
      agendamento_id: 123,
    })),
    truncado: false,
  }),
  catalogo: async (
    categoria:
      "convenios" | "unidades" | "locais" | "profissionais" | "procedimentos" | "especialidades",
  ) =>
    ({
      unidades: [{ id: 5, nome: "Centro" }],
      convenios: [{ id: 4, nome: "Saúde", planos: [{ plano_id: 5, plano: "Básico" }] }],
      locais: [
        { id: 1, nome: "Centro", unidade_id: 5 },
        { id: 8, nome: "Outra unidade", unidade_id: 6 },
      ],
      profissionais: [
        { id: 2, nome: "Dra. Bia" },
        { id: 12, nome: "Outro médico" },
      ],
      procedimentos: [{ id: 3, nome: "Consulta", valor_centavos: valor }],
      especialidades: [{ id: 4, nome: "Clínica geral" }],
    })[categoria],
  paciente: vi.fn(async (): Promise<number | null> => 9),
  vagas: async () => (livre ? [{ data: dia, horario }] : []),
  marcar: vi.fn(async () => 701),
};
type Linha = Record<string, unknown>;
let banco: Record<string, Linha[]>;
function from(nome: string) {
  const tabela = banco[nome];
  if (!tabela) throw Error("Tabela inesperada: " + nome);
  let rows = tabela.slice(),
    unico = false;
  function ler() {
    if (unico && rows.length > 1) throw Error("Múltiplas linhas.");
    return { data: structuredClone(unico ? (rows[0] ?? null) : rows), error: null };
  }
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => {
      rows = rows.filter((x) => x[k] === v);
      return q;
    },
    is: (k: string, v: unknown) => q.eq(k, v),
    ilike: (k: string, v: string) => q.eq(k, v),
    limit: (n: number) => {
      rows = rows.slice(0, n);
      return q;
    },
    match: (m: Linha) => {
      for (const [k, v] of Object.entries(m)) q.eq(k, v);
      return q;
    },
    maybeSingle: () => {
      unico = true;
      return q;
    },
    single: () => {
      unico = true;
      return ler();
    },
    throwOnError: ler,
    then: (ok: (x: ReturnType<typeof ler>) => unknown) => ok(ler()),
    insert: (v: Linha) => {
      if (
        nome === "feegow_recibos" &&
        tabela.some(
          (x) =>
            x.dia === v.dia && x.horario === v.horario && x.profissional_id === v.profissional_id,
        )
      ) {
        rows = [];
        return q;
      }
      const x = { id: randomUUID(), criado_em: new Date().toISOString(), ...v };
      tabela.push(x);
      rows = [x];
      return q;
    },
    update: (v: Linha) => {
      const patch = { ...v };
      const alvo = {
        ...q,
        eq: (k: string, v: unknown) => {
          q.eq(k, v);
          return alvo;
        },
        select: () => {
          for (const x of rows) Object.assign(x, patch);
          return q;
        },
        then: (ok: (x: ReturnType<typeof ler>) => unknown) => {
          for (const x of rows) Object.assign(x, patch);
          return ok(ler());
        },
      };
      return alvo;
    },
  };
  return q;
}
const db = { from } as unknown as ContextoPlano["db"];
const c = { db, org, usuario, requestId: randomUUID() };
beforeEach(() => {
  vi.clearAllMocks();
  simular = false;
  config.agenda.operacoes_catalogo = [...padraoFeegow];
  config.id = conexao;
  config.podeAgendar = true;
  config.agenda.agente_pode_consultar = true;
  config.agenda.agente_profissional_id = 2;
  modulos = ["amigo", "feegow"];
  permitidas = ["places", "events", "doctors", "patient_get", "doctor_dates", "attendance_create"];
  livre = true;
  chegada = false;
  valor = 15500;
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: org, role: "manager" },
    user: { id: usuario, idioma: "pt-BR" },
  } as never);
  vi.mocked(requireSupportWrite).mockResolvedValue(null);
  banco = {
    contacts: [
      {
        organization_id: org,
        id: contato,
        name: "Joana",
        is_anonymized: false,
        is_personal: false,
        is_merged_into: null,
        kind: "person",
        phone_number: "+5511999999999",
        birthdate: "1990-01-02",
      },
    ],
    amigo_patient_links: [
      { organization_id: org, connection_id: conexao, patient_id: 9, contact_id: contato },
    ],
    amigo_operations: [],
    amigo_appointment_links: [],
    calendar_appointments: [],
    feegow_recibos: [],
  };
});
type Provedor = "amigo" | "feegow";
const vagas = (provedor: Provedor) =>
  ({
    acao: "vagas",
    provedor,
    data: dia,
    local: 1,
    profissional: 2,
    procedimento: 3,
    especialidade: provedor === "amigo" ? null : 4,
  }) as const;
const pedido = (provedor: Provedor) =>
  "A Joana autorizou a consulta com a Dra. Bia no Centro em 08/05/2099 às 09:30. Marque para ela mesma pelo " +
  provedor +
  ".";
async function janela(provedor: Provedor, modo: string) {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    const ler = (pedido: ConsultaClinica) =>
      tools!.consultar_clinica!.execute!(
        { pedido },
        { toolCallId: randomUUID(), messages: [], context: {} },
      );
    const catalogo = await ler({
      acao: "catalogo",
      provedor,
      local: null,
      profissional: null,
      especialidade: null,
    });
    expect(JSON.stringify(catalogo)).not.toMatch(/Outro médico|Outra unidade|nao-expor/);
    const r = (await ler(vagas(provedor))) as { vagas: { referencia: string }[] };
    expect(r.vagas).toHaveLength(1);
    if (modo === "orientar") expect(tools!.revisar_reserva_clinica).toBeUndefined();
    else
      expect(
        await tools!.revisar_reserva_clinica!.execute!(
          { ...pessoa, vaga: r.vagas[0]!.referencia },
          { toolCallId: "revisar", messages: [], context: {} },
        ),
      ).toMatchObject({ estado: "aguardando_confirmacao" });
    return { result: { text: "Há um horário livre às 09:30." } } as never;
  });
  const r = await conversar(
    new Request(url.replace("/plano", "/conversa"), {
      method: "POST",
      body: JSON.stringify({
        modo,
        organizacao_da_aba: org,
        usuario_da_aba: usuario,
        caminho: "/app/contacts",
        fuso_local: fuso,
        conversa_id: null,
        mensagens: [{ role: "user", content: pedido(provedor) }],
      }),
    }),
  );
  expect(r.status).toBe(200);
  return (await r.json()).data;
}
async function preparar(provedor: Provedor) {
  const fontes: VagasClinicas = new Map();
  await consultarClinica(c, vagas(provedor), fontes);
  return proporConsulta(c, { ...pessoa, vaga: [...fontes.keys()][0]! }, fontes);
}
async function confirmar(p: Plano) {
  expect(planoValido(integrarRevisao(p), org, usuario)).toBe(true);
  await revisarPendentes(c, p.dados, false);
  return avancar(c, p.dados, true, url);
}
it.each(["amigo", "feegow"] as const)(
  "orienta, revisa, grava e recupera sem repetir no %s",
  async (provedor) => {
    expect((await janela(provedor, "orientar")).plano).toBeUndefined();
    const recebido = planoAssinado.parse((await janela(provedor, "preparar")).plano);
    expect(planoValido(recebido, org, usuario)).toBe(true);
    const plano = { dados: dadosDoCatalogo(recebido.dados) };
    expect(JSON.stringify(plano)).not.toMatch(/privado|nao-expor|1990-01-02|5511999999999/);
    expect(enviar).not.toHaveBeenCalled();
    expect(api.marcar).not.toHaveBeenCalled();
    const final = await confirmar(plano);
    expect(final.dados.conferidos).toHaveLength(1);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: usuario, organizationId: org }),
    );
    livre = false;
    const recuperado = await avancar(c, plano.dados, false, url);
    expect(recuperado).toEqual(final);
    expect(provedor === "amigo" ? enviar : api.marcar).toHaveBeenCalledTimes(1);
    if (provedor === "feegow") banco.feegow_recibos![0]!.protocolo = null;
    else banco.calendar_appointments![0]!.contact_id = randomUUID();
    await expect(avancar(c, plano.dados, false, url)).rejects.toThrow("confirmar");
  },
);
it.each(["amigo", "feegow"] as const)(
  "recusa vaga perdida, homônimo, vínculo trocado e suporte sem escrita no %s",
  async (provedor) => {
    const p = await preparar(provedor);
    livre = false;
    await expect(confirmar(p)).rejects.toThrow();
    livre = true;
    banco.contacts!.push({ ...banco.contacts![0], id: randomUUID() });
    await expect(confirmar(p)).rejects.toThrow();
    banco.contacts!.pop();
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      new Response(null, { status: 403 }) as never,
    );
    await expect(confirmar(p)).rejects.toThrow("escrita");
    if (provedor === "amigo") banco.amigo_patient_links![0]!.organization_id = randomUUID();
    else api.paciente.mockResolvedValueOnce(10);
    await expect(confirmar(p)).rejects.toThrow();
    expect(enviar).not.toHaveBeenCalled();
    expect(api.marcar).not.toHaveBeenCalled();
  },
);
it("não usa vaga de outro turno ou módulo oculto, nem agenda por ordem de chegada", async () => {
  await expect(proporConsulta(c, { ...pessoa, vaga: randomUUID() }, new Map())).rejects.toThrow(
    "novamente",
  );
  chegada = true;
  await expect(preparar("amigo")).rejects.toThrow("ordem");
  modulos = [];
  await expect(preparar("feegow")).rejects.toThrow("acesso");
});
it("limita unidade e profissional e recusa troca de preço, permissão ou conexão", async () => {
  const p = await preparar("feegow");
  for (const v of [{ local: 8 }, { profissional: 12 }])
    await expect(consultarClinica(c, { ...vagas("feegow"), ...v }, new Map())).rejects.toThrow();
  valor++;
  await expect(confirmar(p)).rejects.toThrow("mudaram");
  valor--;
  config.podeAgendar = false;
  await expect(confirmar(p)).rejects.toThrow();
  config.podeAgendar = true;
  config.id = randomUUID();
  await expect(confirmar(p)).rejects.toThrow();
  expect(api.marcar).not.toHaveBeenCalled();
});
it("duas confirmações concorrentes não enviam duas reservas ao Feegow", async () => {
  const a = await preparar("feegow");
  const b = await preparar("feegow");
  const resultados = await Promise.allSettled([confirmar(a), confirmar(b)]);
  expect(resultados.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(banco.feegow_recibos).toHaveLength(1);
  expect(api.marcar).toHaveBeenCalledTimes(1);
});
it("o recibo incerto impede a confirmação e a repetição da reserva externa", async () => {
  const p = await preparar("feegow");
  api.marcar.mockRejectedValueOnce(new Error("Resposta perdida no provedor"));
  await expect(confirmar(p)).rejects.toThrow();
  expect(banco.feegow_recibos).toMatchObject([{ estado: "incerto" }]);
  await expect(avancar(c, p.dados, false, url)).rejects.toThrow();
  await expect(confirmar(p)).rejects.toThrow();
  expect(api.marcar).toHaveBeenCalledTimes(1);
});
it.each(["amigo", "feegow"] as const)(
  "separa configuração, consulta e escrita, sem expor segredo de %s",
  async (provedor) => {
    config.podeAgendar = false;
    permitidas = permitidas.filter((x) => x !== "attendance_create");
    const situacao = await consultarClinica(c, { acao: "situacao", provedor }, new Map());
    expect(situacao).toMatchObject({ consultar: true, reservar: false });
    expect(JSON.stringify(situacao)).not.toContain(config.segredo);
    const consultas = await consultarClinica(c, vagas(provedor), new Map());
    expect(consultas).toMatchObject({ reservado: false });
    await expect(preparar(provedor)).rejects.toThrow();
    expect(enviar).not.toHaveBeenCalled();
    expect(api.marcar).not.toHaveBeenCalled();
  },
);
it.each(["amigo", "feegow"] as const)(
  "exclui contatos pessoais e anonimizados e recusa a troca de empresa no %s",
  async (provedor) => {
    for (const campo of ["is_personal", "is_anonymized"]) {
      banco.contacts![0]![campo] = true;
      await expect(preparar(provedor)).rejects.toThrow();
      banco.contacts![0]![campo] = false;
    }
    await expect(
      consultarClinica({ ...c, org: randomUUID() }, vagas(provedor), new Map()),
    ).rejects.toThrow();
  },
);
it("duas revisões do mesmo horário geram apenas um envio no Feegow", async () => {
  const a = await preparar("feegow"),
    b = await preparar("feegow");
  await confirmar(a);
  await expect(confirmar(b)).rejects.toThrow();
  expect(api.marcar).toHaveBeenCalledTimes(1);
  expect(banco.feegow_recibos).toHaveLength(1);
});
it("nenhuma reserva se o profissional perdeu permissão ou a pessoa não tem vínculo único", async () => {
  const p = await preparar("amigo");
  permitidas = permitidas.filter((x) => x !== "attendance_create");
  await expect(confirmar(p)).rejects.toThrow();
  api.paciente.mockResolvedValueOnce(null);
  await expect(preparar("feegow")).rejects.toThrow();
  expect(enviar).not.toHaveBeenCalled();
  expect(api.marcar).not.toHaveBeenCalled();
});

const padraoFeegow = [...config.agenda.operacoes_catalogo];
let simular = false,
  duplicado = false,
  falha = false;
let nomeAtual: string | null;
let agendaAtual: typeof atendimento | null;
const efeitos = vi.fn();
const projetou = vi.fn();
function projetar() {
  projetou();
  const appointmentId = String(banco.amigo_appointment_links![0]?.appointment_id ?? randomUUID());
  const a = normalizeAttendance(agendaAtual, fuso);
  banco.amigo_appointment_links = [
    {
      organization_id: org,
      connection_id: conexao,
      patient_id: 9,
      attendance_id: a.remoteId,
      remote_data: a,
      appointment_id: appointmentId,
    },
  ];
  banco.calendar_appointments = [
    {
      id: appointmentId,
      organization_id: org,
      contact_id: contato,
      authority: "amigo",
      status: a.localStatus,
      starts_at: a.startsAt,
    },
  ];
  return { appointmentId };
}
const outroDia = "2099-05-09";
function iniciar() {
  simular = true;
  duplicado = false;
  falha = false;
  nomeAtual = "Joana";
  agendaAtual = Object.assign(
    { ...atendimento },
    { user: { id: 2, name: "Dra. Bia" }, place: { id: 1, name: "Centro" } },
  );
  projetar();
  projetou.mockClear();
  permitidas.push(
    "patient_search",
    "patient_create",
    "patient_update",
    "patient_doctors",
    "patient_attendances",
    "link_patient",
    "attendance_cancel",
    "attendance_reschedule",
    "attendance_status",
    "calendar",
    "insurance_plans",
    "insurance_products",
    "insurances",
    "specialties",
    "doctors_available",
  );
  config.agenda.operacoes_catalogo.push(
    "convenios",
    "planos",
    "unidades",
    "cadastro_paciente",
    "medicos_paciente",
    "consultas_paciente",
    "profissionais_disponiveis",
    "calendario",
  );
}
function responderAmigo(op: string, x: Linha) {
  const pessoa = { id: 9, name: nomeAtual, cpf: "privado", contact_cellphone: "nao-expor" };
  switch (op) {
    case "patient_get":
      return pessoa;
    case "patient_search":
      expect(x).toEqual({ contact_cellphone: "11999999999" });
      return duplicado ? [pessoa, { ...pessoa, id: 10 }] : nomeAtual ? [pessoa] : [];
    case "patient_attendances":
      return agendaAtual ? [agendaAtual] : [];
    case "patient_doctors":
    case "doctors_available":
      return [{ id: 2, name: "Dra. Bia", patient_insurance_id: 91 }];
    case "insurances":
      return [{ id: 4, name: "Saúde", secret: "nao-expor" }];
    case "insurance_plans":
      expect(x.insurance_group_id).toBe(4);
      return [{ id: 5, name: "Básico" }];
    case "insurance_products":
      expect(x.insurance_id).toBe(5);
      return [{ id: 6, name: "Regional" }];
    case "specialties":
      return ["Clínica geral"];
    case "calendar":
      return [
        {
          date: dia,
          slotsByUser: [
            {
              user: { id: 2, name: "Dra. Bia" },
              slots: [{ id: "a", start: "09:30", end: "10:00" }],
            },
          ],
        },
      ];
    case "doctor_dates":
      return livre ? [{ id: "a", user_id: 2, place_id: 1, start_date: x.date + " 09:30" }] : [];
    case "patient_create":
    case "patient_update": {
      if (op === "patient_create") expect(x.contact_cellphone).toBe("11999999999");
      else expect(x.patientId).toBe(9);
      efeitos(op);
      nomeAtual = String(x.name);
      return { id: 9, name: nomeAtual };
    }
    case "attendance_reschedule":
    case "attendance_cancel":
    case "attendance_status": {
      expect(x.id ?? x.attendance_id).toBe(701);
      efeitos(op);
      if (falha) throw new Error("Resposta perdida");
      if (op === "attendance_status") expect(x.status).toBe("confirmed");
      if (op === "attendance_reschedule") {
        agendaAtual!.start_date = String(x.date);
        agendaAtual!.end_date = outroDia + " 10:00";
      } else agendaAtual!.status = op === "attendance_cancel" ? "canceled" : "confirmed";
      return true;
    }
    default:
      return externo(op);
  }
}
const periodo = { inicio: dia, fim: dia };
const grupo = { local: null, profissional: null };
const plano = { ...grupo, convenio: 4, procedimento: null };
const listaDeConsultas = { acao: "consultas_paciente", ...pessoa, ...periodo } as const;
const leituras: [LeituraDaClinica, string, string][] = [
  [{ provedor: "amigo", acao: "convenios", ...grupo }, "insurances", "Saúde"],
  [{ provedor: "amigo", acao: "planos", ...plano }, "insurance_plans", "Básico"],
  [{ provedor: "amigo", acao: "produtos", plano: 5 }, "insurance_products", "Regional"],
  [
    { provedor: "amigo", acao: "especialidades", local: 1, plano: 5 },
    "specialties",
    "Clínica geral",
  ],
  [
    {
      provedor: "amigo",
      acao: "profissionais_amigo",
      local: 1,
      procedimento: 3,
      especialidade: null,
      plano: 5,
      produto: 6,
    },
    "doctors_available",
    "Dra. Bia",
  ],
  [
    {
      provedor: "amigo",
      acao: "calendario_amigo",
      ...periodo,
      local: 1,
      procedimento: 3,
      plano: null,
      produto: null,
    },
    "calendar",
    dia,
  ],
  [{ provedor: "amigo", acao: "buscar_paciente", ...pessoa }, "patient_search", "encontrado"],
  [{ provedor: "amigo", acao: "medicos_amigo", ...pessoa }, "patient_doctors", "Dra. Bia"],
  [{ provedor: "amigo", ...listaDeConsultas }, "patient_attendances", "scheduled"],
  [{ provedor: "feegow", acao: "convenios", ...grupo }, "convenios", "Saúde"],
  [{ provedor: "feegow", acao: "planos", ...plano }, "planos", "Básico"],
  [{ provedor: "feegow", acao: "unidades" }, "unidades", "Centro"],
  [
    { provedor: "feegow", acao: "profissionais_feegow", especialidade: 4, ...periodo },
    "profissionais_disponiveis",
    "Dra. Bia",
  ],
  [
    {
      provedor: "feegow",
      acao: "calendario_feegow",
      especialidade: 4,
      local: 1,
      procedimento: 3,
      profissional: 2,
      ...periodo,
    },
    "calendario",
    dia,
  ],
  [
    { provedor: "feegow", acao: "cadastro_paciente", contato: "Joana" },
    "cadastro_paciente",
    "Joana",
  ],
  [
    { provedor: "feegow", acao: "medicos_feegow", contato: "Joana", ...periodo },
    "medicos_paciente",
    "Dra. Bia",
  ],
  [{ provedor: "feegow", ...listaDeConsultas }, "consultas_paciente", dia],
];
it.each(leituras)("consulta %j com autorização específica %s", async (q, op, esperado) => {
  iniciar();
  const r = await consultarIntegracaoClinica(c, q, new Map());
  expect(JSON.stringify(r)).toContain(esperado);
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    const leitura = tools!.consultar_clinica!;
    const pedido = { pedido: q };
    const schema = leitura.inputSchema;
    if (!(schema instanceof z.ZodType)) throw new Error("Esperado esquema Zod da consulta");
    expect(schema.parse(pedido)).toEqual(pedido);
    const viaJanela = await leitura.execute!(pedido, {
      toolCallId: randomUUID(),
      messages: [],
      context: {},
    });
    const comparar = (valor: unknown) =>
      JSON.stringify(valor, (chave, x) => (chave === "referencia" ? "temporária" : x));
    expect(comparar(viaJanela)).toEqual(comparar(r));
    return { result: { text: "Consulta feita" } } as never;
  });
  const resposta = await conversar(
    new Request(url.replace("/plano", "/conversa"), {
      method: "POST",
      body: JSON.stringify({
        modo: "orientar",
        organizacao_da_aba: org,
        usuario_da_aba: usuario,
        caminho: "/app/contacts",
        fuso_local: fuso,
        conversa_id: null,
        mensagens: [
          { role: "user", content: "Confira " + q.acao.replaceAll("_", " ") + " no " + q.provedor },
        ],
      }),
    }),
  );
  expect(resposta.status).toBe(200);
  expect((await resposta.json()).data.plano).toBeUndefined();
  expect(JSON.stringify(r)).not.toMatch(
    /nao-expor|privado|patient_id|agendamento_id|Outro médico|"profissional_id":12/,
  );
  expect(projetou).not.toHaveBeenCalled();
  expect(efeitos).not.toHaveBeenCalled();
  if (q.provedor === "amigo") permitidas = permitidas.filter((x) => x !== op);
  else config.agenda.operacoes_catalogo = config.agenda.operacoes_catalogo.filter((x) => x !== op);
  await expect(consultarIntegracaoClinica(c, q, new Map())).rejects.toThrow(/permissões/);
});
it("bloqueia período excessivo, profissional fora do escopo e paciente divergente", async () => {
  iniciar();
  await expect(
    consultarIntegracaoClinica(
      c,
      { ...listaDeConsultas, provedor: "feegow", fim: "2099-12-31" },
      new Map(),
    ),
  ).rejects.toThrow(/62/);
  await expect(
    consultarIntegracaoClinica(
      c,
      {
        ...periodo,
        provedor: "feegow",
        acao: "calendario_feegow",
        especialidade: 4,
        local: 1,
        procedimento: 3,
        profissional: 12,
      },
      new Map(),
    ),
  ).rejects.toThrow(/permissões/);
  agendaAtual!.patient_id = 10;
  await expect(
    consultarIntegracaoClinica(c, { ...listaDeConsultas, provedor: "amigo" }, new Map()),
  ).rejects.toThrow();
  expect(projetou).not.toHaveBeenCalled();
});

const mudancas = [
  "cadastrar_paciente",
  "vincular_paciente",
  "alterar_paciente",
  "confirmar_consulta",
  "cancelar_consulta",
  "remarcar_consulta",
] as const;
type Mudanca = (typeof mudancas)[number];
function definir(acao: Mudanca) {
  iniciar();
  if (acao === "cadastrar_paciente" || acao === "vincular_paciente") {
    banco.amigo_patient_links = [];
    agendaAtual = null;
    banco.amigo_appointment_links = [];
    banco.calendar_appointments = [];
    if (acao === "cadastrar_paciente") nomeAtual = null;
  }
}
async function montar(acao: Mudanca, ler: (p: unknown) => Promise<unknown>): Promise<PedidoAmigo> {
  if (acao === "cadastrar_paciente" || acao === "vincular_paciente") return { acao, ...pessoa };
  if (acao === "alterar_paciente") return { acao, ...pessoa, novo_nome: "Joana Ramos" };
  const r = (await ler({ ...listaDeConsultas, provedor: "amigo" })) as {
    itens: { referencia: string }[];
  };
  const consulta = r.itens[0]!.referencia;
  if (acao !== "remarcar_consulta") return { acao, consulta };
  const novas = (await ler({ ...vagas("amigo"), data: outroDia })) as {
    vagas: { referencia: string }[];
  };
  return { acao, consulta, vaga: novas.vagas[0]!.referencia };
}
async function prepararMudanca(acao: Mudanca) {
  const refs: ConsultasAmigo = new Map(),
    livres: VagasClinicas = new Map();
  const pedido = await montar(acao, async (p) =>
    (p as ConsultaClinica).acao === "vagas"
      ? consultarClinica(c, p as ConsultaClinica, livres)
      : consultarIntegracaoClinica(c, p as LeituraDaClinica, refs),
  );
  return proporAmigo(c, pedido, refs, livres);
}
it.each(mudancas)("revisa, confirma e relê sem repetir %s", async (acao) => {
  definir(acao);
  const plano = await prepararMudanca(acao);
  expect(JSON.stringify(plano)).not.toMatch(
    /privado|nao-expor|1990-01-02|5511999999999|patient_id/,
  );
  expect(projetou).not.toHaveBeenCalled();
  expect(efeitos).not.toHaveBeenCalled();
  expect(banco.amigo_operations).toHaveLength(0);
  const r = await confirmar(plano);
  expect(r.dados.conferidos).toHaveLength(1);
  expect(audit).toHaveBeenCalledWith(
    expect.objectContaining({ organizationId: org, actorUserId: usuario }),
  );
  expect(await avancar(c, plano.dados, false, url)).toEqual(r);
  expect(banco.amigo_operations).toHaveLength(1);
  expect(efeitos).toHaveBeenCalledTimes(acao === "vincular_paciente" ? 0 : 1);
  expect(banco.amigo_patient_links).toHaveLength(1);
  if (acao === "alterar_paciente") expect(nomeAtual).toBe("Joana Ramos");
  if (acao === "cancelar_consulta") expect(agendaAtual?.status).toBe("canceled");
  if (acao === "remarcar_consulta") expect(agendaAtual?.start_date).toBe(outroDia + " 09:30");
  if (acao === "confirmar_consulta") expect(agendaAtual?.status).toBe("confirmed");
  banco.amigo_operations![0]!.state = "uncertain";
  await expect(avancar(c, plano.dados, false, url)).rejects.toThrow();
});
it.each(mudancas)(
  "recusa suporte de leitura, perda de acesso e troca de contato em %s",
  async (acao) => {
    definir(acao);
    const plano = await prepararMudanca(acao);
    vi.mocked(requireSupportWrite).mockResolvedValueOnce(
      new Response(null, { status: 403 }) as never,
    );
    await expect(confirmar(plano)).rejects.toThrow(/escrita/);
    const antes = permitidas;
    permitidas = [];
    await expect(confirmar(plano)).rejects.toThrow();
    permitidas = antes;
    banco.contacts![0]!.phone_number = "+5511988888888";
    await expect(confirmar(plano)).rejects.toThrow();
    expect(efeitos).not.toHaveBeenCalled();
    expect(banco.amigo_operations).toHaveLength(0);
  },
);
it("impede duplicação, homônimos e vínculo preexistente", async () => {
  definir("vincular_paciente");
  duplicado = true;
  await expect(prepararMudanca("vincular_paciente")).rejects.toThrow();
  duplicado = false;
  await expect(prepararMudanca("cadastrar_paciente")).rejects.toThrow();
  const plano = await prepararMudanca("vincular_paciente");
  banco.amigo_patient_links!.push({
    organization_id: org,
    connection_id: conexao,
    patient_id: 9,
    contact_id: randomUUID(),
  });
  await expect(confirmar(plano)).rejects.toThrow();
  expect(banco.amigo_operations).toHaveLength(0);
});
it("impede mudança de consulta, referência inventada e vaga perdida", async () => {
  iniciar();
  expect(pedidoAmigo.safeParse({ acao: "cancelar_consulta", id: 701 }).success).toBe(false);
  await expect(
    proporAmigo(c, { acao: "cancelar_consulta", consulta: randomUUID() }, new Map(), new Map()),
  ).rejects.toThrow();
  const p = await prepararMudanca("remarcar_consulta");
  livre = false;
  await expect(confirmar(p)).rejects.toThrow();
  livre = true;
  agendaAtual!.status = "done";
  await expect(confirmar(p)).rejects.toThrow();
  expect(efeitos).not.toHaveBeenCalled();
});
it("sem resposta do Amigo a conferência nunca repete a alteração", async () => {
  iniciar();
  const p = await prepararMudanca("cancelar_consulta");
  falha = true;
  await expect(confirmar(p)).rejects.toThrow();
  await expect(avancar(c, p.dados, false, url)).rejects.toThrow();
  expect(efeitos).toHaveBeenCalledTimes(1);
});
const textoAmigo =
  "A Joana autorizou passar a consulta dela de 08/05/2099 para 09/05/2099 às 9h30, no Amigo.";
const exemplos: Record<Mudanca, string> = {
  cadastrar_paciente: "Cadastre a Joana como paciente no Amigo usando a ficha dela.",
  vincular_paciente: "Ligue o cadastro da Joana que já está no Amigo ao contato dela.",
  alterar_paciente: "Corrija o nome da Joana no Amigo para Joana Ramos.",
  confirmar_consulta: "A Joana confirmou que vai à consulta dela de 8 de maio às nove e meia.",
  cancelar_consulta: "A Joana pediu o cancelamento da consulta de 08/05 às 9h30 no Amigo.",
  remarcar_consulta: textoAmigo,
};
async function janelaAmigo(modo: string, corpo?: unknown, acao: Mudanca = "remarcar_consulta") {
  vi.mocked(responderComIaDaEmpresa).mockImplementationOnce(async ({ tools }) => {
    const chamada = { toolCallId: randomUUID(), messages: [], context: {} };
    const pedido = await montar(acao, async (pedido) =>
      tools!.consultar_clinica!.execute!({ pedido }, chamada),
    );
    if (modo === "orientar") expect(tools!.revisar_alteracao_amigo).toBeUndefined();
    else
      expect(await tools!.revisar_alteracao_amigo!.execute!({ pedido }, chamada)).toMatchObject({
        estado: "aguardando_confirmacao",
      });
    return {
      result: {
        text:
          acao === "remarcar_consulta"
            ? "Há uma vaga em 09/05 às 09:30. Nenhuma alteração foi enviada."
            : "Nenhuma alteração foi enviada.",
      },
    } as never;
  });
  const resposta = await conversar(
    new Request(url.replace("/plano", "/conversa"), {
      method: "POST",
      body: JSON.stringify(
        corpo ?? {
          modo,
          organizacao_da_aba: org,
          usuario_da_aba: usuario,
          caminho: "/app/contacts",
          fuso_local: fuso,
          conversa_id: null,
          mensagens: [{ role: "user", content: exemplos[acao] }],
        },
      ),
    }),
  );
  expect(resposta.status).toBe(200);
  return (await resposta.json()).data;
}
it.each(mudancas)(
  "a janela mostra o mesmo alvo da revisão direta sem antecipar %s",
  async (acao) => {
    definir(acao);
    const direto = await prepararMudanca(acao);
    expect((await janelaAmigo("orientar", undefined, acao)).plano).toBeUndefined();
    const recebido = planoAssinado.parse((await janelaAmigo("preparar", undefined, acao)).plano);
    expect(planoValido(recebido, org, usuario)).toBe(true);
    const plano = { dados: dadosDoCatalogo(recebido.dados) };
    expect(plano.dados.passos[0]).toEqual({
      ...direto.dados.passos[0],
      operacao: expect.any(String),
    });
    expect(efeitos).not.toHaveBeenCalled();
    expect(projetou).not.toHaveBeenCalled();
    await confirmar(plano);
    expect(banco.amigo_operations).toHaveLength(1);
    expect(efeitos).toHaveBeenCalledTimes(acao === "vincular_paciente" ? 0 : 1);
  },
);

it.each(["aniversariantes_amigo", "agenda_geral_amigo"] as const)(
  "reserva %s à gestão humana mesmo com a conexão disponível",
  async (acao) => {
    iniciar();
    await expect(
      consultarIntegracaoClinica(c, { acao, provedor: "amigo" }, new Map()),
    ).rejects.toThrow(/consulta humana/);
    expect(projetou).not.toHaveBeenCalled();
  },
);

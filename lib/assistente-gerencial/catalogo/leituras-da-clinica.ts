import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { executeAmigo } from "@/lib/amigo/service";
import { amigoResponseSchemas as respostas } from "@/lib/amigo/contracts";
import { agoraNaClinica, conferirSelecaoFeegow } from "@/lib/feegow/cliente";
import { diaLocalISO } from "@/lib/agenda/fuso";
import { Impedimento, type ContextoPlano } from "./preparar-plano";
import { abrirAmigo, abrirFeegow } from "./agenda-clinica";
import {
  buscarAmigo,
  fichaClinica,
  historicoAmigo,
  identificar,
  negado,
  normal,
  pacienteVinculado,
  telefoneClinico,
  type ConsultasAmigo,
} from "./paciente-da-clinica";
import type { LeituraDaClinica as Pedido } from "./clinica-schema";

const filtro = "Confira a seleção. Este filtro não está disponível nessa clínica.";
function periodo(p: { inicio: string; fim: string }, dias: number, fuso?: string) {
  if (
    p.fim < p.inicio ||
    Date.parse(p.fim) - Date.parse(p.inicio) >= dias * 86400000 ||
    (fuso && p.inicio < agoraNaClinica(fuso).slice(0, 10))
  )
    throw new Impedimento(
      "Informe um período de até " +
        dias +
        " dias" +
        (fuso ? ", a partir de hoje na clínica." : "."),
    );
}
function recorte<T>(lista: T[], parcial = false) {
  return { itens: lista.slice(0, 80), truncado: parcial || lista.length > 80 };
}
const listar = (lista: { id: number; name?: string }[]) =>
  recorte(lista.map((x) => ({ id: x.id, nome: x.name?.slice(0, 180) ?? null })));
async function amigo(c: ContextoPlano, p: Pedido, refs: ConsultasAmigo) {
  const o = await abrirAmigo(c);
  const ler = async (op: keyof typeof respostas, entrada: unknown, contactId?: string) => {
    if (!o.permite(op)) throw new Impedimento(negado);
    return (await executeAmigo({ ...o.contexto, contactId }, op, entrada)).data;
  };
  if ("produto" in p && p.produto && !p.plano) throw new Impedimento(filtro);
  switch (p.acao) {
    case "convenios":
      return listar(
        respostas.insurances.parse(
          await ler("insurances", {
            place_id: p.local ?? undefined,
            user_id: p.profissional ?? undefined,
          }),
        ),
      );
    case "planos":
      if (!p.convenio) throw new Impedimento("Selecione o grupo de convênio do Amigo.");
      return listar(
        respostas.insurance_plans.parse(
          await ler("insurance_plans", {
            insurance_group_id: p.convenio,
            event_id: p.procedimento ?? undefined,
            place_id: p.local ?? undefined,
            user_id: p.profissional ?? undefined,
          }),
        ),
      );
    case "produtos":
      return listar(
        respostas.insurance_products.parse(
          await ler("insurance_products", { insurance_id: p.plano }),
        ),
      );
    case "especialidades":
      return recorte(
        respostas.specialties
          .parse(
            await ler("specialties", {
              place_id: p.local ?? undefined,
              insurance_id: p.plano ?? undefined,
            }),
          )
          .map((x) => x.slice(0, 180)),
      );
    case "profissionais_amigo":
      return listar(
        respostas.doctors_available.parse(
          await ler("doctors_available", {
            place_id: p.local,
            event_id: p.procedimento ?? undefined,
            specialty: p.especialidade ? [p.especialidade] : undefined,
            insurance_id: p.plano ?? undefined,
            insurance_product_id: p.produto ?? undefined,
          }),
        ),
      );
    case "calendario_amigo": {
      periodo(p, 14, o.fuso);
      const hoje = agoraNaClinica(o.fuso);
      const dias = respostas.calendar.parse(
        await ler("calendar", {
          place_id: p.local,
          event_id: p.procedimento,
          insurance_id: p.plano ?? undefined,
          insurance_product_id: p.produto ?? undefined,
        }),
      );
      return {
        ...recorte(
          dias
            .filter((d) => d.date >= p.inicio && d.date <= p.fim)
            .flatMap((d) =>
              d.slotsByUser.flatMap((g) => {
                if (g.event?.id && g.event.id !== p.procedimento) return [];
                const vagas = g.slots.filter(
                  (v) =>
                    d.date + " " + v.start + ":00" > hoje &&
                    (!v.user_id || v.user_id === g.user.id) &&
                    (!v.place_id || v.place_id === p.local) &&
                    (!v.event_id || v.event_id === p.procedimento),
                );
                return vagas.length
                  ? [
                      {
                        dia: d.date,
                        profissional: g.user.name?.slice(0, 180),
                        codigo: g.user.id,
                        quantidade: vagas.length,
                        ordem_de_chegada: !!(
                          g.is_arrival_order ||
                          g.user.config_arrival_order ||
                          vagas.some((v) => v.is_arrival_order)
                        ),
                      },
                    ]
                  : [];
              }),
            ),
        ),
        fuso: o.fuso,
      };
    }
    case "buscar_paciente": {
      const ficha = await fichaClinica(c, p.contato);
      return { encontrado: !!(await buscarAmigo(o, ficha, p.paciente)) };
    }
    case "medicos_amigo":
    case "consultas_paciente": {
      if ("inicio" in p) periodo(p, 62);
      const f = await fichaClinica(c, p.contato);
      const paciente = await pacienteVinculado(c, o, f.id, p.paciente);
      if (p.acao === "medicos_amigo")
        return listar(
          respostas.patient_doctors.parse(
            await ler("patient_doctors", { patientId: paciente.id }, f.id),
          ),
        );
      const historico = await historicoAmigo(o, f.id, paciente.id, p.inicio, p.fim);
      const consultas = historico.filter((a) => {
        const dia = diaLocalISO(new Date(a.startsAt), o.fuso);
        return dia >= p.inicio && dia <= p.fim;
      });
      return {
        ...recorte(
          consultas.slice(0, 80).map((a) => {
            const referencia = randomUUID();
            refs.set(referencia, {
              org: c.org,
              usuario: c.usuario,
              conexao: o.conexao,
              ficha: f.id,
              contato: f.name,
              paciente: paciente.nome,
              atendimento: a,
            });
            return {
              referencia,
              inicio: a.startsAt,
              profissional: a.doctorName,
              local: a.placeName,
              estado: a.remoteStatus,
              ordem_de_chegada: a.arrivalOrder,
            };
          }),
          consultas.length > 80,
        ),
        fuso: o.fuso,
      };
    }
    default:
      throw new Impedimento(filtro);
  }
}

async function feegow(c: ContextoPlano, p: Pedido) {
  const o = await abrirFeegow(c);
  const { agenda } = o;
  const autorizado = agenda.agente_profissional_id;
  const dentro = (id: number) => !autorizado || id === autorizado;
  const unidade = agenda.unidade_id;
  const filtroUnidade = { unidade_id: unidade };
  const exigir = (op: (typeof agenda.operacoes_catalogo)[number]) => {
    if (!agenda.operacoes_catalogo.includes(op)) throw new Impedimento(negado);
  };
  switch (p.acao) {
    case "convenios":
    case "planos":
    case "unidades": {
      exigir(p.acao);
      if (
        "local" in p &&
        (p.local !== null ||
          p.profissional !== null ||
          ("procedimento" in p && p.procedimento !== null))
      )
        throw new Impedimento(filtro);
      const lista = await (
        await o.api()
      ).catalogo(p.acao === "unidades" ? "unidades" : "convenios", filtroUnidade);
      if (p.acao === "planos") {
        const planos = lista.filter((x) => p.convenio === null || Number(x.id) === p.convenio);
        if (p.convenio !== null && planos.length !== 1) throw new Impedimento(filtro);
        return recorte(
          planos.flatMap((x) =>
            x.planos.map((v) => ({ convenio: x.nome, plano: v.plano, id: v.plano_id })),
          ),
        );
      }
      return {
        unidade_configurada: unidade,
        ...recorte(lista.map((x) => ({ id: x.id, nome: x.nome }))),
      };
    }
    case "calendario_feegow":
    case "profissionais_feegow": {
      exigir(p.acao === "calendario_feegow" ? "calendario" : "profissionais_disponiveis");
      periodo(p, 14, agenda.fuso);
      const agora = agoraNaClinica(agenda.fuso);
      const api = await o.api();
      const selecao = { ...filtroUnidade, especialidade_id: p.especialidade };
      if (p.acao === "profissionais_feegow") {
        const ids = await api.profissionaisDisponiveis(
          unidade,
          p.especialidade,
          p.inicio,
          p.fim,
          agora,
        );
        const lista = await api.catalogo("profissionais", selecao, true);
        return recorte(
          lista
            .filter((x) => ids.includes(Number(x.id)) && dentro(Number(x.id)))
            .map((x) => ({ id: x.id, nome: x.nome })),
        );
      }
      if (!dentro(p.profissional)) throw new Impedimento(negado);
      const alvo = {
        ...selecao,
        local_id: p.local,
        profissional_id: p.profissional,
        procedimento_id: p.procedimento,
        fuso: agenda.fuso,
      };
      if (!(await conferirSelecaoFeegow(api, alvo))) throw new Impedimento(filtro);
      const vagas = await api.vagas(alvo, p.inicio, p.fim);
      return {
        datas: [
          ...new Set(
            vagas
              .filter(
                (x) => x.data >= p.inicio && x.data <= p.fim && x.data + " " + x.horario > agora,
              )
              .map((x) => x.data),
          ),
        ],
        fuso: agenda.fuso,
      };
    }
    case "cadastro_paciente":
    case "consultas_paciente":
    case "medicos_feegow": {
      exigir(p.acao === "medicos_feegow" ? "medicos_paciente" : p.acao);
      if ("inicio" in p) periodo(p, 62);
      const f = await fichaClinica(c, p.contato);
      if (
        !f.birthdate ||
        !z.iso.date().safeParse(f.birthdate).success ||
        ("paciente" in p && normal(p.paciente) !== normal(f.name))
      )
        throw new Impedimento(identificar);
      const api = await o.api();
      const id = await api.paciente(telefoneClinico(f.phone_number), f.birthdate);
      if (!id) throw new Impedimento(identificar);
      if (p.acao === "cadastro_paciente") {
        const { nome, nome_social } = await api.cadastro(id);
        if (![nome, nome_social].some((x) => x && normal(x) === normal(f.name)))
          throw new Impedimento(identificar);
        return { nome, nome_social };
      }
      const dados = await api.consultasDoPaciente(id, unidade, p.inicio, p.fim);
      const lista = dados.itens.filter(
        (x) => dentro(x.profissional_id) && x.data >= p.inicio && x.data <= p.fim,
      );
      if (p.acao === "consultas_paciente")
        return {
          fuso: agenda.fuso,
          ...recorte(
            lista.map(({ data, horario, profissional_id, status_id }) => ({
              data,
              horario,
              profissional_id,
              status_id,
            })),
            dados.truncado,
          ),
        };
      const medicos = await api.catalogo("profissionais", filtroUnidade);
      return recorte(
        medicos
          .filter((x) => lista.some((v) => v.profissional_id === Number(x.id)))
          .map((x) => ({ id: x.id, nome: x.nome })),
        dados.truncado,
      );
    }
    default:
      throw new Impedimento(filtro);
  }
}
export async function consultarIntegracaoClinica(
  c: ContextoPlano,
  p: Pedido,
  refs: ConsultasAmigo,
) {
  if (p.acao === "aniversariantes_amigo" || p.acao === "agenda_geral_amigo")
    throw new Impedimento(
      "No Amigo, a agenda geral e os aniversariantes exigem consulta humana pela gestão. Posso consultar um paciente vinculado se você indicar o contato e o paciente.",
    );
  const dados = p.provedor === "amigo" ? await amigo(c, p, refs) : await feegow(c, p);
  return { tela: "/app/integrations/" + p.provedor, acao: p.acao, ...dados };
}

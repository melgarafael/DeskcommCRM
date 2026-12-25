import { beforeEach, expect, it, vi } from "vitest";

const deps = vi.hoisted(() => ({ audit: vi.fn() }));
vi.mock("@/lib/audit", () => ({ audit: deps.audit }));

import { cancelarAgendamentoHandler } from "@/app/api/v1/agenda/agendamentos/_handler";
import {
  liberaAgendaDosColegas,
  regraDosColegasNaAgenda,
  setoresDoAtorNaRegra,
} from "@/lib/agenda/colegas-na-agenda";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * AGENDA DOS COLEGAS POR SETOR — QUEM ESTÁ EM DOIS SETORES (#6434).
 *
 * ─── O defeito que este arquivo tranca ────────────────────────────────────
 *
 * Desde a migration 9062 a PK de `attendant_sector_members` é
 * `(organization_id, user_id, sector_id)`: a mesma pessoa pode estar em
 * "Central" e "Comercial". A resposta escalar do banco traz UM setor só, e qual
 * linha vira essa resposta é o Postgres quem escolhe. Decidir por ela faz a
 * permissão oscilar com a ordem das linhas: a atendente da Central podia ficar
 * sem a agenda dos colegas só porque "Comercial" veio primeiro.
 *
 * A decisão aqui é de COBERTURA: basta UM dos setores da pessoa estar na lista
 * escolhida; a recusa só vem quando NENHUM cobre. Os dois pedidos de permissão
 * (Central liberado e Comercial liberado) têm o mesmo veredito nas duas ordens
 * de resposta do banco.
 */

const ORG = "00000000-0000-4000-8000-000000000001";
const DONO = "00000000-0000-4000-8000-0000000000aa";
const ATENDENTE = "00000000-0000-4000-8000-0000000000bb";
const COMPROMISSO = "00000000-0000-4000-8000-0000000000cc";

const CENTRAL = "55555555-0000-4000-8000-000000000055";
const COMERCIAL = "66666666-0000-4000-8000-000000000066";
const VENDAS = "77777777-0000-4000-8000-000000000077";

const linhaDoCompromisso = {
  id: COMPROMISSO,
  revision: 3,
  owner_user_id: DONO,
  contact_id: null,
  event_type_id: null,
  status: "confirmed",
  time_zone: "America/Sao_Paulo",
};

/**
 * Dublê de banco: a regra devolve o escalar `setor` (o contrato antigo) e a
 * leitura de `attendant_sector_members` devolve as linhas na ordem recebida —
 * é exatamente a ordem que o teste inverte para provar que ela não importa.
 */
function bancoComSetores(
  setoresLiberados: readonly string[],
  linhasDeSetores: ReadonlyArray<{ sector_id: string }>,
  chamadas: string[],
  respostaAgregada?: readonly string[],
) {
  const api = {
    from(tabela: string) {
      chamadas.push(`from:${tabela}`);
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.eq = () => q;
      q.is = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.maybeSingle = async () => ({
        data: tabela === "calendar_appointments" ? linhaDoCompromisso : { name: "Consulta" },
        error: null,
      });
      q.single = async () => ({ data: linhaDoCompromisso, error: null });
      q.insert = () => q;
      q.update = () => q;
      q.delete = () => q;
      if (tabela === "attendant_sector_members") {
        q.then = (res: (v: unknown) => unknown) =>
          Promise.resolve({ data: linhasDeSetores, error: null }).then(res);
      }
      return q;
    },
    async rpc(nome: string, args: { p_patch?: { status?: string } }) {
      chamadas.push(`rpc:${nome}`);
      if (nome === "fn_regra_dos_colegas_na_agenda") {
        const data = respostaAgregada
          ? {
              modo: "setores",
              setores: setoresLiberados,
              setor: linhasDeSetores[0]?.sector_id ?? null,
              setores_do_ator: respostaAgregada,
            }
          : {
              modo: "setores",
              setores: setoresLiberados,
              setor: linhasDeSetores[0]?.sector_id ?? null,
            };
        return { data, error: null };
      }
      if (nome === "fn_appointment_change") {
        return {
          data: { ...linhaDoCompromisso, status: args?.p_patch?.status ?? linhaDoCompromisso.status },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return api as unknown as SupabaseClient;
}

const ctxDoAtendente: HandlerCtx = {
  organization_id: ORG,
  requestId: "req-6434",
  actor: { type: "user", id: ATENDENTE, role: "agent" },
} as unknown as HandlerCtx;

const cancelamento = { id: COMPROMISSO, revision: 3, reason: "cliente desmarcou" };

beforeEach(() => {
  vi.resetAllMocks();
});

it("pessoa em DOIS setores: cada pedido de permissão vale nas DUAS ordens de linha do banco", async () => {
  const ordens = [
    [COMERCIAL, CENTRAL],
    [CENTRAL, COMERCIAL],
  ] as const;

  for (const liberados of [[CENTRAL], [COMERCIAL]] as const) {
    for (const ordem of ordens) {
      const chamadas: string[] = [];
      const sb = bancoComSetores(
        liberados,
        ordem.map((sector_id) => ({ sector_id })),
        chamadas,
      );

      const salvo = await cancelarAgendamentoHandler(sb, ctxDoAtendente, cancelamento);

      expect(salvo, `liberados=${liberados.join(",")} ordem=${ordem.join(",")}`).toMatchObject({
        id: COMPROMISSO,
        status: "cancelled",
      });
      expect(chamadas).toContain("rpc:fn_appointment_change");
    }
  }
});

it("pessoa em DOIS setores: recusa só quando NENHUM setor dela cobre o pedido", async () => {
  for (const ordem of [
    [COMERCIAL, CENTRAL],
    [CENTRAL, COMERCIAL],
  ] as const) {
    const chamadas: string[] = [];
    const sb = bancoComSetores(
      [VENDAS],
      ordem.map((sector_id) => ({ sector_id })),
      chamadas,
    );

    await expect(
      cancelarAgendamentoHandler(sb, ctxDoAtendente, cancelamento),
    ).rejects.toMatchObject({ status: 403, code: "appointment_do_colega" });
    expect(chamadas).not.toContain("rpc:fn_appointment_change");
  }
});

it("o escalar `setor` devolvido pelo banco não decide sozinho: a leitura é do conjunto inteiro", async () => {
  // O banco manda `setor: Comercial` (a primeira linha), mas a pessoa também
  // está na Central, que é o setor liberado. A rota não pode confiar no escalar.
  const chamadas: string[] = [];
  const sb = bancoComSetores(
    [CENTRAL],
    [{ sector_id: COMERCIAL }, { sector_id: CENTRAL }],
    chamadas,
  );

  await expect(cancelarAgendamentoHandler(sb, ctxDoAtendente, cancelamento)).resolves.toMatchObject(
    { status: "cancelled" },
  );
  expect(chamadas).toContain("from:attendant_sector_members");
});

it("quando o banco já agrega `setores_do_ator`, a resposta é usada sem nova leitura da tabela", async () => {
  const chamadas: string[] = [];
  const sb = bancoComSetores(
    [CENTRAL],
    [{ sector_id: COMERCIAL }],
    chamadas,
    [COMERCIAL, CENTRAL],
  );

  await expect(cancelarAgendamentoHandler(sb, ctxDoAtendente, cancelamento)).resolves.toMatchObject(
    { status: "cancelled" },
  );
  expect(chamadas).not.toContain("from:attendant_sector_members");
});

it("a régua pura decide por cobertura e é indiferente à ordem", () => {
  const porSetor = regraDosColegasNaAgenda({ modo: "setores", setores: [CENTRAL] });
  expect(setoresDoAtorNaRegra({ setores_do_ator: [COMERCIAL, CENTRAL] })).toEqual([
    CENTRAL,
    COMERCIAL,
  ]);
  expect(liberaAgendaDosColegas(porSetor, [COMERCIAL, CENTRAL])).toBe(true);
  expect(liberaAgendaDosColegas(porSetor, [CENTRAL, COMERCIAL])).toBe(true);
  expect(liberaAgendaDosColegas(porSetor, [COMERCIAL, VENDAS])).toBe(false);
  expect(liberaAgendaDosColegas(porSetor, [])).toBe(false);
  // Os dois modos de sempre não mudam.
  expect(liberaAgendaDosColegas(regraDosColegasNaAgenda(undefined), [])).toBe(true);
  expect(liberaAgendaDosColegas(regraDosColegasNaAgenda(false), [CENTRAL])).toBe(false);
});

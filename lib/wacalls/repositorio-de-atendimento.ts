/**
 * Leitura/escrita do atendimento por agente no banco — implementação `pg.Pool`
 * do contrato `RepositorioDeAtendimento` (ver `atendimento-por-agente.ts`).
 *
 * Fica separado do módulo de decisão para que os testes de unidade do caminho
 * (opção ligada/desligada, falta de agente, recusas) rodem sem Postgres e sem
 * arrastar a régua de "org operante" para dentro da função pura.
 */
import type pg from "pg";

import { ehOperante } from "@/lib/organizacao/operante";

import type {
  ChamadaRecebidaParaAtendimento,
  ContatoParaAtendimento,
  OrganizacaoParaAtendimento,
  RepositorioDeAtendimento,
} from "./atendimento-por-agente";

export function repositorioDeAtendimento(pool: pg.Pool): RepositorioDeAtendimento {
  return {
    async lerOrganizacao(organizationId: string): Promise<OrganizacaoParaAtendimento | null> {
      const { rows } = await pool.query<{ settings: unknown; status: string | null }>(
        `select settings, status from organizations where id = $1 limit 1`,
        [organizationId],
      );
      const linha = rows[0];
      if (!linha) return null;
      return { settings: linha.settings, operante: ehOperante(linha.status) };
    },

    async lerChamada(
      organizationId: string,
      wacallsCallId: string,
    ): Promise<ChamadaRecebidaParaAtendimento | null> {
      const { rows } = await pool.query<{
        id: string;
        direction: string;
        status: string;
        contact_id: string | null;
        handled_by: string | null;
        owner_user_id: string | null;
      }>(
        `select id, direction, status, contact_id, handled_by, owner_user_id
           from voice_calls
          where organization_id = $1 and wacalls_call_id = $2 and provider = 'wacalls'
          limit 1`,
        [organizationId, wacallsCallId],
      );
      const linha = rows[0];
      if (!linha) return null;
      return {
        id: linha.id,
        direction: linha.direction,
        status: linha.status,
        contactId: linha.contact_id,
        handledBy: linha.handled_by,
        ownerUserId: linha.owner_user_id,
      };
    },

    async lerContato(
      organizationId: string,
      contactId: string,
    ): Promise<ContatoParaAtendimento | null> {
      const { rows } = await pool.query<{
        bloqueado: boolean;
        pessoal: boolean;
        anonimizado: boolean;
      }>(
        `select coalesce(is_blocked, false) as bloqueado,
                coalesce(is_personal, false) as pessoal,
                coalesce(is_anonymized, false) as anonimizado
           from contacts
          where organization_id = $1 and id = $2
          limit 1`,
        [organizationId, contactId],
      );
      return rows[0] ?? null;
    },

    async buscarAgenteDeVozAtivo(organizationId: string): Promise<string | null> {
      const { rows } = await pool.query<{ id: string }>(
        `select id from ai_agents
          where organization_id = $1 and channel = 'voice' and is_active = true
          order by created_at asc
          limit 1`,
        [organizationId],
      );
      return rows[0]?.id ?? null;
    },

    async marcarAtendidaPeloAgente(
      organizationId: string,
      wacallsCallId: string,
      agentId: string,
    ): Promise<boolean> {
      // `connected` também entra no filtro porque o SSE `call-status` pode
      // chegar antes desta escrita (o aceite no upstream é o que o provoca);
      // nesse caso só falta carimbar quem atendeu. `ended`/dono humano ficam
      // de fora: não sobrescreve chamada encerrada nem atendida por pessoa.
      const { rowCount } = await pool.query(
        `update voice_calls
            set status = case when status in ('starting', 'ringing') then 'connected' else status end,
                answered_at = coalesce(answered_at, now()),
                handled_by = 'ai',
                ai_agent_id = $3,
                updated_at = now()
          where organization_id = $1
            and wacalls_call_id = $2
            and provider = 'wacalls'
            and direction = 'inbound'
            and owner_user_id is null
            and status in ('starting', 'ringing', 'connected')
            and (handled_by is null or handled_by = 'ai')`,
        [organizationId, wacallsCallId, agentId],
      );
      return (rowCount ?? 0) > 0;
    },
  };
}

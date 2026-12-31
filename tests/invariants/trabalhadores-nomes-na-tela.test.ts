import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CAMPO, VALOR_DO_CAMPO } from "@/components/trabalhadores/rotulos";
import { NADA_MESMO, VAZIO, completarItem, padraoDaEtapa } from "@/components/trabalhadores/vazios";
import type * as Audiencia from "@/lib/campanhas/consulta-de-audiencia";
import { createAdminClient } from "@/lib/supabase/admin";
import { OPERACOES, type ChaveDeOperacao } from "@/lib/trabalhadores/contratos";
import { operacaoDe } from "@/lib/trabalhadores/operacoes";
import type { CtxOperacao, Operacao } from "@/lib/trabalhadores/operacoes/tipos";
import type { CampoDeProposta } from "@/lib/trabalhadores/respostas";

import { aplicarTudo, bancoDasOperacoes, propor } from "../support/operacoes-pg";
import { agenteNoAr, versaoDoAgente } from "../support/propostas-pg";
import { abrirEmpresa, instalar, linhas, membro, pessoa, pool, valor } from "./trabalhadores-apoio";

/** O "depois" que cada operação produz de verdade, contra os nomes e os padrões que a tela conhece. Só dados fictícios. */

vi.mock("@/lib/audit", async (original) => ({ ...(await original<object>()), audit: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/campanhas/consulta-de-audiencia", async (original) => ({
  ...(await original<typeof Audiencia>()),
  contatosQueRecusaramMarketingNaPlataforma: async () => new Set<string>(),
}));

if (!process.env.TEST_DB_CONTAINER) throw new Error("TEST_DB_CONTAINER not set — rode via `pnpm test:db` (scripts/test-db.sh)");
process.env.SUPABASE_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT}/postgres`;
process.env.ANTHROPIC_API_KEY = "chave-ficticia";
pg.types.setTypeParser(1184, (v) => v);
pg.types.setTypeParser(1700, Number);

type Objeto = { [campo: string]: CampoDeProposta };
const op = (chave: ChaveDeOperacao) => operacaoDe(chave) as Operacao;
const ESCADA = { mensagens: [{ texto: "Oi! Ainda faz sentido?" }] };
const TIPO = { name: "Avaliação", category: "consulta", duration_minutes: 30, location_kind: "in_person" };
const JORNADA = { timezone: "America/Sao_Paulo", windows: [{ dow: 1, start: "09:00", end: "18:00" }] };
const AGENTE = { nome: "Atendente", instrucoes: "Atenda com cordialidade." };
const FUNIL = { nome: "Consultas", etapas: [{ chave: "chegou", nome: "Chegou" }, { nome: "Fechou", tipo: "ganho" }, { nome: "Saiu", tipo: "perda" }] };

let ctx: CtxOperacao;
/** O pedido mais curto de cada operação e o que fica à vista em cada item. O resto é padrão do sistema. */
let casos: Record<ChaveDeOperacao, { conteudo: unknown; aVista: string[][] }>;

beforeAll(async () => {
  await instalar();
  const admin = bancoDasOperacoes(pool);
  vi.mocked(createAdminClient).mockReturnValue(admin as never);
  const e = await abrirEmpresa();
  ctx = { admin, orgId: e.org, ator: { userId: e.autor }, requestId: "req-teste" };
  const no = await agenteNoAr(e.org, e.autor);
  await pool.query(
    `insert into public.ai_provider_credentials (organization_id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at)
     values ($1, 'anthropic', 'Fictícia', '\\x00', '\\x00', '\\x00', '0000', now())`,
    [e.org],
  );
  const { negocio } = await pessoa(e.org);
  const [lead] = await linhas<{ pipeline_id: string }>("select pipeline_id from public.crm_leads where id = $1", [negocio]);
  const outraEtapa = await valor<string>(
    "insert into public.crm_stages (organization_id, pipeline_id, name, slug, position) values ($1, $2, 'Dois', 'dois', 2) returning id",
    [e.org, lead!.pipeline_id],
  );
  // Uma versão antiga diferente em tudo o que só vai na cópia.
  const antiga = randomUUID();
  await versaoDoAgente({ org: e.org, agente: no.agente, id: antiga, numero: 9, prompt: "Instruções antigas.", modelo: no.modelo, canal: no.canal, autor: e.autor, status: "draft" });
  await pool.query(
    "update public.ai_agent_versions set reserve_provider = 'openai', reserve_model = 'gpt-5', multimodal_input = false, video_frames_enabled = true where id = $1",
    [antiga],
  );
  const publicar = async (conteudo: unknown) =>
    (await aplicarTudo(ctx, op("retorno.fluxo"), await propor(ctx, op("retorno.fluxo"), conteudo)))[0]!.recibo!;
  const fluxo = await publicar({ nome: "Primeiro", escada: ESCADA });
  await publicar({ fluxo_id: fluxo.alvo_id, nome: "Primeiro", escada: { mensagens: [{ texto: "Outro texto" }] } });

  const tipo = ["category", "default_owner_user_id", "duration_minutes", "is_active", "location_kind", "name"];
  const retorno = ["gatilho", "grafo", "is_active", "nome"];
  const agente = ["capacidades", "com_numero", "instrucoes", "knowledge_source_ids", "modelo", "nome", "pausado"];
  casos = {
    "funil.criar": { conteudo: FUNIL, aVista: [["etapas", "nome"]] },
    "funil.etapas": { conteudo: { funil_id: lead!.pipeline_id, criar: [{ nome: "Nova" }] }, aVista: [["depois_de", "name"]] },
    "agenda.tipo": { conteudo: { criar: TIPO }, aVista: [tipo] },
    "agenda.jornada": { conteudo: { jornadas: [{ pessoa_id: await membro(e.org), jornada: JORNADA }] }, aVista: [["is_available", "jornada"]] },
    "retorno.fluxo": { conteudo: { nome: "Segundo", escada: ESCADA }, aVista: [retorno] },
    "retorno.reverter": { conteudo: { fluxo_id: fluxo.alvo_id, versao_id: fluxo.versao }, aVista: [["grafo", "versao_id"]] },
    "agente.criar": { conteudo: AGENTE, aVista: [[...agente, "pipeline_ids"].sort()] },
    "agente.alterar": { conteudo: { agent_id: no.agente, instrucoes: { anexar_ao_final: "Mais um." } }, aVista: [["system_prompt"]] },
    "agente.reverter": {
      conteudo: { agent_id: no.agente, versao_id: antiga },
      aVista: [["multimodal_input", "reserve_model", "reserve_provider", "system_prompt", "video_frames_enabled"]],
    },
    "operacao.montar": {
      conteudo: {
        funil: FUNIL, tipos_de_agendamento: [{ criar: TIPO }], jornadas: [{ jornada: JORNADA }], agente: AGENTE,
        retornos: [{ nome: "Da planta", escada: ESCADA, gatilho: { kind: "entrou_na_etapa", etapa: "chegou" } }],
      },
      aVista: [["etapas", "nome"], tipo, ["is_available", "jornada"], ["etapa_da_planta", "grafo", "is_active", "nome"], [...agente, "funil"].sort()],
    },
    "negocios.mover": { conteudo: { negocio_ids: [negocio], etapa_id: outraEtapa }, aVista: [["etapa_id"]] },
    "negocios.tarefa": { conteudo: { negocio_ids: [negocio], titulo: "Ligar" }, aVista: [["contato_id", "responsavel_id", "titulo"]] },
    "negocios.inscrever": {
      conteudo: { negocio_ids: [negocio], fluxo_id: fluxo.alvo_id },
      aVista: [["agente", "canal_id", "contato_id", "fluxo_id", "ritmo", "vaga"]],
    },
    "memoria.anotar": { conteudo: { titulo: "Horário", texto: "A loja abre às nove." }, aVista: [["texto", "titulo", "valida_ate"]] },
  };
}, 60_000);
afterAll(() => pool.end());

/** Cada campo e cada valor vazio ou de lista fechada que a tela não sabe dizer. O grafo tem teste próprio, por passo. */
function semNome(v: CampoDeProposta, campo: string): string[] {
  if (campo === "grafo" && v !== null) return [];
  if (v === null || (typeof v === "object" && Object.keys(v).length === 0)) {
    return Object.hasOwn(VAZIO, campo) || NADA_MESMO.includes(campo) ? [] : [`${campo} vazio`];
  }
  if (Array.isArray(v)) return v.flatMap((x) => semNome(x, campo));
  if (typeof v === "object") return Object.entries(v).flatMap(([c, x]) => [...(Object.hasOwn(CAMPO, c) ? [] : [c]), ...semNome(x, c)]);
  const lista = VALOR_DO_CAMPO[campo];
  return typeof v === "string" && lista && !Object.hasOwn(lista, v) ? [`${campo}: ${v}`] : [];
}

describe("a tela conhece tudo o que a prévia produz, e separa o que é padrão", () => {
  it.each(OPERACOES.map((o) => [o] as const))("%s", async (chave) => {
    const { conteudo, aVista } = casos[chave];
    const p = await op(chave).prever(ctx, op(chave).conteudo.parse(conteudo));
    expect(p.impedimentos).toEqual([]);
    expect(p.itens.map((i) => i.situacao)).toEqual(aVista.map(() => "pendente"));
    // A ida pelo jsonb muda a ordem das chaves, como na proposta gravada.
    const itens = await valor<Array<{ alvo_tipo: string; acao: string; antes: Objeto | null; depois: Objeto }>>("select $1::jsonb", [JSON.stringify(p.itens)]);
    for (const [n, i] of itens.entries()) {
      expect([...semNome(i.antes ?? {}, "antes"), ...semNome(i.depois, "depois")].filter((x) => x !== "antes vazio")).toEqual([]);
      const { padrao } = completarItem(i);
      expect(Object.keys(i.depois).filter((c) => !padrao.includes(c)).sort()).toEqual(aVista[n]);
      const [primeira] = (i.depois.etapas ?? []) as Objeto[];
      if (primeira) expect(Object.keys(primeira).filter((c) => !padraoDaEtapa(primeira).includes(c)).sort()).toEqual(["chave", "name", "slug"]);
    }
  });
});

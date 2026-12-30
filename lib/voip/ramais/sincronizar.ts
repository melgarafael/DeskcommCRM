/**
 * O BANCO MANDA, O ASTERISK OBEDECE — uma rodada de sincronização dos ramais.
 *
 * Roda no voice-agent a cada `INTERVALO_MS` e a cada conexão com a ARI. Compara o que o
 * banco diz que deve existir com o que o Asterisk tem e só mexe na diferença: ramal
 * desligado, pessoa que saiu da equipe, empresa suspensa ou recurso desligado somem do
 * Asterisk na rodada seguinte.
 *
 * "Só a pessoa": o ramal só fica registrado no PABX enquanto ela está com o CRM aberto, para
 * o PABX seguir a regra dele (caixa postal, desvio) quando ela sai. Com a IA em qualquer
 * posição, fica sempre registrado: é ela quem atende.
 *
 * Senha recusada tira o ramal da lista até a credencial (ou o endereço do PABX) mudar. É
 * essa memória no banco que impede um reinício de repetir a senha errada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import { moduloLigado } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { ehOperante } from "@/lib/organizacao/operante";
import type { QuemAtende } from "@/lib/schemas/ramais";
import { apagarObjeto, gravarObjeto, lerObjeto, listarEndpoints } from "@/lib/voip/ariClient";

import {
  endpointDoNavegador,
  hostValido,
  objetosDoRamal,
  objetosParaApagar,
  ramalDoEndpoint,
  type ObjetoDoAsterisk,
  type RamalParaOAsterisk,
} from "./objetos";
import { senhaDoNavegador } from "./senha-do-navegador";
import { sairDoPabx, situacaoDosRegistros, type SituacaoDoRegistro } from "./situacao";

export const INTERVALO_MS = 10_000;
/** Recarregar a página ou perder a rede por um instante não tira o ramal do PABX. */
export const CARENCIA_MS = 30_000;

export interface LinhaDoRamal {
  id: string;
  organization_id: string;
  user_id: string;
  username: string;
  password_encrypted: unknown;
  password_iv: unknown;
  password_tag: unknown;
  credencial_em: string;
  situacao: string;
  situacao_em: string | null;
  quem_atende: QuemAtende;
}
interface Pabx {
  organization_id: string;
  host: string;
  port: number;
  from_domain: string | null;
  updated_at: string;
}

/** Recusado, e nada mudou desde a recusa? Então não se tenta de novo. */
export function recusaAindaVale(
  ramal: Pick<LinhaDoRamal, "situacao" | "situacao_em" | "credencial_em">,
  pabxMudouEm: string,
): boolean {
  if (ramal.situacao !== "recusado" || !ramal.situacao_em) return false;
  const recusa = Date.parse(ramal.situacao_em);
  return recusa >= Date.parse(ramal.credencial_em) && recusa >= Date.parse(pabxMudouEm);
}

/** `vistoEm`: a última vez que o telefone da pessoa estava conectado. */
export function deveRegistrar(quemAtende: QuemAtende, vistoEm: number | undefined, agora: number): boolean {
  return quemAtende !== "pessoa" || (vistoEm !== undefined && agora - vistoEm < CARENCIA_MS);
}

async function lerTudo<T>(consulta: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

/** O que deve existir no Asterisk agora. Erro de leitura LANÇA: lista vazia apagaria todo mundo. */
async function ramaisDevidos(
  admin: SupabaseClient,
  segredo: string,
): Promise<Map<string, { linha: LinhaDoRamal; pronto: RamalParaOAsterisk }>> {
  const linhas = await lerTudo<LinhaDoRamal>(
    admin
      .from("voip_ramais")
      .select(
        "id, organization_id, user_id, username, password_encrypted, password_iv, password_tag, credencial_em, situacao, situacao_em, quem_atende",
      )
      .eq("is_active", true),
  );
  const devidos = new Map<string, { linha: LinhaDoRamal; pronto: RamalParaOAsterisk }>();
  if (linhas.length === 0) return devidos;

  const empresas = [...new Set(linhas.map((l) => l.organization_id))];
  const [pabxs, orgs, membros] = await Promise.all([
    lerTudo<Pabx>(
      admin
        .from("voip_trunk_settings")
        .select("organization_id, host, port, from_domain, updated_at")
        .in("organization_id", empresas),
    ),
    lerTudo<{ id: string; status: string }>(admin.from("organizations").select("id, status").in("id", empresas)),
    lerTudo<{ organization_id: string; user_id: string }>(
      admin
        .from("user_organizations")
        .select("organization_id, user_id")
        .in("organization_id", empresas)
        .in("role", ["agent", "manager", "admin"])
        .is("revoked_at", null),
    ),
  ]);
  const ligadas = new Set<string>();
  for (const org of orgs) {
    if (ehOperante(org.status) && (await moduloLigado(admin, "ramais", org.id))) ligadas.add(org.id);
  }
  const pabxDa = new Map(pabxs.map((p) => [p.organization_id, p]));
  const naEquipe = new Set(membros.map((m) => `${m.organization_id}:${m.user_id}`));

  for (const linha of linhas) {
    const pabx = pabxDa.get(linha.organization_id);
    if (!pabx || !hostValido(pabx.host)) continue;
    if (!ligadas.has(linha.organization_id)) continue;
    if (!naEquipe.has(`${linha.organization_id}:${linha.user_id}`)) continue;
    if (recusaAindaVale(linha, pabx.updated_at)) continue;
    let senha: string;
    try {
      senha = decryptKey({
        ciphertext: byteaToBuffer(linha.password_encrypted),
        iv: byteaToBuffer(linha.password_iv),
        tag: byteaToBuffer(linha.password_tag),
      });
    } catch {
      logger.error("[ramais] senha ilegível: AI_CRED_AES_KEY diferente da do app?", { ramal_id: linha.id });
      continue;
    }
    devidos.set(linha.id, {
      linha,
      pronto: {
        id: linha.id,
        username: linha.username,
        senha,
        senhaDoNavegador: senhaDoNavegador(segredo, linha.id, linha.credencial_em),
        host: pabx.host,
        porta: pabx.port,
        fromDomain: pabx.from_domain,
      },
    });
  }
  return devidos;
}

export function criarSincronizador(admin: SupabaseClient, segredo: string) {
  /** id → o lado do PABX que foi enviado. Só na memória, como os objetos do outro lado. */
  const enviados = new Map<string, string>();
  const vistos = new Map<string, number>();
  let emCurso: Promise<void> | null = null;

  const gravar = async (objetos: readonly ObjetoDoAsterisk[]) => {
    for (const o of objetos) await gravarObjeto(o.tipo, o.id, o.campos);
  };
  const apagar = async (objetos: ReturnType<typeof objetosParaApagar>) => {
    for (const o of objetos) await apagarObjeto(o.tipo, o.id);
  };
  /** Sem a confirmação do PABX a retirada segue: o registro vence sozinho em 5 minutos. */
  const sair = (ids: readonly string[]) =>
    sairDoPabx(ids).catch((err) =>
      logger.warn("[ramais] o PABX não confirmou a saída", { erro: err instanceof Error ? err.message : String(err) }),
    );

  async function rodada(): Promise<void> {
    const devidos = await ramaisDevidos(admin, segredo);
    const endpoints = await listarEndpoints();
    const existentes = new Set(endpoints.map((e) => ramalDoEndpoint(e.nome)).filter((id): id is string => id !== null));
    if (existentes.size === 0 && devidos.size === 0) return;

    const agora = Date.now();
    const noAr = new Set(endpoints.filter((e) => e.noAr).map((e) => e.nome));
    for (const id of existentes) if (noAr.has(endpointDoNavegador(id))) vistos.set(id, agora);

    // Sem saber ler a recusa, uma senha errada seria repetida a cada reinício e o PABX
    // bloquearia o servidor. Se a leitura falha, nada novo sobe; retirar, retira.
    let registros: Map<string, SituacaoDoRegistro> | null = null;
    let semLeitura: unknown = null;
    try {
      registros = await situacaoDosRegistros();
    } catch (err) {
      semLeitura = err;
    }

    const sobrando = [...existentes].filter((id) => !devidos.has(id));
    await sair(sobrando.filter((id) => registros?.get(id) === "conectado"));
    for (const id of sobrando) {
      await apagar(objetosParaApagar(id));
      enviados.delete(id);
      vistos.delete(id);
      logger.info("[ramais] ramal retirado do Asterisk", { ramal_id: id });
    }

    if (devidos.size === 0) return;
    if (!registros) throw semLeitura;

    const novos = new Set<string>();
    const semRegistro = new Set<string>();
    for (const [id, { linha, pronto }] of devidos) {
      const registrar = deveRegistrar(linha.quem_atende, vistos.get(id), agora);
      if (!registrar) semRegistro.add(id);
      try {
        const objetos = objetosDoRamal(pronto);
        const web = objetos.filter((o) => o.id === endpointDoNavegador(id));
        const doPabx = objetos.filter((o) => o.id !== endpointDoNavegador(id));
        const assinatura = JSON.stringify(doPabx);
        const pabxIgual = existentes.has(id) && enviados.get(id) === assinatura;
        const temRegistro = registros.has(id);

        if (temRegistro && (!registrar || !pabxIgual)) {
          if (registros.get(id) === "conectado") await sair([id]);
          await apagarObjeto("registration", doPabx[0]!.id);
        }
        // O lado do navegador só é refeito com senha nova. Refazê-lo à toa (o voice-agent
        // reiniciou, o PABX mudou) deixaria o telefone aberto sem tocar por até 2 minutos; e
        // gravar por cima deixa um contato fantasma, com a pessoa "logada" para sempre.
        const noAsterisk = await lerObjeto("auth", endpointDoNavegador(id));
        if (noAsterisk?.get("password") !== pronto.senhaDoNavegador) {
          if (noAsterisk) await apagar(objetosParaApagar(id, "web"));
          await gravar(web);
        }
        if (!pabxIgual) {
          if (existentes.has(id)) await apagar(objetosParaApagar(id, "pabx"));
          await gravar(doPabx.filter((o) => o.tipo !== "registration"));
        }
        if (registrar && (!pabxIgual || !temRegistro)) {
          await gravar(doPabx.filter((o) => o.tipo === "registration"));
          novos.add(id);
        }
        enviados.set(id, assinatura);
      } catch (err) {
        // Um ramal que o Asterisk não aceita não pode impedir os outros de subir.
        enviados.delete(id);
        novos.add(id);
        logger.error("[ramais] o Asterisk não aceitou o ramal", {
          ramal_id: id,
          erro: err instanceof Error ? err.message.split(":")[0] : "desconhecido",
        });
      }
    }

    for (const [id, { linha }] of devidos) {
      // Recém-criado ainda está se registrando: a resposta dele vale na próxima rodada.
      if (novos.has(id)) continue;
      const situacao = semRegistro.has(id) ? "fora_do_crm" : (registros.get(id) ?? "sem_resposta");
      if (situacao === linha.situacao) continue;
      const { error } = await admin
        .from("voip_ramais")
        .update({ situacao, situacao_em: new Date().toISOString() })
        .eq("id", id)
        .eq("organization_id", linha.organization_id)
        // A pessoa pode ter trocado a senha no meio: a resposta é da credencial antiga.
        .eq("credencial_em", linha.credencial_em);
      if (error) logger.warn("[ramais] situação não gravada", { ramal_id: id, erro: error.message });
    }
  }

  return {
    /** Nunca lança e nunca roda duas vezes ao mesmo tempo. */
    sincronizar(): Promise<void> {
      emCurso ??= rodada()
        .catch((err) =>
          logger.warn("[ramais] sincronização falhou — tento de novo", {
            erro: err instanceof Error ? err.message : String(err),
          }),
        )
        .finally(() => {
          emCurso = null;
        });
      return emCurso;
    },
    /** O Asterisk pode ter reiniciado: tudo é reenviado. */
    esquecer(): void {
      enviados.clear();
    },
  };
}

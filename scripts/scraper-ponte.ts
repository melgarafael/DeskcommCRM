/**
 * Ponte entre a aba Scraper do CRM e o programa de busca que roda nesta máquina.
 *
 * Só faz chamadas de SAÍDA: lê a fila no banco, pede a busca ao programa em localhost e grava o
 * resultado. O programa não tem login, então nunca fica exposto na internet.
 *
 *   node_modules/.bin/tsx --env-file-if-exists=.env.producao.local scripts/scraper-ponte.ts
 */
import { createAdminClient } from "../lib/supabase/admin";
import { comRedes, lerSite } from "../lib/scraper/redes";
import { buscarNaSerper } from "../lib/scraper/serper";
import { soComWhatsapp } from "../lib/scraper/whatsapp";
import {
  ALCANCE_DA_QUANTIDADE,
  dentroDoRaio,
  lerEmpresas,
  lerEmpresasDoCsv,
  termoDaBusca,
  zoomDoRaio,
  type QuantidadeDaBusca,
} from "../lib/scraper/regras";

const PROGRAMA = process.env.SCRAPER_URL ?? "http://127.0.0.1:8080";
/** Com a chave, a busca vai pela Serper e o programa local deixa de ser usado (27/11/2026). */
const CHAVE_DA_SERPER = process.env.SERPER_API_KEY?.trim() || null;
const INTERVALO_DA_FILA_MS = 10_000;
const INTERVALO_DO_ANDAMENTO_MS = 5_000;
/** Busca presa em `buscando` além do teto mais a folga é de uma ponte que caiu no meio. */
const FOLGA_MS = 5 * 60_000;

const espera = (ms: number) => new Promise((pronto) => setTimeout(pronto, ms));

async function pedirAoPrograma<T>(caminho: string, init?: RequestInit): Promise<T> {
  const resposta = await fetch(`${PROGRAMA}${caminho}`, {
    ...init,
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resposta.ok) throw new Error(`O programa respondeu ${resposta.status} em ${caminho}.`);
  return (await resposta.json()) as T;
}

/** Ciclos (de 5 s) com o CSV do mesmo tamanho para dar a busca por terminada. */
const CICLOS_PARADO_PARA_TERMINAR = 6;

/** Tamanho do CSV de resultados do job (0 = ainda não existe). */
async function tamanhoDoCsv(job: string): Promise<number> {
  try {
    const r = await fetch(`${PROGRAMA}/api/v1/jobs/${job}/download`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("csv")) return 0;
    return (await r.text()).length;
  } catch {
    return 0;
  }
}

/** As empresas do job: JSON do `/places` (versão antiga do programa) ou o CSV (todas as versões). */
async function resultadosDoJob(job: string) {
  try {
    const r = await fetch(`${PROGRAMA}/api/v1/jobs/${job}/places`, { signal: AbortSignal.timeout(30_000) });
    if (r.ok && (r.headers.get("content-type") ?? "").includes("json")) return lerEmpresas(await r.json());
  } catch {
    /* sem /places: vai pelo CSV */
  }
  const r = await fetch(`${PROGRAMA}/api/v1/jobs/${job}/download`, { signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`O programa respondeu ${r.status} ao baixar os resultados.`);
  return lerEmpresasDoCsv(await r.text());
}

/** Visita o site dos contatos sem e-mail da organização e preenche o campo vazio. */
async function enriquecer(busca: { id: string; organization_id: string }) {
  const db = createAdminClient();
  const { data, error } = await db
    .from("contacts")
    .select("id, display_name, phone_number, custom_fields")
    .eq("organization_id", busca.organization_id)
    .is("email", null)
    .eq("is_anonymized", false)
    .not("custom_fields->>link_site", "is", null)
    .limit(3000);
  if (error) throw new Error(error.message);
  const contatos = (data ?? []) as { id: string; display_name: string | null; phone_number: string | null; custom_fields: { link_site?: string } }[];
  const achados: Record<string, unknown>[] = [];
  let proximo = 0;
  const trabalhar = async () => {
    while (proximo < contatos.length) {
      const c = contatos[proximo++]!;
      const site = c.custom_fields.link_site ?? "";
      const { emails } = await lerSite(site);
      for (const email of emails) {
        // Índice único por organização: e-mail de outro contato é só o próximo da lista.
        const { error: recusa } = await db
          .from("contacts")
          .update({ email })
          .eq("organization_id", busca.organization_id)
          .eq("id", c.id)
          .is("email", null);
        if (recusa) continue;
        achados.push({ title: c.display_name ?? site, phone: c.phone_number ?? "", website: site, emails: email, link: `contato:${c.id}` });
        break;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, trabalhar));
  await db
    .from("scraper_buscas")
    .update({ situacao: "concluida", empresas: achados, concluida_em: new Date().toISOString() })
    .eq("id", busca.id);
  return achados.length;
}

async function executar(busca: {
  id: string;
  organization_id: string;
  nicho: string;
  local: string;
  quantidade: number;
  modo: string;
  lat: number | null;
  lon: number | null;
  raio_km: number | null;
  idioma: string;
  limite_minutos: number | null;
}) {
  const db = createAdminClient();
  const alcance = ALCANCE_DA_QUANTIDADE[busca.quantidade as QuantidadeDaBusca];
  const tempoMaximo = busca.limite_minutos ? busca.limite_minutos * 60 : alcance.tempoMaximo;
  const centro = busca.lat !== null && busca.lon !== null ? { lat: busca.lat, lon: busca.lon } : null;
  const raio = busca.raio_km ?? 5;
  if (CHAVE_DA_SERPER) {
    await db.from("scraper_buscas").update({ job_externo: "serper" }).eq("id", busca.id);
    const lidas = await buscarNaSerper({
      chave: CHAVE_DA_SERPER,
      nicho: busca.nicho,
      local: busca.local,
      quantidade: busca.quantidade,
      idioma: busca.idioma,
      centro,
      raioKm: raio,
    });
    process.stdout.write(`${new Date().toISOString()} busca ${busca.id}: Serper trouxe ${lidas.length} empresas
`);
    return finalizar(db, busca, centro ? dentroDoRaio(lidas, centro, raio) : lidas);
  }
  const { id: job } = await pedirAoPrograma<{ id: string }>("/api/v1/jobs", {
    method: "POST",
    body: JSON.stringify({
      name: `${busca.nicho} - ${busca.local}`,
      keywords: [termoDaBusca(busca.nicho, busca.local)],
      lang: busca.idioma,
      zoom: centro ? zoomDoRaio(raio) : 15,
      ...(centro ? { lat: String(centro.lat), lon: String(centro.lon) } : {}),
      depth: alcance.profundidade,
      max_time: tempoMaximo,
    }),
  });
  await db.from("scraper_buscas").update({ job_externo: job }).eq("id", busca.id);

  const limite = Date.now() + (tempoMaximo * 1000 + FOLGA_MS);
  // A versão nova do programa grava o CSV e pode deixar o status em "working" para sempre
  // (medido na VPS em 25/11/2026): o CSV parado por alguns ciclos também conta como fim.
  let tamanhoAnterior = -1;
  let ciclosParado = 0;
  while (Date.now() < limite) {
    await espera(INTERVALO_DO_ANDAMENTO_MS);
    const { Status: situacao } = await pedirAoPrograma<{ Status: string }>(`/api/v1/jobs/${job}`);
    if (situacao === "failed") throw new Error("A busca falhou no programa. O Google pode ter pedido captcha.");
    let terminou = situacao === "ok";
    if (!terminou) {
      const tamanho = await tamanhoDoCsv(job);
      ciclosParado = tamanho > 0 && tamanho === tamanhoAnterior ? ciclosParado + 1 : 0;
      tamanhoAnterior = tamanho;
      terminou = ciclosParado >= CICLOS_PARADO_PARA_TERMINAR;
    }
    if (terminou) {
      const lidas = await resultadosDoJob(job);
      return finalizar(db, busca, centro ? dentroDoRaio(lidas, centro, raio) : lidas);
    }
  }
  throw new Error("A busca passou do tempo máximo.");
}

/** O que vale para as duas origens (Serper ou programa): redes, filtro do modo e gravação. */
async function finalizar(
  db: ReturnType<typeof createAdminClient>,
  busca: { id: string; organization_id: string; modo: string },
  lidas: Awaited<ReturnType<typeof resultadosDoJob>>,
) {
  // As redes vêm da página inicial de cada site: o Google Maps só entrega um endereço por empresa.
  const achadas = await comRedes(lidas);
  // Scraper Mail: fica só quem tem e-mail. Os outros modos: só quem tem WhatsApp,
  // perguntado ao próprio WhatsApp (a equipe separava isso à mão).
  let empresas: unknown[];
  if (busca.modo === "email") empresas = achadas.filter((e) => e.emails.trim());
  else {
    const filtro = await soComWhatsapp(db, busca.organization_id, achadas);
    process.stdout.write(`${new Date().toISOString()} busca ${busca.id}: WhatsApp ${filtro.como}, ${filtro.descartadas} sem WhatsApp descartadas
`);
    empresas = filtro.empresas;
  }
  const { error } = await db
    .from("scraper_buscas")
    .update({ situacao: "concluida", empresas, concluida_em: new Date().toISOString() })
    .eq("id", busca.id);
  if (error) throw new Error(error.message);
  return empresas.length;
}

async function recolherPresas() {
  const db = createAdminClient();
  const corte = new Date(Date.now() - (ALCANCE_DA_QUANTIDADE[200].tempoMaximo * 1000 + FOLGA_MS * 2)).toISOString();
  await db
    .from("scraper_buscas")
    .update({ situacao: "falhou", erro: "A ponte parou no meio desta busca.", concluida_em: new Date().toISOString() })
    .eq("situacao", "buscando")
    .lt("iniciada_em", corte);
}

async function rodada() {
  const db = createAdminClient();
  await recolherPresas();
  const { data: proxima } = await db
    .from("scraper_buscas")
    .select("id, organization_id, nicho, local, quantidade, modo, lat, lon, raio_km, idioma, limite_minutos")
    .eq("situacao", "na_fila")
    .order("created_at")
    .limit(1)
    .maybeSingle();
  if (!proxima) return;

  // Programa fora do ar não queima a busca: ela espera na fila, e a tela avisa.
  const noAr = await fetch(`${PROGRAMA}/api/v1/jobs`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => r.ok)
    .catch(() => false);
  // A busca por sites dos leads não usa o programa do Google Maps; com a Serper, nenhuma usa.
  if (!noAr && !CHAVE_DA_SERPER && proxima.modo !== "enriquecer") return;

  const { data: pega } = await db
    .from("scraper_buscas")
    .update({ situacao: "buscando", iniciada_em: new Date().toISOString() })
    .eq("id", proxima.id)
    .eq("situacao", "na_fila")
    .select("id")
    .maybeSingle();
  if (!pega) return;

  try {
    const total = proxima.modo === "enriquecer" ? await enriquecer(proxima) : await executar(proxima);
    process.stdout.write(`${new Date().toISOString()} busca ${proxima.id}: ${total} empresas\n`);
  } catch (err) {
    const erro = err instanceof Error ? err.message : "Falha desconhecida.";
    process.stderr.write(`${new Date().toISOString()} busca ${proxima.id}: ${erro}\n`);
    await db
      .from("scraper_buscas")
      .update({ situacao: "falhou", erro, concluida_em: new Date().toISOString() })
      .eq("id", proxima.id);
  }
}

async function main() {
  for (;;) {
    await rodada().catch((err: unknown) => {
      process.stderr.write(`${new Date().toISOString()} ${err instanceof Error ? err.message : String(err)}\n`);
    });
    await espera(INTERVALO_DA_FILA_MS);
  }
}

void main();

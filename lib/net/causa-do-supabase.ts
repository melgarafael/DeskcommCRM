/**
 * Por que o Supabase está fora — e qual runbook cada causa pede.
 *
 * ─── O defeito que este arquivo existe para matar ────────────────────────────
 * `/api/v1/health` já acertava o STATUS (`down`) e errava a CAUSA: uma instalação
 * no plano free passou ~6 h com 100% das chamadas `/rest/v1` em 522 e o health
 * dizendo só `tempo_esgotado`. Quem lia ia procurar lentidão de rede enquanto o
 * projeto estava sem memória; o runbook de PGRST002 que já existia aponta para
 * OUTRA causa (o gateway do Supabase reexecutando requisições antigas), com uma
 * proteção que já estava instalada e não resolve este caso.
 *
 * ─── O que o corpo do PostgREST distingue, medido ────────────────────────────
 * O PostgREST, quando NÃO conseguiu carregar o schema cache dentro do
 * `statement_timeout` do papel `authenticator`, responde **503** com corpo JSON:
 *
 *   {"code":"PGRST002","message":"Could not query the database for the schema cache. Retrying."}
 *
 * (o mesmo texto que `app/api/v1/health/route.test.ts` já usa como medida).
 * Sobrecarga que NÃO chega a produzir resposta não deixa corpo nenhum: o
 * Cloudflare devolve o **522** dele, sem `code`, sem mensagem — é o que se mediu
 * na instalação. Ou seja: **não existe uma string de "sobrecarga"**; o que separa
 * os dois ramos é a COMBINAÇÃO `status` + `corpo`:
 *
 *   503 + `PGRST002` (ou 5xx + "schema cache")  -> o PostgREST respondeu, e o
 *                                                  cache de schema é o problema;
 *   522 sem corpo                               -> nada respondeu na origem;
 *   timeout do nosso `fetch`, sem status        -> não sabemos, e dizemos isso.
 *
 * O último caso é o que a issue viu: o health não pode inventar schema cache
 * onde não houve resposta. Ele diz "lentidão genérica" e manda conferir o painel
 * — que é o primeiro passo do runbook de qualquer um dos dois ramos.
 *
 * ─── O 402, que é COTA e não queda ──────────────────────────────────────────
 * `402` neste projeto não é "pagamento recusado" de gateway de pagamento: é o
 * Supabase recusando o projeto INTEIRO porque uma cota do plano estourou — a de
 * egress (5 GB/mês) é a que se vê primeiro, e a de storage (1 GB) derruba junto
 * (ver `docs/runbooks/custo-e-cota-do-supabase.md`, §0, a tabela das cinco
 * cotas). O sintoma medido no runbook (`:31`) é "erros `402` nas rotas, **sem
 * motivo traduzido**" — o health dizia `resposta_inesperada` e mandava procurar
 * proxy, quando a ação é conferir o painel. Não há corpo que denuncie a cota: o
 * que a separa das outras causas é só o STATUS, e é por isso que ele basta aqui
 * (não se exige string no corpo, ao contrário do `PGRST002`).
 *
 * ─── Por que o ponteiro é CAMPO, e não texto no `error` ──────────────────────
 * O caminho do runbook morava dentro da frase de `error`, que a rota redige para
 * quem não tem o segredo interno (esta rota é pública). Resultado: o dado mais
 * acionável da resposta era justamente o que sumia para quem mais precisa dele.
 * `runbook` sai como campo próprio, com o caminho relativo ao repositório, e o
 * teste `app/api/v1/health/route.test.ts` confere que o arquivo EXISTE — renomear
 * o doc sem mexer aqui reprova o gate.
 */
import type { FalhaDeAlcance } from "./alcance";

/**
 * O que está acontecendo com o Supabase, no nível que muda a AÇÃO de quem lê.
 * É conjunto de SAÍDA do `/api/v1/health` (`checks.supabase.causa`): valores novos
 * podem aparecer, e quem integra trata o desconhecido como "sem causa traduzida".
 */
export type CausaDoSupabase =
  /** PostgREST respondeu 503 `PGRST002` (ou 5xx citando o schema cache). */
  | "postgrest_sem_schema_cache"
  /** HTTP 522: o Cloudflare não alcançou a origem — o projeto não está no ar. */
  | "projeto_sem_resposta_na_origem"
  /** Nunca chegamos ao PostgREST: DNS, porta fechada, rota inexistente, TLS. */
  | "banco_inacessivel"
  /** Tentamos e o tempo acabou, sem status e sem corpo: não dá para separar. */
  | "lentidao_generica"
  /**
   * HTTP 402: uma cota do plano (egress, storage, banco) estourou e o Supabase
   * recusa o projeto inteiro até a virada do ciclo. Não é queda nem credencial.
   */
  | "cota_do_plano_estourada";

/** Os runbooks que este check aponta. Caminho relativo à raiz do repositório. */
export const RUNBOOKS = {
  /** Sintoma 522/PGRST002 com zero uso: compute insuficiente no plano free. */
  semMemoriaNoFree: "docs/runbooks/supabase-sem-memoria-no-free.md",
  /** Como provar que o banco é alcançável a partir da VPS (pasta, psql, URL). */
  testarOBancoNaVps: "docs/runbooks/rodar-sql-na-vps.md",
  /** Qual das cinco cotas do plano grátis estourou, como medir e como sair. */
  cotaDoPlano: "docs/runbooks/custo-e-cota-do-supabase.md",
} as const;

/**
 * O ponteiro de cada causa. Só `postgrest_sem_schema_cache`,
 * `projeto_sem_resposta_na_origem` e `lentidao_generica` são o runbook do
 * compute (`semMemoriaNoFree`), porque é o mesmo mecanismo: a origem não
 * respondeu. `banco_inacessivel` está no ar e o problema é CHEGAR nele;
 * `cota_do_plano_estourada` está no ar e o problema é COTA — mandar qualquer um
 * dos dois para o runbook de memória faz a pessoa reiniciar um projeto que não
 * caiu, que é o erro que este mapa existe para impedir.
 */
export const RUNBOOK_DA_CAUSA: Record<CausaDoSupabase, string> = {
  postgrest_sem_schema_cache: RUNBOOKS.semMemoriaNoFree,
  projeto_sem_resposta_na_origem: RUNBOOKS.semMemoriaNoFree,
  banco_inacessivel: RUNBOOKS.testarOBancoNaVps,
  lentidao_generica: RUNBOOKS.semMemoriaNoFree,
  cota_do_plano_estourada: RUNBOOKS.cotaDoPlano,
};

/**
 * A causa que a RESPOSTA denuncia, se ela denunciar alguma.
 *
 * `undefined` é resposta legítima: 4xx de credencial, 200 bom, 500 sem menção ao
 * schema cache. Quem chama segue com o ramo antigo (`http_${status}`).
 *
 * O 402 é decidido SÓ pelo status, e vem primeiro: a cota estourada não manda
 * corpo que a denuncie (§0 do runbook de custo), e um `PGRST002` no corpo de um
 * 402 seria o PostgREST falando de schema num projeto que está recusando tudo
 * por cota — status de cota manda mais que texto de schema.
 */
export function causaDaResposta(status: number, corpo: string): CausaDoSupabase | undefined {
  if (status === 402) return "cota_do_plano_estourada";
  // PGRST002 é o código do PostgREST para "não consegui o schema cache"; o texto
  // aparece junto, e versões que só mandam a mensagem também são reconhecidas.
  const semSchemaCache = /PGRST002/i.test(corpo) || (status >= 500 && /schema cache/i.test(corpo));
  if (semSchemaCache) return "postgrest_sem_schema_cache";
  // 522 é do Cloudflare, não do PostgREST: chegou resposta, mas não da origem.
  if (status === 522) return "projeto_sem_resposta_na_origem";
  return undefined;
}

/**
 * A causa que a FALHA DE ALCANCE denuncia.
 *
 * A distinção reaproveita `classificarFalhaDeAlcance` (uma régua só, já testada):
 * aqui só se decide quais daquelas falhas são "não cheguei no banco" e qual é o
 * caso honesto de "não sei". `indeterminada` continua sem causa — inventar uma
 * seria trocar um campo vazio por uma frase errada.
 */
export function causaDaFalhaDeAlcance(falha: FalhaDeAlcance): CausaDoSupabase | undefined {
  switch (falha) {
    case "endereco_nao_resolve":
    case "conexao_recusada":
    case "host_inalcancavel":
    case "tls_recusado":
      return "banco_inacessivel";
    case "tempo_esgotado":
      return "lentidao_generica";
    case "indeterminada":
      return undefined;
  }
}

/**
 * A frase que diz o que FAZER. `detalhe` é o pedaço medido (o `HTTP 522`, o
 * `ECONNREFUSED`, os 3000 ms): sem ele a mensagem vira genérica de novo.
 */
export function mensagemDaCausa(causa: CausaDoSupabase, detalhe: string, timeoutMs: number): string {
  switch (causa) {
    case "postgrest_sem_schema_cache":
      return `postgrest_sem_schema_cache: o PostgREST não carregou o schema cache (${detalhe}) — compute insuficiente no plano free. Reinicie o projeto no Supabase (Restart project).`;
    case "projeto_sem_resposta_na_origem":
      return `projeto_sem_resposta_na_origem (${detalhe}): o Cloudflare não alcançou a origem — o projeto Supabase está fora, não é a VPS. Reinicie o projeto (Restart project).`;
    case "banco_inacessivel": {
      // Caso medido (13/11): o `<ref>.supabase.co` parou de resolver com o
      // projeto pausado/apagado. Reiniciar não existe para projeto pausado.
      const projetoSumiu =
        detalhe === "endereco_nao_resolve"
          ? " Se o endereço é *.supabase.co, o projeto pode estar pausado ou apagado — confira no painel (Restore project)."
          : "";
      return `banco_inacessivel (${detalhe}): não chegamos ao PostgREST — confira endereço, DNS e rede ANTES de reiniciar o projeto.${projetoSumiu}`;
    }
    case "cota_do_plano_estourada":
      return `cota_do_plano_estourada (${detalhe}): o Supabase está recusando o projeto INTEIRO por cota do plano, não por queda — login, rotas e agente param juntos até a virada do ciclo. Abra Settings → Usage no painel do Supabase e veja QUAL cota estourou: Egress (5 GB/mês no grátis) é a mais comum, Storage (1 GB) derruba o projeto igual, e Database (500 MB) aparece como somente leitura. Não reinicie o projeto: ele está no ar, o problema é cota.`;
    case "lentidao_generica":
      return `lentidao_generica: o banco não respondeu em ${timeoutMs} ms e não houve erro do PostgREST no corpo — não dá para separar schema cache de sobrecarga sem resposta; comece pelo painel do Supabase (o projeto está no ar?).`;
  }
}

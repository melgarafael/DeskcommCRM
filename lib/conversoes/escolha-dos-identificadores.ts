/**
 * A ESCOLHA de identificadores por etapa do funil (#5391, fatia 5) — a régua
 * que a tela usa.
 *
 * A fatia 3 gravou a escolha (`identificadores`) e o mínimo para o evento sair
 * (`identificadores_exigidos`) e a fatia 2 fixou o transporte. Este módulo é a
 * terceira ponta: o que a tela pode OFERECER, o que ela deve MANDAR e quando
 * ela tem de RECUSAR antes de chamar a action.
 *
 * ─── Por que a tela não oferece o vocabulário inteiro ───────────────────────
 *
 * `lib/conversoes/identificadores-da-conversao.ts` é o vocabulário da
 * CONFIGURAÇÃO; `lib/conversoes/identificadores-do-envio.ts` é o que o
 * TRANSPORTE manda de fato. Os dois não são iguais hoje: o Google aceita `ph` e
 * `em` no `userIdentifiers` (cada identidade da API carrega um campo só, e
 * nome/sobrenome não são campos dele), e o vocabulário da configuração tem
 * onze. Oferecer `fn` na tela do Google seria vender uma escolha que morre no
 * transporte: gravada, ela não sai; EXIGIDA, ela impede o evento de sair
 * sempre. A tela oferece a INTERSEÇÃO, e o que fica de fora é dito em texto.
 *
 * ─── Por que a lista de enviados está copiada aqui ──────────────────────────
 *
 * `identificadores-do-envio.ts` importa `node:crypto` (o hash da fatia 1) e não
 * pode entrar no pacote do cliente. A cópia é pequena e o guarda é barato:
 * `tests/unit/escolha-dos-identificadores.test.ts` compara estas listas com as
 * do transporte, valor a valor — divergir reprova.
 *
 * ─── As três invariantes que a tela não pode quebrar ────────────────────────
 *
 * 1. `exigidos ⊆ enviados`. Exigir o que a etapa não envia é a regra
 *    impossível: o evento nunca leva o dado, a plataforma nunca casa e o
 *    livro-razão registra "não saiu". O banco tem o mesmo CHECK (`<@`), a
 *    action tem a mesma trava — e a tela recusa ANTES, com a frase do motivo.
 * 2. desmarcar um dado tira o mesmo dado do mínimo. Sem isso, a caixa de
 *    "exigir" continuaria marcada para um valor que não vai mais.
 * 3. lista vazia não é escolha. `[]` desliga a identidade inteira do evento:
 *    não há caso de uso para isso na tela, e gravar assim é perder o casamento
 *    da conversão sem nenhum aviso.
 *
 * Módulo PURO e sem `node:`: recebe estado, devolve estado. Quem desenha é
 * `app/app/settings/conversoes/_identificadoresDaEtapa.tsx`.
 */
import {
  identificadoresDaPlataforma,
  identificadoresPadrao,
  type IdentificadorDaConversao,
  type PlataformaDeConversao,
} from "@/lib/conversoes/identificadores-da-conversao";

/**
 * O que o TRANSPORTE manda hoje, por plataforma. Cópia de
 * `identificadores-do-envio.ts` (ver o cabeçalho) — `meta` é o `user_data`
 * inteiro; `google` é o que o upload de clique sabe montar.
 */
const ENVIADOS_PELO_TRANSPORTE: Record<PlataformaDeConversao, readonly string[]> = {
  meta: [
    "ph",
    "em",
    "fn",
    "ln",
    "db",
    "ct",
    "st",
    "zp",
    "country",
    "external_id",
    "client_ip_address",
    "client_user_agent",
    "fbc",
    "fbp",
  ],
  google: ["ph", "em"],
};

/** O que a tela pode mostrar para a plataforma: vocabulário ∩ transporte. */
export function identificadoresOferecidos(
  plataforma: PlataformaDeConversao,
): readonly IdentificadorDaConversao[] {
  const enviados = ENVIADOS_PELO_TRANSPORTE[plataforma];
  return identificadoresDaPlataforma(plataforma).filter((i) => enviados.includes(i.valor));
}

export interface EscolhaDosIdentificadores {
  /** O que esta etapa manda. Nunca vazio quando a tela salvou. */
  enviados: string[];
  /** O subconjunto que precisa existir no contato para o evento sair. `[]` = sem mínimo. */
  exigidos: string[];
}

/** O que a regra gravada diz — ou o padrão da plataforma, que é o payload de hoje. */
export function escolhaInicial(
  plataforma: PlataformaDeConversao,
  regra:
    | {
        identificadores?: readonly string[] | null;
        identificadoresExigidos?: readonly string[] | null;
      }
    | null
    | undefined,
): EscolhaDosIdentificadores {
  const oferecidos = new Set(identificadoresOferecidos(plataforma).map((i) => i.valor));
  const daColuna = (lista: readonly string[] | null | undefined): string[] | null => {
    if (!Array.isArray(lista)) return null;
    const vistos: string[] = [];
    for (const valor of lista) {
      if (typeof valor !== "string") continue;
      if (!oferecidos.has(valor)) continue;
      if (!vistos.includes(valor)) vistos.push(valor);
    }
    return vistos;
  };

  // Lista vazia gravada continua vazia na tela: é um estado que a tela precisa
  // MOSTRAR para recusar, não esconder atrás do padrão.
  const enviados =
    daColuna(regra?.identificadores) ??
    identificadoresPadrao(plataforma).filter((valor) => oferecidos.has(valor));
  return { enviados, exigidos: daColuna(regra?.identificadoresExigidos) ?? [] };
}

/** A escolha é exatamente o que a etapa já manda hoje, sem mínimo? */
export function ehEscolhaDeHoje(
  plataforma: PlataformaDeConversao,
  escolha: EscolhaDosIdentificadores,
): boolean {
  if (escolha.exigidos.length > 0) return false;
  const padrao = identificadoresPadrao(plataforma).filter((valor) =>
    identificadoresOferecidos(plataforma).some((i) => i.valor === valor),
  );
  return (
    padrao.length === escolha.enviados.length && padrao.every((v) => escolha.enviados.includes(v))
  );
}

/** Liga/desliga o envio de um dado. Desmarcar tira o mesmo dado do mínimo. */
export function alternarEnviado(
  escolha: EscolhaDosIdentificadores,
  valor: string,
  marcado: boolean,
): EscolhaDosIdentificadores {
  if (marcado) {
    if (escolha.enviados.includes(valor)) return escolha;
    return { ...escolha, enviados: [...escolha.enviados, valor] };
  }
  return {
    enviados: escolha.enviados.filter((v) => v !== valor),
    exigidos: escolha.exigidos.filter((v) => v !== valor),
  };
}

/**
 * O que o transporte ENVIA quando tem, mas que nenhum código do CRM preenche
 * ainda. Exigir um desses faz toda conversão da etapa sair pulada.
 *
 * ponytail: `country` está aqui porque `leitura-da-atribuicao.ts` não monta
 * `pais` no `DadosDoContato`. Quando a leitura preencher o país, a trava sai
 * desta lista — o teste de `escolha-dos-identificadores` acompanha.
 */
const EXIGENCIA_SEM_FONTE_NO_CRM: readonly string[] = ["country"];

/** O dado pode entrar no mínimo? (Enviar continua livre para todos.) */
export function podeSerExigido(valor: string): boolean {
  return !EXIGENCIA_SEM_FONTE_NO_CRM.includes(valor);
}

/**
 * Liga/desliga o mínimo. Só aceita o que a etapa envia (invariante 1) e o que o
 * CRM consegue preencher. Desmarcar é sempre livre: uma exigência já gravada
 * de um dado travado precisa poder sair.
 */
export function alternarExigido(
  escolha: EscolhaDosIdentificadores,
  valor: string,
  marcado: boolean,
): EscolhaDosIdentificadores {
  if (marcado) {
    if (!escolha.enviados.includes(valor)) return escolha;
    if (!podeSerExigido(valor)) return escolha;
    if (escolha.exigidos.includes(valor)) return escolha;
    return { ...escolha, exigidos: [...escolha.exigidos, valor] };
  }
  return { ...escolha, exigidos: escolha.exigidos.filter((v) => v !== valor) };
}

/**
 * Por que a escolha não pode virar payload. CÓDIGO, não frase: a frase é da
 * tela (`mensagemDaEscolha` em `_identificadoresDaEtapa.tsx`), porque texto de
 * interface passa por `t()` e tradução é do pacote de telas — o módulo puro não
 * carrega cópia de UI, e o guarda de i18n cobra a chave literal onde ela mora.
 */
export type MotivoDeEscolhaInvalida = "nenhum_dado" | "dado_nao_enviado" | "exigido_fora_do_envio";

/**
 * O que impede a escolha de virar payload — `null` quando está tudo certo.
 * A ordem importa: primeiro "não mandou nada", depois nome que o transporte não
 * manda, e por último a combinação do mínimo com o envio.
 */
export function erroDaEscolha(
  plataforma: PlataformaDeConversao,
  escolha: EscolhaDosIdentificadores,
): MotivoDeEscolhaInvalida | null {
  if (escolha.enviados.length === 0) return "nenhum_dado";

  const oferecidos = new Set(identificadoresOferecidos(plataforma).map((i) => i.valor));
  if (escolha.enviados.some((valor) => !oferecidos.has(valor))) return "dado_nao_enviado";
  if (escolha.exigidos.some((valor) => !escolha.enviados.includes(valor))) {
    return "exigido_fora_do_envio";
  }
  return null;
}

/**
 * A escolha no formato que a action recebe, na ordem do vocabulário da
 * plataforma: a lista não muda de forma conforme a ordem dos cliques, e o
 * diff de quem revisa o banco fica legível.
 */
export function paraPayload(
  plataforma: PlataformaDeConversao,
  escolha: EscolhaDosIdentificadores,
): { identificadores: string[]; identificadores_exigidos: string[] } {
  const ordem = identificadoresOferecidos(plataforma).map((i) => i.valor);
  const ordenar = (lista: readonly string[]) => ordem.filter((valor) => lista.includes(valor));
  return {
    identificadores: ordenar(escolha.enviados),
    identificadores_exigidos: ordenar(escolha.exigidos),
  };
}

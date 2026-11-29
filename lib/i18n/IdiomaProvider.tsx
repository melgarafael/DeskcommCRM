"use client";
import { createContext, useContext, useEffect, useMemo, useState } from "react";

// No navegador este caminho aponta para `dicionario-navegador.ts` (alias do
// next.config.ts): a tabela não entra no pacote, chega pelo prop `traducoes`.
import { traduzir } from "@/lib/i18n/dicionario";
import { registrarTraducoes, tabelaRegistrada } from "./traducoes-registradas";
import { normalizarIdioma, IDIOMA_PADRAO, type Idioma } from "./idiomas";

/**
 * O idioma da interface, com contexto PRÓPRIO — não pendurado no de autenticação.
 *
 * ─── Por que separado ──────────────────────────────────────────────────────
 *
 * A primeira versão lia o idioma do `AuthProvider`, que é onde o dado mora. Não
 * compilou o mundo real: dezenas de testes fazem `vi.mock` do módulo de
 * autenticação, e o mock não conhecia a função nova — 32 casos quebraram por
 * causa de um RÓTULO.
 *
 * O erro não foi o mock: foi o acoplamento. Traduzir é apresentação e não
 * precisa saber quem está logado; amarrá-lo à autenticação faz toda tela que
 * mostra texto depender de quem sabe permissão. O provider de idioma recebe o
 * código pronto de quem já o tem (o layout) e não pergunta nada a ninguém.
 *
 * ─── Ausência é o padrão, nunca erro ───────────────────────────────────────
 *
 * Sem provider, `t` devolve português. Um componente renderizado fora da árvore
 * — num teste, num e-mail, num fragmento isolado — continua mostrando texto
 * legível. A tradução não pode ser o motivo de nada quebrar.
 *
 * ─── Por que ele tem ESTADO, se o idioma vem do servidor ───────────────────
 *
 * Para a troca ser instantânea. O seletor do topo grava a escolha no servidor,
 * e o servidor é a verdade — mas esperar o round-trip e o re-render do RSC
 * deixaria a interface no idioma velho por um tempo visível, exatamente no
 * clique em que a pessoa quer ver o efeito.
 *
 * O `useEffect` reconcilia: quando o servidor devolve um valor diferente do que
 * está na tela (a gravação terminou, ou a pessoa navegou), o de fora vence. Sem
 * essa reconciliação o estado local venceria para sempre e uma gravação que
 * FALHOU continuaria parecendo aplicada.
 */
const Ctx = createContext<{ idioma: Idioma; aplicar: (i: Idioma) => void; versao: number }>({
  idioma: IDIOMA_PADRAO,
  aplicar: () => {},
  versao: 0,
});

/**
 * Espelho do idioma atual fora da árvore React.
 *
 * Existe só para `showApiError` (components/feedback/ApiErrorToast.tsx), que é
 * passado por REFERÊNCIA como `onError` em ~80 lugares e por isso não pode
 * virar hook — chamar `useContext` fora de um componente quebra o app. O
 * provider já é o único escritor de idioma da árvore inteira, então espelhar
 * o valor aqui, num `useEffect`, é a única leitura possível de fora sem
 * inventar um segundo mecanismo de estado.
 */
let idiomaFora: Idioma = IDIOMA_PADRAO;

export function idiomaAtual(): Idioma {
  return idiomaFora;
}

export function IdiomaProvider({
  locale,
  traducoes,
  children,
}: {
  locale: string | null | undefined;
  /**
   * As frases do idioma do servidor, já recortadas (`tabelaDoIdioma`). Ausente
   * em português. Registradas ANTES dos filhos renderizarem: a hidratação lê o
   * mesmo texto que o servidor escreveu.
   */
  traducoes?: Readonly<Record<string, string>>;
  children: React.ReactNode;
}) {
  const doServidor = normalizarIdioma(locale);
  registrarTraducoes(doServidor, traducoes);
  const [idioma, setIdioma] = useState<Idioma>(doServidor);
  const [versao, setVersao] = useState(0);

  // Troca de idioma pelo seletor (ou idioma sem frases entregues): baixa o
  // dicionário completo NESSA hora, num pedaço separado do pacote. Até chegar,
  // a tela fica em português — a mesma degradação de uma frase sem tradução.
  useEffect(() => {
    if (idioma === "pt-BR" || tabelaRegistrada(idioma)) return;
    let ativo = true;
    void import("./dicionario").then((m) => {
      registrarTraducoes(idioma, m.tabelaDoIdioma(idioma) ?? {});
      if (ativo) setVersao((v) => v + 1);
    });
    return () => {
      ativo = false;
    };
  }, [idioma]);

  useEffect(() => {
    setIdioma(doServidor);
  }, [doServidor]);

  // O espelho de fora da árvore segue o idioma EM VIGOR, não o do servidor:
  // quem troca no seletor vê o toast de erro já no idioma novo, sem esperar o
  // round-trip. Ancorá-lo em `doServidor` deixaria `showApiError` um idioma
  // atrás exatamente no clique em que a pessoa quer ver o efeito.
  useEffect(() => {
    idiomaFora = idioma;
    document.documentElement.lang = idioma;
    return () => {
      idiomaFora = IDIOMA_PADRAO;
    };
  }, [idioma]);

  const valor = useMemo(() => ({ idioma, aplicar: setIdioma, versao }), [idioma, versao]);
  return <Ctx.Provider value={valor}>{children}</Ctx.Provider>;
}

/** `t("Assumir")` → "Asumir" para quem escolheu espanhol. */
export function useT(): (texto: string) => string {
  const { idioma, versao } = useContext(Ctx);
  // Identidade estável: sem isto, todo `useMemo`/`useEffect` que dependa de `t`
  // reexecutaria a cada render. `versao` muda quando as frases de um idioma
  // acabam de chegar, e é o que faz a tela trocar para elas.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (texto: string) => traduzir(texto, idioma), [idioma, versao]);
}

/** O idioma em vigor, para quem precisa do código e não da tradução. */
export function useIdioma(): Idioma {
  return useContext(Ctx).idioma;
}

/**
 * Pinta a interface no idioma novo AGORA, sem esperar o servidor.
 *
 * Quem chama é o seletor do topo, junto com a gravação. Se a gravação falhar,
 * o `useEffect` acima devolve o valor do servidor no próximo render — a tela
 * não fica mentindo que salvou.
 */
export function useAplicarIdioma(): (idioma: Idioma) => void {
  return useContext(Ctx).aplicar;
}

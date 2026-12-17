"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useT } from "@/hooks/i18n/useT";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldRow } from "@/components/ui/field";
import { cn } from "@/lib/utils";
import { salvarChaveDaIa } from "@/app/actions/onboarding/chaveDaIa";
import { opcoesDeProvedor } from "@/lib/ai/opcoes-de-provedor";
import { PROVEDOR_POR_ASSINATURA, PROVEDORES } from "@/lib/ai/pontos/provedores";
import { explicacaoParaQuemInstala } from "@/lib/instalacao/explicacao-da-falha";

/**
 * "O CÉREBRO DELE" — a chave, medida e testada onde ela passa a importar.
 *
 * Duas coisas que o wizard não fazia e que custam caro no primeiro dia:
 *
 * 1. **Sem chave, era um beco.** O passo 1 mede e escreve "Falta a chave da
 *    inteligência artificial" — diagnóstico certo, saída nenhuma. Aqui a pessoa
 *    cola a chave no lugar onde ela é usada, um clique antes de o funcionário
 *    nascer com ela.
 *
 * 2. **"Validada" nunca significou "funciona".** O validador de chave bate num
 *    endpoint de LISTAGEM, que responde 200 com a conta zerada — então o selo
 *    verde prova que a chave existe, nunca que ela vai gerar uma resposta. Quem
 *    instalava, via "Validada" e recebia erro na primeira conversa não tinha
 *    onde olhar. A única coisa que prova saldo é uma geração, e é isso que
 *    `?provar=1` faz.
 *
 * ⚠️ A PROVA RODA NO CLIENTE, DEPOIS DE MONTAR — não no render do servidor. Ela
 * é uma ida ao provedor com timeout de 8 segundos: no render, o passo inteiro
 * ficaria em branco esperando por ela, e uma tela lenta é o que se lê como
 * produto quebrado.
 */
/**
 * O `<select>` nativo com a mesma medida e o mesmo foco do `Input` (40px no
 * desktop, 44px no celular), para provedor e chave ficarem na mesma altura.
 * Continua nativo de propósito: a lista de provedores é curta e o teclado do
 * celular abre o seletor do próprio aparelho.
 */
const CLASSES_DO_SELECT = cn(
  "flex h-10 min-h-11 w-full rounded-sm border border-input bg-bg px-4 py-2 lg:min-h-0",
  "text-base text-text md:text-sm",
  "transition-[border-color,box-shadow] duration-fast ease-out hover:border-text-muted",
  "focus-visible:border-accent-500 focus-visible:ring-2 focus-visible:ring-accent-soft focus-visible:outline-hidden",
);

export interface EstadoDaChave {
  origem: "org" | "instalacao" | "nenhuma";
  provedor: string;
  rotulo: string;
  /** Só os últimos dígitos — o resto nunca sai do banco cifrado. */
  final: string | null;
}

type Prova =
  | { estado: "conferindo" }
  | { estado: "ok" }
  | { estado: "problema"; codigo: string }
  | { estado: "nao_deu" };

export function InteligenciaDele({ inicial }: { inicial: EstadoDaChave }) {
  const t = useT();
  const [chave, setChave] = useState(inicial);
  const [prova, setProva] = useState<Prova | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [provedor, setProvedor] = useState(inicial.provedor);

  const temChave = chave.origem !== "nenhuma";

  useEffect(() => {
    if (!temChave) return;
    let vivo = true;
    let tentativas = 0;

    async function conferir(): Promise<void> {
      setProva({ estado: "conferindo" });
      try {
        const r = await fetch("/api/v1/system/instalacao?provar=1");
        const corpo = r.ok ? await r.json() : null;
        if (!vivo) return;
        const p = corpo?.data?.prova as
          { feita: boolean; ok?: boolean; codigo?: string; aindaVerificando?: boolean } | undefined;

        // A chave recém-colada ainda está sendo validada em segundo plano, e
        // `loadCredential` recusa credencial não validada. Medido percorrendo o
        // wizard: quem colava a chave e recebia a resposta no mesmo segundo lia
        // "não consegui testar o crédito" sobre uma chave que funcionava.
        // Esperar e perguntar de novo é a resposta certa — desistir na primeira
        // manda a pessoa desconfiar do que está correto.
        if (p?.aindaVerificando && tentativas < 4) {
          tentativas += 1;
          setTimeout(() => void (vivo && conferir()), 2000);
          return;
        }

        // "Não deu para conferir" é resposta distinta de "está com problema", e
        // colapsar as duas mandaria a pessoa trocar uma chave que está certa.
        if (!p || !p.feita) return setProva({ estado: "nao_deu" });
        if (p.ok) return setProva({ estado: "ok" });
        setProva({ estado: "problema", codigo: p.codigo ?? "" });
      } catch {
        if (vivo) setProva({ estado: "nao_deu" });
      }
    }

    void conferir();
    return () => {
      vivo = false;
    };
  }, [temChave]);

  if (!temChave) {
    return (
      <section className="space-y-4 rounded-lg border border-amber-500/40 bg-amber-500/5 p-6">
        <div>
          <h3 className="text-sm font-medium">{t("Ele ainda não tem cérebro")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "Seu funcionário pensa com a inteligência artificial que você contratar. A instalação não trouxe nenhuma chave — cole a sua aqui e ele já nasce funcionando.",
            )}
          </p>
        </div>

        <FieldRow className="sm:grid-cols-[minmax(0,13rem)_minmax(0,1fr)]">
          <Field label={t("Qual você contratou")}>
            <select
              id="provedor_da_ia"
              value={provedor}
              onChange={(e) => setProvedor(e.target.value)}
              className={CLASSES_DO_SELECT}
            >
              {/* A assinatura do ChatGPT nunca: ela não se cola, conecta-se pelo login em Credenciais. O valor JÁ GRAVADO, porém, não pode sumir da caixa — a mesma régua do painel de Provedores (#5910). */}
              {opcoesDeProvedor(
                PROVEDORES.filter((p) => p.id !== PROVEDOR_POR_ASSINATURA),
                provedor,
              ).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.rotulo}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("A chave")}>
            <Input
              id="api_key_da_ia"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("Cole aqui a chave que a empresa de IA te deu")}
              autoComplete="off"
            />
          </Field>
        </FieldRow>

        {/*
          A escolha vale para a EMPRESA, não só para este atendente — e quem lê
          a tela precisa saber disso antes de escolher, não depois. É a mesma
          decisão que o passo grava em `organizations.settings.llm`.
        */}
        <p className="text-xs text-muted-foreground">
          {t(
            "Esta escolha passa a valer para a empresa inteira: é esta inteligência que atende seus clientes.",
          )}
        </p>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button
            type="button"
            disabled={salvando || apiKey.trim().length < 8}
            onClick={async () => {
              setSalvando(true);
              const fd = new FormData();
              fd.set("provider", provedor);
              fd.set("api_key", apiKey);
              const r = await salvarChaveDaIa(fd);
              setSalvando(false);
              if (!r.ok) return toast.error(t(r.erro));
              // A chave sai da memória da tela no mesmo instante em que é aceita.
              setApiKey("");
              setChave({
                origem: "org",
                provedor,
                rotulo: PROVEDORES.find((p) => p.id === provedor)?.rotulo ?? provedor,
                final: r.final,
              });
              // A escolha acima passa a valer para a empresa inteira; quando ela
              // NÃO passou a valer, a tela diz por quê. Dar "Chave guardada" e
              // ficar calado sobre o padrão faria a pessoa acreditar que a IA da
              // empresa mudou quando não mudou — e o sintoma só apareceria na
              // hora de publicar.
              if (r.aviso === "sem_modelo_no_catalogo") {
                toast.warning(
                  t(
                    "A chave foi guardada. A lista de modelos desta empresa de IA ainda não chegou nesta instalação — por enquanto a IA da empresa continua a anterior. Não precisa colar a chave de novo.",
                  ),
                );
              } else if (r.aviso) {
                toast.warning(
                  t(
                    "A chave foi guardada, mas não consegui mudar a IA da empresa agora. Dá para trocar em IA › Provedores.",
                  ),
                );
              } else {
                toast.success(t("Chave guardada. Agora ele pode pensar."));
              }
            }}
          >
            {salvando ? t("Guardando...") : t("Guardar a chave")}
          </Button>
          <span className="text-xs text-muted-foreground">
            {t("Ela é guardada cifrada — nem nós conseguimos lê-la depois.")}
          </span>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-1 rounded-lg border bg-surface p-6">
      <h3 className="text-sm font-medium">
        {t("O cérebro dele:")} {chave.rotulo}
        {chave.final ? (
          <span className="ml-1 font-normal text-muted-foreground">
            ({t("final")} {chave.final})
          </span>
        ) : null}
      </h3>
      <p className="text-sm text-muted-foreground">
        {prova?.estado === "conferindo" && t("Conferindo se a chave tem crédito…")}
        {prova?.estado === "ok" && t("Testei agora: a chave respondeu e tem crédito.")}
        {prova?.estado === "problema" && (
          <>
            {t("A chave foi aceita, mas o teste não passou:")}{" "}
            <span className="text-amber-700 dark:text-amber-500">
              {t(explicacaoParaQuemInstala(prova.codigo))}
            </span>
          </>
        )}
        {prova?.estado === "nao_deu" &&
          t(
            "Não consegui testar o crédito agora. Dá para seguir — mas confira o saldo na conta da empresa de IA antes de confiar nele.",
          )}
        {prova === null && t("Pronta para uso.")}
      </p>
    </section>
  );
}

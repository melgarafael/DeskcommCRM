import { PainelDeApresentacao } from "@/components/auth/PainelDeApresentacao";
import { LogotipoDoProduto } from "@/components/branding/MarcaDoProduto";
import { marcaEhADoProduto } from "@/lib/branding";
import { marcaDaSaida } from "@/lib/branding/saida";
import { createClient } from "@/lib/supabase/server";
import { IdiomaProvider } from "@/lib/i18n/IdiomaProvider";
import { idiomaDoVisitante } from "@/lib/i18n/idiomaAnonimo";

/**
 * A casca das telas de acesso — login, cadastro, recuperação, MFA, confirmar acesso.
 *
 * ── Por que o LOGO mora aqui, e não em `login/page.tsx` ───────────────────────
 *
 * São sete telas no grupo `(public)`, e todas são "antes de entrar": quem instala
 * o produto para clientes mostra a marca dele exatamente aí. Um `<img>` por
 * página seriam sete cópias que divergem na primeira vez que alguém mexer numa
 * só — e a que ficaria para trás é sempre a que ninguém abre (recuperação de
 * senha, cadastro de MFA), que é justamente onde o cliente do revendedor
 * aparece sozinho e sem contexto.
 *
 * ── Por que `marcaDaSaida(null)` ──────────────────────────────────────────────
 *
 * Aqui não existe organização resolvida: `null` é a declaração disso, e a pilha
 * resultante é a mesma do layout raiz (banco acima, `.env` embaixo). Montar a
 * pilha à mão nesta tela faria a fachada anunciar uma precedência que o resto do
 * produto não usa. E `marcaDaSaida` NUNCA lança (ver o cabeçalho dela): uma cor
 * ou um logo mal gravados não podem derrubar a única tela por onde se entra para
 * corrigi-los.
 *
 * Sem logo configurado E com o nome padrão, a fachada mostra o logotipo do
 * PRODUTO (`components/branding/MarcaDoProduto.tsx`) — inline, sem `<img>`,
 * para que `tests/e2e/marca-logo.spec.ts` continue medindo "a fachada está sem
 * `<img>`" como "sem logo do revendedor".
 *
 * O conteúdo de cada página resolve o próprio nome. A tela de login usa
 * `marcaDaSaida(null)`, como o título da aba, para que a marca alterada pela
 * instalação apareça também sob o botão "Entrar"; a casca usa a mesma resolução
 * para logo e tema.
 *
 * Com o login e a aba na MESMA pilha, `tests/e2e/icone-da-marca.spec.ts` deixou
 * de cruzar duas resoluções independentes: ele só prova que as duas concordam.
 * O que ancora o nome numa verdade de fora da pilha é o caso "o nome trocado em
 * /admin/marca…" de `tests/e2e/marca-logo.spec.ts`, que digita o nome na tela e
 * o confere no login de quem não entrou. Não apague um sem o outro.
 */
export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const marca = await marcaDaSaida(null);
  // A maioria destas telas roda ANTES do login (não há usuário nenhum), mas
  // duas — `/login/mfa` e, em parte, `/login/recovery` — rodam com uma sessão
  // parcial já criada (primeiro fator verificado, segundo pendente). Onde há
  // sessão, o idioma salvo no perfil vale; sem ela, o do navegador (Accept-Language),
  // pela MESMA função das páginas (`idiomaDoVisitante`). Com o perfil só, quem chegava
  // sem sessão via o servidor no idioma do navegador e os formulários do cliente
  // (cadastro, login, senha) no padrão pt-BR do provider.
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const locale = await idiomaDoVisitante(
    (user?.user_metadata?.locale as string | undefined) ?? null,
  );

  return (
    <IdiomaProvider locale={locale}>
      <div className="grid min-h-dvh bg-background lg:grid-cols-2">
        {/* Coluna do formulário: logo e formulário formam um bloco só, centrado na altura
            (logo centralizado, ~40 px acima do título). De `lg` em diante o logo sai do fluxo
            e vai para o canto, para o formulário e o painel ficarem na mesma linha do meio. */}
        <div className="relative flex min-h-dvh items-center justify-center px-6 py-8 lg:px-10 lg:py-24">
          <div className="w-full max-w-[25rem]">
            <div className="mb-10 empty:hidden lg:absolute lg:top-10 lg:left-10 lg:mb-0">
              {marca.logoUrl || marca.logoDarkUrl ? (
                <div className="flex justify-center lg:justify-start">
                  {/*
            <img> em vez de next/image pelo mesmo motivo da barra lateral: a URL
            é de quem hospeda e o `next/image` exige allowlist de domínios
            fechada em BUILD — a imagem pré-buildada do self-host recusaria o
            domínio do operador. Altura máxima de 56 px e largura máxima de 192 px, sem distorcer
            arte de proporção desconhecida nem ampliar arquivos pequenos.

            O `alt` é o nome DESTA resolução (`marca.nome`), e não o de
            `branding()`: é a legenda da imagem que está ali, e nomeá-la com a
            marca de outra fonte descreveria uma marca que não é a do logo.

            O `data-testid` é lido por `tests/e2e/marca-logo.spec.ts`, que prova
            que o logo da EMPRESA não vaza para cá. Sem ele a spec caía na
            "primeira <img> da página", e uma asserção de negação com seletor
            largo passa sozinha assim que outra imagem entra na tela.
          */}
                  <div
                    className={
                      marca.logoDarkUrl
                        ? "rounded-md"
                        : "rounded-md dark:bg-white dark:px-3 dark:py-2 dark:shadow-sm"
                    }
                  >
                    {marca.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        data-testid="logo-da-fachada"
                        src={marca.logoUrl}
                        alt={marca.nome}
                        className={
                          marca.logoDarkUrl
                            ? "h-auto max-h-14 w-auto max-w-[12rem] object-contain dark:hidden"
                            : "h-auto max-h-14 w-auto max-w-[12rem] object-contain"
                        }
                      />
                    ) : (
                      <span className="dark:hidden">{marca.nome}</span>
                    )}
                    {marca.logoDarkUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        data-testid="logo-escuro-da-fachada"
                        src={marca.logoDarkUrl}
                        alt={marca.nome}
                        className="hidden h-auto max-h-14 w-auto max-w-[12rem] object-contain dark:block"
                      />
                    ) : null}
                  </div>
                </div>
              ) : marcaEhADoProduto({ name: marca.nome, logoUrl: null }) ? (
                <div className="flex justify-center lg:justify-start">
                  <LogotipoDoProduto nome={marca.nome} className="h-10 w-auto" />
                </div>
              ) : null}
            </div>

            {children}
          </div>
        </div>
        <PainelDeApresentacao idioma={locale} />
      </div>
    </IdiomaProvider>
  );
}

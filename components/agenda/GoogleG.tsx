/**
 * O "G" oficial do Google, multicolorido — o SVG da marca, sem recolorir.
 *
 * A verificação OAuth do Google cobra a marca oficial na tela de conexão:
 * G colorido, sem alterar cor nem proporção. O `GoogleLogo` da biblioteca de
 * ícones é de uma cor só e não serve aqui.
 *
 * Origem: https://upload.wikimedia.org/wikipedia/commons/c/c1/Google_%22G%22_logo.svg
 * (consultado em 21/12/2026). `viewBox="0 0 24 24"` e os quatro `path` abaixo
 * são os do arquivo oficial, com os fills originais.
 *
 * Sem `xmlns`: SVG inline em JSX não precisa, e a catraca de host de terceiro
 * (`tests/unit/branding.test.ts`) recusa `www.w3.org` no código que embarca.
 */
export function GoogleG({
  size = 16,
  className,
}: {
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

// A tela do servidor exige administração da instalação e prova estrita de MFA.
// A conversa é um recurso da empresa, mesmo quando a pessoa acumula os papéis.
export function destinoDaEmpresa(href: string) {
  return (
    href.startsWith("/app/") &&
    !["/app/settings/servidor-mcp-externo", "/app/settings/atualizacao"].includes(href)
  );
}

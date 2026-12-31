/**
 * Ir para a conversa DEPOIS de trocar a empresa ativa (#5886).
 *
 * Documento novo, como o seletor de organização (`TenantSwitcher`): o
 * `QueryClient`, as inscrições de realtime e as respostas em voo da empresa
 * anterior não sobrevivem à troca.
 *
 * `replace` e não `assign`: este link veio de um push. O "voltar" do celular
 * deve devolver à tela anterior, e não à conversa que não abria — com `assign`
 * a pessoa voltaria para o mesmo lugar de onde acabou de sair.
 *
 * Módulo próprio, como `lib/auth/recarregar-aba.ts`: é o que o teste do hook
 * mocka para provar QUANDO a navegação acontece (e quando não acontece), sem
 * navegar de verdade no jsdom.
 */
export function irParaAConversa(conversaId: string): void {
  if (typeof window === "undefined") return;
  window.location.replace(`/app/inbox?id=${encodeURIComponent(conversaId)}`);
}

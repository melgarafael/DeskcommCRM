/**
 * Frases que o BANCO grava em `google_sync_error` e que a tela precisa
 * reconhecer para oferecer a saída certa. Fora de `sync-model.ts` porque aquele
 * importa `node:crypto`, e quem lê isto é componente de navegador.
 *
 * `tests/unit/agenda-gaveta-do-compromisso-no-celular.test.tsx` confere que a
 * frase é a que o `supabase/baseline.sql` grava.
 */
export const ERRO_SEM_AGENDA_DE_DESTINO = "Escolha uma agenda de destino nas configurações.";

/**
 * Política de aviso de privilégios do Oracle, equivalente à do MySQL.
 *
 * É uma AJUDA, não a garantia: a garantia é a sessão `SET TRANSACTION READ ONLY`,
 * o SQL gerado somente com `SELECT` e o usuário concedido com `GRANT SELECT` nas
 * views (o guia do leigo traz o modelo). Este aviso aparece em amarelo na tela
 * depois do teste quando o usuário conectado tem privilégios de escrita ou de
 * administração.
 *
 * Lemos três fontes:
 * - `USER_TAB_PRIVS`: privilégios de objeto concedidos ao usuário;
 * - `USER_SYS_PRIVS`: privilégios de sistema concedidos diretamente;
 * - `SESSION_PRIVS`: privilégios de sistema habilitados na sessão, inclusive por papéis.
 *
 * Conservador de propósito: só `SELECT`, `READ` e `CREATE SESSION` são
 * inofensivos. Leitura ampla (`SELECT ANY TABLE`/`SELECT ANY DICTIONARY`) ganha
 * aviso próprio; qualquer outro privilégio conta como escrita/administração.
 */
export const AVISO_ESCRITA =
  "Este usuário do banco pode escrever. Crie um usuário só de leitura (apenas SELECT) para o assistente.";
export const AVISO_LEITURA_AMPLA =
  "Este usuário lê o banco inteiro. Libere só as tabelas e views que o assistente deve ver.";
export const AVISO_SEM_CONFERIR =
  "Não consegui conferir os privilégios deste usuário. Confirme que ele só lê.";

const TETO_DO_AVISO = 500;

const INOFENSIVOS = new Set(["SELECT", "READ", "CREATE SESSION"]);
const LEITURA_AMPLA = /^(SELECT|READ)\s+ANY\s+(TABLE|DICTIONARY|TRANSACTION)$/;

export interface PrivilegioDeTabelaOracle {
  privilegio: string;
  dono: string | null;
  tabela: string | null;
  grantable: boolean;
}

export interface PrivilegioDeSistemaOracle {
  privilegio: string;
  administrador: boolean;
}

export interface PrivilegiosOracle {
  tabela: readonly PrivilegioDeTabelaOracle[];
  sistema: readonly PrivilegioDeSistemaOracle[];
  sessao: readonly string[];
}

function normalizar(valor: string): string {
  return valor.trim().toUpperCase().replace(/\s+/g, " ");
}

export function interpretarPrivilegiosOracle(privilegios: PrivilegiosOracle): string | null {
  let escrita = false;
  let leituraAmpla = false;
  let semConferir = false;

  const conferir = (cru: string, grantableOuAdmin: boolean): void => {
    const privilegio = normalizar(cru);
    if (!privilegio) {
      semConferir = true;
      return;
    }
    if (grantableOuAdmin) escrita = true;
    if (INOFENSIVOS.has(privilegio)) return;
    if (LEITURA_AMPLA.test(privilegio)) {
      leituraAmpla = true;
      return;
    }
    // Papel/objeto com poder que não sabemos classificar também não passa calado.
    escrita = true;
  };

  for (const p of privilegios.tabela) conferir(p.privilegio, p.grantable);
  for (const p of privilegios.sistema) conferir(p.privilegio, p.administrador);
  for (const p of privilegios.sessao) conferir(p, false);

  const avisos: string[] = [];
  if (escrita) avisos.push(AVISO_ESCRITA);
  if (leituraAmpla) avisos.push(AVISO_LEITURA_AMPLA);
  if (semConferir) avisos.push(AVISO_SEM_CONFERIR);
  if (avisos.length === 0) return null;
  return avisos.join(" ").slice(0, TETO_DO_AVISO);
}

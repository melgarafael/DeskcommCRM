/**
 * OS OBJETOS DO ASTERISK DE UM RAMAL — puro, sem banco e sem rede.
 *
 * Cada pessoa vira dois lados, com o MESMO id de `voip_ramais`:
 *
 *   ramal-<id>  o lado do PABX: registra o ramal lá, recebe e faz as ligações;
 *   web-<id>    o lado do navegador: a aba do CRM se registra aqui, por WebRTC.
 *
 * O nome leva o uuid da linha, nunca o número. "205" existe em toda empresa: com ele no
 * nome, o ramal de uma sobrescreveria o da outra dentro do mesmo Asterisk.
 *
 * `line=yes` é o que separa ligações de ramais do MESMO PABX, que chegam todas do mesmo
 * IP: o Asterisk põe um identificador próprio no Contact de cada registro e reconhece por
 * ele de quem é a ligação, antes de olhar o IP (`trunk-identify`).
 *
 * `max_retries` alto e recusa com intervalo zero: PABX fora do ar é tentado de novo, senha
 * recusada para na PRIMEIRA. Repetir senha errada faz o PABX bloquear o IP do servidor,
 * que é o mesmo de todos os ramais.
 */
export interface RamalParaOAsterisk {
  id: string;
  username: string;
  senha: string;
  senhaDoNavegador: string;
  host: string;
  porta: number;
  fromDomain: string | null;
}

export type TipoDeObjeto = "auth" | "aor" | "endpoint" | "registration";
export interface ObjetoDoAsterisk {
  tipo: TipoDeObjeto;
  id: string;
  campos: Record<string, string>;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const NOME_DE_CANAL = new RegExp(`^PJSIP/(ramal|web)-(${UUID})-[0-9a-f]+$`);
const NOME_DE_ENDPOINT = new RegExp(`^(ramal|web)-(${UUID})$`);
const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,253}[A-Za-z0-9])?$/;

export const endpointDoPabx = (id: string) => `ramal-${id}`;
export const endpointDoNavegador = (id: string) => `web-${id}`;

/** De quem é este canal? `null` para o tronco e para qualquer canal que não seja de ramal. */
export function ramalDoCanal(nome: string | undefined): { lado: "ramal" | "web"; id: string } | null {
  const m = NOME_DE_CANAL.exec(nome ?? "");
  return m ? { lado: m[1] as "ramal" | "web", id: m[2]! } : null;
}

export function ramalDoEndpoint(nome: string): string | null {
  return NOME_DE_ENDPOINT.exec(nome)?.[2] ?? null;
}

/** O host vira URI SIP: fora do formato, o ramal não sobe em vez de subir apontando errado. */
export function hostValido(host: string): boolean {
  return HOST.test(host);
}

/** Na ordem em que devem ser criados: o registro por último, porque é ele que dispara a tentativa. */
export function objetosDoRamal(r: RamalParaOAsterisk): ObjetoDoAsterisk[] {
  if (!hostValido(r.host)) throw new Error("endereço do PABX inválido");
  const pabx = endpointDoPabx(r.id);
  const web = endpointDoNavegador(r.id);
  const servidor = `${r.host}:${r.porta}`;
  return [
    {
      tipo: "auth",
      id: pabx,
      campos: { auth_type: "userpass", username: r.username, password: r.senha },
    },
    { tipo: "aor", id: pabx, campos: { contact: `sip:${servidor}` } },
    {
      tipo: "endpoint",
      id: pabx,
      campos: {
        transport: "transport-udp",
        context: "ramal-entrada",
        disallow: "all",
        allow: "ulaw,alaw",
        aors: pabx,
        outbound_auth: pabx,
        from_user: r.username,
        ...(r.fromDomain ? { from_domain: r.fromDomain } : {}),
        direct_media: "no",
        rtp_symmetric: "yes",
        force_rport: "yes",
        rewrite_contact: "yes",
      },
    },
    {
      tipo: "auth",
      id: web,
      campos: { auth_type: "userpass", username: web, password: r.senhaDoNavegador },
    },
    // Cinco abas da mesma pessoa; a sexta tira a mais antiga em vez de ser recusada.
    { tipo: "aor", id: web, campos: { max_contacts: "5", remove_existing: "yes" } },
    {
      tipo: "endpoint",
      id: web,
      campos: {
        webrtc: "yes",
        context: "ramal-saida",
        disallow: "all",
        // Só G.711, o mesmo do PABX: sem conversão de áudio, a ligação não custa CPU.
        allow: "ulaw,alaw",
        aors: web,
        auth: web,
        // Sem isto o From leva o nome do contêiner, que pode começar com número: o JsSIP
        // não lê um host assim e a ligação não toca, sem erro nenhum.
        from_domain: "crm.invalid",
        // Navegador que morreu no meio da ligação: desliga, em vez de deixar o outro no silêncio.
        rtp_timeout: "30",
        direct_media: "no",
      },
    },
    {
      tipo: "registration",
      id: pabx,
      campos: {
        transport: "transport-udp",
        outbound_auth: pabx,
        server_uri: `sip:${servidor}`,
        client_uri: `sip:${r.username}@${servidor}`,
        contact_user: r.username,
        line: "yes",
        endpoint: pabx,
        expiration: "300",
        retry_interval: "60",
        max_retries: "10000",
        // O padrão sorteia até 10 s antes da primeira tentativa: quem abre o CRM esperaria à toa.
        max_random_initial_delay: "1",
        fatal_retry_interval: "0",
        forbidden_retry_interval: "0",
        auth_rejection_permanent: "yes",
      },
    },
  ];
}

/** Para apagar, por lado. O do navegador só sai junto com o ramal: apagá-lo derruba o telefone aberto. */
export function objetosParaApagar(id: string, lado: "pabx" | "web" | "tudo" = "tudo"): Array<{ tipo: TipoDeObjeto; id: string }> {
  const pabx = endpointDoPabx(id);
  const web = endpointDoNavegador(id);
  const nomes = lado === "pabx" ? [pabx] : lado === "web" ? [web] : [pabx, web];
  return [
    ...(lado === "web" ? [] : [{ tipo: "registration" as const, id: pabx }]),
    ...nomes.flatMap((nome) => (["endpoint", "aor", "auth"] as const).map((tipo) => ({ tipo, id: nome }))),
  ];
}

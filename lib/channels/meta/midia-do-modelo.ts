/**
 * A IMAGEM DO CABEÇALHO de um modelo criado pelo canal OFICIAL DIRETO vira o
 * HANDLE do Resumable Upload antes de sair para a Meta (#6177).
 *
 * ─── O que estava quebrado ─────────────────────────────────────────────────
 *
 * A tela sobe a imagem para o NOSSO storage e recebe um link assinado
 * (`lib/channels/templates-midia.ts`); `montarComponents` põe esse link em
 * `example.header_handle`. O parceiro aceita link. A Graph API direta NÃO: na
 * criação de modelo, `header_handle` é o identificador devolvido pelo Resumable
 * Upload (`POST /{app_id}/uploads` abre a sessão, `POST /{upload_id}` manda os
 * bytes e devolve `h`). Com o link, todo modelo com imagem voltava
 * `#100 Invalid parameter`.
 *
 * ─── Por que aqui, e não na tela ou na rota de mídia ───────────────────────
 *
 * A tela continua com o link: é ele que a prévia mostra, e é o mesmo
 * formulário das três fontes. O upload para a Meta precisa do token da SESSÃO,
 * que só o binding do canal oficial resolve — por isso a troca mora no gancho
 * `prepararComponentes` dele, e o parceiro não herda nada.
 *
 * ─── Por que o arquivo é lido PELO CAMINHO, e só desta organização ─────────
 *
 * O link vem no corpo do pedido, isto é, do cliente. Buscar a URL que ele
 * mandou faria do servidor um proxy para qualquer endereço. Aqui o link só
 * serve para EXTRAIR o caminho no bucket, e o caminho só é aceito no formato
 * que a rota de mídia grava (`{org}/templates/{uuid}.{png|jpg}`), com a
 * organização DO ESCOPO. Caminho de outra organização é recusado antes de ler
 * qualquer byte.
 *
 * Um `header_handle` que não é link do nosso storage (o handle já pronto, ou o
 * link da própria Meta que volta na edição de um modelo sincronizado) segue
 * como veio.
 */
import { createAdminClient } from "@/lib/supabase/admin";

import { erroDaGraph, ErroDeModelosDaGraph, type CredencialDosModelos } from "../templates-graph";

const BUCKET = "whatsapp-media";
const MARCA_DO_LINK = `/storage/v1/object/sign/${BUCKET}/`;
const ROTULO = "meta_template_midia";
const ARQUIVO = /^[0-9a-f-]{36}\.(png|jpg)$/i;
const TIPO_POR_EXTENSAO: Record<string, string> = { png: "image/png", jpg: "image/jpeg" };

/** O caminho no bucket, quando o link é um link assinado do NOSSO storage. */
function caminhoNoStorage(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const i = url.pathname.indexOf(MARCA_DO_LINK);
  if (i < 0) return null;
  try {
    return decodeURIComponent(url.pathname.slice(i + MARCA_DO_LINK.length));
  } catch {
    return null;
  }
}

/** Recusa o caminho que não é um cabeçalho de modelo DESTA organização. */
function conferirCaminho(caminho: string, organizationId: string): { arquivo: string; tipo: string } {
  const prefixo = `${organizationId}/templates/`;
  const arquivo = caminho.startsWith(prefixo) ? caminho.slice(prefixo.length) : "";
  const m = ARQUIVO.exec(arquivo);
  if (!m) {
    throw new Error(`${ROTULO}_fora_do_escopo: a imagem do cabeçalho não é desta organização.`);
  }
  return { arquivo, tipo: TIPO_POR_EXTENSAO[m[1]!.toLowerCase()]! };
}

async function lerJson(res: Response): Promise<Record<string, unknown> | null> {
  return (await res.json().catch(() => null)) as Record<string, unknown> | null;
}

/**
 * Sobe os bytes pelo Resumable Upload e devolve o handle.
 *
 * O app é o DO TOKEN (`GET /app`): a sessão de upload tem de nascer no mesmo app
 * que assina a criação do modelo, e nem toda instalação gravou o id do app
 * (quem só colou o token não passou pelo Embedded Signup).
 */
async function subirParaAMeta(
  base: string,
  token: string,
  arquivo: Blob,
  nome: string,
  tipo: string,
): Promise<string> {
  const resApp = await fetch(`${base}/app`, { headers: { Authorization: `Bearer ${token}` } });
  const app = await lerJson(resApp);
  if (!resApp.ok || app?.error) throw erroDaGraph(ROTULO, resApp, app, "app");
  const appId = typeof app?.id === "string" ? app.id : "";
  if (!appId) throw new ErroDeModelosDaGraph(`${ROTULO}_app: o token não diz de qual app é.`, null, null);

  const consulta = new URLSearchParams({
    file_name: nome,
    file_length: String(arquivo.size),
    file_type: tipo,
  });
  const resSessao = await fetch(`${base}/${encodeURIComponent(appId)}/uploads?${consulta.toString()}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  const sessao = await lerJson(resSessao);
  if (!resSessao.ok || sessao?.error) throw erroDaGraph(ROTULO, resSessao, sessao, "sessao");
  // O id volta como `upload:…?sig=…` e vai NO CAMINHO como veio: codificar o
  // `?` quebraria a assinatura.
  const uploadId = typeof sessao?.id === "string" ? sessao.id : "";
  if (!uploadId.startsWith("upload:")) {
    throw new ErroDeModelosDaGraph(`${ROTULO}_sessao: a plataforma não abriu a sessão de upload.`, null, null);
  }

  const resEnvio = await fetch(`${base}/${uploadId}`, {
    method: "POST",
    // `OAuth`, e não `Bearer`: é o que o contrato do Resumable Upload pede.
    headers: { Authorization: `OAuth ${token}`, file_offset: "0" },
    body: arquivo,
  });
  const envio = await lerJson(resEnvio);
  if (!resEnvio.ok || envio?.error) throw erroDaGraph(ROTULO, resEnvio, envio, "envio");
  const handle = typeof envio?.h === "string" ? envio.h : "";
  if (!handle) {
    throw new ErroDeModelosDaGraph(`${ROTULO}_envio: a plataforma não devolveu o handle.`, null, null);
  }
  return handle;
}

/**
 * Troca o link do NOSSO storage em `header_handle` pelo handle da Meta. O resto
 * dos componentes passa intacto.
 */
export async function trocarLinkPorHandle(input: {
  organizationId: string;
  base: string;
  credencial: CredencialDosModelos;
  components: unknown[];
}): Promise<unknown[]> {
  const saida: unknown[] = [];
  for (const comp of input.components) {
    const c = comp as { type?: unknown; example?: { header_handle?: unknown } } | null;
    const handles = c?.example?.header_handle;
    const link = Array.isArray(handles) && typeof handles[0] === "string" ? handles[0] : null;
    const caminho = c?.type === "HEADER" && link ? caminhoNoStorage(link) : null;
    if (!caminho) {
      saida.push(comp);
      continue;
    }
    const { arquivo: nome, tipo } = conferirCaminho(caminho, input.organizationId);
    const { data, error } = await createAdminClient().storage.from(BUCKET).download(caminho);
    if (error || !data) {
      throw new Error(`${ROTULO}_leitura: a imagem do cabeçalho não está mais no storage.`);
    }
    const handle = await subirParaAMeta(input.base, input.credencial.token, data, nome, tipo);
    saida.push({ ...c, example: { ...c!.example, header_handle: [handle] } });
  }
  return saida;
}

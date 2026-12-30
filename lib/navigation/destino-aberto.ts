/**
 * O destino do menu está ABERTO na rota em que a pessoa está?
 *
 * `startsWith` e não igualdade: em `/app/inbox/<id>` o Inbox continua sendo onde
 * a pessoa está.
 *
 * Funis é o destino cuja tela mora em OUTRO endereço: o menu aponta para
 * `/app/kanban`, e o quadro abre em `/app/pipelines/<id>` — com um funil só, a
 * própria `/app/kanban` redireciona para lá. Comparar só com o `href` acendia o
 * item no toque e o apagava assim que o quadro carregava.
 *
 * Mora aqui, e não em cada menu, porque a barra lateral e a barra do celular
 * precisam dar a mesma resposta.
 */
const ENDERECOS_DA_TELA: Readonly<Record<string, readonly string[]>> = {
  "/app/kanban": ["/app/pipelines"],
};

export function destinoAberto(pathname: string, href: string): boolean {
  return [href, ...(ENDERECOS_DA_TELA[href] ?? [])].some(
    (endereco) => pathname === endereco || pathname.startsWith(`${endereco}/`),
  );
}

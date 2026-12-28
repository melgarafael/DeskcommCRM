import "server-only";
import { prepararFichas, salvarFichas, conferirFichas } from "./fichas";
import {
  prepararIdioma,
  salvarIdioma,
  perfil,
  prepararEtiquetagem,
  salvarEtiquetagem,
  conferirEtiquetagem,
} from "./lote-e-perfil";
import { novaSecao, salvarSecao, conferirSecao } from "./versao-de-proposta";
import { validar } from "./internas-base";
import {
  prepararComanda,
  conferirComanda,
  gravarFinanceiro,
  prepararContrato,
  conferirContrato,
} from "./financeiro";
import {
  prepararFila,
  salvarFila,
  conferirFila,
  prepararHotel,
  salvarHotel,
  conferirHotel,
  prepararManifestacao,
  salvarManifestacao,
  conferirManifestacao,
} from "./atendimento-interno";
import {
  prepararHabilidade,
  gravarHabilidade,
  conferirHabilidade,
  prepararRoteiro,
  prepararPergunta,
  alterarPergunta,
  conferirPergunta,
  gravarRoteiro,
  conferirRoteiro,
} from "./roteiros-e-habilidades";
import type { Sessao } from "./acesso";
import type { Interna } from "./internas-schema";
import type { PassoNativo } from "./operacoes-schema";
// Exigir que o pedido identifique qual dos dois cadastros continua ativo.
// O revisor do modelo não substitui essa validação no servidor.
function principalExplicita(texto: string, principal: string, outra: string) {
  const normal = (s: string) =>
    s
      .normalize("NFC")
      .toLowerCase()
      .replace(/["“”‘’«»]/gu, "")
      .replace(/\s+/gu, " ")
      .trim();
  const pedido = normal(texto);
  const a = normal(principal),
    b = normal(outra);
  if (!a || !b || a.includes(b) || b.includes(a)) return false;
  const indicado = (nome: string) =>
    pedido
      .split(nome)
      .slice(0, -1)
      .some((antes, i) => {
        const depois = pedido.split(nome)[i + 1] ?? "";
        return (
          (/(?:^|\s)(?:mantenha|manter|principal:?|principal é|preserve) $/u.test(antes) &&
            /^(?:$|[.,;!]| (?:como|e|com|por) )/u.test(depois)) ||
          (/(?:^|\s)$/u.test(antes) && /^ como (?:ficha )?principal(?:$|[ .,;!])/u.test(depois))
        );
      });
  return indicado(a) && !indicado(b);
}
export function conferirOrigem(q: Interna, texto: string, quantidade: number) {
  if (q.acao === "meu_idioma") return;
  if (q.acao === "etiqueta_em_lote") {
    const msg = texto.normalize("NFC").toLowerCase();
    validar(
      quantidade === 1 &&
        [...q.contatos, q.etiqueta].every((n) => msg.includes(n.normalize("NFC").toLowerCase())),
      "Liste os contatos e a etiqueta em uma revisão separada.",
    );
    return;
  }
  if (q.acao === "alterar_secao_proposta")
    validar(
      texto.includes(q.texto) && texto.includes(q.secao),
      "Informe a seção e o novo texto completo.",
    );
  const alvo =
    "contato" in q
      ? q.contato
      : "negocio" in q
        ? q.negocio
        : "hotel" in q
          ? q.hotel
          : "protocolo" in q
            ? q.protocolo
            : q.nome;
  const citado = (s: string) =>
    texto.normalize("NFC").toLowerCase().includes(s.normalize("NFC").toLowerCase());
  validar(citado(alvo), "Indique o nome ou protocolo exato do registro.");
  if ("servico" in q) validar(citado(q.servico), "Indique o tipo de agendamento.");
  if (q.acao === "unir_fichas" || q.acao === "registrar_recusa_de_ofertas") {
    validar(
      quantidade === 1 &&
        !/[?]|\b(?:não|nunca|talvez|simule|apenas explique|evite|desfaça|desfazer|reverta|remova|retire|cancele)\b/iu.test(
          texto,
        ),
      "Confirme a operação separadamente com o nome exato.",
    );
    if (q.acao === "unir_fichas")
      validar(
        q.contato.toLowerCase() !== q.duplicada.toLowerCase() &&
          citado(q.duplicada) &&
          /mescl|unir|una |junt/iu.test(texto) &&
          principalExplicita(texto, q.contato, q.duplicada),
        "Identifique a ficha principal e a duplicada da mesma pessoa.",
      );
    else
      validar(
        /recusou|recusa de ofertas|sem interesse/iu.test(texto) &&
          /marketing|ofertas|promoç/iu.test(texto),
        "Registre apenas uma recusa de marketing comunicada pela pessoa.",
      );
  }
  if (q.acao === "entrar_na_espera") {
    validar(
      texto.includes(q.confirmacao) &&
        !texto.includes(q.confirmacao + "?") &&
        /\b(autorizou|aceitou|consentiu|permitiu|tenho autorização|tenho consentimento)\b/iu.test(
          q.confirmacao,
        ) &&
        /(?:avisos?|notificaç|vaga|espera|encaixe)/iu.test(q.confirmacao) &&
        !/[?]|(?:não|nunca|sem |negou|revogou|ainda precisa)/iu.test(q.confirmacao) &&
        !/(?:não|nunca)\s+(?:me\s+)?(?:autoriz|aceit|permi|consent|tenho)|sem\s+(?:autoriza|consent)|revogou|negou/iu.test(
          texto,
        ),
      "Confirme se a pessoa autorizou receber avisos de vaga.",
    );
  }
  if (q.acao === "alterar_pergunta")
    validar(
      texto.includes(q.atual) && texto.includes(q.nova),
      "Indique a pergunta e seu novo texto completo.",
    );
  if (q.acao === "editar_habilidade")
    validar(
      texto.includes(q.instrucao),
      "Informe o texto integral que deve substituir a instrução.",
    );
  if (
    [
      "editar_habilidade",
      "situacao_da_ouvidoria",
      "parcelas_de_honorarios",
      "contrato_fixo",
      "abrir_comanda",
      "entrar_na_espera",
    ].includes(q.acao)
  )
    validar(quantidade === 1, "Confira esta operação em uma revisão separada.");
}
export async function prepararInterna(c: Sessao, q: Interna, moeda: string) {
  if ("moeda" in q) validar(q.moeda === moeda, "Confira a moeda da empresa.");
  switch (q.acao) {
    case "meu_idioma":
      return prepararIdioma(c, q);
    case "unir_fichas":
    case "registrar_recusa_de_ofertas":
      return prepararFichas(c, q);
    case "etiqueta_em_lote": {
      const { base, alvo, anterior, resultado_esperado, afetadas } = await prepararEtiquetagem(
        c,
        q,
      );
      return { base, alvo, anterior, resultado_esperado, ...(afetadas ? { afetadas } : {}) };
    }
    case "alterar_secao_proposta": {
      const { base, alvo, anterior, valor_anterior, resultado_esperado } = await novaSecao(c, q);
      return { base, alvo, anterior, valor_anterior, resultado_esperado };
    }
    case "abrir_comanda":
      return prepararComanda(c, q);
    case "contrato_fixo":
    case "parcelas_de_honorarios":
      return prepararContrato(c, q);
    case "entrar_na_espera":
    case "sair_da_espera":
      return prepararFila(c, q);
    case "horarios_do_hotel":
      return prepararHotel(c, q);
    case "situacao_da_ouvidoria":
      return prepararManifestacao(c, q);
    case "roteiro_de_atendimento":
      return prepararRoteiro(c, q);
    case "alterar_pergunta":
      return prepararPergunta(c, q);
    case "editar_habilidade":
      return prepararHabilidade(c, q);
  }
}
export async function gravarInterna(c: Sessao, q: Interna, p: PassoNativo) {
  switch (q.acao) {
    case "meu_idioma":
      return salvarIdioma(c, q);
    case "etiqueta_em_lote":
      return salvarEtiquetagem(c, q, p);
    case "unir_fichas":
    case "registrar_recusa_de_ofertas":
      return salvarFichas(c, q, p);
    case "alterar_secao_proposta":
      return salvarSecao(c, q, p);
    case "abrir_comanda":

    case "contrato_fixo":
    case "parcelas_de_honorarios":
      return gravarFinanceiro(c, q, p);
    case "entrar_na_espera":
    case "sair_da_espera":
      return salvarFila(c, q, p.alvo);
    case "horarios_do_hotel":
      return salvarHotel(c, q, p.alvo);
    case "situacao_da_ouvidoria":
      return salvarManifestacao(q, p.alvo);
    case "roteiro_de_atendimento":
      return gravarRoteiro(c, q, p.id);
    case "alterar_pergunta":
      return alterarPergunta(c, q, p);
    case "editar_habilidade":
      return gravarHabilidade(c, q, p.alvo);
  }
}
export async function conferirInterna(c: Sessao, q: Interna, p: PassoNativo, id: string) {
  switch (q.acao) {
    case "meu_idioma": {
      const x = await perfil(c);
      validar(id === c.usuario && x.idioma === q.idioma);
      return x;
    }
    case "etiqueta_em_lote":
      return conferirEtiquetagem(c, q, p, id);
    case "unir_fichas":
    case "registrar_recusa_de_ofertas":
      return conferirFichas(c, q, p, id);
    case "alterar_secao_proposta":
      return conferirSecao(c, q, p, id);
    case "abrir_comanda":
      return conferirComanda(c, q, p.alvo, id);
    case "contrato_fixo":
    case "parcelas_de_honorarios":
      return conferirContrato(c, q, p.alvo, id);
    case "entrar_na_espera":
    case "sair_da_espera":
      return conferirFila(c, q, p.alvo, id);
    case "horarios_do_hotel":
      validar(id === p.alvo);
      return conferirHotel(c, q, id);
    case "situacao_da_ouvidoria":
      validar(id === p.alvo);
      return conferirManifestacao(c, q, id);
    case "roteiro_de_atendimento":
      validar(id === p.id);
      return conferirRoteiro(c, q, id);
    case "alterar_pergunta":
      return conferirPergunta(c, q, p, id);
    case "editar_habilidade":
      return conferirHabilidade(c, q, p.alvo, id);
  }
}

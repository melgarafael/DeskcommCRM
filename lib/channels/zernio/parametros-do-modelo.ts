/**
 * OS VALORES DE UM MODELO, NO FORMATO QUE O PARCEIRO ACEITA NA V2.
 *
 * Na v1 o envio de modelo pelo parceiro (`POST /v1/inbox/conversations`) recebia
 * três campos próprios — `templateParams` (lista plana), `headerMedia` e
 * `templateButtonParams`. A v2 (`POST /v2/messages`, `template.components`)
 * recebe os `components[]` de ENVIO da plataforma, a mesma forma do canal oficial
 * direto: `{type:"header"|"body", parameters}` e
 * `{type:"button", sub_type, index, parameters}`.
 *
 * As regras que a versão anterior deste arquivo aprendeu continuam valendo, e é
 * por elas que este montador não é só `buildComponents` (`../meta/build-components.ts`):
 *
 *   - **A ordem vem do CONTRATO** (a definição aprovada), nunca da ordem das
 *     chaves do objeto. Com os nomeados não há número para ordenar, e ordem
 *     inventada manda o valor certo para o lugar errado.
 *   - **Imagem/vídeo/documento do cabeçalho só vai quando há link.** Sem ele, o
 *     parceiro manda a mídia de amostra que a plataforma aprovou — é como os
 *     modelos com imagem fixa saem hoje, sem que ninguém informe a imagem em
 *     cada envio. `buildComponents` recusaria o envio por slot vazio.
 *   - **Cupom só vai quando há valor**, pelo mesmo motivo.
 *   - **Card de carrossel fica de fora**, como antes: o parceiro mantém a
 *     amostra aprovada de cada card que não é enviado.
 *
 * Sem contrato (modelo que não está no espelho), sobra a regra antiga: só as
 * chaves numéricas, em ordem numérica, no corpo.
 *
 * Puro e sem I/O.
 */
import { slotKey, type MetaSendComponent, type MetaSendParameter } from "@/lib/channels/meta/build-components";
import type { ParamSlot, TemplateContract } from "@/lib/channels/meta/template-contract";

const MIDIA = new Set(["image", "video", "document"]);

function parametroDeTexto(slot: ParamSlot, valor: string, nomeado: boolean): MetaSendParameter {
  // `parameter_name` só existe em modelo NOMEADO, e só para texto: o sufixo do
  // link é posicional mesmo num modelo nomeado.
  return nomeado && slot.expects === "text"
    ? { type: "text", parameter_name: slot.key, text: valor }
    : { type: "text", text: valor };
}

function parametroDeMidia(tipo: string, link: string): MetaSendParameter {
  if (tipo === "video") return { type: "video", video: { link } };
  if (tipo === "document") return { type: "document", document: { link } };
  return { type: "image", image: { link } };
}

export function componentesDoParceiro(
  contrato: TemplateContract | null,
  values: Record<string, string>,
): MetaSendComponent[] {
  if (contrato === null) {
    const corpo = Object.keys(values)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b))
      .map((k): MetaSendParameter => ({ type: "text", text: values[k] ?? "" }));
    return corpo.length > 0 ? [{ type: "body", parameters: corpo }] : [];
  }

  const nomeado = contrato.parameterFormat === "NAMED";
  const cabecalho: MetaSendParameter[] = [];
  const corpo: MetaSendParameter[] = [];
  const botoes = new Map<number, { subType: string; parameters: MetaSendParameter[] }>();

  for (const slot of contrato.slots) {
    if (slot.address.kind === "card") continue;
    const valor = (values[slotKey(slot.address, slot.key)] ?? "").trim();

    if (slot.address.kind === "header") {
      if (MIDIA.has(slot.expects)) {
        if (valor) cabecalho.push(parametroDeMidia(slot.expects, valor));
        continue;
      }
      cabecalho.push(parametroDeTexto(slot, valor, nomeado));
      continue;
    }
    if (slot.address.kind === "body") {
      corpo.push(parametroDeTexto(slot, valor, nomeado));
      continue;
    }

    // Botão: sufixo de link dinâmico (texto) ou cupom de copiar.
    const endereco = slot.address;
    if (slot.expects === "coupon_code") {
      if (!valor) continue;
      botoes.set(endereco.index, {
        subType: "copy_code",
        parameters: [{ type: "coupon_code", coupon_code: valor }],
      });
      continue;
    }
    const botao = botoes.get(endereco.index) ?? { subType: endereco.subType, parameters: [] };
    botao.parameters.push(parametroDeTexto(slot, valor, nomeado));
    botoes.set(endereco.index, botao);
  }

  const saida: MetaSendComponent[] = [];
  if (cabecalho.length > 0) saida.push({ type: "header", parameters: cabecalho });
  if (corpo.length > 0) saida.push({ type: "body", parameters: corpo });
  for (const [index, { subType, parameters }] of [...botoes.entries()].sort((a, b) => a[0] - b[0])) {
    saida.push({ type: "button", sub_type: subType, index: String(index), parameters });
  }
  return saida;
}

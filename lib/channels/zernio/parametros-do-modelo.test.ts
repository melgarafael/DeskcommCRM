/**
 * O contrato do parceiro na v2 (`POST /v2/messages`, `template.components`,
 * openapi-v2 lido em 11/12/2026): os `components[]` de ENVIO da plataforma, a
 * mesma forma do canal oficial direto.
 *
 * O que a versão v1 deste montador já protegia continua protegido aqui: a ordem
 * vem do contrato (cabeçalho, corpo, botões), modelo NOMEADO não sai sem valor,
 * e imagem do cabeçalho sem link fica de fora para o parceiro usar a amostra
 * aprovada.
 */
import { describe, expect, it } from "vitest";

import { deriveTemplateContract } from "@/lib/channels/meta/template-contract";

import { componentesDoParceiro } from "./parametros-do-modelo";

function contrato(components: unknown[], parameter_format = "POSITIONAL") {
  return deriveTemplateContract({ name: "m", language: "pt_BR", parameter_format, components: components as never });
}

describe("componentesDoParceiro", () => {
  it("cabeçalho de texto, corpo e sufixo do link saem em componentes próprios, na ordem do modelo", () => {
    const c = contrato([
      { type: "HEADER", format: "TEXT", text: "Oferta {{1}}" },
      { type: "BODY", text: "Olá {{1}}, sua {{2}} está esperando" },
      { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Sim" }, { type: "URL", text: "Ver", url: "https://x.com/{{1}}" }] },
    ]);
    const r = componentesDoParceiro(c, { "button1:1": "cafeteira", "2": "encomenda", "header:1": "Liquidação", "1": "Maria" });
    expect(r).toEqual([
      { type: "header", parameters: [{ type: "text", text: "Liquidação" }] },
      {
        type: "body",
        parameters: [
          { type: "text", text: "Maria" },
          { type: "text", text: "encomenda" },
        ],
      },
      { type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "cafeteira" }] },
    ]);
  });

  it("a imagem do cabeçalho vai como parâmetro de mídia — e sem link fica de fora, para o parceiro usar a amostra aprovada", () => {
    const c = contrato([
      { type: "HEADER", format: "IMAGE" },
      { type: "BODY", text: "Olá {{1}}" },
    ]);
    expect(componentesDoParceiro(c, { "header:1": "https://cdn.x/p.jpg", "1": "Ana" })).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://cdn.x/p.jpg" } }] },
      { type: "body", parameters: [{ type: "text", text: "Ana" }] },
    ]);
    expect(componentesDoParceiro(c, { "1": "Ana" })).toEqual([
      { type: "body", parameters: [{ type: "text", text: "Ana" }] },
    ]);
  });

  it("cupom de copiar vai no botão dele, pelo índice; sem valor, o botão fica de fora", () => {
    const c = contrato([
      { type: "BODY", text: "Seu cupom" },
      { type: "BUTTONS", buttons: [{ type: "COPY_CODE", text: "Copiar" }] },
    ]);
    expect(componentesDoParceiro(c, { "button0:1": "CAFE10" })).toEqual([
      { type: "button", sub_type: "copy_code", index: "0", parameters: [{ type: "coupon_code", coupon_code: "CAFE10" }] },
    ]);
    expect(componentesDoParceiro(c, {})).toEqual([]);
  });

  it("modelo NOMEADO: cada valor leva o nome da variável, na ordem do modelo", () => {
    const c = contrato([{ type: "BODY", text: "Olá {{nome}}, sua {{produto}}" }], "NAMED");
    expect(componentesDoParceiro(c, { produto: "Cafeteira", nome: "Ana" })).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", parameter_name: "nome", text: "Ana" },
          { type: "text", parameter_name: "produto", text: "Cafeteira" },
        ],
      },
    ]);
  });

  it("sem contrato (modelo fora do espelho): a regra antiga — só chaves numéricas, em ordem numérica, no corpo", () => {
    expect(componentesDoParceiro(null, { "10": "j", "2": "b", "1": "a", nome: "x" })).toEqual([
      {
        type: "body",
        parameters: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
          { type: "text", text: "j" },
        ],
      },
    ]);
    expect(componentesDoParceiro(null, {})).toEqual([]);
  });
});

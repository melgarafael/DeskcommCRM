"use client";
import { rotuloDaCategoria } from "@/lib/propostas/briefing-universal";
import { rotuloDaVariavel } from "@/lib/propostas/documento/rotulos-das-variaveis";
import { useT } from "@/hooks/i18n/useT";
import {
  telasComerciais,
  type PassoAcaoCampanha,
  type PassoCadastro,
} from "@/lib/assistente-gerencial/catalogo/cadastro-comercial-schema";

import { TEXTO_DA_EXCLUSAO, type MotivoDeExclusao } from "@/lib/campanhas/tipos";
export function ResumoAcaoCampanha({ passo: p }: { passo: PassoAcaoCampanha }) {
  const t = useT();
  return (
    <div>
      <strong>
        {p.acao === "preparar" ? t("Preparar público") : t("Autorizar envio da campanha")} ·{" "}
        {p.nome}
      </strong>
      <p>
        {p.canal} · {p.baseLegal === "consent" ? t("Consentimento") : t("Legítimo interesse")}{" "}
        {p.referencia}
      </p>
      <p>
        {t("Incluir etiquetas")} · {p.incluir.join(", ")}
      </p>
      {p.excluir.length > 0 && (
        <p>
          {t("Excluir etiquetas")} · {p.excluir.join(", ")}
        </p>
      )}
      {p.assunto && <p>{p.assunto}</p>}
      <p className="whitespace-pre-wrap">{p.mensagem}</p>
      <p>
        {p.elegiveis} {t("elegíveis")} · {p.excluidos} {t("excluídos")}
      </p>
      {Object.entries(p.motivos).map(([motivo, n]) => (
        <p key={motivo}>
          {n} · {t(TEXTO_DA_EXCLUSAO[motivo as MotivoDeExclusao] ?? motivo)}
        </p>
      ))}
      {p.amostra.length > 0 && (
        <p>
          {t("Amostra de destinatários")} · {p.amostra.join(", ")}
        </p>
      )}
      <p>
        {p.acao === "preparar"
          ? t("A lista será preparada para uma revisão posterior.")
          : t("Ao confirmar, o motor poderá começar a enviar estas mensagens.")}
      </p>
    </div>
  );
}
export function destinoComercial(p: PassoCadastro) {
  const tipo = p.cadastro.tipo;
  return tipo === "produto" ? telasComerciais.produto : telasComerciais[tipo] + "/" + p.id;
}
export function ResumoComercial({ passo: p }: { passo: PassoCadastro }) {
  const t = useT(),
    q = p.cadastro;
  const valor = (centavos: number) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency: p.moeda ?? "BRL" }).format(
      centavos / 100,
    );
  if (q.tipo === "produto")
    return (
      <div>
        <strong>
          {t("Produto")} · {q.nome}
        </strong>
        <p>
          {q.codigo} · {valor(q.preco_cents)} ·{" "}
          {q.estoque === null ? t("Sem controle de estoque") : t("Estoque") + " " + q.estoque}
        </p>
      </div>
    );
  if (q.tipo === "empresa")
    return (
      <div>
        <strong>
          {t("Empresa")} · {q.nome}
        </strong>
        {q.cnpj && <p>CNPJ · {q.cnpj}</p>}
      </div>
    );
  if (q.tipo === "proposta")
    return (
      <div>
        <strong>
          {t("Proposta em rascunho")} · {q.nome}
        </strong>
        <p>
          {p.destinatario && <>{p.destinatario.nome} · </>}
          {q.negocio} · {t("Validade")} {q.validade}
          <span className="block">{t("O rascunho não envia a proposta nem reserva estoque.")}</span>
        </p>
        <ul>
          {q.itens.map((it, i) => (
            <li key={i}>
              {it.quantidade} × {it.descricao}{" "}
              {it.codigo_produto && <span>({it.codigo_produto})</span>} ·{" "}
              {valor(it.preco_unitario_cents)}
            </li>
          ))}
        </ul>
        <p>
          {t("Total")} ·{" "}
          {valor(q.itens.reduce((s, it) => s + it.quantidade * it.preco_unitario_cents, 0))}
        </p>
        {q.condicoes && <p>{q.condicoes}</p>}
        {q.documento && (
          <div className="mt-2 space-y-1 border-t pt-2 wrap-anywhere whitespace-pre-wrap">
            {p.modelo && (
              <p>
                <strong>
                  {t("Modelo")} · {p.modelo.nome}
                </strong>{" "}
                · {t("Versão")} {p.modelo.versao}
              </p>
            )}
            {q.documento.escopo && (
              <p>
                {t("Escopo")} · {q.documento.escopo}
              </p>
            )}
            {q.documento.pagamento && (
              <p>
                {t("Forma de pagamento")} · {q.documento.pagamento}
              </p>
            )}
            {q.documento.prazo_dias_uteis && (
              <p>
                {t("Prazo (dias úteis)")} · {q.documento.prazo_dias_uteis}
              </p>
            )}
            {q.documento.campos.map(({ campo, valor }) => (
              <p key={campo}>
                {t(rotuloDaVariavel(campo))} · {valor}
              </p>
            ))}
            {q.documento.nucleo && (
              <div className="mt-2">
                <strong>{t("Briefing")}</strong>
                {Object.entries(q.documento.nucleo).map(([chave, valor]) => (
                  <p key={chave}>
                    {t(rotuloDaCategoria(chave))} · {valor}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  return (
    <div>
      <strong>
        {t("Campanha em rascunho")} · {q.nome}
      </strong>
      <p>
        {q.conexao ?? t("E-mail")} ·{" "}
        {q.base_legal === "consent" ? t("Consentimento") : t("Legítimo interesse")}{" "}
        {q.referencia_lia}
      </p>
      <p>
        {t("Incluir etiquetas")} · {q.incluir_etiquetas.join(", ")}
      </p>
      {q.excluir_etiquetas.length > 0 && (
        <p>
          {t("Excluir etiquetas")} · {q.excluir_etiquetas.join(", ")}
        </p>
      )}
      {q.assunto && <p>{q.assunto}</p>}
      <p className="whitespace-pre-wrap">{q.mensagem}</p>
      {p.publico && (
        <p>
          {t("Prévia do público")} · {p.publico.elegiveis} {t("elegíveis")} · {p.publico.excluidos}{" "}
          {t("excluídos")} {p.publico.truncado && t("Amostra parcial")}
        </p>
      )}
      <p>
        {t("Salvar o rascunho. Preparar o público e autorizar o envio exigem revisões separadas.")}
      </p>
    </div>
  );
}

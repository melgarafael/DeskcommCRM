// lib/propostas/documento/pdf-do-documento.tsx
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import React from "react";

import { formatarMoeda } from "../moeda";
import { calcularSubtotal } from "../total";
import { linhasDoTexto } from "./markdown-simples";
import type { SecaoRenderizada } from "./renderer";

const styles = StyleSheet.create({
  page: { padding: 32, paddingBottom: 48, fontSize: 10 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 },
  logo: { width: 96, height: 40, objectFit: "contain" },
  titulo: { fontSize: 16, fontWeight: 700 },
  secaoTitulo: { fontSize: 12, fontWeight: 700, marginTop: 12, marginBottom: 4 },
  secaoBody: { fontSize: 10, lineHeight: 1.4 },
  itemDaLista: { flexDirection: "row", paddingLeft: 8 },
  marcadorDaLista: { width: 16 },
  textoDaLista: { flex: 1 },
  linhaItem: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 0.5 },
  itemImagem: { width: 32, height: 32, objectFit: "cover", marginRight: 8 },
  itemTexto: { flexDirection: "row", alignItems: "center" },
  total: { marginTop: 8, fontSize: 12, fontWeight: 700, textAlign: "right" },
  footer: { position: "absolute", bottom: 24, left: 32, right: 32, fontSize: 8, color: "#666" },
});

export interface ItemDoPdf {
  descricao: string;
  quantidade: number;
  /** null = preço "a definir" (§5.2): o PDF escreve a pendência, nunca R$ 0,00. */
  precoUnitarioCents: number | null;
  descontoCents: number;
  imagemUrl?: string | null;
}

export interface DocumentoPdfInput {
  titulo: string;
  numero: number | null;
  ano: number | null;
  versao: number;
  destinatario: { nome: string };
  secoes: SecaoRenderizada[];
  itens: ItemDoPdf[];
  mostrarItens?: boolean;
  totalCents: number;
  moeda: string;
  validUntil: string | null;
  condicoes: string | null;
  /** SÓ a organização (D6 da spec-mãe) — quem monta é `marcaDaOrganizacaoParaPdf`. */
  marca: { app_name: string | null; accent_hex: string | null; logoUrl: string | null };
  /**
   * PRÉVIA DE TELA ("Ver como o cliente recebe"): o arquivo é o mesmo que o
   * envio faria, mas o número ainda não existe — e o lugar dele diz isso, em vez
   * de ficar em branco (quem lê não pode confundir "sem número" com "faltou
   * alguma coisa no PDF").
   */
  previa?: boolean;
}

export type BlocoDoPdf = { tipo: "secao"; secao: SecaoRenderizada } | { tipo: "itens" };

const ID_DA_SECAO_DE_INVESTIMENTO = "investment";

/** O mesmo texto que `substituirVariaveis` põe no lugar de um campo ausente. */
const PRECO_A_DEFINIR = "[a definir]";

/** A ordem de leitura da §6.2 da spec de 21/09: a tabela de itens mora dentro do investimento. */
export function blocosDoDocumento(secoes: SecaoRenderizada[]): BlocoDoPdf[] {
  const blocos: BlocoDoPdf[] = [];
  let itensColocados = false;
  for (const secao of secoes) {
    blocos.push({ tipo: "secao", secao });
    if (secao.id === ID_DA_SECAO_DE_INVESTIMENTO && !itensColocados) {
      blocos.push({ tipo: "itens" });
      itensColocados = true;
    }
  }
  if (!itensColocados) blocos.push({ tipo: "itens" });
  return blocos;
}

/** Texto escrito pela organização, com o markdown simples já interpretado. */
function TextoDoDocumento({ texto }: { texto: string }): React.ReactElement {
  return (
    <View style={styles.secaoBody}>
      {linhasDoTexto(texto).map((linha, i) => {
        const trechos = linha.trechos.map((trecho, j) => (
          <Text
            key={j}
            style={{
              ...(trecho.negrito ? { fontWeight: 700 as const } : {}),
              ...(trecho.italico ? { fontStyle: "italic" as const } : {}),
            }}
          >
            {trecho.texto}
          </Text>
        ));
        if (linha.tipo === "item") {
          return (
            <View key={i} style={styles.itemDaLista}>
              <Text style={styles.marcadorDaLista}>{linha.marcador}</Text>
              <Text style={styles.textoDaLista}>{trechos}</Text>
            </View>
          );
        }
        // Linha vazia precisa de conteúdo para ocupar altura.
        return <Text key={i}>{trechos.length > 0 ? trechos : " "}</Text>;
      })}
    </View>
  );
}

function Itens({ d, accent }: { d: DocumentoPdfInput; accent: string | undefined }): React.ReactElement | null {
  // Sem itens não há total a mostrar: "Total: R$ 0,00" se lê como preço.
  if (d.mostrarItens === false || d.itens.length === 0) return null;
  return (
    <View style={{ marginTop: 8 }}>
      {d.itens.map((it, i) => (
        <View key={i} style={styles.linhaItem}>
          <View style={styles.itemTexto}>
            {it.imagemUrl ? <Image src={it.imagemUrl} style={styles.itemImagem} /> : null}
            <Text>
              {it.descricao} (x{it.quantidade})
            </Text>
          </View>
          <Text>
            {it.precoUnitarioCents === null
              ? PRECO_A_DEFINIR
              : formatarMoeda(calcularSubtotal(it.quantidade, it.precoUnitarioCents, it.descontoCents), d.moeda)}
          </Text>
        </View>
      ))}
      {/* Com um item sem preço, `totalCents` soma só os outros: imprimi-lo seria um total falso. */}
      <Text style={[styles.total, accent ? { color: accent } : {}]}>
        Total: {d.itens.some((it) => it.precoUnitarioCents === null) ? PRECO_A_DEFINIR : formatarMoeda(d.totalCents, d.moeda)}
      </Text>
    </View>
  );
}

function DocumentoPdfDoc({ d }: { d: DocumentoPdfInput }): React.ReactElement {
  const accent = d.marca.accent_hex ?? undefined;
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.header}>
          <View>
            <Text style={[styles.titulo, accent ? { color: accent } : {}]}>{d.titulo}</Text>
            {d.previa ? (
              <Text>Prévia — sem número</Text>
            ) : d.numero !== null && d.ano !== null ? (
              <Text>
                Proposta {String(d.numero).padStart(4, "0")}/{d.ano}
                {d.versao > 1 ? ` — v${d.versao}` : ""}
              </Text>
            ) : null}
          </View>
          {d.marca.logoUrl ? (
            <Image src={d.marca.logoUrl} style={styles.logo} />
          ) : d.marca.app_name ? (
            <Text>{d.marca.app_name}</Text>
          ) : null}
        </View>

        <Text>Para: {d.destinatario.nome}</Text>

        {blocosDoDocumento(d.secoes).map((bloco, i) =>
          bloco.tipo === "itens" ? (
            <Itens key={`itens-${i}`} d={d} accent={accent} />
          ) : (
            <View key={bloco.secao.id} wrap>
              <Text style={styles.secaoTitulo}>{bloco.secao.title}</Text>
              <TextoDoDocumento texto={bloco.secao.body} />
            </View>
          ),
        )}

        {d.validUntil ? <Text style={{ marginTop: 12 }}>Válida até {d.validUntil}</Text> : null}
        {d.condicoes ? (
          <View style={{ marginTop: 8 }}>
            <TextoDoDocumento texto={d.condicoes} />
          </View>
        ) : null}

        <Text
          style={styles.footer}
          fixed
          render={({ pageNumber, totalPages }) =>
            `${d.marca.app_name ?? "Proposta comercial"} — página ${pageNumber} de ${totalPages}`
          }
        />
      </Page>
    </Document>
  );
}

export async function renderDocumentoPdf(input: DocumentoPdfInput): Promise<Buffer> {
  const buf = await renderToBuffer(<DocumentoPdfDoc d={input} />);
  return buf as Buffer;
}

import { requireSupportWrite } from "@/lib/impersonate/support";
/**
 * POST /api/v1/contacts/import — importa contatos de planilha CSV.
 *
 * Formato aceito: CSV RFC 4180 com linha de cabeçalho (delimitador detectado
 * automaticamente entre vírgula, ponto-e-vírgula e tabulação — Excel pt-BR
 * exporta ";"). Colunas reconhecidas e apelidos em `lib/contacts/csv.ts`.
 * XLSX é recusado na borda com instrução de exportar como CSV.
 *
 * Campo opcional `tag` (#5649): uma etiqueta aplicada a TODOS os contatos do
 * arquivo — a leva. É o que a tela Nova campanha usa para amarrar a planilha ao
 * público da campanha sem passar antes por Contatos › Importar CSV.
 *
 * Once the duplicate checks succeed, each row has its own outcome.
 *   - linha inválida é pulada com motivo nominal (vem no response);
 *   - contato que já existe (telefone/e-mail/CPF da org) é contado como
 *     duplicado, não como erro;
 *   - as demais linhas seguem mesmo se uma falhar — uma planilha de 400 nomes
 *     não pode morrer inteira pelo telefone malformado da linha 7.
 *
 * #5296 (saída 2) — `acrescentar_etiquetas`: quando o campo vem ligado, o
 * contato que já existe NÃO é recriado e NÃO tem as etiquetas trocadas; as da
 * planilha SOMAM às que ele já tinha (união, sem repetir, com o teto de 20
 * preservando as antigas). O resumo separa `tagged_existing` (contatos que
 * ganharam etiqueta) de `skipped_duplicates` (os que continuaram pulados) e
 * informa `tags_added`. Desligado — ausente, vazio ou `false` — o caminho é
 * exatamente o de antes, e os campos novos nem aparecem na resposta.
 *
 * Insert é linha a linha de propósito: `contacts` tem índices únicos parciais
 * (org+phone/org+email/org+cpf) e um insert em lote viraria tudo-ou-nada —
 * o 23505 de UM conflito descartaria as outras centenas criadas.
 */
import { randomUUID } from "node:crypto";
import { type NextRequest } from "next/server";

import { ok, fail } from "@/lib/api/wrappers";
import { resolveAuthDual, tetoDeEscritaDoToken } from "@/lib/api/auth-dual";
import { lerCorpoComTeto } from "@/lib/api/corpo-com-teto";
import { audit } from "@/lib/audit";
import { camposCpfParaGravar } from "@/lib/contacts/cpf";
import { abrirConversaDoContatoNovo } from "@/lib/contacts/conversa-ao-criar";
import { traduzir } from "@/lib/i18n/dicionario";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import {
  CSV_MAX_BYTES,
  CSV_MAX_DATA_ROWS,
  decodificarCsv,
  mapHeader,
  mapLinha,
} from "@/lib/contacts/csv";
import { lerCsvDeImportacao } from "@/lib/csv/texto";
import { normalizarTag, normalizarTags } from "@/lib/contacts/tag-normalizada";
import { acrescentarEtiquetasAoContato } from "./etiquetas-do-existente";
import { contactCreateSchemaDoPais } from "@/lib/schemas";
import { perfilDaOrganizacao } from "@/lib/legal/perfil-do-pais";
import { contatosDonosDosExtras } from "@/lib/channels/contato-por-telefone";
import { phoneLookupVariants } from "@/lib/channels/phone-variants";
import { BYTES_DE_VALORES_POR_LOTE, buscaEmLotes } from "@/lib/supabase/em-lotes";

export const dynamic = "force-dynamic";

const SOURCE_IMPORT_CSV = "import_csv";

interface LinhaErro {
  linha: number;
  motivo: string;
}

interface ImportSummary {
  total_linhas: number;
  imported: number;
  skipped_duplicates: number;
  /**
   * #5296 — quantos contatos que JÁ existiam receberam ao menos uma etiqueta
   * nova. Presente só quando a opção "acrescentar" está ligada; ausente mantém
   * o resumo byte a byte o de antes (a tela e os clientes antigos não veem
   * campo novo quando não pediram nada novo).
   */
  tagged_existing?: number;
  /** #5296 — quantas etiquetas foram acrescentadas, somando todos os contatos. */
  tags_added?: number;
  /**
   * #6227 — quantos contatos desta leva ENTRARAM na lista: ganharam a etiqueta
   * da leva nesta importação. Contato NOVO conta (nasce com ela); o que JÁ
   * existia conta só quando a etiqueta da leva era NOVA para a ficha — quem já
   * tinha a etiqueta e recebeu outra qualquer ficou de fora. Repetir a MESMA
   * planilha conta zero: ninguém ganha a etiqueta de novo. Ausente quando a
   * leva não tem etiqueta — sem ela não há "esta lista" para entrar.
   */
  entraram_na_lista?: number;
  errors: LinhaErro[];
}

/**
 * #5649 — a etiqueta da leva, quando a tela pede uma.
 *
 * Quem sobe a planilha pela tela Nova campanha precisa, depois, dizer "esta
 * campanha é a lista que acabei de importar". A importação não guarda lote, e
 * inventar tabela para isso seria um segundo dono do vínculo contato↔arquivo.
 * A etiqueta única por leva resolve com o que já existe: ela é gravada em cada
 * contato importado, e a campanha filtra por ela (`com_alguma_tag`).
 *
 * Campo OPCIONAL (`tag` no multipart): sem ele a rota continua exatamente o que
 * era para Contatos › Importar CSV. Em branco — ou só espaços — não é erro nem
 * marcador vazio: é ausência, e o servidor ignora. A normalização é a MESMA da
 * etiqueta de contato (`normalizarTag`), senão o filtro compararia uma grafia
 * que o banco nunca guarda.
 */
function etiquetaDaLevaDoFormulario(valor: FormDataEntryValue | null): string | null {
  if (typeof valor !== "string") return null;
  const tag = normalizarTag(valor);
  return tag === "" ? null : tag;
}

/**
 * #5296 (saída 2) — "acrescentar etiquetas aos contatos que já existem".
 *
 * DESMARCADA é o comportamento de sempre: duplicado é contado e pulado. Só a
 * presença explícita do campo, com um valor de ligar, muda isso — campo
 * ausente, vazio ou `false` continua pulando. Aceita as três grafias que
 * checkbox e integrações mandam (`true`, `on`, `1`), porque recusar `on` faria
 * a tela funcionar e a chamada por formulário simples não.
 */
function acrescentarEtiquetasDoFormulario(valor: FormDataEntryValue | null): boolean {
  if (typeof valor !== "string") return false;
  const v = valor.trim().toLowerCase();
  return v === "true" || v === "on" || v === "1";
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  // spec 13 §4: escrita é agent+ (viewer é read-only), igual ao POST unitário.
  // Sessão OU token de integração (Spec 33, R2): `mcp:write` e papel `agent`.
  const authz = await resolveAuthDual(req, {
    requestId,
    resource: "contacts",
    role: "agent",
    scope: "mcp:write",
  });
  if (!authz.ok) return authz.response;
  const teto = await tetoDeEscritaDoToken(authz, "contacts", requestId);
  if (teto) return teto;
  const supabase = authz.supabase;
  const orgId = authz.organizationId;
  const t = (texto: string) => traduzir(texto, authz.idioma ?? IDIOMA_PADRAO);

  // O documento do titular, na régua do PAÍS da organização (issue #1033): o
  // cabeçalho aceito, a normalização do valor e a validação saem daqui. O país
  // vem da coluna da organização — nunca do arquivo enviado.
  const perfil = await perfilDaOrganizacao(supabase, orgId);
  const doc = perfil.documento;
  const schemaDoPais = contactCreateSchemaDoPais(perfil);

  // 64 KB de folga para o envelope multipart; o file.size abaixo é o check do CSV.
  const corpo = await lerCorpoComTeto(req, CSV_MAX_BYTES + 64 * 1024, {
    requestId,
    idioma: authz.idioma,
    acimaDoTeto: t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
  });
  if (!corpo.ok) return corpo.response;

  let file: File;
  let etiquetaDaLeva: string | null = null;
  let acrescentarEtiquetas = false;
  try {
    const form = await corpo.corpo.formData();
    const f = form.get("file");
    if (!(f instanceof File)) throw new Error("sem arquivo");
    file = f;
    etiquetaDaLeva = etiquetaDaLevaDoFormulario(form.get("tag"));
    acrescentarEtiquetas = acrescentarEtiquetasDoFormulario(form.get("acrescentar_etiquetas"));
  } catch {
    return fail(
      "validation_failed",
      t("Envie o arquivo como multipart/form-data no campo 'file'."),
      422,
      { requestId },
    );
  }

  const nome = file.name ?? "";
  const tipoOk =
    nome.toLowerCase().endsWith(".csv") ||
    file.type === "text/csv" ||
    file.type === "application/vnd.ms-excel";
  if (!tipoOk) {
    return fail(
      "validation_failed",
      t("Formato não suportado — envie um arquivo .csv. No Excel use 'Salvar como' → 'CSV UTF-8'."),
      422,
      { requestId },
    );
  }
  if (file.size > CSV_MAX_BYTES) {
    return fail(
      "validation_failed",
      t("Arquivo maior que ") + `${Math.floor(CSV_MAX_BYTES / 1024 / 1024)}MB.`,
      413,
      { requestId },
    );
  }

  // ─── Parse + validação de linhas (puro; nada tocou no banco ainda) ───────
  // Os BYTES, não `file.text()` — ver `decodificarCsv` (#483).
  const decodificado = decodificarCsv(await file.arrayBuffer());
  if ("erro" in decodificado) {
    return fail("validation_failed", t(decodificado.erro), 422, { requestId });
  }
  const csv = lerCsvDeImportacao(decodificado.texto);
  if (csv.erro !== undefined) {
    return fail("validation_failed", t(csv.erro), 422, { requestId });
  }
  const rows = csv.linhas.map(({ cells }) => cells);
  if (rows.length < 2) {
    return fail("validation_failed", t("CSV vazio ou sem linhas de dados."), 422, { requestId });
  }
  const header = rows[0]!;
  const mapeado = mapHeader(header, t, doc);
  if (mapeado.motivo !== null) {
    return fail("validation_failed", `${t("Cabeçalho inválido:")} ${mapeado.motivo}.`, 422, {
      details: { header: header.join(", ") },
      requestId,
    });
  }
  const indices = mapeado.indices;

  const dataRows = rows.slice(1);
  if (dataRows.length > CSV_MAX_DATA_ROWS) {
    return fail(
      "validation_failed",
      `${t("Máximo de")} ${CSV_MAX_DATA_ROWS} ${t("linhas por importação — divida a planilha.")}`,
      422,
      { requestId },
    );
  }

  const candidatos: Array<{ linha: number; contato: Record<string, unknown> }> = [];
  const errors: LinhaErro[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const linha = i + 2; // 1-based contando o cabeçalho — bate com o editor de planilhas.
    const { contato, motivo } = mapLinha(dataRows[i]!, indices, t, doc, perfil.telefoneExemplo);
    if (motivo !== null) {
      errors.push({ linha, motivo });
      continue;
    }
    // #5649 — a etiqueta da leva entra PRIMEIRO na lista: a coluna `tags` da
    // planilha já pode trazer 20 marcadores, e cortar depois do teto deixaria a
    // campanha sem a leva justamente na planilha mais completa. As tags da
    // coluna seguem inteiras (até o teto), na ordem em que vieram.
    if (etiquetaDaLeva !== null) {
      contato.tags = normalizarTags([etiquetaDaLeva, ...(contato.tags ?? [])]).slice(0, 20);
    }
    if (contato.cpf && !doc.valida(contato.cpf)) {
      // O texto sai do PERFIL: no Brasil continua "CPF inválido: …" (a mesma
      // chave do dicionário), e país sem checksum público diz na mensagem que a
      // conferência é de FORMA — prometer dígito verificado que não existe é o
      // que a issue #1033 proíbe.
      errors.push({ linha, motivo: t(doc.mensagemInvalido + ": ") + `"${contato.cpf}"` });
      continue;
    }
    const parsed = schemaDoPais.safeParse({ ...contato, source: SOURCE_IMPORT_CSV });
    if (!parsed.success) {
      const primeiro = parsed.error.issues[0];
      errors.push({ linha, motivo: primeiro?.message ?? t("dados inválidos") });
      continue;
    }
    candidatos.push({ linha, contato: parsed.data as Record<string, unknown> });
  }

  if (candidatos.length === 0) {
    const resumo: ImportSummary = {
      total_linhas: dataRows.length,
      imported: 0,
      skipped_duplicates: 0,
      ...(acrescentarEtiquetas ? { tagged_existing: 0, tags_added: 0 } : {}),
      ...(etiquetaDaLeva !== null ? { entraram_na_lista: 0 } : {}),
      errors,
    };
    return ok(resumo, { requestId });
  }

  // ─── Pré-filtro de duplicados contra o banco (uma query por identificador) ──
  //
  // Os índices únicos são parciais (excluem mesclados), então a
  // busca espelha o WHERE do índice — filtrar pelo que o índice não cobre
  // produziria "duplicado" imaginário.
  //
  // Cada lista vai em LOTES (`buscaEmLotes`), com a org e o filtro de mescla em
  // cada um: 500 linhas dão ~1.000 grafias de telefone, ~19 KB num `.in()` só,
  // e o gateway recusava com "URI too long" — a importação inteira virava 500.
  const phones = candidatos
    .map((c) => c.contato.phone_number as string | undefined)
    .filter((p): p is string => typeof p === "string");
  const emails = candidatos
    .map((c) => c.contato.email as string | undefined)
    .filter((e): e is string => typeof e === "string");

  // Stop on a failed lookup before the first write so the CSV client can
  // retry the entire batch without a partial import.
  const lookupFailure = () =>
    fail("internal_error", t("Erro ao carregar contatos."), 500, { requestId });
  const existentes = new Set<string>();
  // #5296 — o identificador que casou também precisa dizer QUAL contato é: é
  // nele que a etiqueta da planilha vai somar. Os mapas são preenchidos junto
  // com o `Set` (que continua sendo a régua do "é duplicado"), para a detecção
  // não mudar nem um byte quando a opção está desligada.
  const idsPorTelefone = new Map<string, string>();
  const idsPorEmail = new Map<string, string>();
  if (phones.length > 0) {
    const lookup = [...new Set(phones.flatMap((p) => phoneLookupVariants(p)))];
    const { data, error } = await buscaEmLotes(
      lookup,
      (lote) =>
        supabase
          .from("contacts")
          .select("id, phone_number")
          .eq("organization_id", orgId)
          .is("is_merged_into", null)
          .not("phone_number", "is", null)
          .in("phone_number", lote),
      { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
    );
    if (error) return lookupFailure();
    for (const r of data) {
      const achado = r as { id: string; phone_number: string };
      for (const v of phoneLookupVariants(achado.phone_number)) {
        existentes.add(`tel:${v}`);
        idsPorTelefone.set(v, achado.id);
      }
    }
    // Número que é EXTRA de uma ficha viva já é contato da org: conta como
    // duplicado aqui, em vez de chegar ao insert e cair no 23505 do banco.
    const donosDosExtras = await contatosDonosDosExtras(supabase, orgId, lookup).catch(() => null);
    if (!donosDosExtras) return lookupFailure();
    for (const [numero, contatoId] of donosDosExtras) {
      for (const v of phoneLookupVariants(numero)) {
        existentes.add(`tel:${v}`);
        idsPorTelefone.set(v, contatoId);
      }
    }
  }
  if (emails.length > 0) {
    const { data, error } = await buscaEmLotes(
      [...new Set(emails.map((e) => e.toLowerCase()))],
      (lote) =>
        supabase
          .from("contacts")
          .select("id, email_normalized")
          .eq("organization_id", orgId)
          .is("is_merged_into", null)
          .in("email_normalized", lote),
      { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
    );
    if (error) return lookupFailure();
    for (const r of data) {
      const achado = r as { id: string; email_normalized: string };
      existentes.add(`email:${achado.email_normalized}`);
      idsPorEmail.set(achado.email_normalized, achado.id);
    }
  }

  // #5296 — as etiquetas ATUAIS dos contatos que a planilha vai encontrar.
  // Uma leitura em lote (não uma por linha): a união precisa do estado de
  // partida para somar sem apagar, e o teto de URL continua o mesmo dos outros
  // `in.(…)` desta rota. Só acontece com a opção ligada.
  const tagsPorContato = new Map<string, string[]>();
  // #6288 — a versão (`updated_at`) que veio junto com as etiquetas lidas: é a
  // condição que o UPDATE repete para não sobrescrever uma gravação concorrente.
  const versaoPorContato = new Map<string, string | undefined>();
  if (acrescentarEtiquetas) {
    const ids = [
      ...new Set([...idsPorTelefone.values(), ...idsPorEmail.values()]),
    ].filter((id): id is string => typeof id === "string" && id !== "");
    if (ids.length > 0) {
      const { data, error } = await buscaEmLotes(
        ids,
        (lote) => {
          const consulta = supabase
            .from("contacts")
            .select("id, tags, updated_at")
            .eq("organization_id", orgId)
            .is("is_merged_into", null)
            .in("id", lote);
          // O token reconhece a ficha pessoal e não a altera: sem as etiquetas dela, a linha é pulada.
          return authz.via === "token" ? consulta.eq("is_personal", false) : consulta;
        },
        { bytesPorLote: BYTES_DE_VALORES_POR_LOTE },
      );
      if (error) return lookupFailure();
      for (const r of data) {
        const achado = r as { id: string; tags: string[] | null; updated_at?: string | null };
        tagsPorContato.set(achado.id, achado.tags ?? []);
        versaoPorContato.set(achado.id, achado.updated_at ?? undefined);
      }
    }
  }

  // ─── Insert linha a linha com desfecho individual ─────────────────────────
  let imported = 0;
  let skippedDuplicates = 0;
  // #5296 — separados dos pulados: quem já existia e GANHOU etiqueta não é
  // "pulado", e o resumo precisa dizer quantos foram e quantas etiquetas.
  let taggedExisting = 0;
  let tagsAdded = 0;
  // #6227 — quem ENTROU na lista desta leva (ganhou a etiqueta da leva agora).
  let entraramNaLista = 0;

  for (const { linha, contato } of candidatos) {
    const phone = contato.phone_number as string | undefined;
    const email = contato.email as string | undefined;
    const tags = (contato.tags as string[] | undefined) ?? [];
    // Só contatos existentes ou gravados com sucesso reservam identificadores.
    // Cada repetição chega aqui para ter desfecho; uma linha inválida ou que
    // falhou no insert não pode descartar outra válida do mesmo arquivo.
    if (
      (phone && phoneLookupVariants(phone).some((v) => existentes.has(`tel:${v}`))) ||
      (email && existentes.has(`email:${email.toLowerCase()}`))
    ) {
      if (!acrescentarEtiquetas) {
        skippedDuplicates += 1;
        continue;
      }
      // Qual ficha recebe a etiqueta: a MESMA precedência da detecção acima —
      // telefone antes de e-mail. Telefone que é EXTRA de outra ficha resolve
      // para o dono dela, e não para um contato que não existe.
      const idExistente =
        (phone
          ? phoneLookupVariants(phone)
              .map((v) => idsPorTelefone.get(v))
              .find((id): id is string => typeof id === "string" && id !== "")
          : undefined) ??
        (email ? idsPorEmail.get(email.toLowerCase()) : undefined) ??
        null;
      const tagsAtuais = idExistente === null ? undefined : tagsPorContato.get(idExistente);
      if (idExistente === null || tagsAtuais === undefined) {
        // Sem a ficha em mãos não há como somar sem arriscar sobrescrever: o
        // desfecho seguro é o de sempre, pular. Nunca se grava no escuro.
        skippedDuplicates += 1;
        continue;
      }
      const resultado = await acrescentarEtiquetasAoContato(supabase, {
        organizationId: orgId,
        contatoId: idExistente,
        tagsAtuais,
        atualizadoEm: versaoPorContato.get(idExistente),
        etiquetas: tags,
        requestId,
        semPessoal: authz.via === "token",
      });
      if (resultado.tipo === "acrescentado") {
        taggedExisting += 1;
        tagsAdded += resultado.adicionadas;
        // #6227 — entrou na lista se a etiqueta da leva era NOVA para a ficha:
        // quem já a tinha recebeu outra etiqueta qualquer, e continua na lista
        // que já estava — não "entrou" agora. Por isso a repetição da MESMA
        // planilha conta zero: a etiqueta da leva já estava em todas.
        if (etiquetaDaLeva !== null && !tagsAtuais.includes(etiquetaDaLeva)) entraramNaLista += 1;
        // A repetição da MESMA linha na planilha (ou outra linha do mesmo
        // contato) não pode recontar a etiqueta que este lote acabou de somar.
        // O cache recebe o que ficou gravado (inclusive depois de uma
        // releitura por concorrência) e a versão nova, para a próxima linha
        // da planilha não sair com a versão antiga.
        tagsPorContato.set(idExistente, resultado.tags);
        versaoPorContato.set(idExistente, resultado.atualizadoEm);
        continue;
      }
      if (resultado.tipo === "falhou") {
        errors.push({ linha, motivo: resultado.motivo });
        continue;
      }
      // "sem novidade": já tinha todas as etiquetas da planilha.
      skippedDuplicates += 1;
      continue;
    }

    const insertRow: Record<string, unknown> = {
      organization_id: orgId,
      created_by_user_id: authz.actor.type === "user" ? authz.actor.id : null,
      name: contato.name ?? null,
      display_name: contato.display_name ?? null,
      email: contato.email ?? null,
      phone_number: contato.phone_number ?? null,
      birthdate: contato.birthdate ?? null,
      tags,
      // Endereço (#3494): o importador lê as sete colunas e as grava — sem
      // isto, exportar e reimportar perderia o endereço em silêncio, que é
      // exatamente o defeito que o round-trip do export existe para evitar.
      zip_code: contato.zip_code ?? null,
      street: contato.street ?? null,
      number: contato.number ?? null,
      complement: contato.complement ?? null,
      district: contato.district ?? null,
      city: contato.city ?? null,
      state: contato.state ?? null,
      source: SOURCE_IMPORT_CSV,
      source_metadata: {},
      consent: {},
    };
    if (contato.cpf) {
      // LGPD: hash (dedupe) e versão cifrada nascem JUNTOS — o CHECK
      // `contacts_cpf_consistency` recusa a linha se só um dos dois existir
      // (#2522). Sem cifra disponível a linha segue SEM CPF, em vez de voltar
      // em `errors` e parar a reimportação inteira.
      Object.assign(insertRow, await camposCpfParaGravar(supabase, contato.cpf as string, perfil.documento));
    }

    const { data: criado, error: insErr } = await supabase
      .from("contacts")
      .insert(insertRow)
      .select("id, display_name, phone_number")
      .single();

    if (insErr) {
      // Conflito de corrida com os índices únicos = duplicado, não erro.
      if (insErr.code === "23505") {
        skippedDuplicates += 1;
        continue;
      }
      errors.push({ linha, motivo: insErr.message });
      continue;
    }

    imported += 1;
    const idCriado = (criado as { id: string }).id;
    // #6227 — o contato novo nasce com a etiqueta da leva (o insert acima a
    // põe primeira na coluna `tags`): ele entrou na lista agora.
    if (etiquetaDaLeva !== null) entraramNaLista += 1;
    if (phone) existentes.add(`tel:${phone}`);
    if (email) existentes.add(`email:${email.toLowerCase()}`);
    // #6221 — as linhas seguintes DESTE lote precisam do id e das etiquetas de
    // partida da ficha recém-criada, como o próximo lote as leria do banco.
    if (acrescentarEtiquetas) {
      if (phone) idsPorTelefone.set(phone, idCriado);
      if (email) idsPorEmail.set(email.toLowerCase(), idCriado);
      tagsPorContato.set(idCriado, tags);
    }

    // ── CRIAR CONTATO ABRE CONVERSA? AQUI, NÃO (#3718) ─────────────────────
    //
    // A criação unitária abre a conversa do contato novo; esta porta não abre, e
    // isso é REGRA, não esquecimento. A decisão é uma só e mora em
    // `lib/contacts/conversa-ao-criar.ts` — as duas portas chamam a MESMA
    // função e só declaram qual porta são; aqui o desfecho é `porta_nao_abre`.
    //
    // O preço, medido: o arquivo aceita até `CSV_MAX_DATA_ROWS` (500) contatos.
    // Abrir conversa para todos seria, por linha, `sessaoProntaParaEnvio` (1–2
    // SELECT em `channel_sessions`) + RPC `fn_service_begin` (advisory lock +
    // SELECT em `contacts` + SELECT … FOR NO KEY UPDATE em `conversations` +
    // SELECT em `channel_sessions` + INSERT em `conversations`) — ~2.500
    // statements neste request, que já faz 500 INSERTs e 500 `emit_event`. E o
    // que sobra não é o custo: é a caixa de entrada com 500 conversas `open`
    // que ninguém pediu e ninguém vai atender.
    //
    // A chamada é por linha de propósito (uma porta, um lugar para a regra), mas
    // ela responde ANTES de qualquer leitura: zero consulta ao banco por este
    // caminho, medido em `./route.test.ts`.
    await abrirConversaDoContatoNovo(supabase, {
      porta: "importacao_csv",
      organizationId: orgId,
      contactId: idCriado,
      phoneNumber: phone ?? null,
      requestId,
    });

    // Mesmo evento do create unitário — quem consome `contact.created`
    // (workers, métricas) trata importado e manual igual.
    await supabase
      .rpc("emit_event", {
        p_event_type: "contact.created",
        p_entity_kind: "contact",
        p_entity_id: idCriado,
        p_payload: {
          source: SOURCE_IMPORT_CSV,
          has_email: !!contato.email,
          has_phone: !!contato.phone_number,
          has_cpf: !!contato.cpf,
        },
        p_metadata: { request_id: requestId, actor_type: "user" },
        p_organization_id: orgId,
      })
      .then(({ error }) => {
        if (error) console.error("[contacts.import] emit_event failed", error.message);
      });
  }

  await audit({
    action: "contacts.imported",
    actorUserId: authz.actor.type === "user" ? authz.actor.id : null,
    actorApiTokenId: authz.apiTokenId ?? null,
    organizationId: orgId,
    resourceType: "contact",
    resourceId: null,
    requestId,
    metadata: {
      actor_type: "user",
      total_linhas: dataRows.length,
      imported,
      skipped_duplicates: skippedDuplicates,
      ...(acrescentarEtiquetas
        ? { tagged_existing: taggedExisting, tags_added: tagsAdded }
        : {}),
      ...(etiquetaDaLeva !== null ? { entraram_na_lista: entraramNaLista } : {}),
      erros: errors.length,
    },
  });

  const resumo: ImportSummary = {
    total_linhas: dataRows.length,
    imported,
    skipped_duplicates: skippedDuplicates,
    ...(acrescentarEtiquetas ? { tagged_existing: taggedExisting, tags_added: tagsAdded } : {}),
    ...(etiquetaDaLeva !== null ? { entraram_na_lista: entraramNaLista } : {}),
    errors,
  };
  return ok(resumo, { requestId });
}

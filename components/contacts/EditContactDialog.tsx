"use client";
import { useEffect, useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { useActiveOrg } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { roleAtLeast } from "@/lib/auth/types";
import { PhoneInput } from "@/components/ui/phone-input";
import { usePaisPadraoDoTelefone } from "@/hooks/contacts/PaisDoTelefoneProvider";
import { PAIS_PADRAO, perfilDoPais } from "@/lib/legal/perfil-do-pais";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { normalizarTags } from "@/lib/contacts/tag-normalizada";
import {
  CAMPOS_DO_ENDERECO,
  type EnderecoDoContato,
} from "@/lib/contacts/endereco-por-cep";
import { camposQueMudaram, mensagemDaRecusa, recusasDePadrao } from "@/lib/leads/padrao-do-campo";
import {
  contactPatchSchemaDoPais,
  CONTACT_TIPOS,
  type ContactPatch,
  type ContactType,
} from "@/lib/schemas/contacts";
import { useUpdateContact } from "@/hooks/contacts/useUpdateContact";
import { useContactTagVocabulary } from "@/hooks/contacts/useContactTagVocabulary";
import { CustomFieldsEditor, type CustomFieldDef } from "@/components/contacts/CustomFieldsEditor";
import { CamposDeEndereco } from "@/components/contacts/CamposDeEndereco";
import { ComoCriarCamposDoContato } from "@/components/contacts/ComoCriarCamposDoContato";
import type { Pipeline } from "@/lib/kanban/types";

import { EtiquetasDoContato } from "@/components/contacts/EtiquetasDoContato";
import { useDefinirCorDaEtiqueta } from "@/hooks/tags/useDefinirCorDaEtiqueta";
import type { Contact } from "@/lib/types/contacts";
import { phoneForDisplay } from "@/lib/channels/phone-variants";
import { ehIdentificadorTecnico } from "@/lib/contacts/rotulo-do-contato";

interface FormShape {
  name?: string;
  email?: string;
  phone_number?: string;
  /** `AAAA-MM-DD` — a MESMA forma de `contactPatchSchema` e da coluna do banco. */
  birthdate?: string;
  /**
   * O documento do titular (CPF no Brasil). Abre SEMPRE vazio: o número gravado
   * não vem para a tela (só `cpf_available`). Vazio = não mexe; preenchido =
   * substitui, pelo mesmo PATCH e pela mesma régua do país do cadastro.
   */
  cpf?: string;
  // Endereço (issue 3494)
  zip_code?: string;
  street?: string;
  number?: string;
  complement?: string;
  district?: string;
  city?: string;
  state?: string;
  /**
   * Issue 3005: o papel do contato. O `Select` abaixo grava aqui; o valor sai
   * no PATCH como `contact_type` — é o único caminho de escrita do tipo pela ficha.
   */
  contact_type?: ContactType;
  /** As etiquetas do contato — o seletor com autocompletar grava esta lista. */
  tags?: string[];
  custom_fields?: Record<string, unknown>;
}

/** O rótulo de cada tipo, na língua da tela — a chave é o valor da coluna. */
const ROTULO_DO_TIPO: Record<ContactType, string> = {
  cliente: "Cliente",
  fornecedor: "Fornecedor",
};

interface Props {
  contact: Contact;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  /** Definições vindas de `crm_pipelines.settings.fields[]`. Vazio = a seção some. */
  customFieldDefs?: CustomFieldDef[];
  /**
   * As definições vieram de TODOS os funis, não só do padrão (issue #4929 —
   * a lista de contatos não tem funil). Muda só a frase da seção, que sem isto
   * diria "funil padrão" sobre campos que vieram de outro funil.
   */
  camposDeTodosOsFunis?: boolean;
  /**
   * O funil padrão de onde `customFieldDefs` SAIU — presente só quando a leitura
   * terminou (#4744). Com ele e nenhum campo, o administrador vê onde criar.
   *
   * ⚠️ NÃO É `customFieldDefs.length === 0`. A lista de contatos abre este mesmo
   * diálogo sem funil único (passa a união dos funis, #4929, e `[]` enquanto a
   * leitura corre), e a ficha passa `[]` enquanto a leitura ainda corre: nos dois
   * casos "vazio" não quer dizer "a empresa não tem campo", e a dica diria isso a
   * quem já tem.
   */
  funilDosCampos?: Pick<Pipeline, "name"> | null;
  /** Etiquetas já usadas na organização (`useContactTagVocabulary`). */
  vocabulario?: readonly string[] | null;
  /** `pipelines.settings.canonical_tags` do funil padrão. */
  canonicalTags?: readonly string[] | null;
}

export function EditContactDialog({
  contact,
  open,
  onOpenChange,
  customFieldDefs = [],
  camposDeTodosOsFunis = false,
  funilDosCampos,
  vocabulario,
  canonicalTags,
}: Props) {
  const t = useT();
  const org = useActiveOrg();
  const perfil = perfilDoPais(org?.country);
  const update = useUpdateContact(contact.id);
  const paisDoTelefone = usePaisPadraoDoTelefone();
  const [telefoneInvalido, setTelefoneInvalido] = useState(false);
  const { definirCor } = useDefinirCorDaEtiqueta();
  // A cor da etiqueta é VOCABULÁRIO, não da linha: quem a escreve passa por
  // `POST /api/v1/tags/vocabulario`, que exige manager + MFA. Para os outros
  // papéis a paleta nem chega ao campo — a régua é "a tela não oferece o que a
  // escrita recusa" (#2718), a MESMA do `SeletorDeCorDaEtiqueta`.
  const podeDefinirCor = roleAtLeast(org?.role, "manager");
  // Criar campo é `updatePipelineConfig`, que recusa abaixo de admin: a dica de
  // onde criar só aparece para quem consegue criar (#4744, mesma régua do #2718).
  const podeCriarCampos = roleAtLeast(org?.role, "admin");
  const [serverError, setServerError] = useState<string | null>(null);

  const form = useForm<FormShape>({
    // `onTouched`: o erro do documento nasce quando a pessoa SAI do campo, como
    // no cadastro (#3496). Nenhum outro campo tem `validate`, então nada muda
    // para eles.
    mode: "onTouched",
    defaultValues: {
      name: contact.name ?? "",
      email: contact.email ?? "",
      phone_number: contact.phone_number ? phoneForDisplay(contact.phone_number) : "",
      birthdate: contact.birthdate ?? "",
      cpf: "",
      zip_code: contact.zip_code ?? "",
      street: contact.street ?? "",
      number: contact.number ?? "",
      complement: contact.complement ?? "",
      district: contact.district ?? "",
      city: contact.city ?? "",
      state: contact.state ?? "",
      // O tipo vem da COLUNA; ausente (cache antigo) cai no default do banco,
      // que é 'cliente' — a mesma leitura do selo do painel.
      contact_type: contact.contact_type ?? "cliente",
      tags: contact.tags,
      custom_fields: contact.custom_fields ?? {},
    },
  });

  const customFields = useWatch({ control: form.control, name: "custom_fields" });
  // Documento inválido impede salvar, como no cadastro (#3496): o aviso no campo
  // e o botão desabilitado são o mesmo erro dito duas vezes.
  const cpfError = form.formState.errors.cpf;
  const tags = useWatch({ control: form.control, name: "tags" }) ?? [];
  // Sem nome no cadastro, a ficha chama a pessoa pelo nome da agenda ou do
  // perfil do WhatsApp e o campo abre vazio: parecia formulário que não carregou.
  // Os nomes são OFERECIDOS, nunca preenchidos sozinhos — o da agenda é só da
  // equipe (PR #2439), e gravá-lo em `name` o levaria às mensagens.
  const nomeDigitado = useWatch({ control: form.control, name: "name" }) ?? "";
  const nomesDoCanal =
    contact.name?.trim() || nomeDigitado.trim()
      ? []
      : [
          { origem: "agenda", rotulo: t("Nome na agenda do celular"), valor: contact.address_book_name },
          { origem: "whatsapp", rotulo: `${t("Nome")} · WhatsApp`, valor: contact.display_name },
        ].flatMap(({ valor, ...resto }) => {
          const nome = valor?.trim() ?? "";
          return nome && !ehIdentificadorTecnico(nome) ? [{ ...resto, nome }] : [];
        });
  // O valor do `Select` de tipo. `useWatch` (e não `form.watch`) para o
  // componente re-renderizar quando o tipo muda — o gatilho do Radix lê daqui.
  const tipoDeContato = useWatch({ control: form.control, name: "contact_type" }) ?? "cliente";
  // Os sete campos do endereço como UM objeto — é o que `CamposDeEndereco` lê.
  // `useWatch` com a lista (e não `form.watch`) para o componente re-renderizar
  // quando o CEP preenche: `setValue` não redesenha sozinho quem lê o formulário
  // por referência.
  const [zipCode, street, number, complement, district, city, state] =
    useWatch({ control: form.control, name: CAMPOS_DO_ENDERECO }) ?? [];
  const endereco: EnderecoDoContato = {
    zip_code: zipCode ?? "",
    street: street ?? "",
    number: number ?? "",
    complement: complement ?? "",
    district: district ?? "",
    city: city ?? "",
    state: state ?? "",
  };

  // A etiqueta que o texto AINDA digitado no campo de etiquetas viraria — o
  // campo avisa pelo `onPendente`, e o `Salvar` inclui isto no payload. Sem
  // isso, quem digita e salva sem Enter perde o texto em silêncio (defeito
  // medido na tela do PR #2831).
  const [etiquetaPendente, setEtiquetaPendente] = useState<string | null>(null);
  // O TEXTO DIGITADO no campo de etiquetas, e a pergunta que ele dispara ao
  // MESMO vocabulário do Inbox (issue #3144): `GET /api/v1/contact-tags?busca=`
  // cai na RPC do vocabulário curado, que enxerga a etiqueta de Configurações →
  // Tags que nenhum contato usa ainda, a que só vive em `crm_leads`/`conversas`,
  // a que só existe como `add_tag` de uma regra e a que passou do teto de 200 da
  // lista em uso. Sem ela, quem digita "diam" na ficha não recebe "cliente
  // diamante" e digita o nome inteiro — ou uma variante dele.
  const [buscaDeEtiqueta, setBuscaDeEtiqueta] = useState("");
  const buscaNoVocabulario = useContactTagVocabulary(
    org?.orgId ?? null,
    buscaDeEtiqueta.trim(),
  );
  // A falha da leitura de sugestões vira a frase do Inbox dentro do campo:
  // silêncio ali leria como "não há etiquetas", e é justamente aí que a pessoa
  // digita a variante que o seletor existe para evitar.
  const erroNoVocabulario = buscaNoVocabulario.isError;

  useEffect(() => {
    if (open) {
      form.reset({
        name: contact.name ?? "",
        email: contact.email ?? "",
        phone_number: contact.phone_number ? phoneForDisplay(contact.phone_number) : "",
        birthdate: contact.birthdate ?? "",
        cpf: "",
        zip_code: contact.zip_code ?? "",
        street: contact.street ?? "",
        number: contact.number ?? "",
        complement: contact.complement ?? "",
        district: contact.district ?? "",
        city: contact.city ?? "",
        state: contact.state ?? "",
        contact_type: contact.contact_type ?? "cliente",
        tags: contact.tags,
        custom_fields: contact.custom_fields ?? {},
      });
    }
  }, [open, contact, form]);

  // Na ficha o diálogo fica MONTADO entre aberturas, e o pendente também:
  // fechar por qualquer caminho o descarta, senão o texto de uma edição
  // cancelada entra no próximo Salvar, e um chip removido volta sozinho.
  function mudarAbertura(v: boolean) {
    if (!v) {
      setEtiquetaPendente(null);
      // A busca é do campo, não do contato: fechar não pode deixar a lista
      // filtrada pelo texto da edição cancelada.
      setBuscaDeEtiqueta("");
    }
    onOpenChange(v);
  }

  async function onSubmit(values: FormShape) {
    setServerError(null);
    // Telefone digitado que não fecha como número não pode virar "sem telefone": o campo emite
    // vazio, e salvar assim descartaria o que a pessoa escreveu sem avisar.
    if (telefoneInvalido) {
      setServerError(t("Telefone inválido: confira o país, o DDD e o número."));
      return;
    }

    // ── O PADRÃO (#2730) ──────────────────────────────────────────────────
    //
    // A MESMA régua do servidor, mais um portão aqui: o `CustomFieldsEditor`
    // já avisa conforme se digita, mas o submit é o último degrau antes do 422
    // da API — e a frase que aparece é a DO CAMPO (`mensagem_padrao`), não
    // "dados inválidos". Sem `padrao` a lista vem vazia: o campo livre segue
    // livre, byte a byte, e nada disto acontece.
    //
    // ⚠️ Julga o DIFF, não o mapa que o formulário carrega (#2814). O
    // `CustomFieldsEditor` devolve o `custom_fields` INTEIRO a cada tecla — o
    // campo escondido por `mostrar_quando` viaja junto com o valor que ele já
    // tinha — e o portão recusava a gravação por um campo que a pessoa nem
    // tocou: trocar só o nome devolvia o erro de `idades`. Mesma conta do
    // servidor (`camposQueMudaram` → `camposAlterados`), mesmo estado anterior
    // (o contato que o diálogo recebeu para abrir).
    const recusas = recusasDePadrao(
      customFieldDefs,
      camposQueMudaram(values.custom_fields, contact.custom_fields),
    );
    if (recusas.length > 0) {
      setServerError(mensagemDaRecusa(recusas[0]!, t));
      return;
    }

    // O texto que ficou NO CAMPO sem Enter não pode sumir ao salvar (defeito
    // medido na tela do PR #2831): quem digita "cliente diamante", ou uma
    // etiqueta que já existe, e clica em Salvar espera a etiqueta gravada. O
    // campo já resolveu o pendente pela MESMA régua do Enter — reusa a grafia
    // existente, ou cria a nova — e ela entra no payload aqui.
    // A MESMA normalização da API (lib/contacts/tag-normalizada): o que a ficha
    // grava é o que o filtro `?tag=` casa (issue #1224).
    const tags = normalizarTags([
      ...(values.tags ?? []),
      ...(etiquetaPendente ? [etiquetaPendente] : []),
    ]);

    const payload: Record<string, unknown> = {};
    if (values.name?.trim()) payload.name = values.name.trim();
    if (values.email?.trim()) payload.email = values.email.trim();
    if (values.phone_number?.trim()) payload.phone_number = values.phone_number.trim();
    // Igual aos campos de cima: só manda quando há data. O `type="date"` devolve
    // `AAAA-MM-DD` (a forma que `contactPatchSchema` e a coluna `birthdate` já
    // exigem), então o diálogo não normaliza nada — o que se digita é o que se
    // grava, e a ficha recarregada mostra a MESMA string.
    if (values.birthdate?.trim()) payload.birthdate = values.birthdate.trim();
    // O documento só entra quando foi digitado: o campo abre vazio porque o
    // número gravado não vem para a tela, e vazio quer dizer "não mexer".
    if (values.cpf?.trim()) payload.cpf = values.cpf.trim();
    // Endereço (issue 3494): manda o que foi preenchido e `null` no campo que a
    // ficha tinha e foi esvaziado — sem isso, apagar só o Complemento e salvar
    // deixava o valor antigo no banco (medido na prova pela tela do #3670).
    for (const campo of CAMPOS_DO_ENDERECO) {
      const valor = values[campo]?.trim();
      if (valor) payload[campo] = valor;
      else if (contact[campo]) payload[campo] = null;
    }
    // O TIPO (issue 3005): sempre no payload, porque é ele que o `Select`
    // acabou de mostrar — quem abriu a ficha como cliente e salvou continua
    // cliente; quem trocou para fornecedor grava fornecedor.
    payload.contact_type = values.contact_type ?? "cliente";
    payload.tags = tags;
    // Sempre no payload, mesmo vazio: o PATCH SUBSTITUI, e é assim que apagar um
    // campo pela tela chega ao banco.
    payload.custom_fields = values.custom_fields ?? {};

    // A MESMA régua do servidor (a rota usa `contactPatchSchemaDoPais`): a
    // tela não pode recusar, com exemplo brasileiro, o que lá passaria.
    const parsed = contactPatchSchemaDoPais(perfil, paisDoTelefone).safeParse(payload);
    if (!parsed.success) {
      setServerError(parsed.error.issues[0]?.message ?? t("Dados inválidos"));
      return;
    }
    try {
      await update.mutateAsync(parsed.data as ContactPatch);
      toast.success(t("Contato atualizado"));
      mudarAbertura(false);
    } catch {
      // hook handles toast
    }
  }

  return (
    <Dialog open={open} onOpenChange={mudarAbertura}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Editar contato")}</DialogTitle>
          <DialogDescription>{t("Atualize os dados deste contato.")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ec-name">{t("Nome")}</Label>
            <Input id="ec-name" {...form.register("name")} />
            {nomesDoCanal.length > 0 && (
              <div className="space-y-1 text-xs text-muted-foreground">
                <p>{t("Este contato ainda não tem nome no cadastro.")}</p>
                {nomesDoCanal.map(({ origem, rotulo, nome }) => (
                  <div key={origem} className="flex flex-wrap items-center gap-x-2">
                    <span className="break-all">
                      {rotulo}: {nome}
                    </span>
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0 text-xs"
                      aria-label={`${t("Usar este nome")}: ${nome}`}
                      disabled={update.isPending}
                      onClick={() => form.setValue("name", nome, { shouldDirty: true })}
                    >
                      {t("Usar este nome")}
                    </Button>
                  </div>
                ))}
                {nomesDoCanal.some((n) => n.origem === "agenda") && (
                  <p>{t("Só a equipe vê o nome da agenda. Ao salvá-lo como nome, ele pode aparecer em mensagens.")}</p>
                )}
              </div>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="ec-email">{t("Email")}</Label>
            <Input id="ec-email" type="email" {...form.register("email")} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ec-phone">{t("Telefone")}</Label>
            <Controller
              control={form.control}
              name="phone_number"
              render={({ field }) => (
                <PhoneInput
                  id="ec-phone"
                  defaultCountry={paisDoTelefone}
                  value={field.value ?? ""}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  onInvalidChange={setTelefoneInvalido}
                />
              )}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ec-birthdate">{t("Data de nascimento")}</Label>
            <Input id="ec-birthdate" type="date" {...form.register("birthdate")} />
          </div>
          <div className="space-y-2">
            {/* O documento do PAÍS da organização, com a régua do cadastro. O
                número gravado não vem para a tela, então o campo abre vazio e a
                dica diz se já há um: preencher troca, deixar vazio mantém. */}
            <Label htmlFor="ec-cpf">{perfil.documento.rotulo}</Label>
            <Input
              id="ec-cpf"
              placeholder={perfil.documento.exemplo}
              aria-invalid={cpfError ? true : undefined}
              aria-describedby={cpfError ? "ec-cpf-erro" : "ec-cpf-dica"}
              {...form.register("cpf", {
                validate: (valor) => {
                  const texto = (valor ?? "").trim();
                  if (texto.length === 0) return true;
                  return perfil.documento.valida(texto) || perfil.documento.mensagemInvalido;
                },
              })}
            />
            {cpfError ? (
              <p id="ec-cpf-erro" role="alert" className="text-sm text-error-fg">
                {cpfError.message}
              </p>
            ) : (
              <p id="ec-cpf-dica" className="text-xs text-muted-foreground">
                {contact.cpf_available
                  ? t("Já cadastrado. Preencha só para trocar.")
                  : t("Opcional.")}
              </p>
            )}
          </div>
          {/* Endereço (issue 3494) — os MESMOS campos do cadastro, com o CEP
              preenchendo logradouro/bairro/cidade/UF (#3494, fatia 2). */}
          <CamposDeEndereco
            idPrefix="ec"
            valores={endereco}
            onCampo={(campo, valor) => form.setValue(campo, valor, { shouldDirty: true })}
            consultarCep={perfil.codigo === PAIS_PADRAO}
            disabled={update.isPending}
          />
          {/*
            O TIPO DE CONTATO (issue 3005, fatia 1). Não é campo de formulário
            comum (`form.register`): o `Select` do Radix devolve o valor pelo
            `onValueChange`, e é ele que grava no form. Cliente é o padrão que o
            BANCO já aplica (migration 0763) — o seletor abre mostrando o que a
            coluna diz, e a troca para Fornecedor sai no PATCH.
          */}
          <div className="space-y-2">
            <Label htmlFor="ec-contact-type">{t("Tipo de contato")}</Label>
            <Select
              value={tipoDeContato}
              onValueChange={(proximo) =>
                form.setValue("contact_type", proximo as ContactType, { shouldDirty: true })
              }
              disabled={update.isPending}
            >
              <SelectTrigger id="ec-contact-type" aria-label={t("Tipo de contato")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CONTACT_TIPOS.map((tipo) => (
                  <SelectItem key={tipo} value={tipo}>
                    {t(ROTULO_DO_TIPO[tipo])}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("Fornecedor conversa normalmente — o tipo muda o painel, não o envio.")}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ec-tags">{t("Tags")}</Label>
            <EtiquetasDoContato
              inputId="ec-tags"
              value={tags}
              onPendente={setEtiquetaPendente}
              onChange={(next) => form.setValue("tags", next, { shouldDirty: true })}
              vocabulario={vocabulario}
              canonicalTags={canonicalTags}
              disabled={update.isPending}
              onDefinirCor={
                podeDefinirCor ? (tag, cor) => void definirCor(tag, cor) : undefined
              }
              encontradas={buscaNoVocabulario.data}
              onDigitar={setBuscaDeEtiqueta}
              erroNoVocabulario={erroNoVocabulario}
            />
          </div>
          {customFieldDefs.length > 0 ? (
            <div className="space-y-3 rounded-md border border-border p-3">
              <div>
                <h3 className="text-sm font-medium">{t("Campos personalizados")}</h3>
                <p className="text-xs text-muted-foreground">
                  {camposDeTodosOsFunis
                    ? t("Campos personalizados definidos nos funis da organização.")
                    : t("Campos definidos no funil padrão da organização.")}
                </p>
              </div>
              <CustomFieldsEditor
                fields={customFieldDefs}
                mode="contact"
                value={customFields ?? {}}
                onChange={(next) => form.setValue("custom_fields", next, { shouldDirty: true })}
              />
            </div>
          ) : (
            podeCriarCampos &&
            funilDosCampos && <ComoCriarCamposDoContato nomeDoFunil={funilDosCampos.name} />
          )}
          {serverError && (
            <p role="alert" className="text-sm text-error-fg">
              {serverError}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => mudarAbertura(false)}
              disabled={update.isPending}
            >
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={update.isPending || Boolean(cpfError)}>
              {update.isPending ? t("Salvando…") : t("Salvar")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

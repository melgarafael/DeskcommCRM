"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { z } from "zod";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  atualizarConexao,
  conexoesExternasQueryKey,
  criarConexao,
  testarConexao,
  type ConexaoExternaRow,
} from "@/hooks/external-db/useConexoesExternas";
import { useT } from "@/hooks/i18n/useT";
import { LIMITE_FILTROS, LIMITE_LINHAS, LIMITE_RESPOSTA_BYTES } from "@/lib/external-db/limites";
import { lerEnderecoDaLoja, urlDaLoja } from "@/lib/external-db/loja-woocommerce";
import {
  MENSAGEM_CHAVE_DA_LOJA,
  MENSAGEM_ENDERECO_DA_LOJA,
  problemaDaChave,
  SERVICE_NAME_ORACLE,
} from "@/lib/external-db/schemas";

import { ComoCriarAcesso } from "./ComoCriarAcesso";
import { CamposDaChave, EscolhaDoCaminho, type CaminhoDaLoja } from "./LigarPelaLoja";

const MODOS_TLS = [
  { valor: "require", rotulo: "Obrigatório (padrão)" },
  { valor: "verify-full", rotulo: "Verificar certificado e host" },
  { valor: "verify-ca", rotulo: "Verificar certificado" },
  { valor: "prefer", rotulo: "Preferir TLS" },
  { valor: "disable", rotulo: "Sem TLS (rede local confiável)" },
] as const;

/** "nenhum" é só da tela: vira `null` nos dois campos ao salvar. */
const IDENTIFICADORES = [
  { valor: "nenhum", rotulo: "Não configurado" },
  { valor: "phone", rotulo: "Telefone do cliente" },
  { valor: "email", rotulo: "E-mail do cliente" },
] as const;
type Identificador = (typeof IDENTIFICADORES)[number]["valor"];

/** Os motores que a API aceita criar. O nome do motor é nome próprio: não passa por `t()`. */
const MOTORES = [
  { valor: "postgres", rotulo: "PostgreSQL", porta: 5432 },
  { valor: "mysql", rotulo: "MySQL", porta: 3306 },
  { valor: "oracle", rotulo: "Oracle", porta: 1521 },
] as const;
/** Os bancos da lista e a loja ligada pela chave da API, que não é banco. */
type Motor = (typeof MOTORES)[number]["valor"] | "woocommerce_api";
/** A opção da lista que abre a escolha do caminho (banco do site ou chave da loja). */
const LOJA = "loja-woocommerce";

/** O tamanho da resposta é gravado em bytes, mas a tela fala em KB. */
const KB = 1024;
const KB_MIN = Math.ceil(LIMITE_RESPOSTA_BYTES.minimo / KB);
const KB_MAX = Math.floor(LIMITE_RESPOSTA_BYTES.maximo / KB);

const schema = z.object({
  label: z.string().trim().min(1, "Obrigatório").max(80),
  host: z.string().trim().min(1, "Obrigatório").max(255),
  port: z.coerce.number().int().min(1, "Porta inválida").max(65535, "Porta inválida"),
  database_name: z.string().trim().min(1, "Obrigatório").max(128),
  username: z.string().trim().min(1, "Obrigatório").max(128),
  password: z.string().max(2048),
  max_rows: z.coerce
    .number()
    .int()
    .min(LIMITE_LINHAS.minimo, "Fora do limite permitido")
    .max(LIMITE_LINHAS.maximo, "Fora do limite permitido"),
  max_filters: z.coerce
    .number()
    .int()
    .min(LIMITE_FILTROS.minimo, "Fora do limite permitido")
    .max(LIMITE_FILTROS.maximo, "Fora do limite permitido"),
  max_response_kb: z.coerce
    .number()
    .int()
    .min(KB_MIN, "Fora do limite permitido")
    .max(KB_MAX, "Fora do limite permitido"),
  customer_key_column: z.string().trim().max(128),
});

interface Props {
  open: boolean;
  onOpenChange: (aberto: boolean) => void;
  /** Presente = editar; ausente = criar. */
  conexao?: ConexaoExternaRow | null;
}

/**
 * O componente é MONTADO a cada abertura (o pai o renderiza condicionalmente),
 * então os `useState` abaixo já nascem com os valores certos — sem `useEffect`
 * sincronizando estado, que causaria render em cascata e é o anti-padrão que o
 * lint do repo acusa.
 */
export function FormularioDeConexao({ open, onOpenChange, conexao }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const router = useRouter();
  const editando = Boolean(conexao);

  const [label, setLabel] = useState(conexao?.label ?? "");
  const [host, setHost] = useState(conexao?.host ?? "");
  const [dbType, setDbType] = useState<Motor>(conexao?.db_type ?? "postgres");
  const [loja, setLoja] = useState(conexao?.db_type === "woocommerce_api");
  const pelaChave = dbType === "woocommerce_api";
  const [enderecoDaLoja, setEnderecoDaLoja] = useState(
    conexao?.db_type === "woocommerce_api" ? urlDaLoja(conexao) : "",
  );
  const [chaveDaLoja, setChaveDaLoja] = useState("");
  const [segredoDaLoja, setSegredoDaLoja] = useState("");
  const [port, setPort] = useState(
    String(conexao?.port ?? (MOTORES.find((m) => m.valor === (conexao?.db_type ?? "postgres"))?.porta ?? 5432)),
  );
  const [database, setDatabase] = useState(conexao?.database_name ?? "");
  const [username, setUsername] = useState(conexao?.username ?? "");
  // A senha nunca vem do servidor: ela não sai de lá. Em branco ao editar =
  // manter a guardada; vazia é recusada na criação.
  const [password, setPassword] = useState("");
  const [sslMode, setSslMode] = useState<string>(conexao?.ssl_mode ?? "require");
  const [enabled, setEnabled] = useState(conexao?.enabled ?? true);
  const [maxRows, setMaxRows] = useState(String(conexao?.max_rows ?? LIMITE_LINHAS.padrao));
  const [maxFilters, setMaxFilters] = useState(String(conexao?.max_filters ?? LIMITE_FILTROS.padrao));
  const [maxResponseKb, setMaxResponseKb] = useState(
    String(Math.round((conexao?.max_response_bytes ?? LIMITE_RESPOSTA_BYTES.padrao) / KB)),
  );
  const [identificador, setIdentificador] = useState<Identificador>(
    conexao?.customer_key_kind ?? "nenhum",
  );
  const [colunaDoCliente, setColunaDoCliente] = useState(conexao?.customer_key_column ?? "");
  const [salvando, setSalvando] = useState(false);
  const [erros, setErros] = useState<Record<string, string | undefined>>({});

  function trocarMotor(proximo: string) {
    if (editando) return;
    setErros({});
    setLoja(proximo === LOJA);
    // A chave é o caminho que não depende da hospedagem: vem marcada.
    if (proximo === LOJA) setDbType("woocommerce_api");
    else escolherBanco(proximo);
  }

  function escolherCaminho(caminho: CaminhoDaLoja) {
    setErros({});
    if (caminho === "mysql") escolherBanco("mysql");
    else setDbType("woocommerce_api");
  }

  function escolherBanco(proximo: string) {
    const novo = MOTORES.find((m) => m.valor === proximo);
    if (!novo) return;
    setDbType(novo.valor);
    // Só sugere a porta do motor novo se a pessoa ainda não mexeu na sugerida.
    if (MOTORES.some((m) => port === String(m.porta))) setPort(String(novo.porta));
  }

  /** A loja pela chave: três campos, e o teste já roda ao salvar. */
  async function salvarLoja() {
    const nome = label.trim();
    const endereco = lerEnderecoDaLoja(enderecoDaLoja);
    const chave = chaveDaLoja.trim();
    const segredo = segredoDaLoja.trim();
    const manterChave = editando && !chave && !segredo;
    const errado = manterChave ? null : problemaDaChave(chave, segredo);
    if (!nome || !endereco || errado) {
      setErros({
        label: nome ? undefined : t("Obrigatório"),
        host: endereco ? undefined : t(MENSAGEM_ENDERECO_DA_LOJA),
        ...(errado ? { [errado]: t(MENSAGEM_CHAVE_DA_LOJA) } : {}),
      });
      return;
    }
    const credencial = manterChave ? {} : { username: chave, password: segredo };
    setSalvando(true);
    try {
      const salva = conexao
        ? await atualizarConexao(conexao.id, { label: nome, ...endereco, enabled, ...credencial })
        : await criarConexao({
            db_type: "woocommerce_api",
            label: nome,
            ...endereco,
            username: chave,
            password: segredo,
            ssl_mode: "verify-full",
            enabled,
            max_rows: LIMITE_LINHAS.padrao,
            max_filters: LIMITE_FILTROS.padrao,
            max_response_bytes: LIMITE_RESPOSTA_BYTES.padrao,
            customer_key_column: null,
            customer_key_kind: null,
          });
      // Desativada não é testada: a conexão recusa qualquer leitura.
      const teste = enabled ? await testarConexao(salva.id).catch(() => null) : null;
      if (teste?.ok) toast.success(t("A loja respondeu. O assistente já pode consultar os produtos."));
      else if (teste) toast.error(teste.erro ? t(teste.erro) : t("Não foi possível conectar."));
      else toast.success(editando ? t("Conexão atualizada.") : t("Conexão criada."));
      await qc.invalidateQueries({ queryKey: conexoesExternasQueryKey });
      onOpenChange(false);
      if (!editando && teste?.ok) router.push(`/app/integracao-dados/${salva.id}`);
    } catch (err) {
      showApiError(err);
    } finally {
      setSalvando(false);
    }
  }

  async function salvar(evento: React.FormEvent) {
    evento.preventDefault();
    setErros({});
    if (pelaChave) return salvarLoja();

    const parsed = schema.safeParse({
      label,
      host,
      port,
      database_name: database,
      username,
      password,
      max_rows: maxRows,
      max_filters: maxFilters,
      max_response_kb: maxResponseKb,
      customer_key_column: colunaDoCliente,
    });
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      setErros({
        label: flat.label?.[0],
        host: flat.host?.[0],
        port: flat.port?.[0],
        database_name: flat.database_name?.[0],
        username: flat.username?.[0],
        password: flat.password?.[0],
        max_rows: flat.max_rows?.[0],
        max_filters: flat.max_filters?.[0],
        max_response_kb: flat.max_response_kb?.[0],
        customer_key_column: flat.customer_key_column?.[0],
      });
      return;
    }

    if (dbType === "oracle" && !SERVICE_NAME_ORACLE.test(parsed.data.database_name)) {
      setErros({ database_name: t("O service name aceita só letras, números e . _ $ # -") });
      return;
    }

    if (identificador !== "nenhum" && parsed.data.customer_key_column.length === 0) {
      setErros({ customer_key_column: t("Informe o nome da coluna.") });
      return;
    }
    const chaveDoCliente =
      identificador === "nenhum"
        ? { customer_key_column: null, customer_key_kind: null }
        : { customer_key_column: parsed.data.customer_key_column, customer_key_kind: identificador };

    // Ao editar, senha em branco significa "manter a guardada"; ao criar, a
    // senha é obrigatória. A rota recusa o contrário — barrar aqui explica antes.
    if (!editando && parsed.data.password.length === 0) {
      setErros({ password: t("Informe a senha do banco.") });
      return;
    }

    setSalvando(true);
    let destino: string | null = null;
    try {
      if (editando && conexao) {
        await atualizarConexao(conexao.id, {
          label: parsed.data.label,
          host: parsed.data.host,
          port: parsed.data.port,
          database_name: parsed.data.database_name,
          username: parsed.data.username,
          ssl_mode: sslMode,
          enabled,
          max_rows: parsed.data.max_rows,
          max_filters: parsed.data.max_filters,
          max_response_bytes: parsed.data.max_response_kb * KB,
          ...chaveDoCliente,
          ...(parsed.data.password ? { password: parsed.data.password } : {}),
        });
        toast.success(t("Conexão atualizada."));
      } else {
        const criada = await criarConexao({
          db_type: dbType,
          label: parsed.data.label,
          host: parsed.data.host,
          port: parsed.data.port,
          database_name: parsed.data.database_name,
          username: parsed.data.username,
          password: parsed.data.password,
          ssl_mode: sslMode,
          enabled,
          max_rows: parsed.data.max_rows,
          max_filters: parsed.data.max_filters,
          max_response_bytes: parsed.data.max_response_kb * KB,
          ...chaveDoCliente,
        });
        toast.success(t("Conexão criada. Agora escolha o que o assistente pode ler."));
        destino = `/app/integracao-dados/${criada.id}?fontes=1`;
      }
      await qc.invalidateQueries({ queryKey: conexoesExternasQueryKey });
      onOpenChange(false);
      if (destino) router.push(destino);
    } catch (err) {
      showApiError(err);
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{editando ? t("Editar conexão") : t("Conectar banco de dados")}</DialogTitle>
          <DialogDescription>
            {t(
              "A senha é cifrada antes de gravar e nunca é mostrada de volta. A conexão é somente leitura e só aceita TLS por padrão.",
            )}
          </DialogDescription>
        </DialogHeader>

        {/* `min-w-0`: o DialogContent é grid, e item de grid não encolhe abaixo
            do conteúdo. Sem isto o <pre> do guia (MySQL) alarga o formulário
            além da janela e o overflow-x-auto dele nunca entra em ação. */}
        <form onSubmit={salvar} className="min-w-0 space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ext-motor">{t("Tipo de banco")}</Label>
            <Select value={loja ? LOJA : dbType} onValueChange={trocarMotor} disabled={editando}>
              <SelectTrigger id="ext-motor">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MOTORES.map((m) => (
                  <SelectItem key={m.valor} value={m.valor}>
                    {m.rotulo}
                  </SelectItem>
                ))}
                <SelectItem value={LOJA}>{t("Loja WooCommerce (WordPress)")}</SelectItem>
              </SelectContent>
            </Select>
            {loja && !editando && (
              <EscolhaDoCaminho valor={pelaChave ? "woocommerce_api" : "mysql"} onChange={escolherCaminho} />
            )}
            {editando && (
              <p className="text-xs text-muted-foreground">
                {t("O tipo de banco não muda depois de criado. Para trocar, apague a conexão e crie outra.")}
              </p>
            )}
            {dbType === "mysql" && (
              <p className="text-xs text-muted-foreground">
                {t("No MySQL, conecte com um usuário só de leitura (apenas SELECT). Se for um WordPress, crie uma view com os dados que o assistente deve ver.")}
              </p>
            )}
            <ComoCriarAcesso motor={dbType} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ext-label">{t("Nome da conexão")}</Label>
            <Input
              id="ext-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t("Ex: CRM de assinaturas")}
              maxLength={80}
            />
            {erros.label && <p className="text-xs text-destructive">{erros.label}</p>}
          </div>

          {pelaChave ? (
            <CamposDaChave
              editando={editando}
              chaveGuardada={conexao?.username ?? null}
              endereco={enderecoDaLoja}
              onEndereco={setEnderecoDaLoja}
              chave={chaveDaLoja}
              onChave={setChaveDaLoja}
              segredo={segredoDaLoja}
              onSegredo={setSegredoDaLoja}
              erros={erros}
            />
          ) : (
            <>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2 space-y-2">
              <Label htmlFor="ext-host">{t("Host")}</Label>
              <Input
                id="ext-host"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                // `meusistema.com` e não `db.exemplo.com`: a catraca de host de
                // terceiro (tests/unit/branding.test.ts) tem a categoria AMOSTRA
                // fechada, e este domínio já está declarado lá — é a MESMA amostra
                // do campo de webhook. Ensinar o formato não precisa de host novo.
                placeholder="meusistema.com"
              />
              {erros.host && <p className="text-xs text-destructive">{erros.host}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="ext-port">{t("Porta")}</Label>
              <Input
                id="ext-port"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                inputMode="numeric"
              />
              {erros.port && <p className="text-xs text-destructive">{erros.port}</p>}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ext-database">{dbType === "oracle" ? t("Service name") : t("Banco de dados")}</Label>
            <Input
              id="ext-database"
              value={database}
              onChange={(e) => setDatabase(e.target.value)}
              placeholder={t("outro_crm")}
            />
            {erros.database_name && (
              <p className="text-xs text-destructive">{erros.database_name}</p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-2">
              <Label htmlFor="ext-user">{t("Usuário")}</Label>
              <Input
                id="ext-user"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="off"
              />
              {erros.username && <p className="text-xs text-destructive">{erros.username}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="ext-password">{t("Senha")}</Label>
              <Input
                id="ext-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                placeholder={editando ? t("Guardada — preencha só para trocar") : undefined}
              />
              {erros.password && <p className="text-xs text-destructive">{erros.password}</p>}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="ext-ssl">{t("Segurança da conexão (TLS)")}</Label>
            <Select value={sslMode} onValueChange={setSslMode}>
              <SelectTrigger id="ext-ssl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODOS_TLS.map((m) => (
                  <SelectItem key={m.valor} value={m.valor}>
                    {t(m.rotulo)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
            </>
          )}

          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label htmlFor="ext-enabled">{t("Conexão ativa")}</Label>
              <p className="text-xs text-muted-foreground">
                {t("Desative para o agente parar de usar esta fonte sem apagar o cadastro.")}
              </p>
            </div>
            <Switch id="ext-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>

          {!pelaChave && (
            <>
          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t("Cliente nas conversas")}</legend>
            <p className="text-xs text-muted-foreground">
              {t(
                "Na conversa com um cliente, o assistente só lê as linhas em que esta coluna é igual ao telefone ou ao e-mail de quem está falando. Sem isso, ele consulta este banco nas conversas sem limitar ao cliente.",
              )}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="ext-key-kind">{t("O que identifica o cliente")}</Label>
                <Select value={identificador} onValueChange={(v) => setIdentificador(v as Identificador)}>
                  <SelectTrigger id="ext-key-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {IDENTIFICADORES.map((i) => (
                      <SelectItem key={i.valor} value={i.valor}>
                        {t(i.rotulo)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ext-key-column">{t("Nome da coluna")}</Label>
                <Input
                  id="ext-key-column"
                  value={colunaDoCliente}
                  onChange={(e) => setColunaDoCliente(e.target.value)}
                  disabled={identificador === "nenhum"}
                  placeholder={identificador === "email" ? "email" : "telefone"}
                  maxLength={128}
                />
                {erros.customer_key_column && (
                  <p className="text-xs text-destructive">{erros.customer_key_column}</p>
                )}
              </div>
            </div>
            {identificador === "phone" && (
              <p className="text-[11px] text-muted-foreground">
                {t("O telefone precisa estar gravado só com números, com ou sem o código do país ou o sinal + (5511999998888, 11999998888 ou +5511999998888).")}
              </p>
            )}
          </fieldset>

          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t("Limites de leitura")}</legend>
            <p className="text-xs text-muted-foreground">
              {t("Quanto o assistente e a grade podem ler desta fonte. Aumente se o seu processo precisar.")}
            </p>
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label htmlFor="ext-max-rows">{t("Linhas por consulta")}</Label>
                <Input
                  id="ext-max-rows"
                  value={maxRows}
                  onChange={(e) => setMaxRows(e.target.value)}
                  inputMode="numeric"
                />
                <p className="text-[11px] text-muted-foreground">
                  {LIMITE_LINHAS.minimo}–{LIMITE_LINHAS.maximo}
                </p>
                {erros.max_rows && <p className="text-xs text-destructive">{erros.max_rows}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="ext-max-filters">{t("Filtros por consulta")}</Label>
                <Input
                  id="ext-max-filters"
                  value={maxFilters}
                  onChange={(e) => setMaxFilters(e.target.value)}
                  inputMode="numeric"
                />
                <p className="text-[11px] text-muted-foreground">
                  {LIMITE_FILTROS.minimo}–{LIMITE_FILTROS.maximo}
                </p>
                {erros.max_filters && <p className="text-xs text-destructive">{erros.max_filters}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="ext-max-response">{t("Resposta para a IA (KB)")}</Label>
                <Input
                  id="ext-max-response"
                  value={maxResponseKb}
                  onChange={(e) => setMaxResponseKb(e.target.value)}
                  inputMode="numeric"
                />
                <p className="text-[11px] text-muted-foreground">
                  {KB_MIN}–{KB_MAX}
                </p>
                {erros.max_response_kb && (
                  <p className="text-xs text-destructive">{erros.max_response_kb}</p>
                )}
              </div>
            </div>
          </fieldset>
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={salvando}>
              {t("Cancelar")}
            </Button>
            <Button type="submit" disabled={salvando}>
              {salvando ? t("Salvando…") : t("Salvar")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

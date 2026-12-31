"use client";

import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { useMemo, useState } from "react";
import { Paginacao } from "@/components/ui/paginacao";
import { toast } from "sonner";

import {
  useApiTokens,
  useCreateApiToken,
  useRevokeApiToken,
  type CreatedApiToken,
} from "@/hooks/team/useApiTokens";
import { ESCOPO_TAREFAS_DE_TRABALHADOR } from "@/lib/api/escopos-do-token";
import { copyToClipboard } from "@/lib/clipboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useT } from "@/hooks/i18n/useT";

/**
 * `mcp:read`/`mcp:write` faltavam nesta lista, e sem eles NENHUMA ferramenta
 * MCP funciona: toda chamada volta "Token missing required scope 'mcp:read'"
 * (lib/mcp/types.ts exige um dos dois em cada tool). Como esta tela é o único
 * lugar que emite token, o "CRM operável por agentes de IA via MCP" ficava
 * inalcançável — a API sempre aceitou os escopos; só o catálogo daqui os
 * escondia.
 */
const SCOPES: { id: string; label: string }[] = [
  { id: "mcp:read", label: "Agentes de IA podem LER o CRM (MCP)" },
  { id: "mcp:write", label: "Agentes de IA podem AGIR no CRM (MCP)" },
  // O MENOR papel que escreve na agenda: `crm_book_appointment` e as irmãs cobram
  // `ai_operator`, e a tela só oferecia gerente ou administrador. Uma integração
  // que só marca horário, como a de telefonia, não precisa de nenhum dos dois.
  // O rótulo diz o poder inteiro que um token de fora alcança com `mcp:write`. As
  // escritas do Amigo e do Feegow também cobram `ai_operator`, mas pedem o contato
  // do turno do agente (`amigo_scope_denied`, `feegow_revisao`): por token, nunca.
  // O comparecimento pede ainda a caixa `agenda:attendance`.
  {
    id: "role:ai_operator",
    label:
      "Tratar o token como operador: junto de AGIR no CRM, marca, remarca, confirma e cancela compromissos na agenda, agenda e cancela retornos e põe o cliente num fluxo de retorno; com a caixa de comparecimento, registra também se o cliente compareceu (sem o poder de gerente)",
  },
  // Sem isto o token nasce como 'agent' e as ferramentas de nível gerente
  // (criar lead, atribuir conversa) respondem "Role 'agent' insufficient".
  // O papel viaja junto dos escopos (ver lib/mcp/auth.ts) e também não
  // aparecia em lugar nenhum da interface.
  { id: "role:manager", label: "Tratar o token como gerente (necessário p/ criar e atribuir)" },
  // #2052: as portas de configuração cobram `tokenRole: "admin"` no token
  // (`lib/api/auth-dual.ts`), e o papel do token SAI DESTES escopos
  // (`lib/mcp/auth.ts`, `scopesRole` — sem nada aqui o padrão é `agent`).
  // Sem esta linha o escopo existia na rota e ninguém conseguia concedê-lo:
  // todo Bearer de configuração fechava em 403 `forbidden_role`.
  {
    id: "role:admin",
    label:
      "Tratar o token como administrador: as permissões marcadas agem com poder de administrador (junto de AGIR no CRM, configura, busca e pausa a prospecção)",
  },
  // #2052 / PR #2194: configurar o agente é escopo PRÓPRIO, nunca `mcp:*`. Um
  // token já emitido não ganha este poder na atualização: só quem cria um token
  // novo marcando esta caixa. O rótulo diz o poder inteiro de propósito.
  {
    id: "config:read",
    label:
      "Ler a configuração da organização: agentes e roteadores de IA, funis, etiquetas, respostas rápidas, equipe atribuível, janelas de manutenção dos canais e modelos (exige papel de administrador)",
  },
  {
    id: "config:write",
    label:
      "Editar, testar, PUBLICAR, PAUSAR, DESLIGAR e ARQUIVAR o agente de IA que atende seus clientes, e criar, editar, testar e APAGAR os roteadores de IA que escolhem qual agente responde (exige papel de administrador)",
  },
  { id: "contacts:read", label: "Ler contatos" },
  { id: "contacts:write", label: "Criar e editar contatos" },
  // #4517 — pausar/retomar a IA e fechar/reabrir a conversa. Escopo separado de
  // `contacts:write` de propósito: desligar o atendimento automático muda QUEM
  // responde o cliente, não o cadastro. Sem esta linha, a permissão não existe
  // para ser marcada e as quatro rotas nascem inalcançáveis em produção.
  { id: "conversations:write", label: "Pausar e retomar a IA, encerrar e reabrir conversas" },
  { id: "leads:read", label: "Ler leads" },
  { id: "leads:write", label: "Criar e editar leads" },
  { id: "messages:read", label: "Ler mensagens" },
  {
    id: "messages:derived:read",
    label:
      "Ler transcrições de áudios e textos extraídos de mídia no histórico MCP (pode conter dados pessoais)",
  },
  { id: "messages:write", label: "Enviar mensagens" },
  // #1613: sem esta linha o escopo existia na rota e ninguém conseguia concedê-lo.
  { id: "messages:on_behalf", label: "Integração pode enviar em nome de um atendente" },
  {
    id: "messages:institutional",
    label: "Enviar avisos institucionais sem alterar a fila, SLA ou silenciar a IA",
  },
  // #4515: registrar presença sempre foi decisão de gente, e o `mcp:write` não
  // distingue "marcar reunião" de "declarar quem faltou". Sem esta linha o
  // escopo existiria na rota e ninguém conseguiria concedê-lo — o mesmo defeito
  // que o #1613 e o #2052 fecharam nos escopos vizinhos.
  // O rótulo nomeia as DUAS caixas que a rota também cobra (`mcp:write` e o
  // papel de operador, `tokenRole: "ai_operator"` em app/api/v1/agenda/agendamentos/route.ts):
  // na prova pela tela do #4523, quem marcou só esta recebeu 403 sem saber por quê.
  {
    id: "agenda:attendance",
    label:
      "Marcar comparecimento na agenda (Realizado / Não compareceu) depois do horário, sem abrir a tela (exige também AGIR no CRM e tratar o token como operador ou gerente)",
  },
  {
    id: ESCOPO_TAREFAS_DE_TRABALHADOR,
    label:
      "Trabalhadores de IA: criar tarefas para a equipe e acompanhar o resultado (exige também tratar o token como gerente; aprovar mudanças e conectar contas continua só na tela)",
  },
  { id: "audit:read", label: "Ler o log de auditoria" },
];

/** `comTrabalhadores`: o módulo está instalado e a empresa o ligou. Sem isso, a permissão dele não teria uso. */
export function ApiTokensClient({ comTrabalhadores = false }: { comTrabalhadores?: boolean }) {
  const tagDoIdioma = useTagDeIdioma();
  const t = useT();
  const { data, isLoading } = useApiTokens();
  const create = useCreateApiToken();
  const revoke = useRevokeApiToken();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [expiresInDays, setExpiresInDays] = useState<string>("");
  const [created, setCreated] = useState<CreatedApiToken | null>(null);

  const [pagina, setPagina] = useState(1);
  const [tamanho, setTamanho] = useState(20);
  const [ordemNome, setOrdemNome] = useState<"original" | "asc" | "desc">("original");
  const tokens = useMemo(() => {
    const lista = data?.data ?? [];
    if (ordemNome === "original") return lista;
    return [...lista].sort((a, b) => {
      const comparacao = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      return ordemNome === "asc" ? comparacao : -comparacao;
    });
  }, [data, ordemNome]);
  const paginaAtual = Math.min(pagina, Math.max(1, Math.ceil(tokens.length / tamanho)));
  const tokensVisiveis = tokens.slice((paginaAtual - 1) * tamanho, paginaAtual * tamanho);

  const onCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scopes.length === 0) {
      toast.error(t("Selecione ao menos um escopo."));
      return;
    }
    try {
      const res = await create.mutateAsync({
        name,
        scopes,
        expires_in_days: expiresInDays ? Number(expiresInDays) : undefined,
      });
      setCreated(res.data);
      setName("");
      setScopes([]);
      setExpiresInDays("");
      setCreateOpen(false);
    } catch {
      /* noop */
    }
  };

  const toggleScope = (s: string) => {
    setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  return (
    <>
      <div className="flex sm:justify-end">
        <Button onClick={() => setCreateOpen(true)} className="w-full sm:w-auto">
          {t("Criar token")}
        </Button>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>
      ) : tokens.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhum token criado ainda.")}</p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead
                  aria-sort={
                    ordemNome === "original"
                      ? "none"
                      : ordemNome === "asc"
                        ? "ascending"
                        : "descending"
                  }
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOrdemNome(ordemNome === "asc" ? "desc" : "asc");
                      setPagina(1);
                    }}
                  >
                    {t("Nome")} {ordemNome === "asc" ? "↑" : ordemNome === "desc" ? "↓" : "↕"}
                  </button>
                </TableHead>
                <TableHead>{t("Prefixo")}</TableHead>
                <TableHead>{t("Escopos")}</TableHead>
                <TableHead>{t("Status")}</TableHead>
                <TableHead>{t("Expira")}</TableHead>
                <TableHead className="w-[120px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {tokensVisiveis.map((tok) => (
                <TableRow key={tok.id}>
                  <TableCell className="font-medium">
                    {tok.module_slug ? (
                      // Token de MÓDULO conectado (spec 33, F2): identificado pelo módulo, nunca editável.
                      <span className="flex flex-wrap items-center gap-2" data-token-de-modulo>
                        {t("Módulo")} {tok.module_slug}
                        <Badge variant="outline" className="text-xs">
                          {t("Módulo conectado")}
                        </Badge>
                      </span>
                    ) : (
                      tok.name
                    )}
                  </TableCell>
                  <TableCell>
                    <code className="text-xs">{tok.prefix}…</code>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-1">
                      {tok.scopes.map((s) => (
                        <Badge key={s} variant="secondary" className="text-xs">
                          {s}
                        </Badge>
                      ))}
                    </div>
                  </TableCell>
                  <TableCell>
                    {tok.revoked_at ? (
                      <Badge variant="destructive">{t("Revogado")}</Badge>
                    ) : (
                      <Badge variant="default">{t("Ativo")}</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {tok.expires_at
                      ? new Date(tok.expires_at).toLocaleDateString(tagDoIdioma)
                      : "—"}
                  </TableCell>
                  <TableCell>
                    {!tok.revoked_at ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={revoke.isPending}
                        onClick={async () => {
                          const res = await revoke.mutateAsync(tok.id);
                          toast.success(
                            res.data.module_deactivated
                              ? t("Módulo desativado e token revogado.")
                              : t("Token revogado."),
                          );
                        }}
                      >
                        {t("Revogar")}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {tokens.length > 20 && (
            <Paginacao
              pagina={paginaAtual}
              totalDePaginas={Math.max(1, Math.ceil(tokens.length / tamanho))}
              total={tokens.length}
              tamanho={tamanho}
              onPagina={setPagina}
              onTamanho={(n) => {
                setTamanho(n);
                setPagina(1);
              }}
              className="p-3"
            />
          )}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Criar novo token")}</DialogTitle>
            <DialogDescription>{t("O plaintext será mostrado apenas uma vez.")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={onCreate} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="t-name">{t("Nome")}</Label>
              <Input
                id="t-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("Worker de import")}
                minLength={2}
                maxLength={100}
                required
              />
            </div>
            <div className="space-y-2">
              <Label>{t("Escopos")}</Label>
              <div className="flex flex-wrap gap-2">
                {SCOPES.filter((s) => comTrabalhadores || s.id !== ESCOPO_TAREFAS_DE_TRABALHADOR).map((s) => (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => toggleScope(s.id)}
                    title={t(s.label)}
                    aria-label={`${s.id} — ${t(s.label)}`}
                    className={`rounded-md border px-2 py-1 text-xs ${
                      scopes.includes(s.id) ? "border-primary bg-primary/10" : "border-border"
                    }`}
                  >
                    {s.id}
                    <span className="ml-1 text-muted-foreground">· {t(s.label)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="t-exp">{t("Expira em (dias) — opcional")}</Label>
              <Input
                id="t-exp"
                type="number"
                min={1}
                max={365}
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(e.target.value)}
                placeholder="365"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                {t("Cancelar")}
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {t("Criar")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!created} onOpenChange={(o) => !o && setCreated(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Token criado")}</DialogTitle>
            <DialogDescription>
              {t("Copie e guarde agora — não conseguiremos exibir novamente.")}
            </DialogDescription>
          </DialogHeader>
          {created ? (
            <div className="space-y-3">
              <code className="block rounded-md border bg-muted p-3 text-sm break-all">
                {created.plaintext}
              </code>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  void copyToClipboard(created.plaintext).then((ok) => {
                    if (ok) toast.success(t("Token copiado."));
                    else toast.error(t("Não foi possível copiar — selecione o token acima."));
                  });
                }}
              >
                {t("Copiar para clipboard")}
              </Button>
              <p className="text-xs text-muted-foreground">{created._warning}</p>
            </div>
          ) : null}
          <DialogFooter>
            <Button onClick={() => setCreated(null)}>{t("Fechar")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

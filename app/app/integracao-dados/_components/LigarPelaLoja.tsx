"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { cn } from "@/lib/utils";

/** Os dois caminhos até os produtos da loja. */
export type CaminhoDaLoja = "mysql" | "woocommerce_api";

/**
 * A escolha de COMO ligar a loja WooCommerce. Os dois respondem à mesma receita
 * de produtos; o que muda é o que o lojista precisa conseguir na hospedagem.
 */
export function EscolhaDoCaminho({
  valor,
  onChange,
}: {
  valor: CaminhoDaLoja;
  onChange: (caminho: CaminhoDaLoja) => void;
}) {
  const t = useT();
  const opcoes: Array<{ id: CaminhoDaLoja; titulo: string; texto: string }> = [
    {
      id: "mysql",
      titulo: t("Acesso direto ao banco do site (MySQL)"),
      texto: t(
        "Lê qualquer conteúdo do WordPress, não só produtos. Pede que a hospedagem libere o banco para acesso de fora.",
      ),
    },
    {
      id: "woocommerce_api",
      titulo: t("Chave de leitura da loja"),
      texto: t(
        "Lê os produtos publicados, com preço, estoque e variações. Você cria a chave no WooCommerce, sem mexer na hospedagem.",
      ),
    },
  ];
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t("Como ligar a loja")}</legend>
      {opcoes.map((o) => (
        <label
          key={o.id}
          className={cn(
            "flex cursor-pointer items-start gap-3 rounded-md border p-3",
            valor === o.id ? "border-accent" : "border-border",
          )}
        >
          <input
            type="radio"
            name="caminho-da-loja"
            className="mt-1 accent-[var(--color-accent)]"
            checked={valor === o.id}
            onChange={() => onChange(o.id)}
          />
          <span>
            <span className="block text-sm font-medium">{o.titulo}</span>
            <span className="block text-xs text-muted-foreground">{o.texto}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Os campos de quem liga pela chave: endereço da loja, chave e segredo. */
export function CamposDaChave(p: {
  editando: boolean;
  /** O fim da chave guardada, para a pessoa reconhecer qual é. */
  chaveGuardada: string | null;
  endereco: string;
  onEndereco: (v: string) => void;
  chave: string;
  onChave: (v: string) => void;
  segredo: string;
  onSegredo: (v: string) => void;
  erros: Record<string, string | undefined>;
}) {
  const t = useT();
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="ext-loja">{t("Endereço da loja")}</Label>
        <Input
          id="ext-loja"
          value={p.endereco}
          onChange={(e) => p.onEndereco(e.target.value)}
          placeholder="https://"
          inputMode="url"
        />
        {p.erros.host && <p className="text-xs text-destructive">{p.erros.host}</p>}
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          "Na loja, abra WooCommerce › Configurações › Avançado › API REST e crie uma chave com permissão de Leitura, com um usuário que administra a loja. Copie os dois códigos: a loja só os mostra uma vez.",
        )}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="ext-chave">{t("Chave do consumidor")}</Label>
          <Input
            id="ext-chave"
            value={p.chave}
            onChange={(e) => p.onChave(e.target.value)}
            placeholder={p.chaveGuardada ?? "ck_"}
            autoComplete="off"
          />
          {p.erros.username && <p className="text-xs text-destructive">{p.erros.username}</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="ext-segredo">{t("Segredo do consumidor")}</Label>
          <Input
            id="ext-segredo"
            type="password"
            value={p.segredo}
            onChange={(e) => p.onSegredo(e.target.value)}
            placeholder={p.editando ? "••••••••" : "cs_"}
            autoComplete="new-password"
          />
          {p.erros.password && <p className="text-xs text-destructive">{p.erros.password}</p>}
        </div>
      </div>
      {p.editando && (
        <p className="text-xs text-muted-foreground">
          {t("Deixe a chave e o segredo em branco para manter os atuais.")}
        </p>
      )}
    </div>
  );
}

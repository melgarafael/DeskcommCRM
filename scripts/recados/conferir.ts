/**
 * Conferidor de publicação do canal de recados (desenho: C13) — o passo final
 * de toda publicação, e qualquer pessoa pode rodar.
 *
 *   pnpm exec tsx scripts/recados/conferir.ts             o arquivo publicado (o endereço que o produto busca)
 *   pnpm exec tsx scripts/recados/conferir.ts <arquivo>   um arquivo local, antes de publicar
 *   pnpm exec tsx scripts/recados/conferir.ts <https://…> outro endereço
 *
 * Passa o arquivo pelo LEITOR REAL do produto e diz quantos recados as
 * instalações aceitam, quais descartam e por quê. Sai com 0 só quando o arquivo
 * foi aceito e nada foi descartado. Só lê: não grava nada e não fala com banco.
 *
 * As chaves são as do produto (`chavesEmVigor`): as embutidas ou, como no
 * produto, a de `RECADOS_CHAVE_PUBLICA`. Com o canal dormente (nenhuma chave
 * embutida) só dá para conferir um arquivo de teste, com a pública dele:
 *
 *   RECADOS_CHAVE_PUBLICA=<spki> pnpm exec tsx scripts/recados/conferir.ts lib/recados/__fixtures__/assinado-de-teste.json
 */
import { readFileSync } from "node:fs";

// `lib/env.ts` valida no import e cobra três variáveis do banco que este script
// não usa. Mesmo remédio de `tests/setup/vitest.setup.ts`: placeholder só onde
// falta, para o conferidor rodar num clone sem `.env`. Por isso os módulos do
// produto entram por `import()` dentro de `main`, depois deste laço.
for (const nome of ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY"]) {
  process.env[nome] ||= "https://conferidor-de-recados.invalid";
}

async function main(): Promise<number> {
  // Ao carregar, `lib/env.ts` avisa das chaves de IA e afins que faltam: verdade para o
  // produto, susto para quem só confere um arquivo. Erro de verdade LANÇA, e sai como "NÃO CONFERIDO".
  const avisar = console.warn;
  console.warn = () => {};
  const { LIMITE_DO_CORPO_BYTES, pedidoDosRecados } = await import("@/lib/recados/busca");
  const { chavesEmVigor } = await import("@/lib/recados/chaves");
  const { conferirArquivo, relatorio } = await import("./conferir.leitura");
  console.warn = avisar;

  const pedido = pedidoDosRecados();
  const alvo = process.argv[2] ?? pedido.url;
  console.info(`Conferindo: ${alvo}`);

  // O passo 1 da regra de aceitação, como em `busca.ts`: status 200, até 512 KB, UTF-8 e JSON válidos.
  let bytes: Uint8Array;
  if (/^https?:\/\//.test(alvo)) {
    const resposta = await fetch(alvo, pedido.init);
    if (resposta.status !== 200) throw new Error(`o endereço respondeu ${resposta.status}`);
    // ponytail: baixa inteiro e mede depois (o produto corta em fluxo); quem roda isto é quem publica.
    bytes = new Uint8Array(await resposta.arrayBuffer());
  } else {
    bytes = readFileSync(alvo);
  }
  if (bytes.byteLength > LIMITE_DO_CORPO_BYTES) throw new Error("o arquivo tem mais de 512 KB: as instalações não o leem");
  const corpo: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

  const { linhas, codigo } = relatorio(
    conferirArquivo(corpo, { chaves: chavesEmVigor(), revogadas: new Set(), pisos: new Map(), agora: Date.now() }),
  );
  for (const linha of linhas) console.info(linha);
  return codigo;
}

main().then(
  (codigo) => process.exit(codigo),
  (erro: unknown) => {
    console.error(`NÃO CONFERIDO: ${erro instanceof Error ? erro.message : String(erro)}`);
    process.exit(1);
  },
);

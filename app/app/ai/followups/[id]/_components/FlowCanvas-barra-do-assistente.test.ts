import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// O jsdom não calcula layout: quem prova que a barra não cobre os Controls é a
// prova pela tela (elementFromPoint nos centros dos botões). Este teste guarda
// as duas premissas dela — Controls no canto inferior esquerdo e o recuo do
// contêiner da barra — para que nenhuma saia sem alguém olhar a tela de novo.
const fonte = readFileSync(join(__dirname, "FlowCanvas.tsx"), "utf8");

it("os Controls continuam no canto inferior esquerdo", () => {
  expect(fonte).toMatch(/<Controls\b[^>]*position="bottom-left"/);
});

it("o contêiner da barra do assistente reserva à esquerda a largura dos Controls", () => {
  const conteiner = fonte.match(/<div className=\{`([^`]*)`\}>\s*<ChatDoEditor\b/);
  expect(conteiner, "contêiner da barra do assistente não encontrado").not.toBeNull();
  const classes = conteiner?.[1] ?? "";
  expect(classes).not.toMatch(/\binset-0\b/);
  for (const recuo of [
    "left-7",
    "sm:left-13",
    "lg:left-[calc(15rem+3.25rem)]",
    "xl:left-[calc(16rem+3.25rem)]",
    "[@media(max-height:480px)]:bottom-12",
  ]) {
    expect(classes.split(/\s+/)).toContain(recuo);
  }
});

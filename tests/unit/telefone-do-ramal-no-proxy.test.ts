import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * O telefone do ramal chega ao Asterisk por `/ramal/ws`. O Asterisk responde 400
 * ("Header line too long") a cabeçalho acima de ~4096 caracteres, e a sessão do CRM
 * somada aos cookies da Cloudflare e de analytics passa disso: o telefone daquela
 * pessoa nunca conectava, e só o dela. Nenhum proxy pode repassar o Cookie ali.
 */
describe("proxy do telefone do ramal", () => {
  it("o Caddyfile leva só /ramal/ws ao Asterisk, e sem os cookies", () => {
    const caddy = readFileSync("Caddyfile", "utf8");
    expect(caddy).toMatch(/@ramal_ws path \/ramal\/ws\r?\n/);
    const destinos = caddy.match(/reverse_proxy asterisk:8088[^\n]*\n[^\n]*/g) ?? [];
    expect(destinos).toHaveLength(1);
    expect(destinos[0]).toMatch(/\{\r?\n\s*header_up -Cookie/);
  });

  it("o exemplo de Traefik do guia também retira os cookies", () => {
    const guia = readFileSync("docs/runbooks/ramal-por-pessoa.md", "utf8");
    expect(guia).toMatch(/routers\.ramal\.middlewares=ramal-ws,ramal-sem-cookie/);
    expect(guia).toMatch(/ramal-sem-cookie\.headers\.customrequestheaders\.Cookie=\r?\n/);
  });
});

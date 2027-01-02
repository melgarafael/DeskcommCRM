import { describe, expect, it } from "vitest";

import { comUltimaLigacao, filaDoDialplan, gruposQueTocam } from "./fila-da-ligacao";
import { numeroParaDiscar } from "./numero-digitado";
import { objetosDoRamal, objetosParaApagar, ramalDoCanal } from "./objetos";
import { senhaDoNavegador } from "./senha-do-navegador";
import { CARENCIA_MS, deveRegistrar, recusaAindaVale } from "./sincronizar";
import { lerRegistros } from "./situacao";

const ID = "11111111-1111-4111-8111-111111111111";
const OUTRO = "22222222-2222-4222-8222-222222222222";
const base = {
  id: ID,
  username: "205",
  senha: "s",
  senhaDoNavegador: "n",
  host: "pabx.example.com",
  porta: 5060,
  fromDomain: null,
};

describe("objetos do Asterisk", () => {
  it("empresas com o mesmo ramal não dividem nenhum objeto", () => {
    const nomes = (id: string) => objetosDoRamal({ ...base, id }).map((o) => `${o.tipo}/${o.id}`);
    expect(nomes(ID).filter((n) => nomes(OUTRO).includes(n))).toEqual([]);
  });
  it("senha recusada não é repetida, e a senha do PABX não está no lado do navegador", () => {
    const objetos = objetosDoRamal({ ...base, senha: "senha-do-pabx" });
    expect(objetos.find((o) => o.tipo === "registration")!.campos).toMatchObject({
      fatal_retry_interval: "0",
      forbidden_retry_interval: "0",
      line: "yes",
    });
    expect(JSON.stringify(objetos.filter((o) => o.id.startsWith("web-")))).not.toContain("senha-do-pabx");
  });
  it("tudo que é criado é apagado", () => {
    const chave = (o: { tipo: string; id: string }) => `${o.tipo}/${o.id}`;
    expect(objetosParaApagar(ID).map(chave).sort()).toEqual(objetosDoRamal(base).map(chave).sort());
  });
  it("host fora do formato não vira URI", () => {
    expect(() => objetosDoRamal({ ...base, host: "x;transport=tcp" })).toThrow();
  });
  it("reconhece o dono pelo canal e ignora o tronco", () => {
    expect(ramalDoCanal(`PJSIP/web-${ID}-0000001a`)).toEqual({ lado: "web", id: ID });
    expect(ramalDoCanal("PJSIP/trunk-endpoint-00000001")).toBeNull();
    expect(ramalDoCanal(undefined)).toBeNull();
  });
});

describe("senha do navegador", () => {
  it("muda por ramal, por credencial e por instalação; e o formato da data não importa", () => {
    const em = "2026-12-28T10:00:00.123+00:00";
    const s = senhaDoNavegador("segredo", ID, em);
    expect(senhaDoNavegador("segredo", ID, "2026-12-28T10:00:00.123Z")).toBe(s);
    expect(senhaDoNavegador("segredo", OUTRO, em)).not.toBe(s);
    expect(senhaDoNavegador("segredo", ID, "2026-12-28T10:00:01.000Z")).not.toBe(s);
    expect(senhaDoNavegador("outro", ID, em)).not.toBe(s);
  });
});

describe("situação do registro", () => {
  const bloco = (id: string, status: string, prox: string) =>
    `Event: OutboundRegistrationDetail\r\nObjectName: ramal-${id}\r\nStatus: ${status}\r\nNextReg: ${prox}\r\n`;
  it("separa senha recusada de PABX que não respondeu", () => {
    const lido = lerRegistros(
      [
        bloco(ID, "Registered", "290"),
        bloco(OUTRO, "Rejected", "0"),
        bloco("33333333-3333-4333-8333-333333333333", "Rejected", "55"),
        "Event: OutboundRegistrationDetail\r\nObjectName: trunk-registration\r\nStatus: Rejected\r\n",
      ].join("\r\n"),
    );
    expect([...lido.values()]).toEqual(["conectado", "recusado", "sem_resposta"]);
  });
  it("a recusa vale até a credencial ou o PABX mudar", () => {
    const r = { situacao: "recusado", situacao_em: "2026-12-28T10:00:00Z", credencial_em: "2026-12-28T09:00:00Z" };
    expect(recusaAindaVale(r, "2026-12-28T08:00:00Z")).toBe(true);
    expect(recusaAindaVale({ ...r, credencial_em: "2026-12-28T11:00:00Z" }, "2026-12-28T08:00:00Z")).toBe(false);
    expect(recusaAindaVale(r, "2026-12-28T11:00:00Z")).toBe(false);
    expect(recusaAindaVale({ ...r, situacao: "conectado" }, "2026-12-28T08:00:00Z")).toBe(false);
  });
});

describe("quando o ramal fica no PABX", () => {
  it("só a pessoa: enquanto o CRM está aberto, com carência para recarregar a página", () => {
    expect(deveRegistrar("pessoa", undefined, 100_000)).toBe(false);
    expect(deveRegistrar("pessoa", 100_000 - CARENCIA_MS + 1, 100_000)).toBe(true);
    expect(deveRegistrar("pessoa", 100_000 - CARENCIA_MS, 100_000)).toBe(false);
  });
  it("com a IA em qualquer posição, sempre", () => {
    for (const modo of ["pessoa_depois_ia", "ia_depois_pessoa", "ia"] as const) {
      expect(deveRegistrar(modo, undefined, 100_000)).toBe(true);
    }
  });
  it("trocar o lado do PABX não apaga o telefone aberto", () => {
    expect(objetosParaApagar(ID, "pabx").some((o) => o.id.startsWith("web-"))).toBe(false);
  });
});

describe("para quem toca", () => {
  const c = (userId: string, load: number, last: number | null) => ({
    userId,
    capacity: 5,
    currentLoad: load,
    lastAssignedAt: last,
  });
  const equipe = [c("ana", 3, 1_000), c("bia", 0, 2_000), c("caio", 1, null)];
  const ramais = new Map([["ana", "r-ana"], ["bia", "r-bia"], ["caio", "r-caio"]]);
  it("manual toca em todos juntos; rodízio e carga, um por vez", () => {
    expect(gruposQueTocam("manual", equipe, ramais)).toEqual([["r-ana", "r-bia", "r-caio"]]);
    expect(gruposQueTocam("round_robin", equipe, ramais).flat()).toEqual(["r-caio", "r-ana", "r-bia"]);
    expect(gruposQueTocam("load", equipe, ramais).flat()).toEqual(["r-bia", "r-caio", "r-ana"]);
  });
  it("quem acabou de atender uma ligação vai para o fim do rodízio", () => {
    const depois = comUltimaLigacao(equipe, [{ owner_user_id: "caio", started_at: "2026-12-28T10:00:00Z" }]);
    expect(gruposQueTocam("round_robin", depois, ramais).flat()).toEqual(["r-ana", "r-bia", "r-caio"]);
  });
  it("quem não tem o CRM aberto fica fora", () => {
    expect(gruposQueTocam("load", equipe, new Map([["ana", "r-ana"]]))).toEqual([["r-ana"]]);
    expect(gruposQueTocam("manual", equipe, new Map())).toEqual([]);
  });
  it("monta a fila que o dialplan lê", () => {
    expect(filaDoDialplan([["a", "b"], ["c"]])).toBe(
      "${PJSIP_DIAL_CONTACTS(web-a)}&${PJSIP_DIAL_CONTACTS(web-b)}^${PJSIP_DIAL_CONTACTS(web-c)}",
    );
  });
});

describe("número digitado", () => {
  it("aceita telefone formatado e ramal; recusa o resto", () => {
    expect(numeroParaDiscar("+55 (11) 99999-0000")).toBe("5511999990000");
    expect(numeroParaDiscar("205")).toBe("205");
    expect(numeroParaDiscar("sip:205@fora.com")).toBeNull();
    expect(numeroParaDiscar("2")).toBeNull();
  });
});

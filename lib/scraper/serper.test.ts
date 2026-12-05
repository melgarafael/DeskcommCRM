import { describe, expect, it, vi } from "vitest";

import { bairroECidade, buscarNaSerper, ErroDaSerper, lugarParaEmpresa, paginasParaPedir } from "./serper";

const lugar = (i: number) => ({
  title: `Hamburgueria ${i}`,
  address: "R. Afonso Cláudio, 259 - Praia do Canto, Vitória - ES, 29055-570, Brasil",
  phoneNumber: "+55 27 99971-5491",
  website: "https://exemplo.com.br/",
  type: "Hamburgueria",
  rating: 4.7,
  ratingCount: 120,
  latitude: -20.29,
  longitude: -40.3,
  cid: String(1000 + i),
});

function respostas(...paginas: unknown[][]) {
  let n = 0;
  return vi.fn(async () => {
    const places = paginas[n++] ?? [];
    return new Response(JSON.stringify({ places }), { status: 200 });
  }) as unknown as typeof fetch;
}

describe("Serper no scraper", () => {
  it("lê bairro e cidade do endereço do Google", () => {
    expect(bairroECidade("R. Afonso Cláudio, 259 - Praia do Canto, Vitória - ES, 29055-570, Brasil")).toEqual({ borough: "Praia do Canto", city: "Vitória" });
    expect(bairroECidade("sem formato")).toEqual({ borough: "", city: "" });
  });

  it("converte o lugar no formato que a ponte já entende", () => {
    const e = lugarParaEmpresa(lugar(1))!;
    expect(e).toMatchObject({ title: "Hamburgueria 1", phone: "+55 27 99971-5491", category: "Hamburgueria", review_count: 120, city: "Vitória", link: "https://maps.google.com/?cid=1001" });
  });

  it("pede o dobro do necessário, com teto", () => {
    expect(paginasParaPedir(20)).toBe(2);
    expect(paginasParaPedir(200)).toBe(20);
    expect(paginasParaPedir(5000)).toBe(25);
  });

  it("para na página curta e não repete empresa", async () => {
    const cheia = Array.from({ length: 20 }, (_, i) => lugar(i));
    const curta = [lugar(5), lugar(50), lugar(51)];
    const buscar = respostas(cheia, curta);
    const r = await buscarNaSerper({ chave: "x", nicho: "hamburgueria", local: "Vitória ES", quantidade: 200, buscar });
    expect(r).toHaveLength(22);
    expect(buscar).toHaveBeenCalledTimes(2);
  });

  it("da página 2 em diante manda o ll que a página 1 devolveu", async () => {
    const cheia = Array.from({ length: 20 }, (_, i) => lugar(i));
    const corpos: string[] = [];
    let n = 0;
    const buscar = vi.fn(async (_url: string, init?: RequestInit) => {
      corpos.push(String(init?.body));
      n++;
      return new Response(JSON.stringify(n === 1 ? { places: cheia, ll: "@-20.3,-40.3,14z" } : { places: [lugar(90)] }), { status: 200 });
    }) as unknown as typeof fetch;
    await buscarNaSerper({ chave: "x", nicho: "a", local: "b", quantidade: 60, buscar });
    expect(JSON.parse(corpos[0]!).ll).toBeUndefined();
    expect(JSON.parse(corpos[1]!)).toMatchObject({ page: 2, ll: "@-20.3,-40.3,14z" });
  });

  it("erro numa página seguinte fica com o que já veio", async () => {
    const cheia = Array.from({ length: 20 }, (_, i) => lugar(i));
    let n = 0;
    const buscar = vi.fn(async () => (++n === 1 ? new Response(JSON.stringify({ places: cheia }), { status: 200 }) : new Response("{}", { status: 400 }))) as unknown as typeof fetch;
    await expect(buscarNaSerper({ chave: "x", nicho: "a", local: "b", quantidade: 60, buscar })).resolves.toHaveLength(20);
  });

  it("chave recusada vira erro claro", async () => {
    const buscar = vi.fn(async () => new Response("{}", { status: 403 })) as unknown as typeof fetch;
    await expect(buscarNaSerper({ chave: "x", nicho: "a", local: "b", quantidade: 20, buscar })).rejects.toBeInstanceOf(ErroDaSerper);
  });
});

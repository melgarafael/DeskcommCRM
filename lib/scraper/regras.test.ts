import { describe, expect, it } from "vitest";

import {
  lerEmpresas,
  melhoresLeads,
  novaBuscaSchema,
  pontuacaoDoLead,
  presencaOnline,
  temCaraDeWhatsapp,
  termoDaBusca,
  type EmpresaEncontrada,
} from "./regras";

const empresa = (campos: Partial<EmpresaEncontrada>): EmpresaEncontrada => ({
  redes: [],
  latitude: 0,
  longitude: 0,
  title: "Clínica",
  address: "",
  link: "",
  category: "",
  phone: "",
  website: "",
  review_rating: 0,
  review_count: 0,
  emails: "",
  borough: "",
  city: "",
  ...campos,
});

describe("presença online", () => {
  it("separa quem não tem site, quem só tem rede social e quem tem site", () => {
    expect(presencaOnline(" ")).toBe("sem_site");
    expect(presencaOnline("https://www.instagram.com/clinica")).toBe("rede_social");
    expect(presencaOnline("https://wa.me/5541999999999")).toBe("rede_social");
    expect(presencaOnline("https://clinica.com.br")).toBe("site");
  });

  it("um site com o nome de uma rede no meio continua sendo site", () => {
    expect(presencaOnline("https://meuinstagram.com.br")).toBe("site");
  });
});

describe("cara de WhatsApp", () => {
  it("reconhece celular com e sem o 55", () => {
    expect(temCaraDeWhatsapp("(41) 99999-1234")).toBe(true);
    expect(temCaraDeWhatsapp("+55 41 99999-1234")).toBe(true);
  });

  it("telefone fixo não conta", () => {
    expect(temCaraDeWhatsapp("(41) 3333-1234")).toBe(false);
  });
});

describe("melhores leads", () => {
  it("sem telefone não há por onde abordar", () => {
    expect(pontuacaoDoLead(empresa({ review_rating: 5, review_count: 900 }))).toBe(0);
    expect(melhoresLeads([empresa({ review_rating: 5 })], 10)).toEqual([]);
  });

  it("celular sem site e bem avaliado vem antes de fixo com site", () => {
    const fixo = empresa({ title: "Fixo", phone: "4133331234", website: "https://a.com.br", review_rating: 5, review_count: 200 });
    const celular = empresa({ title: "Celular", phone: "41999991234", review_rating: 4.5, review_count: 60 });
    expect(melhoresLeads([fixo, celular], 2).map((e) => e.title)).toEqual(["Celular", "Fixo"]);
    expect(pontuacaoDoLead(celular)).toBe(100);
  });

  it("respeita o limite pedido", () => {
    const lista = Array.from({ length: 5 }, () => empresa({ phone: "41999991234" }));
    expect(melhoresLeads(lista, 2)).toHaveLength(2);
  });
});

describe("o que chega do programa", () => {
  it("campo quebrado vira vazio, e empresa sem nome não entra", () => {
    const lidas = lerEmpresas([{ title: "Ok", review_rating: "x" }, { title: " " }, 7]);
    expect(lidas).toHaveLength(1);
    expect(lidas[0]!.review_rating).toBe(0);
    expect(lerEmpresas("nada")).toEqual([]);
  });
});

describe("pedido de busca", () => {
  it("só aceita as quantidades oferecidas", () => {
    expect(novaBuscaSchema.safeParse({ nicho: "dentista", local: "Batel", quantidade: 60 }).success).toBe(true);
    expect(novaBuscaSchema.safeParse({ nicho: "dentista", local: "Batel", quantidade: 5000 }).success).toBe(false);
  });

  it("monta o termo como o programa entende", () => {
    expect(termoDaBusca(" dentista ", " Batel, Curitiba ")).toBe("dentista em Batel, Curitiba");
  });
});

describe("resultados em CSV (versão nova do programa de busca)", () => {
  it("lê aspas, vírgula dentro do campo, endereço completo e e-mails em lista", async () => {
    const { lerEmpresasDoCsv } = await import("./regras");
    const csv = [
      "input_id,link,title,category,address,website,phone,review_count,review_rating,latitude,longitude,complete_address,emails",
      'x,https://maps/1,"Loja da Ana, Moda",Loja de roupa,"Rua A, 10",https://ana.com,(27) 99999-1111,12,4.7,-20.4,-40.3,"{""borough"":""Glória"",""city"":""Vila Velha""}","[""ana@ana.com""]"',
      "x,https://maps/2,,Sem nome,,,,0,0,0,0,{},",
    ].join("\r\n");
    const lidas = lerEmpresasDoCsv(csv);
    expect(lidas).toHaveLength(1);
    expect(lidas[0]).toMatchObject({
      title: "Loja da Ana, Moda",
      address: "Rua A, 10",
      phone: "(27) 99999-1111",
      review_count: 12,
      review_rating: 4.7,
      borough: "Glória",
      city: "Vila Velha",
      emails: "ana@ana.com",
      latitude: -20.4,
    });
  });
});

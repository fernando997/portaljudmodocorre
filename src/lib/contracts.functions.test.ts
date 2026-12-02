import { describe, expect, it } from "vitest";
import { formatPhone, normalize, parseBrl, type CustomerInfo } from "./contracts.functions";

describe("parseBrl", () => {
  it("converte string BRL (milhar com ponto, decimal com vírgula)", () => {
    expect(parseBrl("1.234,56")).toBe(1234.56);
  });

  it("passa números adiante sem alteração", () => {
    expect(parseBrl(42)).toBe(42);
  });

  it("retorna 0 para valores inválidos ou ausentes", () => {
    expect(parseBrl(undefined)).toBe(0);
    expect(parseBrl(null)).toBe(0);
    expect(parseBrl("abc")).toBe(0);
  });
});

describe("formatPhone", () => {
  it("formata celular com 11 dígitos (DDD + 9 dígitos)", () => {
    expect(formatPhone("11987654321")).toBe("(11) 98765-4321");
  });

  it("formata telefone com 10 dígitos", () => {
    expect(formatPhone("1132654321")).toBe("(11) 3265-4321");
  });

  it("ignora caracteres não numéricos antes de formatar", () => {
    expect(formatPhone("(11) 98765-4321")).toBe("(11) 98765-4321");
  });

  it("retorna o valor original quando não bate com 10 ou 11 dígitos", () => {
    expect(formatPhone("123")).toBe("123");
  });
});

describe("normalize", () => {
  const customers = new Map<string, CustomerInfo>([
    [
      "cust-1",
      {
        nome_completo: "Maria Silva",
        celular: "11987654321",
        cidade: "São Paulo",
        bairro: "Centro",
        fiador: "fiador-1",
      },
    ],
    [
      "fiador-1",
      {
        nome_completo: "João Fiador",
        celular: "11911112222",
        cidade: "São Paulo",
        bairro: "Centro",
        fiador: "",
      },
    ],
  ]);
  const fechamentos = new Map<string, number>([["ctr-1", 1500.5]]);

  it("marca como bloqueado quando há campo bloqueio preenchido", () => {
    const c = normalize(
      { _id: "ctr-1", cliente: "cust-1", bloqueio: "Sim" },
      0,
      customers,
      fechamentos,
    );
    expect(c.status).toBe("bloqueado");
  });

  it("marca como encerrado quando há aditivo e não há bloqueio", () => {
    const c = normalize(
      { _id: "ctr-1", cliente: "cust-1", Aditivo: "Sim" },
      0,
      customers,
      fechamentos,
    );
    expect(c.status).toBe("encerrado");
  });

  it("marca como ativo quando não há bloqueio nem aditivo", () => {
    const c = normalize({ _id: "ctr-1", cliente: "cust-1" }, 0, customers, fechamentos);
    expect(c.status).toBe("ativo");
  });

  it("resolve nome e telefone do cliente e do fiador a partir dos mapas", () => {
    const c = normalize({ _id: "ctr-1", cliente: "cust-1" }, 0, customers, fechamentos);
    expect(c.clienteNome).toBe("Maria Silva");
    expect(c.clienteCelular).toBe("(11) 98765-4321");
    expect(c.fiadorNome).toBe("João Fiador");
  });

  it("soma o total de fechamento vinculado ao id do contrato", () => {
    const c = normalize({ _id: "ctr-1", cliente: "cust-1" }, 0, customers, fechamentos);
    expect(c.totalFechamento).toBe(1500.5);
  });

  it("usa o próprio id do cliente como nome quando ele não é um id interno do Bubble", () => {
    const c = normalize({ _id: "ctr-2", cliente: "Cliente Avulso" }, 1, customers, fechamentos);
    expect(c.clienteNome).toBe("Cliente Avulso");
  });

  describe("locadora", () => {
    // O get_contratos devolve a locadora numa lista paralela (contrato →
    // placa → locadora), que o handler já resolve por _id do contrato antes
    // de chamar normalize — aqui ela chega como o 5º parâmetro.
    it("extrai id e nome do objeto de locadora", () => {
      const c = normalize({ _id: "ctr-3" }, 0, customers, fechamentos, {
        _id: "loc-1",
        nome: "MOP MOTOS LOCAÇÕES",
      });
      expect(c.locadoraId).toBe("loc-1");
      expect(c.locadoraNome).toBe("MOP MOTOS LOCAÇÕES");
    });

    it("ignora o certificado do Bubble: sem certificado no portal não vale", () => {
      const c = normalize({ _id: "ctr-4" }, 0, customers, fechamentos, {
        _id: "loc-2",
        nome: "X",
        certificado: "//cdn/f.pfx",
        certificado_senha: "s3nha",
        certificado_vencimento: Date.now() + 86_400_000,
      });
      expect(c.locadoraCertificadoValido).toBe(false);
    });

    it("marca certificado inválido quando o .pfx do portal está vencido", () => {
      const c = normalize(
        { _id: "ctr-5" },
        0,
        customers,
        fechamentos,
        { _id: "loc-3", nome: "X" },
        new Map([["loc-3", { validoAte: Date.now() - 86_400_000, temSenha: true }]]),
      );
      expect(c.locadoraCertificadoValido).toBe(false);
    });

    it("não usa a data de vencimento do Bubble", () => {
      // Bubble diz que venceu, mas o .pfx do portal não teve a data lida:
      // a data do Bubble é do certificado antigo e não bloqueia.
      const c = normalize(
        { _id: "ctr-12" },
        0,
        customers,
        fechamentos,
        { _id: "loc-9", nome: "X", certificado_vencimento: Date.now() - 86_400_000 },
        new Map([["loc-9", { validoAte: Date.now() + 86_400_000, temSenha: true }]]),
      );
      expect(c.locadoraCertificadoValido).toBe(true);
    });

    it("marca certificado inválido quando falta o arquivo ou a senha", () => {
      const c = normalize({ _id: "ctr-6" }, 0, customers, fechamentos, {
        _id: "loc-4",
        nome: "X",
        certificado_vencimento: Date.now() + 86_400_000,
      });
      expect(c.locadoraCertificadoValido).toBe(false);
    });

    it("aceita o certificado do Portal do Cliente quando o arquivo saiu do Bubble", () => {
      const loc = {
        _id: "loc-5",
        nome: "X",
        certificado: "",
        certificado_senha: "s3nha",
        certificado_vencimento: Date.now() + 86_400_000,
      };
      expect(
        normalize(
          { _id: "ctr-8" },
          0,
          customers,
          fechamentos,
          loc,
          new Map([["loc-5", { validoAte: Date.now() + 86_400_000, temSenha: false }]]),
        ).locadoraCertificadoValido,
      ).toBe(true);
      expect(
        normalize({ _id: "ctr-8" }, 0, customers, fechamentos, loc, new Map())
          .locadoraCertificadoValido,
      ).toBe(false);
    });

    it("usa a validade do .pfx do portal no lugar da data desatualizada do Bubble", () => {
      const loc = {
        _id: "loc-7",
        nome: "X",
        certificado_senha: "s3nha",
        certificado_vencimento: Date.now() - 86_400_000,
      };
      const renovado = new Map([["loc-7", { validoAte: Date.now() + 86_400_000, temSenha: true }]]);
      expect(
        normalize({ _id: "ctr-10" }, 0, customers, fechamentos, loc, renovado)
          .locadoraCertificadoValido,
      ).toBe(true);
    });

    it("vale com o certificado e a senha do portal, sem nada no Bubble", () => {
      const c = normalize(
        { _id: "ctr-11" },
        0,
        customers,
        fechamentos,
        { _id: "loc-8", nome: "X", certificado_senha: "" },
        new Map([["loc-8", { validoAte: Date.now() + 86_400_000, temSenha: true }]]),
      );
      expect(c.locadoraCertificadoValido).toBe(true);
    });

    it("certificado no portal sem senha no portal nem no Bubble não vale", () => {
      const c = normalize(
        { _id: "ctr-9" },
        0,
        customers,
        fechamentos,
        { _id: "loc-6", nome: "X", certificado_senha: "" },
        new Map([["loc-6", { validoAte: null, temSenha: false }]]),
      );
      expect(c.locadoraCertificadoValido).toBe(false);
    });

    it("sem locadora resolvida (contrato sem placa, ou fora da amostra), deixa tudo vazio", () => {
      // Acontece quando a placa do contrato não tem locadora vinculada — o
      // contrato cai em "Sem procuração" e nada quebra.
      const c = normalize({ _id: "ctr-7" }, 0, customers, fechamentos, undefined);
      expect(c.locadoraId).toBe("");
      expect(c.locadoraNome).toBe("");
      expect(c.locadoraCertificadoValido).toBe(false);
    });
  });
});

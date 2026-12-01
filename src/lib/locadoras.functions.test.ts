import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  certificadoValido,
  getLocadoraComCertificado,
  normalizarComPortal,
} from "./locadoras.functions";
import { PORTAL_ARQUIVOS_URL, limparCacheCertificados } from "./portal-arquivos.server";
import { gerarPfxDeTeste } from "./pfx-de-teste.test-utils";

describe("normalizarComPortal — 'tem certificado' na listagem", () => {
  const fetchMock = vi.fn();
  /** id → senha que o portal devolve junto com o certificado. */
  const noPortal = new Map([
    ["so-portal", "s"],
    ["portal-sem-senha", ""],
  ]);
  const VENCE = new Date(2027, 2, 10);
  const PFX = gerarPfxDeTeste("s", VENCE);

  beforeEach(() => {
    limparCacheCertificados();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("PROCURACAO_X_API_KEY", "x-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation(async (url: string, init?: { body: string }) => {
      if (url.endsWith(".pfx")) return new Response(new Uint8Array(PFX), { status: 200 });
      const id = JSON.parse(init!.body).locadora_bubble_id as string;
      const arquivos = noPortal.has(id)
        ? [
            {
              tipo: "certificado_digital",
              file_url: `https://x/${id}.pfx`,
              created_at: "2026-10-01",
              senha_certificado: noPortal.get(id),
            },
          ]
        : [];
      return new Response(JSON.stringify({ success: true, arquivos }), { status: 200 });
    });
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("libera com o certificado e a senha do portal, sem nada no Bubble", async () => {
    const [l] = await normalizarComPortal([
      { _id: "so-portal", nome: "A", certificado: "", certificado_senha: "" },
    ]);
    expect(l.temCertificado).toBe(true);
  });

  it("mostra o vencimento lido do .pfx do portal, não a data antiga do Bubble", async () => {
    const [l] = await normalizarComPortal([
      {
        _id: "so-portal",
        nome: "A",
        certificado: "",
        certificado_senha: "",
        certificado_vencimento: new Date(2026, 4, 1).getTime(),
      },
    ]);
    expect(l.certificadoVencimento).toBe(VENCE.getTime());
  });

  it("certificado no portal sem senha lá usa a senha do Bubble", async () => {
    const [l] = await normalizarComPortal([
      { _id: "portal-sem-senha", nome: "B", certificado: "", certificado_senha: "s" },
    ]);
    expect(l.temCertificado).toBe(true);
    expect(l.certificadoVencimento).toBe(VENCE.getTime());
  });

  it("certificado no portal sem senha em lugar nenhum não tem como assinar", async () => {
    const [l] = await normalizarComPortal([
      { _id: "portal-sem-senha", nome: "B", certificado: "", certificado_senha: "" },
    ]);
    expect(l.temCertificado).toBe(false);
  });

  it("ainda aceita o certificado do Bubble enquanto ele existir", async () => {
    const [l] = await normalizarComPortal([
      { _id: "so-bubble", nome: "C", certificado: "//cdn/x.pfx", certificado_senha: "s" },
    ]);
    expect(l.temCertificado).toBe(true);
  });

  it("sem arquivo em lugar nenhum, não tem certificado", async () => {
    const [l] = await normalizarComPortal([
      { _id: "nenhum", nome: "D", certificado: "", certificado_senha: "s" },
    ]);
    expect(l.temCertificado).toBe(false);
  });
});

describe("getLocadoraComCertificado — origem do certificado e da senha", () => {
  const fetchMock = vi.fn();
  const registroBubble = {
    _id: "loc-1",
    nome: "LOCADORA TESTE LTDA",
    cnpj: "12345678000190",
    certificado: "//bubble-cdn.exemplo/cert-antigo.pfx",
    certificado_senha: "senha-do-bubble",
    email: "contato@locadora.test",
  };

  function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function certificadoPortal(senha: string | undefined) {
    return json({
      success: true,
      total: 1,
      arquivos: [
        {
          id: "a",
          tipo: "certificado_digital",
          tipo_label: "Certificado Digital",
          nome: "cert.pfx",
          file_url: "https://portal.exemplo/investidor-docs/cert.pfx",
          created_at: "2026-10-22T16:06:49+00:00",
          senha_certificado: senha,
        },
      ],
    });
  }

  /** Responde o Bubble com a locadora e o portal com o que o teste mandar. */
  function rotear(respostaPortal: () => Response | Promise<Response>) {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === PORTAL_ARQUIVOS_URL) return respostaPortal();
      if (url.endsWith("/get_locadoras")) {
        return json({ response: { locadoras: [registroBubble], total: 1 } });
      }
      throw new Error(`URL inesperada: ${url}`);
    });
  }

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("VITE_BUBBLE_BASE_URL", "https://bubble.exemplo/api/1.1/wf");
    vi.stubEnv("VITE_BUBBLE_PLATFORM_TOKEN", "platform");
    vi.stubEnv("VITE_BUBBLE_API_TOKEN", "api");
    vi.stubEnv("PROCURACAO_API", "anon-key");
    vi.stubEnv("PROCURACAO_AUTH", "Bearer anon-key");
    vi.stubEnv("PROCURACAO_X_API_KEY", "x-key");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("põe o .pfx do portal primeiro, com a senha do portal antes da do Bubble", async () => {
    rotear(() => certificadoPortal("senha-do-portal"));

    const r = await getLocadoraComCertificado("loc-1");

    // O do Bubble fica de reserva: em algumas locadoras só a senha antiga abre
    // o certificado antigo.
    expect(r?.certificados).toEqual([
      {
        url: "https://portal.exemplo/investidor-docs/cert.pfx",
        origem: "portal",
        senhas: ["senha-do-portal", "senha-do-bubble"],
      },
      {
        url: "//bubble-cdn.exemplo/cert-antigo.pfx",
        origem: "bubble",
        senhas: ["senha-do-bubble"],
      },
    ]);
  });

  it("sem senha no portal, tenta só a do Bubble no .pfx do portal", async () => {
    rotear(() => certificadoPortal(undefined));

    const r = await getLocadoraComCertificado("loc-1");

    expect(r?.certificados[0]).toEqual({
      url: "https://portal.exemplo/investidor-docs/cert.pfx",
      origem: "portal",
      senhas: ["senha-do-bubble"],
    });
  });

  it("cai no certificado do Bubble quando a locadora não tem cadastro no portal", async () => {
    rotear(() =>
      json({
        success: true,
        total: 0,
        arquivos: [],
        message: "Nenhum investidor encontrado com essa locadora_bubble_id",
      }),
    );

    const r = await getLocadoraComCertificado("loc-1");

    expect(r?.certificados).toEqual([
      {
        url: "//bubble-cdn.exemplo/cert-antigo.pfx",
        origem: "bubble",
        senhas: ["senha-do-bubble"],
      },
    ]);
  });

  it("cai no certificado do Bubble quando o portal está fora do ar", async () => {
    rotear(() => json({ error: "erro interno" }, 500));

    const r = await getLocadoraComCertificado("loc-1");

    expect(r?.certificados.map((c) => c.origem)).toEqual(["bubble"]);
  });

  it("lista vazia quando não há certificado nem no portal nem no Bubble", async () => {
    registroBubble.certificado = "";
    try {
      rotear(() => json({ success: true, total: 0, arquivos: [] }));
      expect((await getLocadoraComCertificado("loc-1"))?.certificados).toEqual([]);
    } finally {
      registroBubble.certificado = "//bubble-cdn.exemplo/cert-antigo.pfx";
    }
  });

  it("não consulta o portal quando a locadora não existe no Bubble", async () => {
    rotear(() => json({ success: true, arquivos: [] }));

    expect(await getLocadoraComCertificado("nao-existe")).toBe(null);
    expect(fetchMock.mock.calls.map((c) => c[0])).not.toContain(PORTAL_ARQUIVOS_URL);
  });
});

describe("certificadoValido", () => {
  const DIA = 86_400_000;

  it("é válido com certificado cadastrado e vencimento no futuro", () => {
    expect(
      certificadoValido({ temCertificado: true, certificadoVencimento: Date.now() + 30 * DIA }),
    ).toBe(true);
  });

  it("é inválido sem certificado, mesmo com data de vencimento futura", () => {
    // Acontece no cadastro: vencimento preenchido, arquivo .pfx não.
    expect(
      certificadoValido({ temCertificado: false, certificadoVencimento: Date.now() + 30 * DIA }),
    ).toBe(false);
  });

  it("é inválido com certificado vencido", () => {
    expect(
      certificadoValido({ temCertificado: true, certificadoVencimento: Date.now() - DIA }),
    ).toBe(false);
  });

  it("trata vencimento ausente como válido, desde que haja certificado", () => {
    // 1 das 76 locadoras tem certificado sem data cadastrada. Sem a data não
    // dá para afirmar que venceu, então a tela deixa tentar — e a assinatura
    // em si vai falhar com mensagem clara se o certificado estiver vencido.
    expect(certificadoValido({ temCertificado: true, certificadoVencimento: null })).toBe(true);
  });

  it("é a mesma regra que a vitrine e a tela de locadoras aplicam", () => {
    // Guarda contra as duas telas divergirem: o filtro "Com procuração
    // assinada" e o bloqueio do botão de assinar precisam concordar.
    const casos = [
      { temCertificado: true, certificadoVencimento: Date.now() + DIA },
      { temCertificado: true, certificadoVencimento: Date.now() - DIA },
      { temCertificado: false, certificadoVencimento: null },
    ];
    expect(casos.map(certificadoValido)).toEqual([true, false, false]);
  });
});

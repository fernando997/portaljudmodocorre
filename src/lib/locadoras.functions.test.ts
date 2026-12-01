import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { certificadoValido, getLocadoraComCertificado } from "./locadoras.functions";
import { PORTAL_ARQUIVOS_URL } from "./portal-arquivos.server";

describe("getLocadoraComCertificado — origem do certificado", () => {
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

  it("põe o .pfx do portal antes do Bubble, com a senha do Bubble", async () => {
    rotear(() =>
      json({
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
          },
        ],
      }),
    );

    const r = await getLocadoraComCertificado("loc-1");

    // O do Bubble fica de reserva: em algumas locadoras a senha cadastrada
    // só abre o certificado antigo.
    expect(r?.certificados).toEqual([
      { url: "https://portal.exemplo/investidor-docs/cert.pfx", origem: "portal" },
      { url: "//bubble-cdn.exemplo/cert-antigo.pfx", origem: "bubble" },
    ]);
    expect(r?.certificadoSenha).toBe("senha-do-bubble");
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
      { url: "//bubble-cdn.exemplo/cert-antigo.pfx", origem: "bubble" },
    ]);
  });

  it("cai no certificado do Bubble quando o portal está fora do ar", async () => {
    rotear(() => json({ error: "erro interno" }, 500));

    const r = await getLocadoraComCertificado("loc-1");

    expect(r?.certificados).toEqual([
      { url: "//bubble-cdn.exemplo/cert-antigo.pfx", origem: "bubble" },
    ]);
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

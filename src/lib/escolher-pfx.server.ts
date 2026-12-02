/**
 * Escolhe, entre os certificados disponíveis da locadora, o primeiro que
 * alguma das senhas conhecidas consegue abrir.
 *
 * O .pfx e a senha atuais ficam no Portal do Cliente; o Bubble tem os antigos.
 * Nem sempre os dois lados batem (senha errada no portal e certa no Bubble, ou
 * a do Bubble sendo a do certificado anterior), então cada certificado é
 * testado com as senhas em ordem de preferência antes de cair no próximo.
 */

export type OrigemCertificado = "portal" | "bubble";

export type CandidatoPfx = {
  url: string;
  origem: OrigemCertificado;
  /** Senhas a tentar neste arquivo, na ordem de preferência. */
  senhas: string[];
};

export type FalhaPfx = {
  origem: OrigemCertificado;
  motivo: "download" | "arquivo-invalido" | "senha" | "sem-senha";
  /** Para "arquivo-invalido": o que veio no lugar do .pfx. */
  detalhe?: string;
};

export type ResultadoPfx =
  | { ok: true; pfx: Buffer; origem: OrigemCertificado; senha: string; falhas: FalhaPfx[] }
  | { ok: false; falhas: FalhaPfx[] };

type Dependencias = {
  baixar: (url: string) => Promise<Buffer>;
  senhaAbre: (pfx: Buffer, senha: string) => Promise<boolean>;
};

/**
 * Um .pfx (PKCS#12) é DER e sempre começa com um SEQUENCE ASN.1 (0x30). Já
 * aconteceu de subirem a imagem de assinatura no campo do certificado, e o erro
 * que vinha do node-forge não dizia nada de útil — aqui o problema é nomeado.
 */
export function descreverArquivoInvalido(buf: Buffer): string | null {
  if (buf.length > 8 && buf[0] === 0x89 && buf.subarray(1, 4).toString() === "PNG") {
    return "uma imagem PNG";
  }
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "uma imagem JPEG";
  if (buf.subarray(0, 4).toString() === "%PDF") return "um PDF";
  if (buf.subarray(0, 5).toString() === "-----") {
    return "um certificado em formato PEM, não PKCS#12";
  }
  if (buf[0] !== 0x30) return "um arquivo que não é PKCS#12";
  return null;
}

export async function baixarPfx(url: string): Promise<Buffer> {
  const absoluta = url.startsWith("//") ? `https:${url}` : url;
  // Download travado prenderia uma vaga do limitador de consultas ao portal.
  const res = await fetch(absoluta, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/**
 * false só quando o node-forge recusa a senha (verificação do MAC do PKCS#12).
 * Arquivo corrompido devolve true de propósito: a assinatura adiante falha com
 * a mensagem específica de arquivo corrompido, em vez de culpar a senha.
 */
export async function senhaAbrePfx(pfx: Buffer, senha: string): Promise<boolean> {
  const forge = (await import("node-forge")).default;
  try {
    forge.pkcs12.pkcs12FromAsn1(
      forge.asn1.fromDer(forge.util.createBuffer(pfx.toString("binary"))),
      senha,
    );
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return !/MAC could not be verified|Invalid password/i.test(msg);
  }
}

/**
 * Vencimento real do certificado, lido de dentro do .pfx. O titular é o
 * certificado cujo CN traz o documento ("NOME:CNPJ"), não a AC da cadeia.
 *
 * A data do cadastro no Bubble (certificado_vencimento) não serve aqui: quando
 * a locadora renova e sobe o novo .pfx no portal, a data do Bubble continua
 * sendo a do certificado antigo.
 */
export async function validadeDoPfx(pfx: Buffer, senha: string): Promise<Date | null> {
  const forge = (await import("node-forge")).default;
  try {
    const p12 = forge.pkcs12.pkcs12FromAsn1(
      forge.asn1.fromDer(forge.util.createBuffer(pfx.toString("binary"))),
      senha,
    );
    const certs = (p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [])
      .map((b) => b.cert)
      .filter((c): c is NonNullable<typeof c> => !!c);
    const titular =
      certs.find((c) => String(c.subject.getField("CN")?.value ?? "").includes(":")) ?? certs[0];
    return titular?.validity.notAfter ?? null;
  } catch {
    return null;
  }
}

export async function escolherPfx(
  candidatos: CandidatoPfx[],
  { baixar, senhaAbre }: Dependencias = { baixar: baixarPfx, senhaAbre: senhaAbrePfx },
): Promise<ResultadoPfx> {
  const falhas: FalhaPfx[] = [];

  for (const { url, origem, senhas } of candidatos) {
    const tentativas = [...new Set(senhas.filter(Boolean))];
    if (tentativas.length === 0) {
      falhas.push({ origem, motivo: "sem-senha" });
      continue;
    }

    let pfx: Buffer;
    try {
      pfx = await baixar(url);
    } catch (e) {
      console.error(`[PROCURACAO] falha ao baixar o certificado (${origem})`, e);
      falhas.push({ origem, motivo: "download" });
      continue;
    }

    const invalido = descreverArquivoInvalido(pfx);
    if (invalido) {
      falhas.push({ origem, motivo: "arquivo-invalido", detalhe: invalido });
      continue;
    }

    let senhaQueAbre: string | null = null;
    for (const senha of tentativas) {
      if (await senhaAbre(pfx, senha)) {
        senhaQueAbre = senha;
        break;
      }
    }
    if (senhaQueAbre === null) {
      falhas.push({ origem, motivo: "senha" });
      continue;
    }

    return { ok: true, pfx, origem, senha: senhaQueAbre, falhas };
  }

  return { ok: false, falhas };
}

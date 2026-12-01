/**
 * Escolhe, entre os certificados disponíveis da locadora, o primeiro que a
 * senha cadastrada consegue abrir.
 *
 * O .pfx atual fica no Portal do Cliente, mas a senha continua no Bubble. Em
 * algumas locadoras essa senha é a do certificado antigo (ainda no Bubble), não
 * a do que foi enviado ao portal. Testar em ordem evita que trocar a fonte
 * do arquivo faça essas locadoras pararem de assinar.
 */

export type OrigemCertificado = "portal" | "bubble";

export type CandidatoPfx = { url: string; origem: OrigemCertificado };

export type FalhaPfx = {
  origem: OrigemCertificado;
  motivo: "download" | "arquivo-invalido" | "senha";
  /** Para "arquivo-invalido": o que veio no lugar do .pfx. */
  detalhe?: string;
};

export type ResultadoPfx =
  | { ok: true; pfx: Buffer; origem: OrigemCertificado; falhas: FalhaPfx[] }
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
  const res = await fetch(absoluta);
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

export async function escolherPfx(
  candidatos: CandidatoPfx[],
  senha: string,
  { baixar, senhaAbre }: Dependencias = { baixar: baixarPfx, senhaAbre: senhaAbrePfx },
): Promise<ResultadoPfx> {
  const falhas: FalhaPfx[] = [];

  for (const { url, origem } of candidatos) {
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

    if (!(await senhaAbre(pfx, senha))) {
      falhas.push({ origem, motivo: "senha" });
      continue;
    }

    return { ok: true, pfx, origem, falhas };
  }

  return { ok: false, falhas };
}

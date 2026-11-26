import { readFileSync } from 'node:fs';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

// A Meta só aceita JPG/PNG. Foto em SVG (os desenhos da demonstração, ou uma loja que use SVG) vira PNG aqui.
// WebAssembly: não depende do sistema do servidor nem lê arquivos ou endereços citados no SVG.

/** Largura do PNG gerado (a altura segue a proporção do desenho). */
const LARGURA = 800;
/** Pesos da Inter que os desenhos usam; sem fonte carregada, o texto some na conversão. */
const PESOS = ['400Regular', '500Medium', '600SemiBold', '700Bold', '800ExtraBold'];

let pronto: Promise<Uint8Array[]> | null = null;

function preparar(): Promise<Uint8Array[]> {
  pronto ??= (async () => {
    await initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
    return PESOS.map((p) => new Uint8Array(readFileSync(require.resolve(`@expo-google-fonts/inter/${p}/Inter_${p}.ttf`))));
  })();
  // Falhou ao preparar: a próxima chamada tenta de novo.
  pronto.catch(() => (pronto = null));
  return pronto;
}

/** O conteúdo é um SVG (pelo começo do arquivo, não pela extensão). */
export function ehSvg(bytes: Buffer): boolean {
  const inicio = bytes.subarray(0, 2048).toString('utf8').replace(/^﻿/, '');
  return /^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(inicio);
}

/** PNG do SVG, com fundo branco onde o desenho é transparente. Null se o SVG não abrir. */
export async function svgParaPng(svg: Buffer): Promise<Buffer | null> {
  try {
    const fontes = await preparar();
    const resvg = new Resvg(new Uint8Array(svg), {
      fitTo: { mode: 'width', value: LARGURA },
      background: '#ffffff',
      font: { fontBuffers: fontes, defaultFontFamily: 'Inter', sansSerifFamily: 'Inter' },
    });
    try {
      const imagem = resvg.render();
      try {
        return Buffer.from(imagem.asPng());
      } finally {
        imagem.free();
      }
    } finally {
      resvg.free();
    }
  } catch {
    return null;
  }
}

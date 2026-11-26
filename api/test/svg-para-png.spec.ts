import { NICHOS, svgDaImagem } from '../src/conectores/demonstracao/nichos';
import { tipoDaImagem } from '../src/integracoes/fotos.service';
import { ehSvg, svgParaPng } from '../src/whatsapp-meta/svg-para-png';

// A Meta só aceita JPG/PNG: os desenhos SVG da demonstração vão convertidos para o carrossel do WhatsApp.

const largura = (png: Buffer): number => png.readUInt32BE(16);
const altura = (png: Buffer): number => png.readUInt32BE(20);

describe('SVG para PNG (fotos para a Meta)', () => {
  it('reconhece SVG pelo conteúdo', () => {
    expect(ehSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe(true);
    expect(ehSvg(Buffer.from('﻿<?xml version="1.0"?>\n<!-- desenho -->\n<!DOCTYPE svg>\n<svg viewBox="0 0 1 1"></svg>'))).toBe(true);
    expect(ehSvg(Buffer.from('<html><body><svg></svg></body></html>'))).toBe(false);
    expect(ehSvg(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);
  });

  it('converte o desenho de cada produto da demonstração em PNG 800×800 dentro do limite da Meta', async () => {
    for (const nicho of NICHOS) {
      for (const p of nicho.produtos) {
        const png = await svgParaPng(Buffer.from(svgDaImagem(`${p.sku}.svg`)!));
        expect({ sku: p.sku, tipo: png && tipoDaImagem(png) }).toEqual({ sku: p.sku, tipo: 'image/png' });
        expect([largura(png!), altura(png!)]).toEqual([800, 800]);
        expect(png!.length).toBeLessThanOrEqual(5 * 1024 * 1024);
      }
    }
  });

  it('desenha o texto com a fonte embutida', async () => {
    const svg = (texto: string) =>
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><rect width="400" height="100" fill="#fff"/>` +
          `<text x="20" y="70" font-family="Inter, Arial" font-size="60" font-weight="800">${texto}</text></svg>`,
      );
    const comTexto = await svgParaPng(svg('Vitamina C'));
    const vazio = await svgParaPng(svg(''));
    expect([largura(comTexto!), altura(comTexto!)]).toEqual([800, 200]);
    // Sem fonte o texto sumiria e os dois PNGs sairiam iguais.
    expect(comTexto!.equals(vazio!)).toBe(false);
    expect(comTexto!.length).toBeGreaterThan(vazio!.length + 500);
  });

  it('SVG que não abre devolve null', async () => {
    expect(await svgParaPng(Buffer.from('<svg'))).toBeNull();
  });
});
